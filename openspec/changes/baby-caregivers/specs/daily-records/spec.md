## MODIFIED Requirements

### Requirement: Authenticated access and baby-profile precondition for records
The system MUST require an active User session with `must_change_password: false` and an accessible `:babyId` path parameter for all `/api/babies/:babyId/records/*` endpoints, rejecting unauthenticated requests with HTTP 401, pending-password-change requests with HTTP 403, unknown or unshared `:babyId` with HTTP 404, and enforcing JSON `Content-Type`, request body size limits, and Same-Origin protection on state-changing requests.

#### Scenario: Reject unauthenticated record request
- **WHEN** an unauthenticated client calls any `/api/babies/:babyId/records/*` endpoint
- **THEN** the server responds with HTTP 401 and a Chinese error message

#### Scenario: Reject record write before baby onboarding
- **WHEN** an authenticated User with no accessible Baby Profile calls `POST /api/babies/:babyId/records/feeding`
- **THEN** the server responds with HTTP 404 and a Chinese error message without saving any record

#### Scenario: Reject record access for foreign baby ID
- **WHEN** User B calls `GET` or `POST /api/babies/:babyId/records/feeding` using an unshared `babyId` owned by User A
- **THEN** the server responds with HTTP 404 and a Chinese error message without reading or writing User A's records

#### Scenario: Reject future record timestamp beyond clock skew
- **WHEN** an authenticated User submits a record whose `recorded_at` (or sleep `ended_at`) is more than 5 minutes ahead of server UTC time
- **THEN** the server responds with HTTP 400 and a Chinese error message without saving the record
