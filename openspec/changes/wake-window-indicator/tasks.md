# Tasks: Wake Window Indicator

- [x] 1. Add OpenSpec change artifacts and sync `openspec/specs/dashboard-insights/spec.md`.
- [x] 2. Extend `records.LatestHighlights`, `dashboard.SleepSummary`, and `TestDashboardSummaryLastSleepEndedAt` (per `test-plan.md`) with `docs/testing-guide.md` index update.
- [x] 3. Implement `computeWakeWindowStatus`, `WakeWindowBanner`, KPI subtext update, and `/dashboard` + `/sleep` integration; verify via temporary TS check, `go test`, `tsc`, Biome, guardrails, and `vite build`.
