# Baby caregivers

## Purpose
Share individual babies through explicit role grants and preserve authentic record attribution.

## Requirements

### Requirement: Per-baby invitations
The system SHALL target invitations to an existing User and one Baby Profile, expire them after seven days, and grant manager, recorder or viewer access only on acceptance. Only the target may accept. Cancelled, expired or revoked grants SHALL not be restored by replay. Original ownership SHALL survive migration and remain non-removable.

#### Scenario: Accept and revoke an invitation
- **WHEN** a named User accepts an invitation and later loses access
- **THEN** only the invited baby is shared and replaying the old acceptance cannot restore access

#### Scenario: Reject invalid invitation use
- **WHEN** another User accepts, an invitation expires or is cancelled, or its inviter loses management permission
- **THEN** no new permission is granted

### Requirement: Caregiver permissions
The system SHALL permit viewers to read and export, recorders to also maintain care records, vaccines, reminders and timers, and managers to also manage the profile and caregivers. Only the original owner may delete the baby. Every baby endpoint SHALL enforce current access; Administrator status alone SHALL confer no access. Revocation SHALL block subsequent writes and save replays.

#### Scenario: Enforce the permission matrix
- **WHEN** caregivers invoke read, create, edit, delete, export, timer, reminder or management endpoints
- **THEN** allowed roles succeed and forbidden calls leave no changed business rows

### Requirement: Record attribution
The system SHALL derive new records' creator and last editor from the authenticated User, preserving names and timestamps. Existing records SHALL keep unknown creation attribution; editing them may add known editor information. Timer and reminder generated records SHALL use the confirming User.

#### Scenario: Attribute creation and editing
- **WHEN** two caregivers create and edit records including a historical record
- **THEN** readback shows the true creator/editor and never fabricates the historical creator

### Requirement: Caregiver management interface
The web application SHALL provide per-baby invitation management, a personal invitation inbox, role feedback, and attribution in record lists. It SHALL clear inaccessible baby caches and close affected forms after access loss, and stop local pending writes without transferring them to another account.

#### Scenario: Refresh after permission loss
- **WHEN** a response or refreshed baby list reveals revoked access
- **THEN** inaccessible data and forms disappear and the original account's local queue stops submitting

#### Scenario: Show baby deletion only to the owner
- **WHEN** a caregiver opens the baby profile settings
- **THEN** the application SHALL render the deletion warning region, separator and action only for the original owner

#### Scenario: Keep viewer care controls read-only
- **WHEN** a viewer opens records, sleep, breastfeeding or reminders
- **THEN** record writes, timer actions and reminder creation, editing, pausing and completion SHALL be hidden or disabled, while reading, refreshing and export remain available
- **AND** a transition to read-only access SHALL close affected timer and reminder edit forms and prevent their submission
