## ADDED Requirements

### Requirement: Last sleep end timestamp in dashboard summary
The system SHALL return `sleep.last_sleep_ended_at` (the latest completed sleep `ended_at` timestamp in UTC RFC3339, or `null` when no completed sleep exists) in `GET /api/babies/:babyId/dashboard/summary`, scoped strictly to `:babyId` across all dates.

#### Scenario: Return latest completed sleep ended_at across time windows
- **WHEN** an authenticated User requests `GET /api/babies/:babyId/dashboard/summary` before any sleep record, after recording completed sleep across different dates, and after updating or deleting the latest sleep record (while another baby has sleep records)
- **THEN** `sleep.last_sleep_ended_at` returns `null` initially, resolves to the latest `ended_at` for `:babyId` even if it occurred on an earlier day, falls back or resets to `null` after update or deletion, and never leaks sibling baby sleep timestamps

### Requirement: Wake window indicator on dashboard and sleep workspace
The web application SHALL compute and display the live awake duration since `last_sleep_ended_at` alongside a gentle age-based reference wake window on `/dashboard` and `/sleep`, switching to an active-sleep message when a live sleep session is running and showing a neutral prompt when no sleep history exists.

#### Scenario: Show live awake duration and age reference when awake
- **WHEN** a caregiver opens `/dashboard` or `/sleep` for a baby with a completed sleep record and no active live sleep session
- **THEN** the interface renders the elapsed awake time, local wake-up time, and the baby's age-appropriate reference wake window range without overwriting active forms or miscounting future clock skew as negative
