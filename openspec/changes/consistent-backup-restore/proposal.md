# 一致性备份与安全恢复

## Why

DEV-01：当前脚本直接打包运行中的 SQLite 主文件与 WAL，无法保证同一快照边界。需要数据库自身生成一致性副本，并建立校验、兼容判断和恢复回读流程。

## What Changes

- 新增 `babylog backup create/verify/restore` CLI，以 SQLite `VACUUM INTO` 生成独立快照。
- 备份目录包含数据库、格式版本、应用版本、迁移版本、时间、大小和 SHA-256。
- 恢复只允许全新目标目录；已有目录保持原状。需要替换部署时由维护者停服、保留旧目录后切换。
- 更新远程备份脚本，调用容器内 CLI 生成快照后传输；失败产物保留为 staging，不发布为成功备份。

## Capabilities

### New Capabilities

- `data-backup`: consistent snapshots, verified restore and CLI workflow.

## Impact

数据库包、CLI、备份脚本和运维文档；无业务表迁移、无公开 HTTP 接口变化。
