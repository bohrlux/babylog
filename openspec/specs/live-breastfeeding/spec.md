# Live breastfeeding

## Purpose
Persist active side segments and finish a breastfeeding session exactly once.

## Requirements

### Requirement: Persistent breastfeeding timer
The system SHALL persist at most one active or paused breastfeeding timer per baby. It SHALL record left/right timestamp segments, exclude pauses, reject stale revisions and invalid time order, and preserve timers across database reopen. Cancellation SHALL create no feeding record.

#### Scenario: Switch sides and resume after pauses
- **WHEN** a parent starts, switches sides, pauses and resumes a timer
- **THEN** elapsed time equals the sum of active segments and the same state survives database reopen

#### Scenario: Reject conflicting and inaccessible changes
- **WHEN** another timer starts, a stale revision is changed, or another baby accesses a timer
- **THEN** the operation is rejected without altering the original timer

### Requirement: Atomic breastfeeding completion
The system SHALL finish a timer and create one direct-breastfeeding record atomically. Confirmed left/right minutes SHALL sum to a total between 1 and 180 minutes and determine left/right/both classification. Repeated completion SHALL return the original result, including a removed-record indication. Existing side-frequency statistics and next-side defaults SHALL retain their semantics.

#### Scenario: Finish once and preserve existing statistics
- **WHEN** two requests finish the same timer or a response is lost
- **THEN** only one feeding record contributes to totals and side statistics, and retry never recreates a removed record

### Requirement: Breastfeeding timer controls
The web application SHALL display shared active state, timestamp-derived elapsed time and side allocation, offer switch/pause/resume/cancel actions, and confirm editable left/right minutes before completion. Pending actions SHALL lock controls; uncertain results SHALL be reconciled by refresh or explicit retry.

#### Scenario: Recover after screen suspension
- **WHEN** callbacks pause while the screen is locked or the page reloads
- **THEN** duration is calculated from persisted timestamps, not callback counts
