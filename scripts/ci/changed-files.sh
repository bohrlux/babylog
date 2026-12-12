#!/bin/sh
# BabyLog CI 改动文件收集器：按 GitHub 事件类型计算净变更路径清单，并交由 detect-changes.sh 归类。
#
# 事件处理契约：
#   pull_request  基于 origin/${GITHUB_BASE_REF} 与 HEAD 的 merge-base 计算净变更清单，
#                 规避事件载荷 base.sha 滞后于合并引用导致的无关文件展开；
#   push          基于 GITHUB_EVENT_PATH 中的 .before 与 GITHUB_SHA 计算两点 diff，
#                 首次推送（全零 SHA）、强推或提交不可达时降级全量放行；
#   其他事件      例如 workflow_dispatch，直接按全类别放行。
#
# 兜底原则：运行期任一 git 或解析步骤异常一律降级为 --all 并以状态码 0 退出，
# 避免 Detect Changes 失败导致下游 Rulesets 必需检查进入 skipped 而被误判通过。

set -eu

if [ "$#" -gt 0 ]; then
  printf 'changed-files: 不支持命令行参数 %s\n' "$1" >&2
  exit 1
fi

SELF_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
CLASSIFIER="$SELF_DIR/detect-changes.sh"
ZERO_SHA='0000000000000000000000000000000000000000'
TMP_LIST=''

trap '[ -z "${TMP_LIST:-}" ] || rm -f "$TMP_LIST"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

fallback_all() {
  printf 'changed-files: %s，降级为全类别放行\n' "$1" >&2
  # 先缓冲分类器输出再透传，确保分类器中途失败时不会向 GITHUB_OUTPUT 写入半截键值，且仍以状态码 0 兜底。
  if [ -f "$CLASSIFIER" ] && fallback_out=$(sh "$CLASSIFIER" --all 2>/dev/null) && [ -n "$fallback_out" ]; then
    printf '%s\n' "$fallback_out"
    return 0
  fi
  printf 'web=true\n'
  printf 'backend=true\n'
  printf 'guardrails=true\n'
  printf 'infra=true\n'
  printf 'test_scripts=true\n'
  printf 'docs=true\n'
  printf 'categories=default-all\n'
}

classify_file() {
  if ! sh "$CLASSIFIER" < "$1"; then
    fallback_all '分类器执行失败'
  fi
}

is_hex_sha() {
  case "$1" in
    *[!0-9a-fA-F]* | '')
      return 1
      ;;
  esac
  [ "${#1}" -eq 40 ]
}

extract_push_before() {
  event_file="${GITHUB_EVENT_PATH:-}"
  if [ -z "$event_file" ] || [ ! -f "$event_file" ]; then
    return 0
  fi
  if command -v jq >/dev/null 2>&1; then
    jq -r '.before // empty' -- "$event_file" 2>/dev/null || true
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("node:fs");
      try {
        const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        if (typeof data.before === "string") process.stdout.write(data.before);
      } catch {}
    ' -- "$event_file" 2>/dev/null || true
  fi
}

if [ ! -f "$CLASSIFIER" ]; then
  fallback_all "分类器 $CLASSIFIER 不存在"
  exit 0
fi

TMP_LIST=$(mktemp "${TMPDIR:-/tmp}/babylog-changed-files.XXXXXX" 2>/dev/null || true)
if [ -z "$TMP_LIST" ] || [ ! -f "$TMP_LIST" ]; then
  fallback_all '无法创建临时清单文件'
  exit 0
fi

event="${GITHUB_EVENT_NAME:-}"

if [ "$event" = 'pull_request' ]; then
  if [ -z "${GITHUB_BASE_REF:-}" ]; then
    fallback_all 'pull_request 事件缺少 GITHUB_BASE_REF'
    exit 0
  fi
  base_ref="origin/${GITHUB_BASE_REF}"
  if ! git rev-parse --verify --quiet "${base_ref}^{commit}" >/dev/null 2>&1; then
    fallback_all "无法解析基线引用 ${base_ref}（请确认 checkout 使用 fetch-depth: 0）"
    exit 0
  fi
  merge_base=$(git merge-base "$base_ref" HEAD 2>/dev/null || true)
  if [ -z "$merge_base" ]; then
    fallback_all "计算 merge-base(${base_ref}, HEAD) 失败"
    exit 0
  fi
  head_short=$(git rev-parse --short HEAD 2>/dev/null || printf 'unknown')
  printf 'changed-files: base=%s@%s head=%s\n' "$base_ref" "$merge_base" "$head_short" >&2
  # 关闭 core.quotepath 防止非 ASCII 路径被转义，关闭 rename 折叠确保搬移文件的原路径同样触发对应检查。
  if ! git -c core.quotepath=false diff --no-renames --name-only "${merge_base}...HEAD" -- > "$TMP_LIST" 2>/dev/null; then
    fallback_all "执行 git diff ${merge_base}...HEAD 失败"
    exit 0
  fi
  classify_file "$TMP_LIST"
  exit 0
fi

if [ "$event" = 'push' ]; then
  before=$(extract_push_before)
  after="${GITHUB_SHA:-}"
  if is_hex_sha "$before" \
    && [ "$before" != "$ZERO_SHA" ] \
    && is_hex_sha "$after" \
    && git cat-file -e "${before}^{commit}" 2>/dev/null \
    && git cat-file -e "${after}^{commit}" 2>/dev/null; then
    printf 'changed-files: push range=%s..%s\n' "$before" "$after" >&2
    if ! git -c core.quotepath=false diff --no-renames --name-only "$before" "$after" -- > "$TMP_LIST" 2>/dev/null; then
      fallback_all "执行 git diff ${before}..${after} 失败"
      exit 0
    fi
    classify_file "$TMP_LIST"
    exit 0
  fi
  fallback_all 'push 事件的 before 缺失、全零或提交不可达'
  exit 0
fi

fallback_all "事件 ${event:-未知} 无增量 diff 基线"
exit 0
