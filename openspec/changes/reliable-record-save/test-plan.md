# DEV-05 验证计划

## Unit Tests
临时前端运行验证：模拟发送前断网、响应丢失、查询恢复、同标识重试、修改载荷阻断、存储失败和账号切换。对应 A21/A24/A25，不加入常驻前端测试。

## Integration Tests
`backend/internal/integration/reliable_record_save_test.go`，复用现有回收底座的 HTTP 客户端，真实 API 建档并创建业务记录：
- Durable record save operations / Reconcile a committed creation：并发提交仅一条，GET 核对相同结果，数据库重开回读（A21/A23）。
- Reject conflicting or inaccessible operations：改载荷 409、跨账号/宝宝 404，无额外记录（A22）。
- Roll back a failed batch：有效与无效混合批次 400，业务与操作行均零新增（A23）。
- Prevent expired and removed replay：移除后重试返回 removed、不重建；推进时钟后重新登录，过期标识拒绝（A25）。

测试清理须使用回收站；原有底座含物理删除的路径先适配或使用隔离临时 overlay。完整门禁与实际执行结果在 tasks 和开发计划中记录。

## Manual Verification
普通/生长表单、批量补录与一键直记的失败输入保留、刷新恢复、会话过期与重新认证；手机浏览器存储与交互留待设备验收。
