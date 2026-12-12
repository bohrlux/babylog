# Design: Daily Log (`每日日志`)

## Context

BabyLog stores care data across five baby-scoped tables (`feeding_records`, `sleep_records`, `care_records`, `health_records` [shared by clinical health and growth/teeth per ADR-0001], and `vaccine_doses`). Existing read services already offer single-source-of-truth window queries (`records.Store.ReadWindow`) and midnight-split daily aggregators (`WindowSnapshot.SummarizeByLocalDay`), while `vaccines.Store` owns NIP/optional dose projections and 7-state `deriveAlertState` rules.

Caregivers want a dedicated, **pure read-only** `/daily` (`每日日志`) interface to systematically review everything that happened to their baby on a single day or across a date range—with strong one-handed mobile ergonomics, clear daily summaries, unified chronological timelines, cross-midnight sleep continuity, and calendar activity markers.

## Goals / Non-Goals

**Goals:**
- Provide a dedicated, zero-migration backend aggregation package (`backend/internal/dailylog`) serving two baby-scoped read-only endpoints:
  1. `GET /api/babies/:babyId/daily-log` (single-day and up to 90-day range log + summaries)
  2. `GET /api/babies/:babyId/daily-log/calendar` (lightweight active-date & scheduled-vaccine dot markers up to 90 days)
- Reuse existing `records.Store.ReadWindow`, `WindowSnapshot.SummarizeByLocalDay`, `timeutil.SplitIntervalMinutesByLocalDay`, and `vaccines` alert derivation so daily totals match `/dashboard`, `/insights`, and Excel exports to the exact minute/ml.
- Deliver a mobile-first read-only `/daily` workspace reusing BabyLog's semantic design tokens (`docs/design-system.md`), `Calendar`/`DatePicker`/`Drawer`/`Popover`/`QuickChip`/`SegmentedControl` primitives, and 60fps compositor constraints.
- Ensure every exported Go response JSON field is genuinely consumed in frontend runtime code (`scripts/audit-api-contract.mjs --strict`).

**Non-Goals:**
- No free-text daily diary/memo writing or new database tables/migrations.
- No create/edit/delete actions or item-tap page jumps on `/daily` (strictly read-only review).
- No inclusion of unscheduled `pending` vaccine due dates in the daily log.
- No full-screen horizontal swipe gestures (prevents conflicts with iOS edge-back and mobile drawer/horizontal chip scrolling).
- No modifications to `/insights` chart click/tooltip interactions, and no text-copy or image-export features in this change.

## Decisions

### 1. Backend Architecture: Dedicated `internal/dailylog` Aggregation Package

Place the cross-domain read aggregation in a dedicated package `backend/internal/dailylog` (`model.go`, `service.go`, `service_test.go`) wired through `backend/internal/httpapi/daily_log_handler.go` under `/api/babies/:babyId/daily-log`:
- **Why**: Daily Log reads from both `records.Store` and `vaccines.Store` (unlike `dashboard.Service` and `export.Service`, which only depend on `records.Store`). Keeping it in `internal/dailylog` avoids bloating `dashboard` with vaccine dependencies, preserves clean package boundaries, and aligns 1:1 with the new `daily-log` OpenSpec capability.
- **Guardrail alignment**: Register `'dailylog'` in `scripts/audit-api-contract.mjs` (`domainPkgs`) and `"internal/dailylog"` in `scripts/go-coverage-baseline.json` in the same PR. Map `*dailylog.ValidationError` to HTTP `400` in `backend/internal/httpapi/json_helpers.go`.

### 2. Read-Only Store Primitives Without Side Effects

- **Records (`backend/internal/records/store.go`)**:
  - `GetDailyLog` reuses existing `records.Store.ReadWindow(ctx, babyID, records.WindowQuery{Start, End})` (empty `Categories` loads all 5 logical categories sorted ASC by timestamp + ID, with sleep using `idx_sleep_baby_ended` overlap query) and `WindowSnapshot.SummarizeByLocalDay(loc)`.
  - Add `records.Store.ReadActivityTimestamps(ctx, babyID, start, end)` for `/daily-log/calendar`: executes lightweight column-projected `SELECT recorded_at` (feeding, care, health) and `SELECT started_at, ended_at` (sleep overlap) queries so month-grid dot loading never fetches full notes or detail columns.
