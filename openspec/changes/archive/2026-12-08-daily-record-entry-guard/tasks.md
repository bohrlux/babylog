# Tasks

## 1. Backend Entry Guard Rule Engine & Store Integration

- [x] 1.1 Implement Entry Guard data types (`EntryGuardError`, `EntryGuardWarning`, `EntryGuardMatch`, `WriteOptions`), pure duplicate/exception matching (`±15m` inclusive across feeding/care/health, strict sleep overlap), numeric outlier evaluation (personalized 30-record median + guardrails), and edit dirty-field scoping in `backend/internal/records/entry_guard.go` and `backend/internal/records/model.go`, and implement the unit tests specified in `test-plan.md` (`backend/internal/records/entry_guard_test.go`, verified via `cd backend && CGO_ENABLED=0 go test -v -run TestEntryGuard ./internal/records/...`)
- [x] 1.2 Integrate Entry Guard checks inside write transactions in `backend/internal/records/store.go` (`Create*`, `Update*` excluding self with dirty-field scoping, and `BatchCreate` with persisted + intra-batch checks, skipping `growth`/`teeth`), wire `parseForceQuery` (`?force=true`) and HTTP `409` `ENTRY_GUARD_WARNING` error mapping in `backend/internal/httpapi/{records_handler,json_helpers}.go`, audit any existing test fixtures in `backend/internal/integration/` affected by rapid same-window writes, implement the API integration tests specified in `test-plan.md` (`backend/internal/integration/daily_records_test.go`), and update the integration test index in `docs/testing-guide.md` (verified via `cd backend && CGO_ENABLED=0 go test -v -run TestRecordsEntryGuard ./internal/integration/... && pnpm test`)

## 2. Frontend Entry Guard Client, Pure Formatter & Shared Confirmation Dialog

- [x] 2.1 Extend `ApiError` in `src/lib/http.ts` with optional `payload`, add typed `EntryGuardWarning` / `EntryGuardMatch`, `extractEntryGuardWarnings`, and pure local-time / direction / overlap / outlier formatting helpers in `src/lib/entry-guard.ts`, and wire optional `force?: boolean` query parameter support into `SaveRecordRequest`, `useSaveRecordMutation`, and `useBatchCreateRecordsMutation` in `src/lib/records.ts` (verified via `pnpm check` and an out-of-repo `$TMPDIR` pure TS assertion script via `pnpm verify:ts`)
- [x] 2.2 Implement the shared `EntryGuardDialog` (`AlertDialog` with pending lock, mobile-safe wrapping warning list, up to 3 matches + total count, and「返回修改 / 取消」+「仍要保存」actions) in `src/components/entry-guard/entry-guard-dialog.tsx` and verify TypeScript compilation via `pnpm check`

## 3. Multi-Surface Entry Wiring (Quick Record, Batch Backfill & One-Tap)

- [x] 3.1 Wire `EntryGuardDialog` into `src/components/quick-record-drawer.tsx` (create, duplicate, and edit modes, preserving draft & `isDuplicateMatchingSourceTime` hint, locking drawer close while confirming, resetting on close/baby switch) and `src/components/batch-record/batch-record-drawer.tsx` (preserving `continue` vs `close` submit mode & `⌘/Ctrl+Enter` flow and `isDuplicateSessionTime` hint, resetting on close/baby switch), verified via `pnpm check`
- [x] 3.2 Extend `createOneTapRecordRunner` in `src/lib/one-tap-record.ts` with the `confirmWarnings` confirmation port (holding the sync re-entry lock across dialog confirmation and replaying the exact snapshotted `recordedAt` with `force: true`), wire `<EntryGuardDialog />` via `src/hooks/use-one-tap-record.ts` across `src/routes/_app/dashboard.tsx` and `src/routes/_app/health.tsx` (cancelling safely on unmount or baby switch), and verify the pure runner state machine via an out-of-repo `$TMPDIR` script (`pnpm verify:ts`)

## 4. Full Verification & Visual Review

- [x] 4.1 Run formatting, typecheck, full backend tests, lint (including `--include-changes` spec check), and web build (`pnpm format && pnpm check && pnpm test && pnpm lint && node scripts/check-spec-refs.mjs --include-changes && pnpm build:web`), and run out-of-repo headless visual verification (`390px` mobile + desktop, light & dark modes) covering `EntryGuardDialog` across duplicate, sleep overlap, numeric outlier, and combined multi-warning batch states

## Workflow follow-up

- Archive the `daily-record-entry-guard` change via `openspec archive` to sync `openspec/specs/` after review and implementation are complete.
- Re-run final `pnpm lint` (including `check-spec-refs` against synced `openspec/specs/` and `openspec validate --all --strict`) and verify archived output.
