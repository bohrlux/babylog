# health-visit-summary Specification

## Purpose

Provides a focused clinical visit summary aggregating recent fever trends, medicine dosing elapsed time, 3-day feeding/excretion counts, and latest body weight scoped strictly to a single Baby Profile.

## ADDED Requirements

### Requirement: Authenticated access and parameter validation for visit summary
The system MUST require an active User session (`must_change_password: false`) and accessible `:babyId` for `GET /api/babies/:babyId/health/visit-summary`, allow all caregiver roles (`owner`, `manager`, `recorder`, `viewer`) read-only access, validate `tz=<IANA>` and `hours` (`24`, `48`, `72`, `168`; default `72`), and return HTTP 400 on invalid parameters or HTTP 404 on unknown/foreign babies.

#### Scenario: Reject invalid hours parameter and unauthorized visit summary requests
- **WHEN** an unauthenticated client requests `/api/babies/:babyId/health/visit-summary`, or User B requests User A's baby, or an authenticated User requests `?hours=36` or `?tz=Invalid/Zone`
- **THEN** the server returns HTTP 401 for unauthenticated access, HTTP 404 for User A's baby, and HTTP 400 with a Chinese error message for invalid `hours` or `tz`

### Requirement: Aggregate temperature trend, medicine elapsed intervals, 3-day intake, and latest weight
The system SHALL return temperature readings inside `[now - hours, now]` (ascending), peak temperature and fever count (`>= 37.3`), medicine logs inside the window (descending), per-medicine latest record with non-negative `elapsed_min`, 3-day local daily intake/diaper/abnormal-stool counts (today and preceding 2 days descending), and latest weight with birth-weight fallback (`latest_weight_at: null`).

#### Scenario: Compute visit summary across 72h window, medicine intervals, 3-day care, and weight fallback
- **WHEN** `:babyId` has multiple temperature and medicine records across `hours=72`, feeding/diaper records (including watery/abnormal stool) across the last 3 local days, and either a growth weight or birth-weight fallback
- **THEN** `GET /api/babies/:babyId/health/visit-summary?hours=72&tz=Asia/Shanghai` returns peak temperature, `fever_count`, grouped `medicine_latest` with accurate `elapsed_min`, 3 local `daily_intake` buckets in reverse date order, and resolved `latest_weight_kg` scoped strictly to `:babyId`

### Requirement: Printable and exportable sick visit summary view
The web application SHALL provide a `/visit-summary` view linked from `/health` supporting window switching (`24h`, `48h`, `72h`, `7天`), a temperature trend chart, per-medicine elapsed interval hints with a clear medical disclaimer, 3-day intake/excretion summary table, print layout (`window.print()`), plain-text copy, and 2x PNG card export.

#### Scenario: Render, print, copy, and export sick visit summary card
- **WHEN** an authenticated User opens `/visit-summary` from `/health` and switches the observation window
- **THEN** the web application fetches the summary for the chosen window, renders the temperature chart, medicine elapsed times with non-medical-advice disclaimer, and 3-day intake table, and enables browser printing, text copy, and PNG download