- **Vaccines (`backend/internal/vaccines/store.go`)**:
  - Add read-only `ListCompletedAndScheduledInRange(ctx, babyID, startDate, endDate, todayKey)` returning `[]ScheduledOrCompletedDose` (with `deriveAlertState` computed via existing `schedule.go` helper):
    ```sql
    WHERE baby_id = ? AND (
      (status = 'completed' AND vaccinated_at >= ? AND vaccinated_at <= ?)
      OR (status = 'scheduled' AND scheduled_date >= ? AND scheduled_date <= ?)
    )
    ORDER BY id ASC
    ```
  - **Crucial invariant**: Strictly read-only—never calls `seedNIPDoses`, because unseeded NIP doses are `pending` and never appear in the Daily Log.

### 3. API Contracts & DTO Shapes (Zero Unused Fields)

All endpoints sit inside `babyGroup := ready.Group("/babies/:babyId", requireBabyOwnershipMiddleware(...))`, inheriting 401/403/404 ownership and security middleware automatically.

#### `GET /api/babies/:babyId/daily-log`
- **Query**: `start` (`YYYY-MM-DD`, optional), `end` (`YYYY-MM-DD`, optional), `tz` (IANA timezone, default `Asia/Shanghai`).
  - Both `start` and `end` omitted → local `today..today`.
  - One provided without the other → HTTP `400` (`请同时提供开始日期和结束日期`).
  - Invalid date format/calendar date → HTTP `400` (`日期格式无效，请使用 YYYY-MM-DD`).
  - `end < start` → HTTP `400` (`结束日期不能早于开始日期`).
  - Inclusive span `> 90` days (`!endDay.Before(startDay.AddDate(0, 0, 90))`) → HTTP `400` (`单次查询时间范围不能超过 90 天`).
  - Future dates and dates before `birth_date` are accepted without 400 (future ranges surface scheduled vaccines; newborn preset windows like `近 7 天` never fail).
- **Response DTO (`dailylog.Response`)**:
  ```go
  type Response struct {
      StartDate    string       `json:"start_date"`
      EndDate      string       `json:"end_date"`
      Today        string       `json:"today"`
      TotalDays    int          `json:"total_days"`
      ActiveDays   int          `json:"active_days"`
      RangeSummary RangeSummary `json:"range_summary"`
      Days         []DayLog     `json:"days"` // non-empty active days only, sorted date DESC; always [] when empty
  }

  type RangeSummary struct {
      AvgMilkML          int      `json:"avg_milk_ml"`
      AvgDirectBreastMin int      `json:"avg_direct_breast_min"`
      TotalSolidCount    int      `json:"total_solid_count"`
      AvgSleepHours      float64  `json:"avg_sleep_hours"`
      TotalPeeCount      int      `json:"total_pee_count"`
      TotalPoopCount     int      `json:"total_poop_count"`
      TotalBathCount     int      `json:"total_bath_count"`
      MaxTempC           *float64 `json:"max_temp_c"`
      TotalMedicineCount int      `json:"total_medicine_count"`
      GrowthCount        int      `json:"growth_count"`
      VaccineCount       int      `json:"vaccine_count"`
  }

  type DayLog struct {
      Date        string         `json:"date"`
      Summary     DaySummary     `json:"summary"`
      AllDayItems []AllDayItem   `json:"all_day_items"` // always []
      Timeline    []TimelineItem `json:"timeline"`      // sorted ASC by local time; always []
  }

  type DaySummary struct {
      Feeding       records.FeedingDailySummary `json:"feeding"`
      Sleep         records.SleepDailySummary   `json:"sleep"`
      Care          records.CareDailySummary    `json:"care"`
      MaxTempC      *float64                    `json:"max_temp_c"`
      TempCount     int                         `json:"temp_count"`
      MedicineCount int                         `json:"medicine_count"`
      GrowthCount   int                         `json:"growth_count"`
      VaccineCount  int                         `json:"vaccine_count"`
  }

  type AllDayItem struct {
      Kind    string                `json:"kind"` // "growth" | "teeth" | "vaccine"
      Health  *records.HealthRecord `json:"health,omitempty"`
      Vaccine *VaccineEvent         `json:"vaccine,omitempty"`
  }

  type TimelineItem struct {
      Kind     string                 `json:"kind"` // "feeding" | "sleep" | "care" | "health" | "vaccine"
      TimeHHMM string                 `json:"time_hhmm"`
      Feeding  *records.FeedingRecord `json:"feeding,omitempty"`
      Sleep    *SleepSpan             `json:"sleep,omitempty"`
      Care     *records.CareRecord    `json:"care,omitempty"`
      Health   *records.HealthRecord  `json:"health,omitempty"`
      Vaccine  *VaccineEvent          `json:"vaccine,omitempty"`
  }

  type SleepSpan struct {
      Record     records.SleepRecord `json:"record"`
      DayMinutes int                 `json:"day_minutes"`
      StartsPrev bool                `json:"starts_prev"`
      EndsNext   bool                `json:"ends_next"`
  }

  type VaccineEvent struct {
      ID            int64   `json:"id"`
      VaccineName   string  `json:"vaccine_name"`
      DoseNumber    int     `json:"dose_number"`
      TotalDoses    int     `json:"total_doses"`
      Category      string  `json:"category"`       // "nip" | "optional"
      Status        string  `json:"status"`         // "completed" | "scheduled"
      AlertState    string  `json:"alert_state"`    // "completed" | "scheduled" | "scheduled_soon" | "scheduled_overdue"
      ScheduledTime *string `json:"scheduled_time"` // "HH:MM" or null
      ClinicName    string  `json:"clinic_name"`
      Site          string  `json:"site"`
      Reaction      string  `json:"reaction"`
      Note          string  `json:"note"`
  }
  ```

