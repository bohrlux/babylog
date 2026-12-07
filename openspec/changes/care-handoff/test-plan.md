# DEV-09 验证计划

## Unit Tests
时间窗解析的非法值、重复参数组合、七天边界通过API参数场景验证，无独立新算法单测。

## Integration Tests
`backend/internal/integration/care_handoff_test.go`：
- Windowed care handoff / Aggregate the exact window：固定时钟与真实API造数，12/24/自选开始、跨午夜、边界、未来、其他品类/宝宝过滤、空窗（A39）。
- Reflect corrections and access changes：活动睡眠/待办与已确认事件分离；原记录修改、睡眠结束和提醒处理后回读，查看者/撤回/其他账号权限（A40/A41）。

## Interface
类型/构建、移动390px和桌面亮暗隔离预览；详情到编辑及两个账号接力仍保留人工验收范围。
