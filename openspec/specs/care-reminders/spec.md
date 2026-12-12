# care-reminders Specification

## Purpose

Manages baby-scoped care reminders and atomic medicine completion.

## Requirements

### Requirement: Baby-scoped reminder plans
The system SHALL provide authenticated baby-owned reminder plans of kind medicine, checkup or custom with title, start date, local time, IANA timezone, optional end date, recurrence once/daily/weekly and paused state. It SHALL bound plan counts and input lengths and reject foreign baby access. Updates SHALL use a revision check and preserve processed occurrences.

#### Scenario: Manage and isolate plans
- **WHEN** a User creates, edits, pauses or resumes a plan under an owned baby
- **THEN** valid changes persist, stale revisions return 409, invalid inputs return 400 and foreign-baby access returns 404 without changes

### Requirement: Bounded timezone-aware occurrences
The system SHALL derive pending occurrences by plan-local calendar dates, preserving wall-clock time across timezone changes. Weekly plans recur on the start weekday. It SHALL expose today, the next seven days, and at most one unprocessed occurrence from the preceding 366 days per active plan, plus bounded processed history. Paused plans SHALL generate no pending entries; DST gaps SHALL omit that date and overlaps SHALL resolve to one occurrence.

#### Scenario: Resume without a backlog burst
- **WHEN** time advances across midnight, DST or a long pause
- **THEN** recurrence follows local dates, processed dates remain excluded and resume does not generate an unbounded backlog

### Requirement: Atomic occurrence handling
The system SHALL process an occurrence as completed or skipped at most once per plan and local date. Completion SHALL validate the current plan revision and scheduled timestamp, require actual time no more than five minutes in the future, and atomically create a Health medicine record only for a confirmed medicine completion. Existing outcomes SHALL remain immutable and retries SHALL return the same result without recreating deleted records.

#### Scenario: Complete medicine once across devices
- **WHEN** two clients complete the same medicine occurrence or retry after response loss
- **THEN** one outcome and one linked health record exist; a conflicting action is rejected and history remains after plan edits

#### Scenario: Reject invalid completion atomically
- **WHEN** actual time, medicine details, schedule identity, revision or ownership is invalid
- **THEN** no outcome or health record is created

### Requirement: Reminder workspace and calendar export
The web application SHALL show today/overdue, upcoming and processed reminders, plan editing and pause controls. Medicine completion SHALL require confirmation of actual time/name/dosage. It SHALL provide calendar export with stable occurrence identity and explicit timezone conversion, link existing vaccine schedules without duplicating them, and explain browser notification limits alongside a shortcut to optional server-side push channels in settings.

#### Scenario: Confirm a reminder and inspect its history
- **WHEN** a parent confirms or skips an occurrence and returns to the list
- **THEN** it appears in processed history; medicine records and dashboard data refresh, while repeat submissions are blocked

#### Scenario: Reach reminders without pending occurrences
- **WHEN** an authenticated caregiver opens the main navigation with no pending reminders
- **THEN** the daily-care group SHALL provide a reminder workspace entry independent of reminder counts
