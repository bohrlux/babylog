# Proposal

## Why

Caregivers frequently log Daily Records while sleep-deprived, switching between devices with another parent, or transcribing backlogs—making accidental double-taps, duplicate entries within a few minutes, overlapping sleep intervals, or mistyped numbers (e.g., `900 ml` instead of `90 ml`, or AM/PM swap on sleep) easy to introduce. At the same time, real parenting workflows routinely produce close-in-time records that are completely legitimate (such as direct breastfeeding immediately followed by formula top-up, mixed bottle feeding, pee followed by poop, or multiple medicines taken together), so a naive duplicate blocker would cause constant friction.

## What Changes

- **Server-side Entry Guard across Daily Record write APIs (`daily-records`)**:
  - Run **Entry Guard** after hard validation (HTTP `400`) and before persistence on all four Daily Record categories (`feeding`, `sleep`, `care`, and `health` limited to `temperature` and `medicine`) across single create (`POST`), edit (`PUT`), and atomic batch create (`POST /batch`), excluding `growth`, `teeth`, and vaccine records.
  - Detect **near-time suspected duplicates** within an inclusive `±15 minute` window with explicit parenting exceptions (allowing cross-mode feeding combinations, distinct solid foods, `pee` vs `poop` diapers, distinct custom care titles, and distinct medicines), **strict Sleep interval overlap** across `nap`/`night`, and **numeric outliers** using baby-personalized medians plus physiological/sanity guardrails (`amount_ml`, direct breastfeeding `duration_min`, `nap`/`night` sleep `duration_min`, and extreme `temperature_c`).
  - Scope `PUT` edits to exclude the edited record itself and run each guard dimension only when its relevant fields changed; evaluate `POST /batch` atomically across both persisted records and intra-batch duplicates.
  - Return HTTP `409 Conflict` with `code: "ENTRY_GUARD_WARNING"`, a Chinese summary `error`, and structured `warnings` when triggered; allow explicit User override via `?force=true` while preserving hard HTTP `400` validation and strict `:babyId` isolation (see ADR-0004).
- **Unified soft-confirmation UX across all Daily Record entry surfaces (`dashboard-insights`)**:
  - Catch HTTP `409` `ENTRY_GUARD_WARNING` responses in `QuickRecordDrawer` (create/duplicate/edit), `BatchRecordDrawer` (`保存并继续` / `保存并关闭` / shortcut), and one-tap actions (`useOneTapRecord` on `/dashboard` and `/health`).
  - Present all warnings from a single submission in one unified `AlertDialog` with local formatted timestamps, relative direction (`X 分钟前` / `同一时刻` / `X 分钟后`), up to 3 closest matches + total count, sleep overlap duration, and outlier baseline hints, offering「返回修改 / 取消」and「仍要保存」to retry with `?force=true` while preserving existing lightweight time hints in Quick Record duplicate mode and Batch Backfill.

## Capabilities

### New Capabilities

### Modified Capabilities

- `daily-records`: Add server-side Entry Guard soft-confirmation checks (near-time duplicates with parenting exceptions, strict sleep interval overlap, numeric outliers, dirty-field-scoped edit guard, and atomic batch/intra-batch guard) returning HTTP `409` `ENTRY_GUARD_WARNING` with `?force=true` override.
- `dashboard-insights`: Add unified `AlertDialog` Entry Guard soft-confirmation workflow across Quick Record, Batch Backfill, and Dashboard/Health one-tap entry surfaces.

## Impact

- **Database**: None (zero schema migrations; queries existing `feeding_records`, `sleep_records`, `care_records`, and `health_records` tables strictly by `baby_id`).
- **Docs**: Adds `Entry Guard` to `GLOSSARY.md` and records the HTTP `409` + `?force=true` protocol decision in `docs/adr/0004-entry-guard-write-endpoint-409-confirm-protocol.md`.
- **Backend**: Adds `backend/internal/records/entry_guard.go` and `backend/internal/records/entry_guard_test.go`; updates `backend/internal/records/{model,store}.go`, `backend/internal/httpapi/{json_helpers,records_handler}.go`, `backend/internal/integration/daily_records_test.go`, and `docs/testing-guide.md`.
- **Frontend**: Updates `src/lib/http.ts` (structured `details`/`warnings` payload on `ApiError`), `src/lib/records.ts` (optional `force` query parameter and Entry Guard warning types), `src/lib/one-tap-record.ts`, `src/hooks/use-one-tap-record.ts`, `src/components/quick-record-drawer.tsx`, `src/components/batch-record/batch-record-drawer.tsx`, `src/routes/_app/dashboard.tsx`, `src/routes/_app/health.tsx`, and adds a shared `EntryGuardDialog` + pure warning formatter module under `src/components/entry-guard/`.
