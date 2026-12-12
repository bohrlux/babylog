# Tasks

## 1. Backend Timezone-Aware Prediction Engine & Smart Defaults API

- [x] 1.1 Extend `SmartDefaults` models in `backend/internal/records/model.go` with additive prediction types (`PredictionConfidence`, `TimeSuggestion`, `TemperaturePrediction`, `MedicinePrediction`, `SolidPrediction`, `CareTitlePrediction`, `taken_today`/`group_done_today`, per-category `suggested_subtype`, `ranked_*`, `time_suggestions`, and sleep/temperature presets) and implement pure deterministic prediction helpers in `backend/internal/records/predict.go`, alongside all Go unit tests in `test-plan.md` (`backend/internal/records/predict_test.go`, verified via `cd backend && CGO_ENABLED=0 go test -v -run TestPredict ./internal/records/... && CGO_ENABLED=0 go test -v -run TestBuildTimeSuggestions ./internal/records/...`)
- [x] 1.2 Upgrade `records.Store.GetSmartDefaults` in `backend/internal/records/defaults.go` to accept `*time.Location`, execute independent 30-day per-subtype bounded lookback queries (splitting `temperature` and `medicine`, keeping legacy fallback queries when 30d is empty), and invoke the prediction engine; wire optional `?tz=` parsing (`parseTimezoneQuery`) in `backend/internal/httpapi/records_handler.go`; implement all API integration tests in `test-plan.md` (`backend/internal/integration/daily_records_test.go`) and update the integration test index in `docs/testing-guide.md` (verified via `cd backend && CGO_ENABLED=0 go test -v -run TestRecordsSmartDefaults ./internal/integration/... && pnpm test:go`)

## 2. Frontend Smart Defaults Client, Pure Codecs & Dashboard Reuse

- [x] 2.1 Update `src/lib/records.ts` to pass `{ tz: true, signal }` on `useSmartDefaultsQuery` and define additive TypeScript DTO types matching the backend contract; update `src/lib/record-codecs.ts`, `src/components/quick-record/codecs/{health,feeding,sleep,care,draft}.ts`, and `src/lib/dashboard.ts` (`buildAdaptiveFeedingOneTap`) to support live-create high-confidence prefill + reason metadata, inline clear state, smart default subtype selection (respecting explicit `initialSubtype`), strict historical-anchor/edit/duplicate isolation, subtype-scoped time suggestion resolution, dynamic temperature/sleep presets, `/health` one-tap medicine ranking (`buildHealthOneTapMedicines`), and Dashboard tile 1 upgraded feeding reuse; land all frontend L1 Vitest tests in `test-plan.md` (`tests/codecs/quick-record-*.test.ts`, `tests/lib/record-codecs.test.ts`, `tests/lib/dashboard.test.ts`) and verify via `CI=true pnpm test:web && pnpm check`

## 3. Quick Record & Health One-Tap UI Integration

- [x] 3.1 Update `src/components/quick-record/{health,feeding,sleep,care}-fields.tsx` to render concise auto-fill reason hints and inline「清空」buttons on high-confidence prefilled text fields (`medicine`, `solid`, `other`), dynamic temperature quick chips, dynamic sleep duration chips + duration reason hint, and `ranked_*` quick chips (never prefilling stool details), verified via `pnpm check`
- [x] 3.2 Update `src/components/quick-record/time-offset-picker.tsx` and `src/components/quick-record-drawer.tsx` to display up to 2 subtype-scoped predicted time chips alongside existing relative offsets in live create mode (keeping default time anchored to `now`, updating chips dynamically when switching category/subtype, preserving form fields when time is edited manually, and suppressing today chips on historical-anchor/edit/duplicate), verified via `pnpm check`
- [x] 3.3 Update `src/routes/_app/health.tsx` top one-tap medicine bar using `buildHealthOneTapMedicines` to highlight high-confidence due medicines with a `建议` indicator and reason cue while demoting already-taken / completed-rotation-group medicines with a muted `今日已记` marker (keeping them clickable), and update `GLOSSARY.md` (`Smart Defaults`) if needed, verified via `pnpm check && pnpm build:web`

## 4. Full Verification & Visual Review

- [x] 4.1 Run formatting, typecheck, full lint (including `openspec validate --all --strict` and `node scripts/check-spec-refs.mjs --include-changes`), full test suite + anti-skip guards + race/coverage checks (`pnpm format && CI=true pnpm verify && pnpm test:web:guard && pnpm test:go:guard && pnpm test:go:coverage`), and run out-of-repo headless visual verification (`pnpm verify:ui`, 390px mobile + desktop, light & dark modes) inspecting Quick Record (high-confidence medicine prefill + clear + predicted time chips, fever vs. normal temperature chips, sleep duration hint) and `/health` one-tap medicine bar (`建议` & `今日已记` states)

## Workflow follow-up

- Archive the `smart-entry-prediction` change via `openspec archive` to sync `openspec/specs/` after review and implementation are complete.
- Re-run final `pnpm lint` (including `check-spec-refs` against synced `openspec/specs/` and `openspec validate --all --strict`) and verify archived output.
