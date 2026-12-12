#!/bin/sh
# BabyLog 静态工程门禁：校验脚本语法与可执行权限、前端设计系统约束及 OpenSpec 规格。

set -eu

# 1. Shell 脚本（含 scripts/ci/）与 Git Hooks 语法、可执行权限及 ShellCheck 静态检查
for f in scripts/*.sh scripts/ci/*.sh .githooks/*; do
  [ -f "$f" ] || continue
  sh -n "$f"
  if [ ! -x "$f" ]; then
    printf 'Script is not executable (run chmod +x %s): %s\n' "$f" "$f" >&2
    exit 1
  fi
done

if command -v shellcheck >/dev/null 2>&1; then
  shellcheck scripts/*.sh scripts/ci/*.sh .githooks/*
elif [ "${CI:-}" = "true" ]; then
  echo 'shellcheck is required in CI to lint shell scripts and git hooks' >&2
  exit 1
fi

# 1.0 POSIX trap 信号吞噬门禁：禁止单条 trap 同时绑定 EXIT 与 HUP/INT/TERM（须拆分为 trap ... EXIT 与 trap 'exit 129/130/143' 防止吞信号或重入清理）
node -e '
const fs = require("node:fs");
const bad = [];
const combinedTrapRe = /^\s*trap\s+(?!-\s)(?!\x27\x27\s)(?!""\s).*\b(?:EXIT\b.*\b(?:HUP|INT|TERM)|(?:HUP|INT|TERM)\b.*\bEXIT)\b/;
for (const file of process.argv.slice(1)) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*#/.test(line)) continue;
    if (combinedTrapRe.test(line)) {
      bad.push(file + ":" + (i + 1) + ": " + line.trim());
    }
  }
}
if (bad.length > 0) {
  console.error("Do not combine EXIT with HUP/INT/TERM in a single trap (split trap cleanup EXIT + trap '\''exit 129/130/143'\''):\n  " + bad.join("\n  "));
  process.exit(1);
}
' -- scripts/*.sh scripts/ci/*.sh .githooks/*

# 1.1 前端依赖版本必须精确固定（禁止 ^ / ~ / * / 范围符，避免隐式漂移），且 biome.json 的 $schema 版本须与 @biomejs/biome 同步
node -e '
const fs = require("node:fs");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const bad = [];
for (const section of ["dependencies", "devDependencies"]) {
  for (const [name, ver] of Object.entries(pkg[section] ?? {})) {
    if (/^[\^~*<>]|\|\||\b[xX]\b/.test(String(ver))) {
      bad.push(section + "." + name + "=" + ver);
    }
  }
}
const biomeVer = pkg.devDependencies?.["@biomejs/biome"];
if (biomeVer && fs.existsSync("biome.json")) {
  const biomeCfg = JSON.parse(fs.readFileSync("biome.json", "utf8"));
  const schemaMatch = String(biomeCfg["\x24schema"] ?? "").match(/\/schemas\/([^/]+)\/schema\.json$/);
  if (!schemaMatch || schemaMatch[1] !== biomeVer) {
    bad.push("biome.json \x24schema (" + (schemaMatch ? schemaMatch[1] : "missing") + ") must match devDependencies.@biomejs/biome (" + biomeVer + ")");
  }
}
if (bad.length > 0) {
  console.error("package.json / biome.json version pinning check failed:\n  " + bad.join("\n  "));
  process.exit(1);
}
'

# 2. 全站最小字号不低于 12px
if grep -rnE 'text-\[([0-9]|1[01])px\]' src/; then
  echo 'Found font size below 12px in src/' >&2
  exit 1
fi

# 3. 业务代码统一使用封装的表单原语（禁止裸 checkbox / date / time）
if grep -rnE --exclude-dir=ui "type=['\"]checkbox['\"]" src/; then
  echo 'Use Checkbox from @/components/ui/checkbox instead of raw input[type=checkbox]' >&2
  exit 1
fi

if grep -rnE --exclude-dir=ui "type=['\"]date['\"]" src/; then
  echo 'Use DatePicker from @/components/ui/date-picker instead of raw input[type=date]' >&2
  exit 1
fi

if grep -rnE --exclude-dir=ui "type=['\"]time['\"]" src/; then
  echo 'Use TimePicker from @/components/ui/time-picker instead of raw input[type=time]' >&2
  exit 1
fi

# 4 & 5. 注释感知的前端设计系统与无障碍门禁（原始色阶、100vh/h-screen、backdrop-blur、transition-all 及字面量 <QuickChip active>）
node scripts/check-ui-guardrails.mjs --self-test
node scripts/check-ui-guardrails.mjs

# 4.1 业务文本禁止裸用低对比度语义色 text-warning/success/info（须改用 text-*-soft-foreground；仅 Lucide 图标允许带 strokeWidth 使用）
node -e '
const fs = require("node:fs");
const path = require("node:path");
const bad = [];
const bareToneRe = /(?<![A-Za-z0-9_-])text-(?:warning|success|info)(?![A-Za-z0-9_-])/;
const iconTagRe = /<[A-Z][A-Za-z0-9_]*\b[^>]*\bstrokeWidth=/;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !full.replaceAll("\\", "/").startsWith("src/components/ui/")) {
      const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!bareToneRe.test(line)) continue;
        if (iconTagRe.test(line)) continue;
        bad.push(full + ":" + (i + 1) + ": " + line.trim());
      }
    }
  }
}
walk("src");
if (bad.length > 0) {
  console.error("Use text-(warning|success|info)-soft-foreground instead of low-contrast bare text-(warning|success|info) on text elements:\n  " + bad.join("\n  "));
  process.exit(1);
}
'

# 6. 折叠区统一使用 Base UI Collapsible（避免 Safari 原生 <details> 双箭头）
if grep -rnE '<details\b' src/; then
  echo 'Use Collapsible from @/components/ui/collapsible instead of raw <details>' >&2
  exit 1
fi

# 6.1 移动端 Sidebar 以 Base UI Drawer 渲染并在关闭时卸载子树，侧边栏内组件禁止直接挂载弹窗/抽屉（须提升至 AppShell 根节点由 Store 驱动）
bad_sidebar_overlays=$(find src -type f \( -name '*.ts' -o -name '*.tsx' \) ! -path 'src/components/ui/*' -exec grep -l 'useSidebar(' {} + | while IFS= read -r f; do
  grep -HnE '<[A-Za-z0-9_]*(Dialog|Drawer)\b|@/components/ui/(dialog|drawer)' "$f" || true
done)
if [ -n "$bad_sidebar_overlays" ]; then
  printf 'Do not mount Dialog/Drawer inside mobile-unmounted Sidebar subtrees (hoist to AppShell with Zustand state):\n%s\n' "$bad_sidebar_overlays" >&2
  exit 1
fi

# 6.2 含内部滚动区的底部 Drawer 须标注 data-base-ui-swipe-ignore，防止移动端滚动被下滑关闭手势劫持
bad_drawer_scroll=$(find src -type f -name '*.tsx' ! -path 'src/components/ui/sidebar.tsx' -exec grep -l '<DrawerContent' {} + | while IFS= read -r f; do
  if grep -qE 'overflow-(y-)?(auto|scroll)' "$f" && ! grep -q 'data-base-ui-swipe-ignore' "$f"; then
    printf '%s\n' "$f"
  fi
done)
if [ -n "$bad_drawer_scroll" ]; then
  printf 'Bottom Drawer components with internal scroll areas must mark the scroll container with data-base-ui-swipe-ignore:\n%s\n' "$bad_drawer_scroll" >&2
  exit 1
fi

# 6.3 业务区 CardContent 负责水平内边距 px-(--card-spacing)，禁止写 p-0/px-0 清空左右留白导致贴边（仅清顶部请用 pt-0）
if grep -rnE '<CardContent[^>]*\b(p-0|px-0)\b' src/routes/_app/ src/components/; then
  echo 'Do not strip horizontal padding on CardContent with p-0/px-0 inside app routes/components (Card only provides py, CardContent owns px; use pt-0 if needed)' >&2
  exit 1
fi

# 6.4 业务表单输入控件（Input / PasswordInput / Textarea）声明字面量 id 时须配对同文件 htmlFor 或 aria-label / aria-labelledby
node -e '
const fs = require("node:fs");
const path = require("node:path");
const bad = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.isFile() && full.endsWith(".tsx") && !full.replaceAll("\\", "/").startsWith("src/components/ui/")) {
      const content = fs.readFileSync(full, "utf8");
      for (const m of content.matchAll(/<(Input|PasswordInput|Textarea)\b([\s\S]*?)\/>/g)) {
        const props = m[2];
        const idMatch = props.match(/\bid\s*=\s*["\x27]([^"\x27]+)["\x27]/);
        if (!idMatch) continue;
        const id = idMatch[1];
        const hasAria = /\baria-(?:label|labelledby)\s*=/.test(props);
        const hasFor =
          content.includes("htmlFor=\"" + id + "\"") ||
          content.includes("htmlFor=\x27" + id + "\x27") ||
          content.includes("htmlFor={\"" + id + "\"}") ||
          content.includes("htmlFor={\x27" + id + "\x27}");
        if (!hasAria && !hasFor) {
          bad.push(full + ": <" + m[1] + " id=\"" + id + "\"> missing matching htmlFor or aria-label/aria-labelledby");
        }
      }
    }
  }
}
walk("src");
if (bad.length > 0) {
  console.error("Form inputs with literal id must be paired with htmlFor or aria-label/aria-labelledby:\n  " + bad.join("\n  "));
  process.exit(1);
}
'

# 7. 前端业务模块未使用导出（死导出）检查
node scripts/check-unused-exports.mjs

# 8. OpenSpec 主规格与活动变更严格校验 + 词法扫描器/集成测试 Spec 引用与场景注释模板校验（含解析器自检）
if command -v openspec >/dev/null 2>&1; then
  openspec validate --all --strict
elif [ "${CI:-}" = "true" ]; then
  echo 'openspec CLI is required in CI to validate OpenSpec specs' >&2
  exit 1
fi
node scripts/lib/go-lexer.mjs --self-test
node scripts/check-spec-refs.mjs --self-test
if [ "${GITHUB_ACTIONS:-}" != "true" ] && [ "${CHECK_SPEC_REFS_INCLUDE_CHANGES:-}" = "1" ]; then
  node scripts/check-spec-refs.mjs --include-changes
else
  node scripts/check-spec-refs.mjs
fi

# 9. 中文注释轻量格式门禁（Go 生产代码包/导出 Go Doc、禁英文分隔栏与纯英文注释、TS 导出禁误用 // 替代 JSDoc，含解析器自检）
node scripts/check-comments.mjs --self-test
node scripts/check-comments.mjs

# 9.1 发版元数据模块自检（SemVer 2.0.0 校验、版本序比较与 CHANGELOG 切分）
node scripts/lib/release-meta.mjs --self-test

# 9.2 前后端 API 契约只读审计门禁（自检解析器 + 全仓严格校验未引用接口与未豁免未消费响应字段）
node scripts/audit-api-contract.mjs --self-test
node scripts/audit-api-contract.mjs --strict

# 9.3 临时免登录 UI 预览运行器解析逻辑自检
node scripts/run-ui-preview.mjs --self-test

# 9.4 OpenCodeReview 语义审查规则离线结构与防遮蔽校验（含解析器自检）
node scripts/check-ocr-rules.mjs --self-test
node scripts/check-ocr-rules.mjs

# 9.5 测试防静默跳过守卫、Go 覆盖率棘轮、PR 测试配套提醒与 CI 工作流/PR 模板契约自检
node scripts/check-go-test-guard.mjs --self-test
node scripts/check-web-test-guard.mjs --self-test
node scripts/check-go-coverage.mjs --self-test
node scripts/check-go-coverage.mjs --check-registry
node scripts/check-pr-test-advisory.mjs --self-test
node scripts/ci/test-workflow-execution.mjs
node scripts/ci/test-pr-body-validation.mjs --self-test
node scripts/ci/test-pr-body-validation.mjs

# 9.6 校验工程门禁与测试守卫脚本遇未知 --flag 均返回非零退出码，防止参数拼写错误静默回退
for script in \
  scripts/check-ui-guardrails.mjs \
  scripts/lib/go-lexer.mjs \
  scripts/check-spec-refs.mjs \
  scripts/check-comments.mjs \
  scripts/lib/release-meta.mjs \
  scripts/audit-api-contract.mjs \
  scripts/run-ui-preview.mjs \
  scripts/check-ocr-rules.mjs \
  scripts/check-go-test-guard.mjs \
  scripts/check-web-test-guard.mjs \
  scripts/check-go-coverage.mjs \
  scripts/check-pr-test-advisory.mjs \
  scripts/ci/test-workflow-execution.mjs \
  scripts/ci/test-pr-body-validation.mjs; do
  if node "$script" --__unknown_guardrail_flag__ >/dev/null 2>&1; then
    printf 'Script must exit non-zero on unknown flag: %s\n' "$script" >&2
    exit 1
  fi
done
for sh_script in \
  scripts/smoke-binary.sh \
  scripts/ci/changed-files.sh \
  scripts/ci/detect-changes.sh; do
  if "./$sh_script" --__unknown_guardrail_flag__ >/dev/null 2>&1; then
    printf 'Script must exit non-zero on unknown flag: %s\n' "$sh_script" >&2
    exit 1
  fi
done

# 10. Go 后端跨表直接访问门禁（使用 .Table("...") 须同行标注 `// cross-table:` 说明事务意图，防止静默越界或重复查库）
if grep -rnE --include='*.go' --exclude='*_test.go' '\.Table\("' backend/internal/ | grep -v '// cross-table:'; then
  echo 'Cross-table GORM .Table("...") access requires an inline // cross-table: justification comment' >&2
  exit 1
fi

# 10.1 集成测试禁止硬编码会话 Cookie 名称，须统一复用 auth.SessionCookieName 常量
if grep -rn '"babylog_session"' backend/internal/integration/ backend/cmd/babylog/; then
  echo 'Use auth.SessionCookieName instead of hardcoded "babylog_session" in integration/CLI tests' >&2
  exit 1
fi

# 10.2 纯单元测试文件（非 store_test.go / integration / database）禁止打开真实 SQLite，保持测试分层清晰
bad_unit_db=$(find backend/internal -name '*_test.go' ! -name 'store_test.go' ! -path 'backend/internal/integration/*' ! -path 'backend/internal/database/*' -exec grep -l 'database\.Open(' {} + || true)
if [ -n "$bad_unit_db" ]; then
  printf 'Pure unit test files must not call database.Open (move persistence invariant tests to store_test.go):\n%s\n' "$bad_unit_db" >&2
  exit 1
fi

# 10.3 集成测试提取会话 Cookie 时禁止忽略 CookiePair 的 ok 返回值，统一改用 RequireCookiePair 防漏下发掩盖
if grep -rnE ',[[:space:]]*_[[:space:]]*:?=.*\.CookiePair\(' backend/internal/integration/; then
  echo 'Use RequireCookiePair(t, ...) instead of discarding the ok flag from CookiePair(...)' >&2
  exit 1
fi

# 11. 测试目录隔离、纯 Node 边界与临时验证产物防误提交门禁（前端常驻单测仅限 tests/**/*.test.ts，禁止 DOM 测试依赖）
bad_frontend_tests=$(find src -type f \( -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.spec.ts' -o -name '*.spec.tsx' -o -name '*.test.js' -o -name '*.spec.js' -o -name '*__temp_preview__*' \) -o -type d -name '__tests__')
if [ -n "$bad_frontend_tests" ]; then
  printf 'Disallowed frontend test or temporary preview artifacts found under src/ (place unit tests under tests/ per docs/testing-guide.md):\n%s\n' "$bad_frontend_tests" >&2
  exit 1
fi

stray_frontend_tests=$(find . \
  \( -path './.git' -o -path './node_modules' -o -path './dist' -o -path './bin' -o -path './backend' -o -path './data' -o -path './tests' \) -prune \
  -o \( -type f \( -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.spec.ts' -o -name '*.spec.tsx' -o -name '*.test.js' -o -name '*.spec.js' -o -name '*__temp_preview__*' \) -o -type d -name '__tests__' \) -print)
if [ -n "$stray_frontend_tests" ]; then
  printf 'Stray frontend test or temporary preview files found outside tests/ (move unit tests under tests/ or clean up temp files):\n%s\n' "$stray_frontend_tests" >&2
  exit 1
fi

if [ -d tests ]; then
  bad_tests_dir=$(find tests -type f \( -name '*.tsx' -o -name '*.jsx' -o -name '*.spec.*' -o -name '*.js' -o -name '*.mjs' -o -name '*.cjs' -o -name '*__temp_preview__*' \) -o -type d -name '__tests__')
  if [ -n "$bad_tests_dir" ]; then
    printf 'Disallowed file types found under tests/ (only pure TypeScript *.test.ts and helper *.ts are allowed):\n%s\n' "$bad_tests_dir" >&2
    exit 1
  fi
fi

set -- src backend scripts
if [ -d tests ]; then
  set -- "$@" tests
fi
bad_src_sqlite=$(find "$@" -type f \( -name '*.sqlite' -o -name '*.sqlite-wal' -o -name '*.sqlite-shm' \))
if [ -n "$bad_src_sqlite" ]; then
  printf 'SQLite database files must not reside under src/, backend/, scripts/, or tests/:\n%s\n' "$bad_src_sqlite" >&2
  exit 1
fi

if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  tracked_disallowed=$(git ls-files -- '*.sqlite' '*.sqlite-wal' '*.sqlite-shm' '*__temp_preview__*' '*.test.tsx' '*.spec.ts' '*.spec.tsx' '*.test.js' '*.spec.js' '.vitest')
  tracked_stray_test_ts=$(git ls-files -- '*.test.ts' | awk '!/^tests\//')
  if [ -n "$tracked_disallowed" ] || [ -n "$tracked_stray_test_ts" ]; then
    printf 'Disallowed SQLite, Vitest cache, stray frontend test, or temporary preview files must not be tracked by Git:\n%s\n%s\n' "$tracked_disallowed" "$tracked_stray_test_ts" >&2
    exit 1
  fi
fi

# 11.1 前端 L1 单测纯 Node 边界门禁：禁止引入 jsdom / happy-dom / @testing-library/* 或非 node 的 @vitest-environment 覆写
node -e '
const fs = require("node:fs");
const path = require("node:path");

const bad = [];
const bannedPkgRe = /^(?:jsdom|happy-dom|@testing-library\/)/;
const bannedSpecifierRe = /(?:from\s+|import\s+|import\s*\(\s*|require\s*\(\s*|vi\.mock\s*\(\s*)["\x27](?:jsdom|happy-dom|@testing-library\/)/;
const badEnvDirectiveRe = /@vitest-environment\s+(?!node\b)[\w-]+/i;

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
  for (const name of Object.keys(pkg[section] ?? {})) {
    if (bannedPkgRe.test(name)) {
      bad.push("package.json " + section + "." + name + " is disallowed (pure Node logic tests only)");
    }
  }
}

if (!fs.existsSync("vitest.config.ts")) {
  bad.push("vitest.config.ts is missing");
} else {
  const cfg = fs.readFileSync("vitest.config.ts", "utf8");
  if (!/environment\s*:\s*["\x27]node["\x27]/.test(cfg)) {
    bad.push("vitest.config.ts must explicitly pin environment: \"node\"");
  }
  if (/environment\s*:\s*["\x27](?:jsdom|happy-dom)["\x27]/.test(cfg) || bannedSpecifierRe.test(cfg)) {
    bad.push("vitest.config.ts must not reference jsdom, happy-dom, or @testing-library/*");
  }
}

function walkTests(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTests(full);
    } else if (entry.isFile() && /\.(?:ts|mts|js|mjs)$/.test(entry.name)) {
      const content = fs.readFileSync(full, "utf8");
      if (bannedSpecifierRe.test(content)) {
        bad.push(full + ": disallowed DOM testing import (jsdom / happy-dom / @testing-library/*)");
      }
      if (badEnvDirectiveRe.test(content)) {
        bad.push(full + ": disallowed @vitest-environment override (must stay pure node)");
      }
    }
  }
}
walkTests("tests");

if (bad.length > 0) {
  console.error("Frontend pure-Node Vitest boundary violated:\n  " + bad.join("\n  "));
  process.exit(1);
}
'
