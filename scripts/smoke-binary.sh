#!/bin/sh
# BabyLog 单二进制（含 embedwebui）黑盒冒烟脚本：
# 在完全隔离的临时目录中执行 admin init、serve 监听、真实 HTTP 链路验证与 SIGTERM 优雅退出校验，
# 退出时自动终止子进程并删除临时目录，绝不触碰仓库内 data/ 或 dist/。

set -eu

if [ "$#" -gt 1 ]; then
  printf '用法：%s [二进制路径，默认 ./bin/babylog]\n' "$0" >&2
  exit 1
fi

BIN_INPUT="${1:-./bin/babylog}"
case "$BIN_INPUT" in
  -*)
    printf '不支持的参数：%s（用法：%s [二进制路径]）\n' "$BIN_INPUT" "$0" >&2
    exit 1
    ;;
esac

if [ ! -f "$BIN_INPUT" ] || [ ! -x "$BIN_INPUT" ]; then
  printf '找不到可执行二进制：%s（请先运行 pnpm build）\n' "$BIN_INPUT" >&2
  exit 1
fi

# 切换工作目录前先将二进制路径解析为绝对路径，确保在临时空目录内也能准确调用。
BIN_DIR=$(CDPATH='' cd -- "$(dirname -- "$BIN_INPUT")" && pwd)
BIN_PATH="${BIN_DIR}/$(basename -- "$BIN_INPUT")"

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/babylog-smoke.XXXXXX")
SERVER_PID=""
WATCHDOG_PID=""

dump_logs() {
  if [ -f "${TMP_DIR}/serve.stdout" ] && [ -s "${TMP_DIR}/serve.stdout" ]; then
    printf '\n--- serve stdout ---\n' >&2
    cat "${TMP_DIR}/serve.stdout" >&2
  fi
  if [ -f "${TMP_DIR}/serve.stderr" ] && [ -s "${TMP_DIR}/serve.stderr" ]; then
    printf '\n--- serve stderr ---\n' >&2
    cat "${TMP_DIR}/serve.stderr" >&2
  fi
}

start_kill_watchdog() {
  target_pid="$1"
  timeout_sec="$2"
  (
    wd_sleep_pid=""
    trap 'if [ -n "$wd_sleep_pid" ]; then kill "$wd_sleep_pid" 2>/dev/null || true; fi; exit 0' TERM INT
    sleep "$timeout_sec" &
    wd_sleep_pid=$!
    wait "$wd_sleep_pid" 2>/dev/null || exit 0
    kill -KILL "$target_pid" 2>/dev/null || true
  ) >/dev/null 2>&1 &
  WATCHDOG_PID=$!
}

stop_kill_watchdog() {
  if [ -n "$WATCHDOG_PID" ]; then
    kill -TERM "$WATCHDOG_PID" 2>/dev/null || true
    wait "$WATCHDOG_PID" 2>/dev/null || true
    WATCHDOG_PID=""
  fi
}

