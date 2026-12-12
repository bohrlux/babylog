<!--
  感谢提交 PR！分支与贡献约定详见 CONTRIBUTING.md，AI 协作与任务分流边界详见 AGENTS.md。
-->

## 变更类型

<!-- 只支持选择一种类型；如包含多种变更，建议拆分为多个 PR -->

- [ ] 新特性（feat）
- [ ] 问题修复（fix）
- [ ] 功能优化（refactor / perf / chore / style）
- [ ] 文档变更（docs）
- [ ] 构建、CI 或依赖升级（build / ci）
- [ ] 测试（test）
- [ ] 其他

## 影响范围

<!-- 跨端改动或 OpenSpec 契约变更请按 AGENTS.md 任务分流矩阵完成对应本地校验并如实记录结果。 -->

- [ ] 后端（`backend/`）
- [ ] 前端（`src/` / `tests/`）
- [ ] 跨端契约（前后端接口、路由或数据结构联动变更）
- [ ] OpenSpec 规格（`openspec/`）
- [ ] 文档 / 模板 / CI

## 破坏性变更

- [ ] 本 PR 包含破坏性变更（BREAKING CHANGE），已在变更目的中说明影响与迁移方式

## 变更目的

<!-- 描述解决了什么问题与背景；如需关联 Issue 请补充说明。
     以变更者第一人称视角直接陈述变更本身，不写成对审查者的对话腔（「如您所问」「现已修复完成」「请查看」）或汇报腔（「本 PR 完成了以下工作」）。 -->

## 解决方案

<!-- 描述是如何解决的。修复原因、旧实现缺陷与修复前后的行为对比写在这里，不要写进代码注释（代码注释只写当前静态约束）。 -->

## 测试情况

<!-- 写明实际执行的 pnpm 命令（如 pnpm verify / pnpm lint / pnpm check / pnpm test / pnpm build）与观察到的结果，未验证的部分如实说明。 -->

## Changelog

| 模块 | Changelog | Related issues |
|------|-----------|----------------|
|      |           |                |

<!-- Related issues 建议使用 Closes #<issue号>、Fixes #<issue号> 或 Resolves #<issue号>，合并时将自动关闭对应 Issue；无关联 Issue 时留空或填「—」。
     分工说明：本表格负责记录单 PR 变更摘要与自动关单锚点；面向最终用户与自部署运维者的发版说明统一维护在根目录 CHANGELOG.md 的 ## [Unreleased] 下（纯内部重构/测试/CI 改动写入本表即可，无需写入 CHANGELOG.md）。 -->

## 提交前确认

- [ ] 一个 PR 只解决一个 Issue，不夹带无关改动
- [ ] 涉及系统对外行为、接口、认证或数据结构变更时，已同步对应 OpenSpec 变更（`openspec/changes/<change-name>`）并通过校验
- [ ] 已按 `AGENTS.md` 任务分流矩阵运行本地检查（跨端改动已执行 `pnpm verify` 且全部通过）
- [ ] （可选）已在本地完成 AI 委托语义自检（`open-code-review-delegate`）
- [ ] 代码注释只写当前静态约束；变更历史在 commit message，修复叙述在 PR 正文，均不混入注释
- [ ] 未提交本地数据库（`data/`、`*.sqlite`）、密码文件、`.env`、临时验证工件或无关文件
- [ ] 已完整填写 Changelog 表格，并按需关联相关 Issue（面向用户/运维的变更同步记入根目录 `CHANGELOG.md` 的 `## [Unreleased]`）
- [ ] PR 标题与 commit message 符合 [Conventional Commits（约定式提交）](https://www.conventionalcommits.org/zh-hans/v1.0.0/)规范
- [ ] 如包含 AI 生成的较大改动，相关 commit 已添加 `Assisted-by: <智能体>` 标记（不以 `Co-authored-by:` 替代）
- [ ] 目标分支正确：日常开发提交到 `dev`（`main` 仅接受发版合并）
