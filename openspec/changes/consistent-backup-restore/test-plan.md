# DEV-01 验证计划

遵守 `docs/testing-guide.md`，实际命令、回读结果和未验证部分记录在任务清单。

## Unit Tests

- None：首版清单和版本校验直接通过备份恢复集成场景验证，暂不为同一规则增加重复的纯函数测试。

## Integration Tests

- `backend/internal/integration/data_backup_test.go`：真实 API 创建宝宝、喂养与疫苗；备份、恢复后重新构造路由并登录回读，继续写入后重开验证。对应 Restore and continue recording，覆盖 A02、A03。
- 同文件：通过真实 API 并发批量写入，与快照生成重叠；校验已提交基线、批次原子性和恢复库完整性。对应 Snapshot includes committed baseline and atomic batches，覆盖 A01、A02。
- `backend/internal/integration/data_backup_test.go` 的 `TestBackupRejectsCorruptionAndExistingTargets`：拒绝缺失源、已有目标、损坏清单、不同 checksum、未来 schema，源库保持可读。对应 Snapshot failure preserves source and existing output、Reject corrupt or incompatible backup；损坏数据库、磁盘写入失败、链接和目标哨兵场景仍须补齐后才能判定 A04 完成。
- owner-only 权限、链接拒绝与输出不含业务内容：对应 Private backup artifacts / Inspect artifact metadata without disclosure，覆盖 A05；POSIX 权限由 Linux 运行确认。
- 远程容器传输中断及恢复后的 CLI 进程重启：Linux 脚手架可用后执行；认证不足时记录阻断，不将本机结果扩大为远程通过。

## 清理与证据

测试数据只在独立临时目录；本次新增验证使用可回收目录清理，不执行物理删除。旧测试底座的自动删除需要适配后才能执行相应场景。不读取真实数据库。
