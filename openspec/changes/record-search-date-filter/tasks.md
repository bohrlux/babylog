# Tasks: Record Keyword Search and Custom Date Filter

- [x] 1. Add OpenSpec change artifacts and sync `openspec/specs/daily-records/spec.md`.
- [x] 2. Implement backend `q` and `start`/`end` filtering in `records` and `httpapi`, plus unit tests (`validate_test.go`), integration tests (`daily_records_test.go`), and `docs/testing-guide.md` index update.
- [x] 3. Implement debounced search input, custom date range pickers, and reset empty-state in `src/lib/records.ts` and `src/components/record-list-page.tsx`; verify with `go test`, Biome, `tsc`, guardrails, and `vite build`.
