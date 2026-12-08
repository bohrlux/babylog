# DEV-03 验证计划

## Unit Tests

- `backend/internal/reminders/schedule_test.go`：固定时钟验证 once/daily/weekly、截止日、周间隔、跨午夜、DST gap/overlap、长期暂停后有界窗口及已处理日期排除；对应 Bounded timezone-aware occurrences / Resume without a backlog burst，A10/A11。

## Integration Tests

- `backend/internal/integration/care_reminders_test.go`：Scenario 经真实 API 建宝宝与计划，回读编辑/暂停/恢复；验证非法日期/时区/长度/类型、旧 revision、跨账号与跨宝宝零脏写。对应 Manage and isolate plans，A10/A11/A14。
- 同文件：两次/并发完成同一天用药，读取 outcome 与 health_records 数量及实际字段，模拟无效实际时间/药名回滚；修改计划和移除关联健康记录后重试不重建。对应 Complete medicine once across devices、Reject invalid completion atomically，A12/A13。
- 前端临时验证：日历 UID、UTC 时间、文本转义、提交载荷与草稿守卫。设备手动验收日历重复导入、抽屉锁定、窄屏与首页联动；A14/A15 未实际验证时保留待办。

## 执行约束

BUG-004 / Reach reminders without pending occurrences：临时导航验证覆盖普通用户和管理员，日常照护组均有且仅有一个提醒入口，不依赖待办数据；原有管理员入口过滤和移动底栏四项保持一致。人工复测桌面侧栏及手机展开菜单可进入空提醒页。

测试只使用合成数据、固定时钟与可回收临时目录；完成一次实现组就执行对应验证。首版无后台通知渠道，不以日历文件生成成功代替设备提醒到达。
