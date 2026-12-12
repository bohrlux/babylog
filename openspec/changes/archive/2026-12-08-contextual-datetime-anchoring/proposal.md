# Proposal: Contextual Date-Time Anchoring

## Why

When caregivers click「再记一笔」on a historical record row, add a missed entry while reviewing a past date group, backfill historical sleep, continue consecutive entries in Batch Backfill, or customize vaccination schedules, BabyLog's date/time inputs currently reset to the current wall clock (`now`) or scroll to `00:00` / today's month. Anchoring every contextual date/time entry and picker to the triggering record, date group, or schedule context removes repetitive date navigation while preserving one-tap jumps back to `now`.

## What Changes

- **Anchor row-level「再记一笔」to the clicked record's timestamp**:
  - Feeding, care, and health duplication prefill the clicked record's original `recorded_at` with the date/time row expanded by default; sleep duplication prefills the clicked record's original `started_at → ended_at` (retaining subtype, duration, and the one-tap「刚醒（设为现在）」action).
  - Show a non-blocking warning notice when the duplicated draft timestamp still matches the source record exactly.
  - Keep all four category tabs switchable in duplicate mode and carry the source timestamp across categories, while clearing one-off `note` text and retaining structured fields (including `breast_side`).
  - Update the row tooltip from「以当前时间再记一笔相同内容」to「基于该条时间与内容再记一笔」.
- **Adapt `TimeOffsetPicker` for historical / anchored contexts**:
  - Preserve the existing `刚刚 / 15 分钟前 / 30 分钟前 / 1 小时前` chips and collapsed state when creating a new record on today's date.
  - When editing, duplicating, opening from a historical date group, or manually changing the date away from today, display a header「设为现在」action alongside single-row relative stepper chips (`-1小时 / -15分 / +15分 / +1小时`, cross-midnight aware, disabling `+` options that exceed `now`).
- **Add per-day quick entry on grouped daily record lists**:
  - Add a compact「记一笔」button on each `RecordDayGroup` header in `/feeding`, `/sleep`, `/care`, and `/health`, inheriting the active subtype filter tab.
  - Today's group opens at `now`; historical date groups anchor to the latest loaded record's timestamp in that day group (for sleep, anchoring `started_at` to that record's `started_at` and deriving `ended_at` clamped to `now`) with the date/time row expanded.
- **Add smart start/end date linkage in `SleepFields`**:
  - When changing `startDate` or `endDate`, synchronize the opposite date using the prior day offset (`0` or `+1` day, clamped to today) only if leaving it unchanged would make the sleep interval invalid (`<= 0` or `> 24h`), preserving deliberate cross-midnight fixes and keeping time edits untouched.
- **Add contextual scroll/month positioning for empty pickers and Quick → Batch handoff**:
  - Support an optional scroll anchor hint on `TimePicker` when `value` is empty (without pre-selecting a value): Batch Backfill「保存并继续」scrolls to the last submitted time, vaccine appointment time scrolls to `09:00`, and other empty pickers scroll to the current local hour/minute.
  - Support an optional default calendar month on `DatePicker` when `value` is empty: `DoseScheduleEditor` and editable pending doses in `VaccineDetailDrawer` open to the month derived from `birth_date + age_months` (with month-end clamping matching backend rules).
  - Carry the selected `dateStr` and `timeStr` (or sleep `endDate` / `endTime`) when switching from Quick Record create mode into Batch Backfill.

## Capabilities

### New Capabilities

<!-- None: all behavioral changes extend existing web UI capabilities. -->

### Modified Capabilities

- `dashboard-insights`: Add contextual date-time anchoring for daily record lists and Quick Record (row duplication, date-group entry, relative historical time steppers, and sleep date linkage), and extend Batch Backfill with Quick Record date/time inheritance and last-time-anchored empty `TimePicker` scrolling.
- `vaccine-management`: Add age-derived calendar month positioning for empty vaccination schedule `DatePicker` controls and `09:00` empty scroll anchoring for appointment `TimePicker` controls.

## Impact

- **Frontend only** (zero backend Go, REST API, SQLite schema, or `GLOSSARY.md` changes):
  - `src/stores/overlays.ts`
  - `src/lib/time.ts`
  - `src/components/ui/date-picker.tsx`, `src/components/ui/time-picker.tsx`, `src/components/date-time-input-row.tsx`
  - `src/components/record-list-page.tsx`
  - `src/components/quick-record-drawer.tsx`, `src/components/quick-record/time-offset-picker.tsx`, `src/components/quick-record/sleep-fields.tsx`, `src/components/quick-record/codecs/draft.ts`, `src/components/quick-record/codecs/sleep.ts`
  - `src/components/batch-record/batch-record-drawer.tsx`, `src/components/batch-record/batch-time-section.tsx`, `src/components/batch-record/batch-codec.ts`
  - `src/components/vaccines/dose-schedule-editor.tsx`, `src/components/vaccines/vaccine-catalog-drawer.tsx`, `src/components/vaccines/vaccine-detail-drawer.tsx`, `src/components/vaccines/vaccine-batch-drawer.tsx`
- **Out of scope**: `/growth` flat list (no row duplication) and post-vaccination「去记体温」shortcut in `VaccineDetailDrawer` (intentionally targets `now`).
