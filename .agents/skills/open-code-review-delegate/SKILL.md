---
name: open-code-review-delegate
description: 基于 .opencodereview/rule.json 执行 OpenCodeReview 本地委托语义审查；用于提交前自检、审查工作区/单提交/对比 dev 分支改动及排查静态门禁外缺陷。
---

# OpenCodeReview 本地委托语义审查（BabyLog）

使用当前宿主 Agent 的模型完成确定性的语义级代码审查：优先由本地 `ocr` CLI 筛选文件并解析合并规则，未安装时自动降级直读 `.opencodereview/rule.json` 执行等价自检。本流程不调用 OCR 自带的 LLM 接口，也**绝不在未经用户许可时自动执行全局安装**。

## 执行前：判定双轨模式

先在仓库根目录检测 `command -v ocr`：

- **主轨 `delegation (ocr CLI)`**：检测到 `ocr` 时，使用 `ocr delegate preview` 与 `ocr delegate rule`（跳过 `ocr llm test`、LLM Provider 配置与 `ocr review`）。
- **降级轨 `delegation (rule.json fallback)`**：未检测到 `ocr` 时直接进入下方「降级轨」分支，并在报告末尾附可选安装指引。

## 审查流程

### Step 1：确定范围与待审文件清单（Preview）

先明确审查范围（工作区改动、分支对比或单次提交；三者互斥，区间模式下仅传 `--from` 时默认对比到 `HEAD`，BabyLog 日常开发基线为 `dev`）。

**主轨（`ocr` CLI）**：

```bash
ocr delegate preview --format json [--from <ref> [--to <ref>]] [--commit <hash>] [--exclude <patterns>]
```

常用场景：

| 场景 | 命令 |
| --- | --- |
| 当前工作区（暂存 + 未暂存 + 未跟踪） | `ocr delegate preview --format json` |
| 当前分支相对 `dev` 的已提交改动 | `ocr delegate preview --format json --from dev` |
| 指定双分支对比 | `ocr delegate preview --format json --from dev --to <branch>` |
| 单次提交 | `ocr delegate preview --format json -c <hash>` |

- JSON 关键字段：`mode`、`merge_base`、`total_files`（等于 `reviewable_count + excluded_count`）、`reviewable_count`、`excluded_count`、`reviewable_files[].{path, status}`、`excluded_files[].{path, exclude_reason}`。
- 兼容旧版 CLI（`< v1.9.0`）：仅当明确报错 `unknown flag: --format` 时，去掉 `--format json` 改用文本输出继续流程，保留其 `mode`/ref/文件/规则信息且不臆造 JSON 字段；遇到其他错误立即停止并报告。

**降级轨（未安装 `ocr`）**：

使用 `git --no-pager` 枚举变更文件，再读取 `.opencodereview/rule.json` 按上游一致优先级筛选：**二进制/密文路径排除 → `exclude`（高于 `include`） → `include`（可放行测试文件） → 常见源码扩展名白名单**；纯删除文件归入排除列表（不计入 `reviewed_files`，需要核对接口移除影响时可查看其旧版本作为上下文）：

```bash
# 工作区模式（已跟踪变更 + 未跟踪新文件）
git --no-pager diff --name-status HEAD
git --no-pager status --porcelain --untracked-files=all

# 区间模式（与 ocr range 语义一致，仅含提交历史、不含工作区未提交改动）
git --no-pager merge-base <from> <to>
git --no-pager diff --name-status <merge_base>..<to>

# 单提交模式
git --no-pager show --name-status --format='' <commit>
```

**完成判据**：已记录 `mode`、ref/`merge_base`、完整 `reviewable_files` 清单（以 `(path, status)` 为唯一键，兼容工作区“暂存删除 + 同路径未跟踪新建”双条目）与 `excluded_files`（含排除原因）。

### Step 2：按文件解析并分组规则（Rule Resolution）

**主轨（`ocr` CLI）**：将 Step 1 得到的全部待审路径传给 `ocr delegate rule`（范围/提交参数须与 Step 1 严格一致；文件较多时可按批调用）：

```bash
ocr delegate rule --format json [--from <ref> [--to <ref>]] [--commit <hash>] <path1> <path2> ...
```

- JSON 关键字段：`groups[].{group_id, source, pattern, files, rule}`（顶层键为 `groups`，非 `rule_groups`）。
- 传 `-B / --background-file` 时，若命中上限（原文件 `> 1 MiB` 或清洗后 `> 8000` 字符），不截断原文件：提炼保留需求、约束与验收条件的摘要，通过单参数安全传入或写入有界临时文件重试（且去掉原 `--background-file`）；若无法忠实摘要，直接通读原需求文档，不再传背景参数。

**降级轨（未安装 `ocr`）**：读取 `.opencodereview/rule.json` 的 `rules` 数组，按**声明顺序首条命中（first-match-wins）**、大小写不敏感 glob（含 `**` 与单组 `{a,b}` 展开）为每个待审文件分配规则，并将命中同一规则的文件归为同一组；未被任何项目规则命中但未排除的源码/配置归入通用语义审查组，并在报告中说明降级模式未自动拼入上游内置系统规则。

**完成判据**：`reviewable_files` 中的每一项均已映射到明确规则组。

