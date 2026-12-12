# Spec Delta

## ADDED Requirements

### Requirement: Contextual date-time anchoring for daily record lists and Quick Record
The web application SHALL anchor contextual daily record duplication and date-group quick entry to the clicked row or day group's timestamp, adapt Quick Record time offsets to relative steppers on historical dates, and synchronize sleep start/end dates when changing one date would invalidate the interval.

#### Scenario: Duplicate a historical feeding, care, or health record anchored to its timestamp
- **WHEN** an authenticated User clicks「再记一笔」on a historical feeding, care, or health record row
- **THEN** the Quick Record drawer prefills the row's structured fields (retaining `breast_side` while clearing `note`), anchors date and time to the clicked record's `recorded_at`, expands the date/time input row by default, displays a non-blocking warning while the timestamp still matches the source record, and hides the Batch Backfill switch banner

#### Scenario: Duplicate a historical sleep record and carry anchor time across category tabs
- **WHEN** an authenticated User clicks「再记一笔」on a historical sleep record row and optionally switches between the four Quick Record category tabs
- **THEN** the Quick Record drawer prefills the clicked sleep record's original `started_at` and `ended_at` (preserving subtype, duration, and the one-tap「刚醒（设为现在）」action), clears `note`, displays a non-blocking warning while the interval matches the source record, and carries the anchored timestamp consistently when switching across feeding, sleep, care, and health tabs

#### Scenario: Add a record from a historical date group header
- **WHEN** an authenticated User clicks the compact「记一笔」action on a historical date group header in `/feeding`, `/sleep`, `/care`, or `/health`
- **THEN** the Quick Record drawer opens in create mode inheriting the active subtype filter tab, anchors to the latest loaded record's timestamp in that day group (for sleep, setting `started_at` to that record's `started_at` and deriving `ended_at` clamped to now), and expands the date/time input row by default; clicking today's group header opens at the current time with the default collapsed state

#### Scenario: Adjust historical Quick Record timestamps with relative steppers and sleep date linkage
- **WHEN** an authenticated User edits or duplicates a record, opens Quick Record from a historical date group, or manually selects a non-today date, and adjusts timestamps via Quick Record time chips or sleep start/end date pickers
- **THEN** the time offset picker offers a header「设为现在」action and relative stepper chips (`-1小时`, `-15分`, `+15分`, `+1小时`, crossing midnight automatically and disabling `+` options that exceed now), while changing a sleep start or end date preserves the prior day offset (clamped to today) only when leaving the opposite date unchanged would make the interval invalid (`<= 0` or `> 24h`) without overriding deliberate valid cross-midnight edits

## MODIFIED Requirements

### Requirement: Batch backfill drawer for feeding and care records
The web application SHALL provide a dedicated Batch Backfill drawer accessible from the dashboard, `/feeding`, `/care`, Quick Record create mode (inheriting its selected date/time), and Command Palette, letting caregivers fill feeding and diaper items for one timestamp, continue consecutively with sticky date, relative time chips, and last-time-anchored empty time scrolling, and undo session batches.

#### Scenario: Submit selected feeding and care items at one time point and skip untouched items
- **WHEN** an authenticated User opens the Batch Backfill drawer, selects a date and time, fills direct breastfeeding and formula milk while toggling both pee and poop (with optional stool details) and leaving bottled breast milk blank, and submits
- **THEN** the client sends a single `POST /api/babies/:babyId/records/batch` request containing the filled feeding items and one merged `diaper_kind: "both"` care item (applying any optional shared note to each created item), skips untouched items, and refreshes record lists, smart defaults, and dashboard queries

#### Scenario: Continue consecutive time points with sticky date, relative time chips, and session undo
- **WHEN** an authenticated User clicks `保存并继续` in the Batch Backfill drawer after submitting a time point and opens the cleared time picker
- **THEN** the drawer stays open, preserves the submitted date, clears the time input while scrolling the empty time picker near the last submitted time without pre-selecting a value, offers valid relative jump chips (`-3h`, `-2h`, `+2h`, `+3h`) derived from the last submitted time, resets the five item inputs and note, displays a non-blocking warning if a previously submitted session timestamp is chosen again, and records the batch in a collapsible session log supporting one-tap undo via existing delete endpoints

#### Scenario: Inherit selected date and time when switching from Quick Record to Batch Backfill
- **WHEN** an authenticated User opens Quick Record in create mode (including from a historical date group header), optionally adjusts the date/time, and clicks the top「批量补录」switch button
- **THEN** the Batch Backfill drawer opens prefilled with Quick Record's currently selected date and time (or wake-up `endDate` and `endTime` when switching from the sleep category) instead of resetting to today's current clock