cleanup() {
  trap - EXIT HUP INT TERM
  stop_kill_watchdog
  if [ -n "$SERVER_PID" ]; then
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    start_kill_watchdog "$SERVER_PID" 3
    wait "$SERVER_PID" 2>/dev/null || true
    stop_kill_watchdog
    SERVER_PID=""
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# 清除静态目录与工作目录覆写并在全新空目录内运行，确保 GET / 只能命中二进制内嵌的 embedwebui 资源。
unset BABYLOG_DIST_DIR BABYLOG_WORK_DIR BABYLOG_COOKIE_SECURE
cd "$TMP_DIR"

DATA_DIR="${TMP_DIR}/data"
PASS_FILE="${TMP_DIR}/admin-pass.txt"
STDOUT_LOG="${TMP_DIR}/serve.stdout"
STDERR_LOG="${TMP_DIR}/serve.stderr"
COOKIE_JAR="${TMP_DIR}/cookies.txt"
SMOKE_USER="smokeadmin"
SMOKE_PASS="babylog-smoke-secret-2026"

printf '%s\n' "$SMOKE_PASS" > "$PASS_FILE"
chmod 600 "$PASS_FILE"

printf '1. 初始化临时管理员账号...\n'
BABYLOG_DATA_DIR="$DATA_DIR" "$BIN_PATH" admin init \
  --username "$SMOKE_USER" \
  --password-file "$PASS_FILE" >/dev/null

printf '2. 启动单二进制服务（HOST=127.0.0.1 PORT=0）并等待就绪...\n'
BABYLOG_DATA_DIR="$DATA_DIR" HOST="127.0.0.1" PORT="0" "$BIN_PATH" serve >"$STDOUT_LOG" 2>"$STDERR_LOG" &
SERVER_PID=$!

BASE_URL=""
i=0
while [ "$i" -lt 50 ]; do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    printf '服务进程在就绪前提前退出\n' >&2
    dump_logs
    exit 1
  fi
  BASE_URL=$(grep -oE 'http://127\.0\.0\.1:[0-9]+' "$STDOUT_LOG" 2>/dev/null | head -n 1 || true)
  if [ -n "$BASE_URL" ]; then
    break
  fi
  sleep 0.2
  i=$((i + 1))
done

if [ -z "$BASE_URL" ]; then
  printf '等待服务输出监听地址超时\n' >&2
  dump_logs
  exit 1
fi

READY=0
i=0
while [ "$i" -lt 50 ]; do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    printf '服务进程在健康探测期间异常退出\n' >&2
    dump_logs
    exit 1
  fi
  if curl -fsS --max-time 2 "${BASE_URL}/api/auth/session" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.2
  i=$((i + 1))
done

if [ "$READY" -ne 1 ]; then
  printf '健康探测超时（%s/api/auth/session 未返回 200）\n' "$BASE_URL" >&2
  dump_logs
  exit 1
fi

printf '3. 验证 GET / 返回内嵌 SPA index.html...\n'
INDEX_BODY="${TMP_DIR}/index.html"
INDEX_CODE=$(curl -sS --max-time 5 -o "$INDEX_BODY" -w '%{http_code}' "${BASE_URL}/")
if [ "$INDEX_CODE" != "200" ]; then
  printf 'GET / 预期 200，实际 %s\n' "$INDEX_CODE" >&2
  dump_logs
  exit 1
fi
if ! grep -qi '<!doctype html' "$INDEX_BODY"; then
  printf 'GET / 响应缺少 <!doctype html 标记，可能未正确内嵌前端产物（embedwebui）\n' >&2
  dump_logs
  exit 1
fi

printf '4. 验证 GET /api/auth/session 未认证预期响应...\n'
SESSION_BODY="${TMP_DIR}/session.json"
SESSION_CODE=$(curl -sS --max-time 5 -o "$SESSION_BODY" -w '%{http_code}' "${BASE_URL}/api/auth/session")
SESSION_COMPACT=$(tr -d '[:space:]' < "$SESSION_BODY")
if [ "$SESSION_CODE" != "200" ] || [ "$SESSION_COMPACT" != '{"user":null}' ]; then
  printf 'GET /api/auth/session 异常：code=%s body=%s\n' "$SESSION_CODE" "$SESSION_COMPACT" >&2
  dump_logs
  exit 1
fi

printf '5. 验证 POST /api/auth/login 签发安全 Cookie 并访问 GET /api/babies...\n'
LOGIN_HEADERS="${TMP_DIR}/login.headers"
LOGIN_BODY="${TMP_DIR}/login.json"
LOGIN_PAYLOAD=$(printf '{"username":"%s","password":"%s"}' "$SMOKE_USER" "$SMOKE_PASS")
LOGIN_CODE=$(curl -sS --max-time 5 \
  -X POST \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  -c "$COOKIE_JAR" \
  -D "$LOGIN_HEADERS" \
  -o "$LOGIN_BODY" \
  -w '%{http_code}' \
  -d "$LOGIN_PAYLOAD" \
  "${BASE_URL}/api/auth/login")

if [ "$LOGIN_CODE" != "200" ]; then
  printf 'POST /api/auth/login 失败：code=%s body=%s\n' "$LOGIN_CODE" "$(cat "$LOGIN_BODY")" >&2
  dump_logs
  exit 1
fi

SET_COOKIE_LINE=$(grep -i '^set-cookie:[[:space:]]*babylog_session=' "$LOGIN_HEADERS" | head -n 1 || true)
if [ -z "$SET_COOKIE_LINE" ]; then
  printf '登录响应缺少 babylog_session Set-Cookie 头\n' >&2
  dump_logs
  exit 1
fi
REDACTED_COOKIE=$(printf '%s\n' "$SET_COOKIE_LINE" | sed 's/=[^;]*/=<redacted>/')
if ! printf '%s\n' "$SET_COOKIE_LINE" | grep -qi 'httponly'; then
  printf '会话 Cookie 缺少 HttpOnly 属性：%s\n' "$REDACTED_COOKIE" >&2
  exit 1
fi
if ! printf '%s\n' "$SET_COOKIE_LINE" | grep -qi 'samesite=strict'; then
  printf '会话 Cookie 缺少 SameSite=Strict 属性：%s\n' "$REDACTED_COOKIE" >&2
  exit 1
fi

BABIES_BODY="${TMP_DIR}/babies.json"
BABIES_CODE=$(curl -sS --max-time 5 \
  -b "$COOKIE_JAR" \
  -o "$BABIES_BODY" \
  -w '%{http_code}' \
  "${BASE_URL}/api/babies")
BABIES_COMPACT=$(tr -d '[:space:]' < "$BABIES_BODY")
if [ "$BABIES_CODE" != "200" ] || [ "$BABIES_COMPACT" != '{"babies":[]}' ]; then
  printf 'GET /api/babies 鉴权校验失败：code=%s body=%s\n' "$BABIES_CODE" "$BABIES_COMPACT" >&2
  dump_logs
  exit 1
fi

printf '6. 发送 SIGTERM 验证优雅退出且退出码为 0...\n'
kill -TERM "$SERVER_PID"

# 启动独立看门狗在 10 秒后兜底 SIGKILL，主流程直接 wait 立即回收子进程并读取真实退出码，
# 避免在 Linux dash 等不异步回收僵尸子进程的 /bin/sh 中 kill -0 对已退出子进程误判超时。
start_kill_watchdog "$SERVER_PID" 10

set +e
wait "$SERVER_PID"
EXIT_CODE=$?
set -e
SERVER_PID=""
stop_kill_watchdog

if [ "$EXIT_CODE" -ne 0 ]; then
  printf 'SIGTERM 后服务退出码异常（或超时被强制终止）：预期 0，实际 %d\n' "$EXIT_CODE" >&2
  dump_logs
  exit 1
fi

printf '单二进制黑盒冒烟通过（%s，监听 %s）\n' "$BIN_PATH" "$BASE_URL"
