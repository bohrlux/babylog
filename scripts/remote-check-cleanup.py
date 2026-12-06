"""将本次远程工作目录移入用户回收目录，保留可恢复副本。"""

import datetime
import os
import pathlib
import re
import sys
import urllib.parse

target = pathlib.Path(sys.argv[1])
if not re.fullmatch(r"/data/home/babylog-check-\d{8}-\d{6}-[a-f0-9]{8}", str(target)):
    raise SystemExit("拒绝清理非本次工作目录")
if target.is_symlink() or target.resolve() != target:
    raise SystemExit("拒绝清理链接路径")
trash = pathlib.Path.home() / ".local/share/Trash"
for part in (trash / "files", trash / "info"):
    part.mkdir(parents=True, exist_ok=True, mode=0o700)
destination = trash / "files" / target.name
if destination.exists():
    raise SystemExit("回收目标已存在")
info = trash / "info" / (target.name + ".trashinfo")
with info.open("x", encoding="utf-8") as handle:
    handle.write("[Trash Info]\nPath=" + urllib.parse.quote(str(target)) + "\n")
    handle.write("DeletionDate=" + datetime.datetime.now().isoformat(timespec="seconds") + "\n")
os.rename(target, destination)
print("本次远程验证文件已移入回收目录")
