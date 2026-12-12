# Test Plan: Wake Window Indicator

## Unit Tests

- None for Go backend: `ReadLatestHighlights` query ordering is covered via real HTTP API integration tests; frontend `computeWakeWindowStatus` pure age-band and boundary logic is verified with a temporary TS script via `node scripts/run-ts-check.mjs` per `docs/temp-verification.md`.

## Integration Tests

- `backend/internal/integration/dashboard_insights_test.go`:
  - `TestDashboardSummaryLastSleepEndedAt` covering `dashboard-insights / Last sleep end timestamp in dashboard summary / Return latest completed sleep ended_at across time windows`: verify `null` on empty baby, latest `ended_at` across earlier days, update/delete rollback to prior or `null`, and multi-baby isolation.
