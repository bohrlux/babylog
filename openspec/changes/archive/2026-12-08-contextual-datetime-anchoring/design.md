# Technical Design: Contextual Date-Time Anchoring

## Context

See [proposal.md](./proposal.md) for motivation and [specs/](./specs/) for behavioral requirements. All changes live strictly in the frontend React/TypeScript layer: existing backend REST endpoints, validation bounds, and SQLite tables already support historical timestamps, batch creation, and custom/optional vaccine schedules without modification.

## Goals / Non-Goals

**Goals:**
- Converge contextual date/time anchoring across `QuickRecordDrawer`, `RecordListPage`, `BatchRecordDrawer`, `TimeOffsetPicker`, `SleepFields`, `DatePicker`, `TimePicker`, and vaccination drawers through small, testable pure TS helpers.
- Prevent asynchronous `SmartDefaults` query arrivals from clobbering historical anchors in create mode.
- Keep `DatePicker` and `TimePicker` empty-state positioning purely visual (scrolling/month positioning without pre-selecting or mutating controlled `""` values).

**Non-Goals:**
- No backend Go, API payload, or database changes.
- No changes to `/growth` list actions or `VaccineDetailDrawer`'s post-vaccination「去记体温」shortcut.
- No new persistent user preferences or ADR/glossary additions (these are easily reversible UI interaction defaults).

## Decisions

### 1. Overlay Store Contextual Anchor Payloads (`src/stores/overlays.ts`)
- **Decision**:
  - Extend `QuickRecordIntent` (`mode: 'create'`) with optional `initialAnchor?: { readonly dateStr: string; readonly timeStr: string }`. Opening from a historical `RecordDayGroup` passes `{ dateStr, timeStr }` derived from the group's latest loaded record; opening from today's group or global entry points omits `initialAnchor`.
  - Extend `openBatchRecord(initialDateTime?: { readonly dateStr: string; readonly timeStr: string })` and store `batchInitialDateTime` on `useOverlayStore` (cleared in `resetBabyScoped` / `resetAll`).
- **Rationale**: Keeps all cross-drawer handoffs in the single existing global overlay store (`useOverlayStore`) with automatic baby-switch and logout cleanup.
- **Alternative considered**: Passing dates through URL query parameters. Rejected because drawers are transient overlays, not shareable route states.

### 2. Unified Duplicate & Day-Group Anchor Initialization (`src/components/quick-record/codecs/draft.ts` & `sleep.ts`)
- **Decision**:
  - Introduce a pure helper `createAnchoredSleepForm(anchorDate, initialSubtype, defaults, mode, now)` supporting two anchor modes:
    - `'end'` (default, used for normal create & switching to Sleep from a non-sleep duplicate): `ended_at = anchorDate`, `started_at = anchorDate - suggestedMin`.
    - `'start'` (used when opening Sleep from a historical date group header): `started_at = anchorDate` (guaranteed on `dateKey`), `ended_at = min(anchorDate + suggestedMin, now)` so the new sleep entry lands inside that day group and never exceeds `now`.
  - In `createQuickRecordDraft`:
    - For `mode: 'duplicate'`, anchor `feeding`/`care`/`health` to `parseISO(target.record.recorded_at)`, anchor `sleep` to original `started_at → ended_at` via `sleepFormFromRecord(target.record, now, true)`, initialize the inactive category tabs against the same anchor (`ended_at` for sleep → other tabs; `recorded_at` for other tabs → sleep), and set `note: ''`.
    - In `applySmartDefaultsToDraft`, re-derive `sleep` using `intent.initialAnchor` (when present) rather than hardcoded `now`, eliminating the race where late-arriving `SmartDefaults` overwrites a historical day-group sleep anchor back to today.
  - Export a pure helper `isDuplicateMatchingSourceTime(draft, intent): boolean` to drive the non-blocking duplicate-timestamp warning banner in `QuickRecordDrawer`.
- **Alternative considered**: Hiding the 4 category tabs in `duplicate` mode. Rejected because switching tabs while keeping the row's historical timestamp lets caregivers log a co-occurring care/feeding entry at the exact same historical time without reopening another drawer.

