## MODIFIED Requirements

### Requirement: Baby profile retrieval and onboarding status
The system SHALL return the authenticated User's owned and explicitly shared Baby Profiles with access_role ordered by `id ASC` on `GET /api/babies` as `{ "babies": [...] }`, returning an empty array when that User has neither owned nor explicitly shared profiles.

#### Scenario: Retrieve empty profile before onboarding
- **WHEN** User B has no owned or shared Baby Profiles (even if User A already owns profiles) and sends `GET /api/babies`
- **THEN** the server responds with HTTP 200 and `{ "babies": [] }`

#### Scenario: Retrieve existing baby profile
- **WHEN** User A owns two Baby Profiles and User B owns one Baby Profile, and User A sends `GET /api/babies`
- **THEN** the server responds with HTTP 200 containing only User A's two profiles ordered by `id ASC` with `id`, `nickname`, `birth_date`, `gender`, `birth_weight_kg`, `birth_height_cm`, `default_clinic_name`, `created_at`, and `updated_at`

### Requirement: Baby profile update
The system SHALL allow owners and managers to update a Baby Profile on `PUT /api/babies/:babyId` (with optional `tz=<IANA>`) using the same validation rules as creation and tri-state `default_clinic_name` semantics, returning HTTP 404 when `:babyId` is inaccessible; visible babies with insufficient permission return HTTP 403.

#### Scenario: Update existing baby profile
- **WHEN** an authenticated User sends valid updated fields to `PUT /api/babies/:babyId` for their own baby
- **THEN** the server updates the profile in SQLite, refreshes `updated_at`, and responds with HTTP 200 with `{ "baby": ... }`

#### Scenario: Preserve or update default_clinic_name on baby profile update
- **WHEN** an authenticated User sends `PUT /api/babies/:babyId` with `default_clinic_name` omitted, then with `default_clinic_name: "阳光街道社区卫生服务中心"`, and then with `default_clinic_name: ""`
- **THEN** omitting the field preserves the stored value, providing a valid name persists it trimmed, providing an empty string clears it, and exceeding 80 characters responds with HTTP 400

#### Scenario: Reject update before onboarding
- **WHEN** an authenticated User with no matching owned baby sends `PUT /api/babies/:babyId`
- **THEN** the server responds with HTTP 404 and a Chinese error message

#### Scenario: Reject updating another user's baby profile
- **WHEN** User B sends `PUT /api/babies/:babyId` using an unshared `babyId` owned by User A
- **THEN** the server responds with HTTP 404 and a Chinese error message without modifying User A's profile

### Requirement: Hard deletion of a baby profile
The system SHALL provide `DELETE /api/babies/:babyId` to permanently delete an owned Baby Profile (including the User's last remaining profile) and cascade-delete all associated daily records and vaccine doses via database foreign keys, returning HTTP 404 when `:babyId` is inaccessible; visible babies with insufficient permission return HTTP 403.

#### Scenario: Hard-delete an owned baby profile and cascade child records
- **WHEN** an authenticated User with daily records and vaccine doses under `babyId` sends `DELETE /api/babies/:babyId`
- **THEN** the server responds with HTTP 200 and `{ "deleted": true }`, removes the `baby_profiles` row and all dependent rows in `feeding_records`, `sleep_records`, `care_records`, `health_records`, and `vaccine_doses`, and frees one slot toward the 10-baby limit

#### Scenario: Reject deleting another user's baby profile
- **WHEN** User B sends `DELETE /api/babies/:babyId` using an unshared `babyId` owned by User A
- **THEN** the server responds with HTTP 404 and a Chinese error message while leaving User A's Baby Profile and all child records intact
