#!/usr/bin/env bash
# 仅由 remote-check.ps1 上传到隔离目录执行；不读取远程个人配置或项目凭据。
set -euo pipefail
umask 077
task="$1"
target="$2"
scope="$3"
package="${4:-}"
run_root="$PWD"
mkdir -p results
exec > >(tee results/run.log) 2>&1
stage=preflight
finish() {
  result=$?
  if [ "$target" = android14 ] && [ "$task" = install ] && [ "${installed:-0}" = 1 ]; then
    adb logcat -d --pid="${app_pid:-0}" >results/logcat.txt 2>&1 || true
    adb logcat -b crash -d >results/crash.txt 2>&1 || true
    adb uninstall "$package" >results/uninstall.txt 2>&1 || result=1
  fi
  printf '{"exitCode":%s,"stage":"%s"}\n' "$result" "$stage" >"$run_root/results/status.json"
  exit "$result"
}
trap finish EXIT
export CGO_ENABLED=0
export GOTOOLCHAIN=local
if [ "$target" = android14 ]; then
  command -v adb >/dev/null
  [ "$(adb get-state)" = device ]
  [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" = 34 ]
  if [ "$task" = install ]; then
    command -v aapt >/dev/null
    actual_package=$(aapt dump badging test.apk | sed -n "s/^package: name='\([^']*\)'.*/\1/p")
    [ "$actual_package" = "$package" ] || { echo 'APK 包名不符'; exit 1; }
    if adb shell pm path "$package" | grep -q '^package:'; then echo '目标包已存在，拒绝覆盖'; exit 1; fi
    stage=install
    installed=0
    adb install test.apk
    installed=1
    stage=launch
    adb shell monkey -p "$package" -c android.intent.category.LAUNCHER 1
    app_pid=$(adb shell pidof "$package" | tr -d '\r')
    [ -n "$app_pid" ]
  fi
elif [ "$scope" = linux-resources ]; then
  uname -srm
  df -Pk .
  command -v node
  command -v pnpm
  command -v go
  command -v python3
else
  mkdir source
  tar -xf source.tar -C source
  cd source
  command -v python3 >/dev/null
  [ "$(node --version)" = "v$(tr -d '\r\n' <.node-version)" ] || { echo 'Node 版本不匹配'; exit 1; }
  required_pnpm=$(node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).packageManager.split("@")[1]')
  [ "$(pnpm --version)" = "$required_pnpm" ] || { echo 'pnpm 版本不匹配'; exit 1; }
  required_go=$(awk '/^go / {print $2}' backend/go.mod)
  [ "$(go env GOVERSION)" = "go$required_go" ] || { echo 'Go 版本不匹配'; exit 1; }
  stage=dependencies
  pnpm install --frozen-lockfile --ignore-scripts
  if [ "$task" = test ]; then
    # 旧测试的清理尚需迁移；不能因远程运行而绕过禁止物理删除的约束。
    if grep -qE 'os\.Remove(All)?\(|t\.TempDir\(' backend/cmd/babylog/cli_test.go backend/internal/database/database_test.go; then
      echo '现有测试含物理删除清理，须完成回收适配后再运行全量测试。'
      exit 2
    fi
    stage=tests
    set +e
    (cd backend && go test -json ./...) >"$run_root/results/go-test.jsonl" 2>"$run_root/results/go-test.stderr"
    result=$?
    set -e
    python3 - "$run_root/results" <<'PY'
import collections, json, pathlib, sys
root = pathlib.Path(sys.argv[1])
counts = collections.Counter()
for line in (root / "go-test.jsonl").read_text().splitlines():
    event = json.loads(line)
    if "Test" in event and event.get("Action") in ("pass", "fail", "skip"):
        counts[event["Action"]] += 1
(root / "summary.json").write_text(json.dumps(dict(counts)))
print(json.dumps(dict(counts)))
PY
    [ "$result" = 0 ] || exit "$result"
    stage=checks
    pnpm check
  else
    stage=frontend-build
    pnpm build:web
    # 暂存资源位于本次隔离工作树；移走占位目录，保留恢复能力。
    if [ -d backend/internal/webui/dist ]; then mv backend/internal/webui/dist "$run_root/embed-original"; fi
    mkdir -p backend/internal/webui/dist
    cp -R dist/. backend/internal/webui/dist/
    stage=backend-build
    (cd backend && go build -tags embedwebui -trimpath -o "$run_root/results/babylog" ./cmd/babylog)
  fi
fi
stage=complete
