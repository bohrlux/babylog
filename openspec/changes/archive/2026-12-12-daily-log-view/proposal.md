# Proposal

## Why

BabyLog currently splits a baby's daily events across six separate workspaces (`/feeding`, `/sleep`, `/care`, `/health`, `/growth`, `/vaccines`) and provides aggregate charts on `/dashboard` and `/insights`, leaving caregivers without a single read-only view to review everything that happened to their baby on a specific day or across a date range. Parents reviewing bedtime routines, illness episodes, or caregiver handoffs—especially one-handed on mobile—have to bounce across multiple category lists and mentally stitch timestamps together.

## What Changes

- **Add read-only Daily Log aggregation & calendar marker APIs (`daily-log`)**:
  - Add `GET /api/babies/:babyId/daily-log` supporting optional inclusive local `start`/`end` dates (`YYYY-MM-DD`, default local today, span `<= 90` days) and IANA `?tz=` (default `Asia/Shanghai`). Returns active days ordered newest-first with full per-day summaries, an all-day item list (growth measurements, teeth, completed vaccines, and untimed scheduled vaccines), a chronological unified timeline (feeding, sleep, care, clinical health, and timed scheduled vaccines), cross-midnight sleep projection onto both involved days with same-day duration splits, and active-day range summary metrics. Unscheduled `pending` vaccine doses are excluded, and queries never mutate state or trigger lazy NIP seeding.
  - Add `GET /api/babies/:babyId/daily-log/calendar` accepting required inclusive `start`/`end` dates (`<= 90` days) and optional `?tz=` to return lightweight per-date activity dots (`has_records`, `has_scheduled_vaccine`) powering the mobile week strip and month calendar picker.
- **Add read-only `/daily` (`每日日志`) workspace (`daily-log`)**:
  - Pure read-only review page (no free-text diary writing, no create/edit/delete actions, and no navigation jump on row tap; long existing record notes expand/collapse in place).
  - Dual query modes synced to URL search parameters (`/daily?date=...` or `/daily?from=...&to=...`):
    - **Single-day mode (`按日查看`, default)**: sticky compact date bar (`‹ | 日期 ▾ | ›` + `回今天`), scrollable 7-day week strip, and month calendar picker (mobile bottom drawer / desktop popover) displaying record and scheduled-vaccine indicator dots; lower bound clamped to `baby.birth_date`, upper bound open to future dates for scheduled appointments.
    - **Date-range mode (`时间段查询`)**: presets (`近 7 天` default, `近 14 天`, `近 30 天`) plus custom start/end `DatePicker`s (up to 90 days), compact top range summary using BabyLog's active-days daily average convention, newest-day-first list omitting empty days, and collapsible compact day summary cards (auto-expanded when span `<= 3` days or filtered items `<= 20`) with one-tap jump to single-day view.
  - Each day renders date + baby age on that date + compact full-day summary, conditional all-day strip (`当日事项`), and continuous unified timeline (default chronological `00:00 → 23:59` with one-tap sort toggle).
  - Lightweight 6-chip multi-select category filter (`全部 / 喂养 / 睡眠 / 护理 / 健康 / 成长与疫苗`) filtering event items only while preserving full-day top summaries (and hiding non-matching days in range mode).
- **Update navigation & Dashboard shortcut (`dashboard-insights`)**:
  - Add `/daily` (`每日日志`) to the desktop sidebar under `成长概览` (between `首页看板` and `统计分析`) and Command Palette (`⌘K`).
  - Promote `日志` into the mobile 5-slot bottom tab bar (`看板 / 日志 / [+] / 喂养 / 睡眠`), keeping `/care` accessible via the mobile drawer and Dashboard.
  - Add a compact `查看今日日志` shortcut link to `/daily` in Dashboard's `今日概览` section header without altering `/insights` charts.

## Capabilities

### New Capabilities

- `daily-log`: Authenticated, read-only, timezone-aware single-day and multi-day daily log aggregation API, calendar activity/vaccine dot API, and the mobile-friendly `/daily` (`每日日志`) web workspace.

### Modified Capabilities

- `dashboard-insights`: Add `/daily` (`每日日志`) to the `成长概览` sidebar group and mobile bottom navigation bar (`看板 / 日志 / [+] / 喂养 / 睡眠`), and surface a `查看今日日志` link to `/daily` in `/dashboard`'s Today Overview header.

## Impact

- **Database**: None (zero schema migrations; queries existing `feeding_records`, `sleep_records`, `care_records`, `health_records`, and `vaccine_doses` tables via existing composite indexes).
- **Backend**: Adds `backend/internal/dailylog/` (`model.go`, `service.go`, `service_test.go`), adds read-only helpers in `backend/internal/records/` (`ReadActivityTimestamps`) and `backend/internal/vaccines/` (`ListCompletedAndScheduledInRange`), adds `backend/internal/httpapi/daily_log_handler.go` + wires routes in `router.go` and `json_helpers.go`, adds `backend/internal/integration/daily_log_test.go`, and registers `dailylog` in `scripts/audit-api-contract.mjs` and `scripts/go-coverage-baseline.json`.
- **Frontend**: Adds `src/lib/daily-log.ts`, `src/lib/query-client.ts` + `src/lib/baby-api.ts` invalidation wiring, `src/components/daily-log/*`, `src/routes/_app/daily.tsx` (plus regenerated `src/routeTree.gen.ts`), updates `src/navigation/menu.ts`, `src/routes/_app/dashboard.tsx`, and adds frontend L1 pure TS tests in `tests/lib/daily-log.test.ts`.
- **Docs**: Updates `docs/testing-guide.md` integration test index, `GLOSSARY.md` (`Daily Log` term), and bilingual `README.md` / `README.en.md` feature overview.
