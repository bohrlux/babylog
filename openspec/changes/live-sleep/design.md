# 设计

sleep_sessions 属于 records 领域，独立于 sleep_records。SQLite 部分唯一索引保证每宝宝至多一条 active。会话保留 completed/cancelled 终态和可空 record_id，正式记录被移除后不重建；revision 防止旧设备覆盖修正。

结束事务内复用 records.Store.CreateSleep 与现有校验，成功后更新会话状态；取消仅更新状态。已完成重试优先返回既有结果，取消与结束冲突返回 409。现有统计只查询 sleep_records，进行中会话不参与已完成小计。

前端首页/睡眠页共享查询键与 60 秒刷新，状态卡片在前台每 30 秒根据时间戳更新显示。抽屉使用现有 DateTimeInputRow、EntityDrawer 和同步防重入锁；切宝宝由现有 routeScopeKey 清理。
