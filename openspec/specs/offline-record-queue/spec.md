# Offline record queue

## Purpose
Preserve opt-in local records and synchronize under the original authenticated account.

## Requirements

### Requirement: Device-local offline records
The web application SHALL require explicit opt-in before persisting offline records. It SHALL provide an initialized offline entry for feeding, care, temperature and medicine additions, reuse existing validation, and label entries as local until server confirmation. The queue SHALL allow at most 100 entries and 512 KiB per account for 30 days. Storage failures SHALL preserve visible input.

#### Scenario: Reopen and record offline
- **WHEN** an initialized opted-in device loses connectivity and reopens the offline entry
- **THEN** the last unlocked account can add supported records and recover its queue after reload

#### Scenario: Handle storage and retention limits
- **WHEN** storage is unavailable, full, incompatible or an entry expires
- **THEN** no success is claimed, expired entries stop syncing, and clearing requires confirmation

### Requirement: Account-bound queue synchronization
The web application SHALL reconcile each queued operation before writing and reuse its identity after lost responses. It SHALL serialize synchronization across tabs, authenticate the original account and verify baby access before sending. Logout or account changes SHALL lock local visibility and stop synchronization. Rejected entries MAY be corrected as new operations; uncertain entries SHALL not be edited or automatically assigned new identities.

#### Scenario: Restore connectivity without duplicates
- **WHEN** repeated online events or multiple tabs attempt synchronization
- **THEN** each valid entry creates at most one server record and independent invalid entries do not block the rest

#### Scenario: Pause on account or permission loss
- **WHEN** the original account is unauthenticated or baby access is lost
- **THEN** submission stops for the affected scope and no other account adopts its queue
