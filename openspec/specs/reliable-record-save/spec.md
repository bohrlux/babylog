# Reliable record save

## Purpose
Provide durable creation receipts and explicit recovery from uncertain submissions.

Compatibility: legacy POST `/api/babies/:babyId/records/{feeding,sleep,care,health,batch}` endpoints remain supported for existing clients and integrations. The current web application uses durable operations for creation; legacy endpoints retain their existing validation and role checks without operation deduplication.

## Requirements

### Requirement: Durable record save operations
The system SHALL scope save operations to the authenticated account and baby, atomically persist creation and its result, and retain reconciliation for 30 days. Reusing an operation identifier with different input SHALL conflict. Expired identifiers SHALL never create records. Removed results SHALL never be recreated by replay.

#### Scenario: Reconcile a committed creation
- **WHEN** a creation response is lost and the same operation is queried or repeated
- **THEN** the original result is returned without another record, including after database reopen

#### Scenario: Reject conflicting or inaccessible operations
- **WHEN** an identifier is reused with different input or another account or baby queries it
- **THEN** conflicting input is rejected and inaccessible results are not disclosed

#### Scenario: Roll back a failed batch
- **WHEN** any item of a batch is invalid
- **THEN** neither business records nor an operation result are committed

#### Scenario: Prevent expired and removed replay
- **WHEN** an expired operation is submitted or a successful operation references a removed record
- **THEN** expiry requires manual confirmation and removed records are never recreated

### Requirement: Recover uncertain submissions
The web application SHALL preserve submitted input in the current tab, distinguish saving, saved and uncertain outcomes, and reconcile before an explicit retry. It SHALL hide other accounts' submissions and never automatically replay uncertain writes. Editing SHALL retain existing last-successful-write behavior without automatic retry.

#### Scenario: Restore a pending submission
- **WHEN** a response is lost or the tab is refreshed
- **THEN** the authenticated original account can inspect the preserved submission and explicitly reconcile or retry the same operation

#### Scenario: Protect account and draft boundaries
- **WHEN** authentication expires, the account changes, storage fails, or input differs from an uncertain submission
- **THEN** writes pause, other accounts cannot see the draft, and the user receives actionable feedback without silently replacing the uncertain operation
