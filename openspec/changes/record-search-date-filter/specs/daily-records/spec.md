## ADDED Requirements

### Requirement: Keyword search and custom date range filtering for record lists
The system SHALL support optional `q` (up to 80 runes, matching notes and category text fields with escaped SQL LIKE wildcards) and inclusive local `start`/`end` (`YYYY-MM-DD`, up to 366 days, mutually exclusive with `range`) on `/api/babies/:babyId/records/*` list endpoints, applying both filters consistently to items and `daily_summaries`, and rejecting invalid parameters with HTTP 400.

#### Scenario: Filter records by keyword across note and category text fields
- **WHEN** an authenticated User requests `/api/babies/:babyId/records/*` with `q` matching a note, solid food, custom care title, medicine name/dosage, or tooth note (including literal `%` or `_`)
- **THEN** the server returns HTTP 200 with only matching `:babyId` records and matching `daily_summaries`, escaping SQL LIKE wildcards literally

#### Scenario: Filter records by custom inclusive local date range
- **WHEN** an authenticated User requests `/api/babies/:babyId/records/*` with `start`, `end`, and `tz=Asia/Shanghai` without `range`
- **THEN** the server returns HTTP 200 with records intersecting the inclusive local `[start, end]` window and accurate `daily_summaries`

#### Scenario: Reject invalid keyword or custom date range parameters
- **WHEN** a client combines `range` with `start`/`end`, omits one bound, submits invalid/reversed dates, exceeds 366 days, or sends `q` over 80 runes
- **THEN** the server responds with HTTP 400 and a Chinese validation message

### Requirement: Search input and custom date filter controls in record lists
The web application SHALL provide a debounced keyword search input with quick clear, a custom inclusive start/end date range selector, and a filter reset action on empty results inside record list pages.

#### Scenario: Search records by keyword and filter by custom date range
- **WHEN** a caregiver enters a keyword or selects a custom start and end date in a record list page
- **THEN** the list queries `/api/babies/:babyId/records/*` with the active filters, warns locally on invalid ranges, and offers a one-tap filter reset when no records match