#### `GET /api/babies/:babyId/daily-log/calendar`
- **Query**: `start` (`YYYY-MM-DD`, required), `end` (`YYYY-MM-DD`, required), `tz` (IANA timezone, default `Asia/Shanghai`). Same format/order/`<= 90` day validation as `/daily-log`.
- **Response DTO (`dailylog.CalendarResponse`)**:
  ```go
  type CalendarDateMarker struct {
      Date                string `json:"date"`
      HasRecords          bool   `json:"has_records"`
      HasScheduledVaccine bool   `json:"has_scheduled_vaccine"`
  }

  type CalendarResponse struct {
      Dates []CalendarDateMarker `json:"dates"` // sorted ASC by date; always [] when empty
  }
  ```

### 4. Event Bucketing, Cross-Midnight Sleep, and Deterministic Ordering

- **Cross-midnight sleep**: For each `SleepRecord`, compute `parts := timeutil.SplitIntervalMinutesByLocalDay(st, et, loc)`. Let `startKey` be the earliest key in `parts` and `endKey` be the latest key in `parts`. For each `(dayKey, mins)` where `mins > 0` and `dayKey` lies in `[startDate, endDate]`:
  - `StartsPrev = (dayKey != startKey)`
  - `EndsNext = (dayKey != endKey)` (a sleep ending strictly at `00:00` has only one positive-minute key, so `EndsNext` is `false` and the next day receives no phantom item)
  - `TimeHHMM = "00:00"` when `StartsPrev`, else `st.In(loc).Format("15:04")`
  - `DayMinutes = mins`
- **Vaccines**:
  - `status == "completed"` (`vaccinated_at != nil`) → placed into `AllDayItems` on `*vaccinated_at`, `HasRecords = true` on calendar.
  - `status == "scheduled"` (`scheduled_date != nil`) → `HasScheduledVaccine = true` on calendar; if `scheduled_time != nil && *scheduled_time != ""` placed into `Timeline` at `*scheduled_time`, otherwise placed into `AllDayItems`.
