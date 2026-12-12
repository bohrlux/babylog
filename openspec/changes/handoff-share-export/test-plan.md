# Test Plan: Handoff Share Export

## Unit Tests

- None for Go backend: this change adds pure frontend formatting, clipboard copy, and Canvas PNG export without backend modifications.
- Frontend pure formatter `buildHandoffShareText` is verified with a temporary TS script via `node scripts/run-ts-check.mjs` per `docs/temp-verification.md` (covering empty windows, active sleep, overdue reminders, mixed feedings/diapers/medicines, and >20 event truncation notice).

## Integration Tests

- Reuse existing `backend/internal/integration/care_handoff_test.go` (`TestCareHandoffWindow`, `TestCareHandoffUpdatesAndPermissions`); no new backend endpoints or fields were added.
