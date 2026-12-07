# DEV-07 测试计划

## Unit Tests
临时TS验证根据持久化分段和当前时间计算左右时长，暂停不累计、锁屏跳时恢复、未来时钟不显示负数。映射A31。

## Integration Tests
`backend/internal/integration/live_breastfeeding_test.go`，复用回收目录/真实HTTP底座：
- Persistent breastfeeding timer / Switch sides and resume after pauses：固定时钟、左右分段、暂停、重开数据库回读。
- Reject conflicting and inaccessible changes：重复开始、旧revision、倒序/未来动作、跨宝宝拒绝，取消不入账。
- Atomic breastfeeding completion / Finish once and preserve existing statistics：双请求只结束一次，总时长/双侧次数/默认值回读；删除后重试不重建。

## Manual Verification
首页/喂养页共享状态、手机锁屏/刷新、两设备操作、结束确认与编辑旧记录。A31—A33设备部分需真实验收。