### Step 3：获取无损 Diff 与上下文

每条 Git 命令都必须带 `git --no-pager`，并禁用外置 diff、textconv 与颜色输出：

```bash
# 区间模式（使用 Step 1 的 merge_base 与 to）
git --no-pager diff --no-ext-diff --no-textconv --no-color <merge_base>..<to> -- "<path>"

# 单提交模式
git --no-pager show --no-ext-diff --no-textconv --no-color <commit> -- "<path>"

# 工作区模式：已跟踪文件
git --no-pager diff --no-ext-diff --no-textconv --no-color HEAD -- "<path>"
# 工作区模式：未跟踪新文件直接读取全文
```

- 按需补充上下文：`git --no-pager log --no-color --oneline -- "<path>"`、`git --no-pager show --no-ext-diff --no-textconv --no-color "<ref>:<path>"`（例如查看被删除接口的旧签名）。
- 大 diff 处理：追加 `--output="<repo 外绝对临时文件路径>"`（放在系统 `$TMPDIR` 下唯一目录），校验退出码为 0 后分块通读完整文件，读完立即删除临时文件；若 Git 命令失败或超时，重试或将该文件标为 `skipped` 并写明错误原因。

### Step 4：逐文件语义审查与核对表核算

按 `(path, status)` 清单逐一完成以下动作（改动较大时按共享规则组与 diff 规模分批推进，绝不在发现首个高危问题后提前结束）：

1. 通读该文件 diff 与必要上下游调用/契约（跨端接口变动同步核对 Go `json` tag、`src/lib/*.ts` 与 `openspec/specs/`）。
2. 对照所属规则组要点执行语义审查，同时重点排查静态门禁抓不到的**语境级历史叙事注释**（描述旧缺陷经过、修复旁白、过时描述或纯复述代码）。
3. 严守静态门禁分工：格式、Biome/staticcheck、死导出、原始色阶、裸表单控件、`Spec:` 模板、机械注释词与 `// cross-table:` 等已由 `pnpm lint` / `pnpm check` 保障的事项不再重复报告；静默丢弃缺乏证据的疑似误报。
4. 同步检查**行为变更影响**：判断现有调用方、脚本、接口或家长工作流是否发生变化（即便符合需求且无缺陷，只要产生实质前后差异也需记录）。
5. 将该文件状态更新为 `reviewed`，或 `skipped`（附具体客观原因）。

**完成判据**：`reviewed_files + skipped_files === total_files`（此处 `total_files` 取可审清单总数 `reviewable_files.length`，即 `ocr delegate preview` 的 `reviewable_count`；`excluded_files` 单列记录，不计入分母也不计入 `skipped_files`），无任何待审文件被静默遗漏。

### Step 5：输出分级报告与覆盖率账本

报告必须包含以下结构（中文表述，术语对齐 `GLOSSARY.md`）：

1. **审查摘要与覆盖率账本**：
   - `mode`：`delegation (ocr CLI)` 或 `delegation (rule.json fallback)`
   - `scope`：工作区 / 区间 `<from>..<to>` / 提交 `<hash>`
   - `total_files`（即 `reviewable_count`）、`reviewed_files`、`skipped_files`、`coverage_rate`（`reviewed_files / total_files`；若有跳过项逐条列出路径与原因；`excluded_files` 另行列明数量与原因，不混入 `skipped_files`）
2. **分级发现（按 `critical → high → medium → low` 分组）**：
   - **Critical / High**：明确缺陷、安全隐患、越权或数据丢失风险——全部报告
   - **Medium**：性能隐患、错误处理漏洞、测试可信度不足或可维护性问题——结合上下文报告
   - **Low**：仅在确有清晰收益时报告，不凑数
   - 每条发现须携带字段：`path`、`start_line` / `end_line`（新文件行号，可选）、`category`（`bug` / `security` / `performance` / `maintainability` / `test` / `style` / `documentation` / `other`）、`severity`（`critical` / `high` / `medium` / `low`）与具体 `content`（说明问题、触发路径与修复方向）。
3. **行为变更影响（仅存在实质变更时输出）**：点明受影响的调用方或用户流程、变更前/后行为差异与代码位置；与发现段落不重复叙述；无实质变更时省略本段。
4. **降级提示（仅 `rule.json fallback` 模式输出）**：文末附一行说明——本机未安装 `ocr` CLI，已按 `.opencodereview/rule.json` 完成降级审查；如需合并上游内置规则与精准预览，可按下方「本地可选安装」命令自行安装。

### Step 6：按需修复（仅用户明确请求“审查并修复”时）

- 直接修复 `Critical / High` 缺陷；
- 对需要工程权衡的 `Medium` 给出修改建议并说明风险；
- 跳过非琐碎的 `Low` 项。

## 常用参数与调试参考

- 共享参数：`--from <ref>`、`--to <ref>`、`-c/--commit <hash>`、`--repo <path>`、`--rule <path>`、`--exclude <patterns>`、`-b/--background <text>`、`-B/--background-file <path>`、`-f/--format <text|json>`。
- 单文件规则命中诊断（已装 `ocr` 时）：`ocr rules check <relative-path>`。
- 本地可选安装（不写入 `package.json`）：`npm install -g @alibaba-group/open-code-review`。