- **Timeline sort order (within each day, ASC)**:
  1. `TimeHHMM` (`"00:00"`..`"23:59"`)
  2. Continuation sleep (`StartsPrev == true`) ahead of same-minute `00:00` events
  3. Exact timestamp seconds (UTC RFC3339 for timestamped items; scheduled vaccine treated as `:00` seconds)
  4. Stable kind priority (`sleep` -> `feeding` -> `care` -> `health` -> `vaccine`) and numeric `ID` ASC
- **All-day item order**: `growth` → `teeth` → `vaccine` (`completed` before `scheduled`), sub-sorted by `ID` ASC.
- **Range summary daily averages**: Reuses the exact `/insights` active-days denominator rule:
  - `AvgMilkML = round(sumMilkML / milkDays)` (days where `feeding.TotalML > 0`)
  - `AvgDirectBreastMin = round(sumDirectMin / directDays)` (days where `feeding.DirectBreastMin > 0 || feeding.DirectBreastCount > 0`)
  - `AvgSleepHours = round1(sumSleepMin / 60.0 / sleepDays)` (days where `sleep.TotalMin > 0`)
  - Counting fields (`TotalSolidCount`, `TotalPeeCount`, `TotalPoopCount`, `TotalBathCount`, `TotalMedicineCount`, `GrowthCount`, `VaccineCount`) are exact sums across `[startDate, endDate]`; `MaxTempC` is the maximum temperature across the range (or `null`).

### 5. Frontend Architecture & Mobile-First UX (`/daily`)

- **Route & URL State (`src/routes/_app/daily.tsx` + `src/lib/daily-log.ts`)**:
  - TanStack Router `validateSearch` parses `{ mode?: 'day' | 'range', date?: string, from?: string, to?: string }`:
    - Pure helper `resolveDailyLogRouteState(search, birthDate, today)` normalizes invalid/missing dates, infers `range` when valid `from` + `to` are present, clamps dates `< birthDate` back to `today` (handling baby switches cleanly without error screens), and clamps range presets (`7d`/`14d`/`30d`) to `max(presetStart, birthDate)` for newborns.
    - Pure helper `buildDailyLogSearch` writes clean URLs (`/daily` or `/daily?date=YYYY-MM-DD` for single day; `/daily?from=YYYY-MM-DD&to=YYYY-MM-DD` for range).
- **Query Keys & Cache Invalidation (`src/lib/query-client.ts`, `src/lib/baby-api.ts`)**:
  - Add `babyDailyLogQueryKey(babyId)` prefix (`['baby', babyId, 'daily-log']`) with child keys for log range queries and calendar marker range queries.
  - Extend `invalidateBabyDomain` so mutations in `'records'`, `'vaccines'`, `'vaccines-catalog'`, `'vaccines-clinic'`, and `'baby-profile'` invalidate `babyDailyLogQueryKey(babyId)`.
- **Navigation & Dashboard Integration**:
  - `src/navigation/menu.ts`: Add `{ id: 'daily', title: '每日日志', shortTitle: '日志', url: '/daily', icon: BookOpenText }` (or `CalendarRange`) inside `NAV_GROUPS[0]` (`成长概览`) right after `dashboard`; update `MOBILE_NAV_IDS` to `['dashboard', 'daily', 'feeding', 'sleep']` (keeping `/care` in drawer & dashboard); `CommandPalette` automatically picks up `/daily` from `getVisibleNavGroups`.
  - `src/routes/_app/dashboard.tsx`: Replace static `点击查看明细` text in `DashboardKpiSection` header with `<Link to="/daily">查看今日日志 <ArrowUpRight /></Link>` matching the existing `详细分析` link pattern.
