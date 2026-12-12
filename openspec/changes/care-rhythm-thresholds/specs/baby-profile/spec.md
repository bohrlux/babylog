# baby-profile Specification Delta

## ADDED Requirements

### Requirement: Per-baby care rhythm warning thresholds
The system SHALL store `feeding_warn_hours` and `diaper_warn_hours` (integer `0..24`, default `0` meaning disabled) on each Baby Profile, returning both fields in `GET /api/babies`, `POST /api/babies`, and `PUT /api/babies/:babyId`, preserving stored values when omitted on update, updating or resetting to `0` when specified, and rejecting out-of-range values with HTTP 400.

#### Scenario: Persist, preserve, reset, and validate feeding and diaper thresholds
- **WHEN** an authenticated owner/manager creates a Baby Profile with `feeding_warn_hours: 4`, omits it on a subsequent `PUT /api/babies/:babyId`, updates `diaper_warn_hours: 6`, resets `feeding_warn_hours: 0`, and submits `-1` or `25`
- **THEN** creation persists `4`/`0`, omitting preserves `4`, updating sets `6` and resets `0`, and out-of-range values respond with HTTP 400 without corrupting stored thresholds
