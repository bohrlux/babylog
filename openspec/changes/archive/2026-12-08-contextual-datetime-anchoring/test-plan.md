# Test Plan

遵循 [AGENTS.md](../../../AGENTS.md) 与 [docs/testing-guide.md](../../../docs/testing-guide.md)：纳入 Git 的常驻自动化测试仅限后端 Go 测试；本次变更为纯前端交互与选择器锚定优化，不修改任何后端 Go 逻辑、HTTP API 契约或 SQLite 数据结构。

## Unit Tests

None — 本次变更不涉及 `backend/` 任何 Go 代码、输入校验规则或纯后端算法改动（既有 `pnpm test` 后端单测作为回归基线继续执行）。前端新增与修改的纯 TypeScript 逻辑（`addCalendarMonthsClamped`、`resolveInitialCalendarMonth`、`shiftLocalDateTimeByMinutes`、`createQuickRecordDraft`、`applySmartDefaultsToDraft`、`isDuplicateMatchingSourceTime`、`applySleepDateChange`、`createInitialBatchDraft`）按 [docs/temp-verification.md](../../../docs/temp-verification.md) 在系统临时目录 `$TMPDIR` 下通过 `pnpm verify:ts` 执行全量边界断言并即时清理。

## Integration Tests

None — 本次变更覆盖的两项能力增量（`dashboard-insights` 与 `vaccine-management`）均属于 `The web application SHALL` 纯前端 Web 交互规格，无后端 HTTP API、权限门禁或持久化契约变更；按项目测试边界，常驻集成测试仅覆盖后端契约（既有 `pnpm test:integration` 继续执行确保无回归），前端端到端交互与 390px 移动 / 桌面亮暗双态视觉验收通过 `$TMPDIR` 临时预览脚本与无头浏览器截屏完成，并在归档前执行完整 `pnpm lint`（含 `check-spec-refs` 与 `openspec validate --all --strict`）。
