# daily-log Specification

## Purpose

Provides an authenticated, read-only, timezone-aware Daily Log aggregation API, calendar activity marker API, and mobile-friendly `/daily` (`每日日志`) workspace for reviewing a Baby Profile's full-day and multi-day care events, growth milestones, and completed or scheduled vaccinations.

## Requirements

### Requirement: Authenticated baby-scoped access to daily log endpoints
The system MUST require an active User session with `must_change_password: false` and an owned `:babyId` for `GET /api/babies/:babyId/daily-log` and `GET /api/babies/:babyId/daily-log/calendar`, returning HTTP 401 when unauthenticated, HTTP 403 when password change is pending, and HTTP 404 when `:babyId` is unknown or owned by another User.

#### Scenario: Reject unauthenticated, pending-password, or foreign-baby daily log requests
- **WHEN** an unauthenticated client, a User with `must_change_password: true`, or User B targeting User A's `:babyId` requests `GET /api/babies/:babyId/daily-log` or `GET /api/babies/:babyId/daily-log/calendar`
- **THEN** the server responds with HTTP 401, HTTP 403, or HTTP 404 respectively with a Chinese error message without leaking any baby data

### Requirement: Timezone-aware daily log aggregation for single-day and multi-day ranges
The system SHALL provide `GET /api/babies/:babyId/daily-log` accepting IANA `tz` (default `Asia/Shanghai`) and optional inclusive `start`/`end` dates (`YYYY-MM-DD`, default local today, span `<= 90` days), returning active days newest-first with full per-day summaries, all-day items, chronological timed events, cross-midnight sleep splits on both days, and active-day range summaries strictly scoped to `:babyId`.

#### Scenario: Aggregate a full day of daily records, growth milestones, and vaccines in local timezone
- **WHEN** an authenticated User has feeding, sleep, care, clinical health (temperature and medicine), growth/teeth, a completed vaccine, a scheduled vaccine with `scheduled_time`, an untimed scheduled vaccine, and a pending vaccine dose for `:babyId` on a local date (including records crossing the UTC day boundary) and requests `GET /api/babies/:babyId/daily-log?start=2026-12-10&end=2026-12-10&tz=Asia/Shanghai`
- **THEN** the server responds with HTTP 200 containing that date's complete `summary` (feeding, sleep, care, `max_temp_c`, `temp_count`, `medicine_count`, `growth_count`, `vaccine_count`), places growth, teeth, completed vaccine, and untimed scheduled vaccine in `all_day_items`, places feeding, sleep, care, temperature/medicine, and the timed scheduled vaccine in chronological `timeline` order, excludes pending vaccine doses, and omits records belonging to other babies

#### Scenario: Split cross-midnight sleep onto both involved days with same-day duration markers
- **WHEN** a baby sleeps from `2026-12-10T21:30:00+08:00` to `2026-12-11T06:30:00+08:00` (540 minutes total) and an authenticated User queries `GET /api/babies/:babyId/daily-log` for `2026-12-10` alone, `2026-12-11` alone, and `2026-12-10..2026-12-11` with `tz=Asia/Shanghai`
- **THEN** `2026-12-10` includes the sleep item at `21:30` with `day_minutes: 150`, `starts_prev: false`, `ends_next: true`, and `summary.sleep.total_min: 150`, while `2026-12-11` includes the same sleep at `00:00` with `day_minutes: 390`, `starts_prev: true`, `ends_next: false`, and `summary.sleep.total_min: 390`; a sleep ending exactly at local `00:00` appears only on the starting day with `ends_next: false`

#### Scenario: Aggregate a multi-day range omitting empty days and computing active-day range averages
- **WHEN** an authenticated User queries `GET /api/babies/:babyId/daily-log?start=2026-12-06&end=2026-12-12&tz=Asia/Shanghai` where only 3 of 7 days have records and a future date `2026-12-18` has a scheduled vaccine (queried separately across a range including future dates)
- **THEN** `total_days` equals `7`, `active_days` equals `3`, `days` contains only the 3 active days ordered newest-first (`date DESC`) with empty arrays `[]` for empty spans, `range_summary` computes `avg_milk_ml`, `avg_direct_breast_min`, and `avg_sleep_hours` by dividing only by active days with each respective metric (consistent with `/insights`), and querying future ranges returns scheduled vaccine days without error

