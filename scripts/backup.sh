#!/bin/sh
# 从远程容器生成并传输一致性快照；本机校验后发布，失败暂存保留供回收。
set -eu
umask 077
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd)
CLI_DEPLOY_HOST="${DEPLOY_HOST:-}"
CLI_BACKUP_DIR="${BACKUP_DIR:-}"
CLI_BACKUP_CONTAINER="${BACKUP_CONTAINER:-}"
if [ -f "$REPO_ROOT/.env.deploy" ]; then
  # shellcheck disable=SC1091
  . "$REPO_ROOT/.env.deploy"
fi
[ -z "$CLI_DEPLOY_HOST" ] || DEPLOY_HOST="$CLI_DEPLOY_HOST"
[ -z "$CLI_BACKUP_DIR" ] || BACKUP_DIR="$CLI_BACKUP_DIR"
[ -z "$CLI_BACKUP_CONTAINER" ] || BACKUP_CONTAINER="$CLI_BACKUP_CONTAINER"
BACKUP_DIR="${BACKUP_DIR:-$HOME/Desktop/babylog-backups}"
BACKUP_CONTAINER="${BACKUP_CONTAINER:-babylog}"
usage() { printf '用法: ./scripts/backup.sh [-o <备份父目录>]\n需要 DEPLOY_HOST、远程容器和本机 babylog backup CLI。\n'; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o|--output-dir) [ "$#" -ge 2 ] && [ -n "$2" ] || { usage >&2; exit 1; }; BACKUP_DIR="$2"; shift ;;
    --output-dir=*) BACKUP_DIR="${1#--output-dir=}"; [ -n "$BACKUP_DIR" ] || exit 1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
  shift
done
# shellcheck disable=SC2088
case "$BACKUP_DIR" in '~') BACKUP_DIR="$HOME" ;; '~/'*) BACKUP_DIR="$HOME/${BACKUP_DIR#~/}" ;; esac
[ -n "${DEPLOY_HOST:-}" ] || { echo '错误: 请配置 DEPLOY_HOST' >&2; exit 1; }
case "$DEPLOY_HOST" in -*) echo '错误: SSH 目标不可作为选项' >&2; exit 1 ;; *[[:space:]]*) echo '错误: SSH 目标包含空白字符' >&2; exit 1 ;; esac
case "$BACKUP_CONTAINER" in ''|[!A-Za-z0-9]*|*[!A-Za-z0-9._-]*) echo '错误: 容器名称无效' >&2; exit 1 ;; esac
command -v babylog >/dev/null 2>&1 || { echo '错误: 本机需要支持 backup 命令的 babylog CLI' >&2; exit 1; }
mkdir -p "$BACKUP_DIR"
STAGE_DIR=$(mktemp -d "$BACKUP_DIR/.babylog-receive-XXXXXX")
RUN_ID="$(date -u '+%Y%m%dT%H%M%SZ')-$$"
case "$RUN_ID" in *[!A-Za-z0-9-]*) exit 1 ;; esac
TARGET_DIR="$BACKUP_DIR/babylog-$RUN_ID"
finish() {
  code=$?
  if [ "$code" -ne 0 ]; then printf '备份失败，未发布。暂存目录请检查后移入回收站：%s\n' "$STAGE_DIR" >&2; fi
}
trap finish EXIT
printf '正在远程生成一致性快照...\n'
ssh -o BatchMode=yes -- "$DEPLOY_HOST" "sh -s -- '$BACKUP_CONTAINER' '$RUN_ID'" <<'REMOTE_EXPORT' > "$STAGE_DIR/backup.tar"
set -eu
CONTAINER="$1"
RUN_ID="$2"
docker exec "$CONTAINER" sh -c '
  set -eu
  umask 077
  run_id="$1"
  snapshot="/data/.babylog-snapshot-$run_id"
  # 在数据卷内生成快照，结束后移入同卷回收目录，避免跨设备移动。
  recycle() {
    if [ -d "$snapshot" ]; then
      mkdir -p /data/.recycle
      mv "$snapshot" "/data/.recycle/snapshot-$run_id"
    fi
  }
  trap recycle EXIT
  /usr/local/bin/babylog backup create --output "$snapshot" >&2
  /usr/local/bin/babylog backup verify --source "$snapshot" >&2
  tar -cf - -C "$snapshot" babylog.sqlite manifest.json
' sh "$RUN_ID" </dev/null
REMOTE_EXPORT
# 只接受约定的两个普通文件，不能解包远程提供的任意路径。
TAR_LIST=$(tar -tf "$STAGE_DIR/backup.tar")
[ "$TAR_LIST" = "$(printf 'babylog.sqlite\nmanifest.json')" ] || { echo '错误: 快照归档文件清单无效' >&2; exit 1; }
mkdir "$STAGE_DIR/verified"
tar -xOf "$STAGE_DIR/backup.tar" babylog.sqlite > "$STAGE_DIR/verified/babylog.sqlite"
tar -xOf "$STAGE_DIR/backup.tar" manifest.json > "$STAGE_DIR/verified/manifest.json"
babylog backup verify --source "$STAGE_DIR/verified"
[ ! -e "$TARGET_DIR" ] || { echo '错误: 输出目录已存在' >&2; exit 1; }
mv "$STAGE_DIR/verified" "$TARGET_DIR"
# 归档暂存移入本机回收目录；保留可恢复副本，不执行物理删除。
mkdir -p "$BACKUP_DIR/.recycle"
mv "$STAGE_DIR" "$BACKUP_DIR/.recycle/receive-$RUN_ID"
printf '备份完成并通过校验：%s\n' "$TARGET_DIR"
