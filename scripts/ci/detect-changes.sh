#!/bin/sh
# BabyLog CI 改动路径分类器（纯函数：只按传入路径归类，不读取仓库状态）。
#
# 用法：
#   scripts/ci/detect-changes.sh        # 从 stdin 读取换行分隔的变更路径清单
#   scripts/ci/detect-changes.sh --all  # 兜底模式：全类别输出 true（异常、首次推送或手动触发）
#
# 输出：stdout 输出 GITHUB_OUTPUT 键值对（web / backend / guardrails / infra /
# test_scripts / docs / categories），诊断摘要写入 stderr。

set -eu

if [ "$#" -gt 1 ]; then
  printf 'detect-changes: 仅支持零参数或 --all，收到 %d 个参数\n' "$#" >&2
  exit 1
fi

if [ "$#" -eq 1 ]; then
  if [ "$1" = '--all' ]; then
    printf 'web=true\n'
    printf 'backend=true\n'
    printf 'guardrails=true\n'
    printf 'infra=true\n'
    printf 'test_scripts=true\n'
    printf 'docs=true\n'
    printf 'categories=default-all\n'
    printf 'detect-changes: 未取得可用增量清单，按全类别兜底放行\n' >&2
    exit 0
  fi
  printf 'detect-changes: 未知参数 %s（仅支持 --all）\n' "$1" >&2
  exit 1
fi

# 路径到消费方类别的归类优先级（高优先级规则排在通配文档与未知兜底之前）：
# 1. 活跃 CI 运行文件（ci.yml 与两个本地 composite action）触发对应消费方自验证；
# 2. scripts/ci/* 同时触发 infra 与 guardrails，确保 CI 脚本受 ShellCheck/权限/注释门禁约束；
# 3. 其余 .github/* 仅触发 infra，避免修改发版/模板/Dependabot 配置时拉起重型构建；
# 4. openspec/*、.opencodereview/*、.githooks/* 排在 *.md 之前，防止规格 Markdown 误归为纯文档；
# 5. docs/*、*.md、*.mdx 与 AI 协作元文件归入 docs，中性跳过重型构建与测试；
# 6. 跨端运行时与容器配置触发 web + backend + guardrails；
# 7. 前端源码/测试/配置触发 web + guardrails；后端源码触发 backend + guardrails；
# 8. scripts/ 其余脚本按消费方细分，测试守卫与覆盖率脚本附加 test_scripts=true；
# 9. 未知路径保守归入 other，映射为 guardrails + backend 防止静默漏检。

has_web=false
has_backend=false
has_guardrails=false
has_infra=false
has_test_scripts=false
has_docs=false
has_other=false
count=0

cr=$(printf '\r')

while IFS= read -r raw_path || [ -n "$raw_path" ]; do
  path="${raw_path%"$cr"}"
  path="${path#./}"
  [ -n "$path" ] || continue
  count=$((count + 1))

  case "$path" in
    .github/workflows/ci.yml)
      has_infra=true
      has_web=true
      has_backend=true
      has_guardrails=true
      ;;
    .github/actions/setup-web-cached/*)
      has_infra=true
      has_web=true
      has_guardrails=true
      ;;
    .github/actions/setup-go-cached/*)
      has_infra=true
      has_backend=true
      ;;
    scripts/ci/*)
      has_infra=true
      has_guardrails=true
      ;;
    .github/*)
      has_infra=true
      ;;
    openspec/* | .opencodereview/* | .githooks/*)
      has_guardrails=true
      ;;
    docs/* | *.md | *.mdx | .agents/* | .omp/* | .pi/* | skills-lock.json | LICENSE)
      has_docs=true
      ;;
    .node-version | Dockerfile | .dockerignore | compose*.yaml)
      has_web=true
      has_backend=true
      has_guardrails=true
      ;;
    src/* | tests/* | public/* | index.html | package.json | pnpm-lock.yaml | \
      biome.json | tsconfig.json | vite.config.ts | vitest.config.ts | components.json)
      has_web=true
      has_guardrails=true
      ;;
    backend/*)
      has_backend=true
      has_guardrails=true
      ;;
    scripts/test-guard-baseline.json | scripts/check-pr-test-advisory.mjs)
      has_web=true
      has_backend=true
      has_guardrails=true
      has_test_scripts=true
      ;;
    scripts/check-web-test-guard.mjs)
      has_web=true
      has_guardrails=true
      has_test_scripts=true
      ;;
    scripts/lint-go.sh | scripts/test-go.sh | scripts/build-server.sh | scripts/smoke-binary.sh | \
      scripts/check-go-* | scripts/go-coverage-baseline.json)
      has_backend=true
      has_guardrails=true
      has_test_scripts=true
      ;;
    scripts/*)
      has_guardrails=true
      ;;
    *)
      has_other=true
      ;;
  esac
done

backend="$has_backend"
guardrails="$has_guardrails"
if [ "$has_other" = true ]; then
  backend=true
  guardrails=true
fi

categories=''
append_category() {
  if [ -z "$categories" ]; then
    categories="$1"
  else
    categories="${categories},$1"
  fi
}

[ "$has_web" = true ] && append_category 'web'
[ "$has_backend" = true ] && append_category 'backend'
[ "$has_guardrails" = true ] && append_category 'guardrails'
[ "$has_infra" = true ] && append_category 'infra'
[ "$has_test_scripts" = true ] && append_category 'test_scripts'
[ "$has_docs" = true ] && append_category 'docs'
[ "$has_other" = true ] && append_category 'other'

if [ "$count" -eq 0 ]; then
  categories='empty'
  printf 'detect-changes: 变更清单为空，跳过全部下游作业\n' >&2
fi

printf 'web=%s\n' "$has_web"
printf 'backend=%s\n' "$backend"
printf 'guardrails=%s\n' "$guardrails"
printf 'infra=%s\n' "$has_infra"
printf 'test_scripts=%s\n' "$has_test_scripts"
printf 'docs=%s\n' "$has_docs"
printf 'categories=%s\n' "$categories"
printf 'detect-changes: files=%d web=%s backend=%s guardrails=%s infra=%s test_scripts=%s docs=%s categories=%s\n' \
  "$count" "$has_web" "$backend" "$guardrails" "$has_infra" "$has_test_scripts" "$has_docs" "$categories" >&2