#### Scenario: Reject invalid daily log query parameters
- **WHEN** a client requests `GET /api/babies/:babyId/daily-log` with an invalid `tz`, only one of `start` or `end`, malformed or nonexistent `YYYY-MM-DD`, `end < start`, or an inclusive span exceeding 90 days
- **THEN** the server responds with HTTP 400 and a Chinese validation error message

### Requirement: Calendar activity and scheduled vaccine date markers
The system SHALL provide `GET /api/babies/:babyId/daily-log/calendar` accepting IANA `tz` (default `Asia/Shanghai`) and required inclusive `start`/`end` dates (`YYYY-MM-DD`, span `<= 90` days), returning ordered local dates where `:babyId` has care/growth/completed-vaccine records (`has_records`) or scheduled vaccinations (`has_scheduled_vaccine`), without triggering pending NIP seeding.

#### Scenario: Return ordered activity and scheduled vaccine markers across a month range
- **WHEN** an authenticated User has daily records, a cross-midnight sleep spanning two local days, a growth record, a completed vaccine, a future scheduled vaccine, and unseeded or pending NIP doses for `:babyId`, and requests `GET /api/babies/:babyId/daily-log/calendar?start=2026-12-01&end=2026-12-31&tz=Asia/Shanghai`
- **THEN** the server responds with HTTP 200 and ascending `dates` entries marking both days of the cross-midnight sleep and all record/growth/completed-vaccine dates with `has_records: true`, marking scheduled vaccine dates with `has_scheduled_vaccine: true` (both flags `true` when co-occurring), ignoring pending vaccine doses, and not inserting NIP seed rows into `vaccine_doses`

#### Scenario: Reject invalid calendar marker query parameters
- **WHEN** a client requests `GET /api/babies/:babyId/daily-log/calendar` with missing `start` or `end`, malformed dates, `end < start`, span exceeding 90 days, or invalid `tz`
- **THEN** the server responds with HTTP 400 and a Chinese validation error message

### Requirement: Read-only Daily Log page with single-day navigation and date-range exploration
The web application SHALL provide a read-only `/daily` (`每日日志`) workspace synced to URL query parameters, defaulting to single-day review (`按日查看`) with a sticky date bar, 7-day week strip, and month calendar picker showing record and scheduled-vaccine dots from `birth_date` onward, plus a toggleable date-range mode (`时间段查询`: `近 7/14/30 天` and custom up to 90 days) with collapsible day cards and 6-chip multi-select filtering.

#### Scenario: Browse single-day logs with week strip, calendar dots, sort toggle, and read-only note expansion
- **WHEN** an authenticated User opens `/daily`, navigates dates via the sticky `‹ / 日期 / ›` bar, scrollable 7-day week strip, or month calendar picker (mobile bottom drawer / desktop popover), toggles `正序 / 倒序`, and taps a row with a long existing note
- **THEN** the page displays the date, baby age on that date, compact full-day summary, conditional `当日事项` strip (growth, teeth, completed vaccines, untimed scheduled vaccines), and continuous unified timeline (default `00:00 → 23:59`, cross-midnight sleep annotated with same-day/total duration, no add/edit/delete buttons or row-tap navigation), marks record and scheduled-vaccine dates with distinct dots on the week strip and calendar, allows browsing future scheduled dates with a persistent `回今天` action when off today, and expands/collapses long notes in place

#### Scenario: Explore multi-day ranges with period summary, collapsible day cards, and multi-select category filters
- **WHEN** an authenticated User switches `/daily` to `时间段查询`, selects `近 7 天`, `近 14 天`, `近 30 天`, or a custom inclusive range (`<= 90` days), and toggles one or more category chips (`全部 / 喂养 / 睡眠 / 护理 / 健康 / 成长与疫苗`)
- **THEN** the page displays the compact top range summary and newest-day-first active day cards (hiding empty days and days with zero filtered items), collapses multi-day cards by default (auto-expanding when span `<= 3` days or filtered items `<= 20`) with inline timeline expansion and one-tap jump into single-day view, keeps each day's full-day summary intact regardless of category filter selection, and syncs active mode and dates to URL search parameters

#### Scenario: Clamp out-of-range URL dates when switching babies and render read-only empty days
- **WHEN** an authenticated User visits `/daily?date=<date-before-birth>` or switches to another Baby Profile whose `birth_date` is later than the current URL date, or views an active baby's date with no events
- **THEN** dates earlier than the active baby's `birth_date` reset safely to local today (and range presets clamp `start` to `birth_date` for newborns), while an empty single day renders a calm read-only empty state without write controls
