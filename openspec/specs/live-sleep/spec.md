# live-sleep Specification

## Purpose

Persists active sleep and completes it atomically into ordinary sleep records.

## Requirements

### Requirement: Durable active sleep
The system SHALL persist at most one active sleep session per Baby Profile with subtype, start timestamp, note and revision. Baby-owned authenticated endpoints SHALL start, retrieve, correct and cancel sessions. Invalid/future start times and stale revisions SHALL be rejected. Cancellation SHALL create no completed record.

#### Scenario: Start and recover a session
- **WHEN** a parent starts sleep and reconnects after a restart
- **THEN** the same active session is returned, another start is rejected and another baby's session remains independent

#### Scenario: Correct or cancel active sleep
- **WHEN** a parent corrects or cancels with the current revision
- **THEN** the change persists, stale edits fail and cancellation creates no sleep record

### Requirement: Atomic sleep completion
The system SHALL finish a session by atomically creating one regular sleep record using existing interval validation and marking the session completed. Repeated finish SHALL return the original session outcome without recreating deleted records. Invalid intervals or transaction failure SHALL leave the session active. Active durations SHALL not enter completed summaries.

#### Scenario: Two devices finish once
- **WHEN** two devices finish one session or retry after response loss
- **THEN** one completed record exists and the normal cross-midnight summaries count it once

#### Scenario: Reject invalid finish while retaining session
- **WHEN** the end is not after start, exceeds 24 hours or exceeds allowed clock skew
- **THEN** finish fails and the session remains available for correction

### Requirement: Live sleep controls
The web application SHALL show a shared sleep status on dashboard and sleep pages, deriving elapsed time from persisted timestamps. Start/correct/finish/cancel controls SHALL preserve drafts and prevent repeated submissions. Refresh or baby switching SHALL restore the correct baby's state; overlong sessions SHALL ask for correction without truncation.

#### Scenario: Resume after locking the phone
- **WHEN** the app becomes visible after being locked during sleep
- **THEN** elapsed time reflects wall-clock timestamps and completion requires confirming the actual end
