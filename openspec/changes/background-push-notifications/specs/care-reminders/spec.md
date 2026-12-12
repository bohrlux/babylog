## MODIFIED Requirements

### Requirement: Reminder workspace and calendar export
The web application SHALL show today/overdue, upcoming and processed reminders, plan editing and pause controls. Medicine completion SHALL require confirmation of actual time/name/dosage. It SHALL provide calendar export with stable occurrence identity and explicit timezone conversion, link existing vaccine schedules without duplicating them, and explain browser notification limits alongside a shortcut to optional server-side push channels in settings.

#### Scenario: Confirm a reminder and inspect its history
- **WHEN** a parent confirms or skips an occurrence and returns to the list
- **THEN** it appears in processed history; medicine records and dashboard data refresh, while repeat submissions are blocked

#### Scenario: Reach reminders without pending occurrences
- **WHEN** an authenticated caregiver opens the main navigation with no pending reminders
- **THEN** the daily-care group SHALL provide a reminder workspace entry independent of reminder counts