### 3. Adaptive `TimeOffsetPicker` & Pure Minute-Shift Helper (`src/components/quick-record/time-offset-picker.tsx` & `src/lib/time.ts`)
- **Decision**:
  - Switch `TimeOffsetPicker` into anchored/historical stepper mode whenever `anchored` is `true` (`edit`, `duplicate`, or `create` with `initialAnchor`) **or** `dateStr !== todayMaxDate`.
  - In anchored/historical mode: render a compact「设为现在」button in the picker header alongside the expand/collapse toggle, and render 4 single-row stepper chips (`-1小时`, `-15分`, `+15分`, `+1小时`) powered by a pure `shiftLocalDateTimeByMinutes(dateStr, timeStr, deltaMin)` helper in `src/lib/time.ts`.
  - Disable (rather than hide) `+15分` / `+1小时` when the shifted result would exceed `now` so button layout remains stationary during rapid taps.
  - Include `duplicate` target record ID and `initialAnchor` key in `TimeOffsetPicker`'s `resetKey` so switching between records resets expanded state reliably.

### 4. Smart Sleep Start/End Date Linkage (`src/components/quick-record/codecs/sleep.ts` & `sleep-fields.tsx`)
- **Decision**:
  - Extract a pure function `applySleepDateChange(state, field, nextDate, maxDate)` in `sleep.ts`:
    1. Evaluate the candidate interval with only `[field]: nextDate`.
    2. If the candidate duration is already valid (`1 <= durationMin <= 1440`) and `endDate <= maxDate`, return `{ [field]: nextDate }` unchanged (preserving deliberate cross-midnight fixes like moving `endDate` to the next day).
    3. Otherwise compute the preserved day offset (`0` or `+1` day from existing dates when valid, falling back to `startTime < endTime ? 0 : 1`), shift the opposite date accordingly, and clamp `endDate` to `maxDate` (shifting `startDate` back by the same offset if clamping collapses the interval).
  - Time edits (`startTime` / `endTime`) never mutate dates implicitly.
- **Alternative considered**: Unconditionally preserving the prior day offset on every date edit. Rejected because fixing an invalid same-day night sleep (`22:00 → 06:00` on day N) by changing `endDate` to day N+1 would shift `startDate` to day N+1 and re-break the interval.

### 5. Non-Selecting Empty Anchors for `DatePicker` & `TimePicker` (`src/components/ui/`, `src/lib/time.ts`)
- **Decision**:
  - **`TimePicker`**: Add optional `defaultScrollTime?: string` (`HH:mm`). When `value` is empty (`parsed === undefined`), resolve `scrollAnchor = parseLocalTimeKey(defaultScrollTime) ?? currentLocalTime` and mark matching hour/minute items with `data-scroll-target="true"` (leaving `data-active` strictly for selected `parsed` values). `scrollColumnToTarget` centers `[data-active="true"] ?? [data-scroll-target="true"]`. Clicking a minute first while empty initializes the hour to `scrollAnchor.hour`.
  - **`DatePicker`**: Add optional `defaultMonth?: string` (`YYYY-MM-DD`). Extend `resolveInitialCalendarMonth(selectedDate, min, max, now, fallbackDate)` in `src/lib/time.ts` to prefer `selectedDate`, then `fallbackDate` (clamped to `[min, max]`), then `now` (clamped to `[min, max]`).
  - **Month-end clamping helper**: Add `addCalendarMonthsClamped(dateKey, months)` in `src/lib/time.ts` matching `backend/internal/vaccines/schedule.go`'s `addCalendarMonthsClamped` (`2026-01-31 + 1m -> 2026-02-28`), used by `DoseScheduleEditor` (fed `birthDate` from `useActiveBaby()`) and `VaccineDetailDrawer` (live-previewing default due date when editing `ageMonths` on a deletable pending dose).
  - Pass `timeDefaultScrollTime={lastSubmittedTimeStr ?? undefined}` in `BatchTimeSection`, and `timeDefaultScrollTime="09:00"` in `VaccineDetailDrawer` and `VaccineBatchDrawer`.

## Risks / Trade-offs

- **Clock drift while Quick Record stays open** → Re-evaluate `now` when clicking「设为现在」or checking `+15分`/`+1小时` disabled state on render/interaction, matching existing `BatchRecordDrawer` behavior.
- **`TimePicker` scroll timing inside Base UI Popover / mobile Drawer** → Base UI mounts portal content on `open`; keeping `requestAnimationFrame` scroll centering on `[open, isMobile]` and ensuring `resolvePopoverInitialFocus` falls back to `[data-active="true"] ?? [data-scroll-target="true"] ?? true` prevents focus from pulling the hour column back to `00` on desktop.
- **Day-group header density on 390px viewports** → Keep the day-group「记一笔」trigger to a single compact ghost/outline button positioned cleanly with `flex-wrap` next to the date heading and summary text, verified via 390px light/dark headless screenshots.