- **Modular UI Components (`src/components/daily-log/`)**:
  - `daily-date-controls.tsx`:
    - Mode segmented switch (`按日查看` / `时间段`).
    - **Single-day controls**: Sticky compact bar (`sticky top-14 z-20 bg-background/95 border-b border-border/70`, strictly zero `backdrop-blur` per `docs/design-system.md`) with `‹` prev button, center date trigger (`12月10日 周四 ▾` opening month `Calendar` inside `PickerShell` — mobile bottom `Drawer` / desktop `Popover`), `›` next button, and conditional `回今天` chip when `selectedDate !== today`; immediately below (scrolling normally with content), a compact 7-day Monday–Sunday week strip (`tabular-nums`, `min-h-11` touch targets) where each date shows activity dot (`bg-primary`) and/or scheduled-vaccine dot (`bg-info`).
    - **Month calendar marker integration**: Reuses `Calendar` with a custom `DayButton` rendering the same crisp 1–2 dots under day numbers; fetches `/daily-log/calendar` for the visible month grid (`startOfWeek(startOfMonth) .. endOfWeek(endOfMonth)`, ≤ 42 days) and caches per `(babyId, start, end)`.
    - **Range controls**: `QuickChip` presets (`近 7 天`, `近 14 天`, `近 30 天`, `自定义`) + two `DatePicker`s (`开始日期`, `结束日期`, `min={baby.birth_date}`, enforcing `<= 90` days with clear inline helper text).
  - `daily-filter-bar.tsx`: 6 multi-select `QuickChip` filters (`全部` / `喂养` / `睡眠` / `护理` / `健康` / `成长与疫苗`) + compact sort toggle (`正序` / `倒序`, defaulting to `asc` chronological).
  - `daily-summary-cards.tsx`:
    - `DaySummaryStrip`: displays date label + `formatBabyAge(baby.birth_date, date)` + conditional metric pills/tiles (milk ml + direct breast min/count, sleep total + night/nap split, diaper pee/poop + bath, max temp with fever tone + medicine count, growth/vaccine counts). Always reflects the full day regardless of category filter selection.
    - `RangeSummaryCard`: compact period overview (`active_days / total_days` active days + active-day daily averages & totals).
  - `daily-event-timeline.tsx`:
    - `AllDayEventsStrip`: conditional section (`当日事项`) rendering growth measurements, teething notes, completed vaccines, and untimed scheduled vaccines.
    - `TimelineEventList`: continuous timeline reusing BabyLog's semantic category dot colors (`bg-feeding`, `bg-sleep`, `bg-care`, `bg-health`, `bg-info` for scheduled vaccine, `bg-warning`/`bg-destructive` for fever temperature / overdue scheduled vaccine), crisp `HH:mm` `tabular-nums` column, cross-midnight sleep badges (`延续前日 21:30 → 06:30 · 当日 6.5h / 共 9h`, `21:30 → 次日 06:30 · 当日 2.5h / 共 9h`), and strictly read-only note rows that clamp long notes (`line-clamp-2`) and toggle expand/collapse in place when tapped.
  - `daily-range-day-card.tsx`: Collapsible day card for multi-day range mode displaying date, age, compact summary metrics, matched item count, expand/collapse chevron, and one-tap `查看当日` button switching into single-day mode for that date. Auto-expansion rule (`shouldAutoExpandRangeDays`): true when `totalDays <= 3` OR total filtered items across the range `<= 20`; otherwise collapsed by default with per-day toggle state.

## Risks / Trade-offs

- **Risk: Replacing `护理` in the 4-tab mobile bottom bar** → Mitigation: Care entry remains one tap away via the central `[+]` button and Dashboard one-tap tiles (pee/poop/bath), care history is visible inside `/daily` itself, and `/care` remains directly accessible in the left mobile drawer and Dashboard `今日护理` KPI card.
- **Risk: 90-day range queries with high-frequency newborn logs (~1,500–2,000 items)** → Mitigation: Server returns only active days and uses existing indexed range queries; client defaults multi-day cards to collapsed summary headers (rendering only ≤ 90 lightweight cards in the DOM until a user expands a specific day), keeping mobile 60fps smooth.
- **Risk: Calendar dot requests when rapidly flipping months** → Mitigation: Query key is scoped per month grid window (`[start, end]`) with TanStack Query caching (`staleTime: 60_000`) and AbortSignal cancellation on rapid navigation.
- **Risk: `audit-api-contract.mjs --strict` or `go-coverage-baseline.json` failure from new package/DTOs** → Mitigation: Every single JSON field in `dailylog` structs is explicitly consumed in runtime components/view-models, `'dailylog'` is added to `audit-api-contract.mjs`, and `"internal/dailylog"` is registered in `go-coverage-baseline.json` alongside thorough unit + integration tests.
