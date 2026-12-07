# DEV-06 验证

## Unit Tests
系统临时 TS 脚本验证真实队列模块：同一标识恢复、重复联网/互斥锁、提交后丢响应、账号切换、存储配额/未知版本、到期、满100项、确定拒绝修正及独立项继续。映射 A26—A30 的可模拟部分。

## Integration Tests
复用 `reliable_record_save_test.go` 的真实 API 去重、权限、事务回滚；补充预期账号守卫在 GET/POST 与当前账号不一致时 409 且零业务写入。无新后端算法单测。

## Manual Verification
生产构建的 SW 预缓存、断网重开、浏览器重启、多标签页、退出/切号与原账号重认证；iOS/Android 浏览器和 PWA 独立记录结果。临时桌面模拟不替代 A26/A27 的目标设备验收。
