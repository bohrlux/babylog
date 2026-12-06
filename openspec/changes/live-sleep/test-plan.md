# DEV-04 验证

## Unit Tests

复用现有 sleep interval 校验；新状态机通过真实接口集成覆盖，不重复 Store CRUD 单测。

## Integration Tests

`backend/internal/integration/live_sleep_test.go`，真实 API 建宝宝、开始/纠正/取消/结束；A16—A20 覆盖重开数据库恢复、多宝宝、重复开始、并发结束、跨午夜统计、无效结束零脏写、旧 revision、权限与重试不重建。使用固定时钟和可回收目录。

## Frontend

临时 TS 验证时间戳时长与请求载荷；类型、构建、门禁。手机锁屏、真实双设备、抽屉关闭保护和跨页状态手动验收，未做时明确待验收。
