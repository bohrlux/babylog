# Care handoff

## Purpose
Provide a permission-scoped summary of confirmed care and current tasks for caregiver handoff.

## Requirements

### Requirement: Windowed care handoff
The system SHALL return all confirmed feeding, medicine and diaper records within an inclusive start-to-current-time window, supporting 12 hours, 24 hours or an explicit start within seven days. It SHALL include attribution, the active sleep and pending reminders due within the next 24 hours, separately from completed records. Local drafts SHALL never appear. An oversized window result SHALL fail explicitly rather than truncate silently.

#### Scenario: Aggregate the exact window
- **WHEN** records span midnight and include items before, at and after the requested boundaries
- **THEN** every in-window confirmed item appears exactly once and no out-of-window or future item appears

#### Scenario: Reflect corrections and access changes
- **WHEN** a caregiver edits a source record, handles a reminder, ends sleep or loses access
- **THEN** a subsequent handoff reflects the persisted change or rejects access without disclosing the prior data

### Requirement: Handoff interface
The web application SHALL show local timezone, selected window and last successful update, provide 12-hour, 24-hour and explicit-start controls, separate active sleep and pending reminders from confirmed events, and provide source-record details and role-appropriate actions. Empty windows SHALL explicitly say no records; failed refreshes SHALL expose a retry action.

#### Scenario: Navigate and refresh a handoff
- **WHEN** a caregiver selects a window and opens an event
- **THEN** its source details and attribution are visible, authorized editing is available, and successful changes refresh the summary
