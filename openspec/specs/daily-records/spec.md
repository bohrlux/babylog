# daily-records Specification

## Purpose

Manages authenticated structured persistence, filtering, pagination, editing, deletion, and smart default suggestions for BabyLog daily feeding, sleep, care, and health records.

## Requirements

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

### Requirement: Feeding record CRUD and structured validation
The system SHALL provide `GET /POST /api/babies/:babyId/records/feeding` and `PUT /DELETE /api/babies/:babyId/records/feeding/:id` supporting structured subtypes `breast` (direct breastfeeding with side and duration or bottled breast milk with `amount_ml`), `formula` (with `amount_ml`), and `solid` (with food name and optional amount/acceptance).

#### Scenario: Create direct breastfeeding record
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/feeding` with `subtype: "breast"`, `feeding_mode: "direct"`, `breast_side: "left"`, `duration_min: 15`, and a valid `recorded_at`
- **THEN** the server persists the record in UTC under `:babyId`, responds with HTTP 201, and returns the saved feeding record with its generated `id`

#### Scenario: Create bottled breast milk or formula record
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/feeding` with `subtype: "formula"` (or `subtype: "breast"` with `feeding_mode: "bottle"`) and `amount_ml` between 1 and 1000
- **THEN** the server persists the record with `amount_ml` and responds with HTTP 201

#### Scenario: Create solid food record
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/feeding` with `subtype: "solid"`, non-empty `solid_food`, and optional `solid_amount` and `acceptance` (`like | neutral | dislike`)
- **THEN** the server persists the record and responds with HTTP 201

#### Scenario: Reject invalid feeding payload
- **WHEN** an authenticated User submits `subtype: "formula"` without `amount_ml` or with `amount_ml <= 0`, or submits `subtype: "solid"` with blank `solid_food`
- **THEN** the server responds with HTTP 400 and a Chinese validation message

#### Scenario: Update and delete feeding record
- **WHEN** an authenticated User updates an existing feeding record via `PUT /api/babies/:babyId/records/feeding/:id` and later deletes it via `DELETE /api/babies/:babyId/records/feeding/:id`
- **THEN** the update returns HTTP 200 with updated fields, and the delete returns HTTP 200 and removes the record from subsequent queries

### Requirement: Sleep record CRUD with backfill validation
The system SHALL provide `GET /POST /api/babies/:babyId/records/sleep` and `PUT /DELETE /api/babies/:babyId/records/sleep/:id` for backfilled sleep records with subtype `nap` or `night`, valid `started_at` and `ended_at` (`ended_at > started_at`), and server-computed `duration_min`.

#### Scenario: Create sleep record from start and end times
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/sleep` with `subtype: "nap"`, `started_at`, and `ended_at` 45 minutes later
- **THEN** the server computes `duration_min: 45`, persists the record, and responds with HTTP 201

#### Scenario: Reject invalid sleep time interval
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/sleep` where `ended_at` is earlier than or equal to `started_at`, or duration exceeds 24 hours
- **THEN** the server responds with HTTP 400 and a Chinese error message

### Requirement: Care record CRUD and structured validation
The system SHALL provide `GET /POST /api/babies/:babyId/records/care` and `PUT /DELETE /api/babies/:babyId/records/care/:id` supporting subtypes `diaper` (pee, poop, or both, with optional stool consistency and color when poop is present), `bath`, and `other`.

#### Scenario: Create diaper record with optional stool details
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/care` with `subtype: "diaper"`, `diaper_kind: "poop"`, `stool_consistency: "soft"`, `stool_color: "yellow"`, and a valid `recorded_at`
- **THEN** the server persists the record and responds with HTTP 201

#### Scenario: Create bath or other care record
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/care` with `subtype: "bath"`, or with `subtype: "other"` and non-empty `care_title`
- **THEN** the server persists the record and responds with HTTP 201

#### Scenario: Reject invalid care payload
- **WHEN** an authenticated User submits `subtype: "diaper"` without a valid `diaper_kind`, or submits `subtype: "other"` with blank `care_title`
- **THEN** the server responds with HTTP 400 and a Chinese validation message

### Requirement: Health and growth record CRUD
The system SHALL provide `GET /POST /api/babies/:babyId/records/health` and `PUT /DELETE /api/babies/:babyId/records/health/:id` supporting subtypes `temperature`, `medicine`, `growth`, and `teeth`.

#### Scenario: Create temperature record with fever status classification
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/health` with `subtype: "temperature"` and `temperature_c: 38.6` (within 34.0 to 43.0)
- **THEN** the server persists the record and returns HTTP 201 with `temperature_c: 38.6`

#### Scenario: Create growth record with partial measurements
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/health` with `subtype: "growth"` and at least one positive measurement among `weight_kg`, `height_cm`, and `head_cm`
- **THEN** the server persists the record and responds with HTTP 201

#### Scenario: Reject empty growth or medicine record
- **WHEN** an authenticated User submits `subtype: "growth"` with all measurements omitted, or `subtype: "medicine"` with blank `medicine_name`, or `subtype: "teeth"` with blank `tooth_note`
- **THEN** the server responds with HTTP 400 and a Chinese validation message

### Requirement: Filtered, timezone-scoped listing with pagination and daily subtotals
The system SHALL filter each `/api/babies/:babyId/records/*` list endpoint by `subtype`, local date range (`today | 7d | 30d | all`), IANA `tz` (default `Asia/Shanghai`), and pagination (`limit`, `offset`), returning reverse-chronological records scoped strictly to `:babyId` with local-date subtotals; `/health` SHALL also accept comma-separated valid subtypes and reject invalid or empty tokens with HTTP 400.

#### Scenario: Filter feeding records by subtype and date range
- **WHEN** an authenticated User requests `GET /api/babies/:babyId/records/feeding?subtype=formula&range=7d&tz=Asia/Shanghai&limit=20&offset=0`
- **THEN** the server returns HTTP 200 with matching formula records belonging strictly to `:babyId` within the past 7 local days ordered by `recorded_at DESC`, pagination metadata (`total`, `has_more`), and per-day subtotals

#### Scenario: Filter health records by comma-separated subtype group
- **WHEN** an authenticated User with temperature, medicine, growth, and teeth records requests `GET /api/babies/:babyId/records/health?subtype=temperature,medicine&range=30d&tz=Asia/Shanghai` or `GET /api/babies/:babyId/records/health?subtype=growth,teeth&range=all&tz=Asia/Shanghai`
- **THEN** the server responds with HTTP 200 containing only records belonging to `:babyId` and the requested subtypes, accurate `total` and `has_more` counts, and `daily_summaries` computed solely from the matched subtypes

#### Scenario: Reject invalid or empty token in comma-separated health subtype filter
- **WHEN** a client requests `GET /api/babies/:babyId/records/health?subtype=temperature,unknown` or `GET /api/babies/:babyId/records/health?subtype=growth,`
- **THEN** the server responds with HTTP 400 and a Chinese validation error message

#### Scenario: Reject unknown record ID on update or delete
- **WHEN** an authenticated User calls `PUT` or `DELETE` on `/api/babies/:babyId/records/:category/:id` with a non-existent record ID, a sibling baby's record ID, or another User's record ID
- **THEN** the server responds with HTTP 404 and a Chinese error message without modifying or deleting the target record

### Requirement: Smart defaults endpoint for low-friction entry
The system SHALL provide `GET /api/babies/:babyId/records/defaults` accepting an optional IANA `tz` query parameter (default `Asia/Shanghai`, rejecting invalid `tz` with HTTP 400), returning backward-compatible habit defaults plus additive timezone-aware predictions computed strictly from recent stored records belonging to `:babyId` without cross-baby or cross-user leakage.

#### Scenario: Compute smart defaults from recent history
- **WHEN** an authenticated User with existing feeding, sleep, health, and care records for `:babyId` calls `GET /api/babies/:babyId/records/defaults`
- **THEN** the server responds with HTTP 200 containing habit defaults computed strictly from `:babyId` (latest milk volume, top 3 frequent milk amounts, `last_feeding_subtype`, `last_milk_subtype`, `last_breast_mode`, `last_breast_duration_min`, last direct breastfeeding side and suggested opposite side, deduplicated paired `recent_solids`, median-based `sleep.suggested_nap_min` and `sleep.suggested_night_min`, latest temperature, recent medicines with dosages, and recent custom care titles) alongside additive prediction metadata

#### Scenario: Return sensible starter defaults when history is empty
- **WHEN** an authenticated User with no records yet for `:babyId` (even when other babies or Users have records) calls `GET /api/babies/:babyId/records/defaults`
- **THEN** the server responds with HTTP 200 with starter fallback presets (standard milk options, `last_milk_subtype: "formula"`, `last_breast_mode: "direct"`, `last_breast_duration_min: 15`, `recent_solids: []`, `sleep.suggested_nap_min: 60`, `sleep.suggested_night_min: 480`, and default temperature `36.6` in `starter` mode) without error

#### Scenario: Reject invalid IANA timezone parameter on smart defaults
- **WHEN** an authenticated User calls `GET /api/babies/:babyId/records/defaults?tz=Invalid/Zone`
- **THEN** the server responds with HTTP 400 and a Chinese error message

### Requirement: Atomic batch creation of feeding and care records
The system SHALL provide `POST /api/babies/:babyId/records/batch` accepting `{ feedings, cares }` arrays of standard feeding and care payloads (1 to 20 total items), validating every entry under one server clock before persisting all records in a single database transaction under `:babyId`, and returning HTTP 201 with `{ feedings, cares }` or rolling back completely on any validation failure.

#### Scenario: Create feeding and care records atomically in a single batch
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/batch` with direct breastfeeding, bottled breast milk, formula milk, and a merged `both` diaper record sharing a `recorded_at` and optional note
- **THEN** the server persists all records in one transaction under `:babyId`, responds with HTTP 201 containing 3 `feedings` and 1 `cares` record, and subsequent list, daily summary, smart defaults, and dashboard queries reflect every created record

#### Scenario: Reject empty or oversized batch record payload
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/batch` with zero total items or more than 20 total items
- **THEN** the server responds with HTTP 400 and a Chinese validation error message without persisting any records

#### Scenario: Roll back entire batch when any item fails validation
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/batch` containing a valid feeding entry alongside an invalid care entry or a timestamp more than 5 minutes ahead of server UTC time
- **THEN** the server responds with HTTP 400 and a Chinese validation error message and persists zero records to `feeding_records` or `care_records`

#### Scenario: Reject batch record write for unauthenticated or foreign baby scope
- **WHEN** an unauthenticated client, a User with `must_change_password: true`, or another User submits `POST /api/babies/:babyId/records/batch`
- **THEN** the server responds with HTTP 401, 403, or 404 respectively with a Chinese error message and persists zero records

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

### Requirement: Solid food first-try allergen tracking and unlocked ingredient summary
The system SHALL accept optional `first_try` (bool) and `reaction` (`none | watch | allergic`) on solid feeding writes (clearing both on non-solid subtypes, rejecting invalid reactions with HTTP 400), and provide `GET /api/babies/:babyId/records/feeding/solids-summary` grouping normalized food names with `try_count`, `first_tried_at`, `last_tried_at`, `latest_acceptance`, `reaction_status`, 72h `in_observation`, and aggregate counts.

#### Scenario: Persist first-try allergen fields and compute solids summary
- **WHEN** an authenticated User submits solid feeding records with `first_try: true` and `reaction` (`none | watch | allergic`), later updates one away from `solid`, and queries `GET /api/babies/:babyId/records/feeding/solids-summary`
- **THEN** solid records persist `first_try` and `reaction`, non-solid updates clear them to `false`/`null`, invalid `reaction` returns HTTP 400, and `solids-summary` returns accurate per-food observation status and `unlocked_count`/`watching_count`/`allergic_count` scoped strictly to `:babyId`

### Requirement: First-try allergen fields and unlocked ingredient library UI
The web application SHALL allow toggling `首次尝试` and selecting `排敏观察` status in Quick Record when `subtype === "solid"`, show first-try and reaction badges in feeding rows, and display an Unlocked Ingredient Library card on `/feeding` with status filters and 3-day observation hints.

#### Scenario: Track solid food allergen reaction and review unlocked foods on feeding page
- **WHEN** a caregiver records a solid food marked as `首次尝试` with an observation reaction and navigates to `/feeding`
- **THEN** the web application sends `first_try` and `reaction`, displays status badges on the feeding timeline, and summarizes unlocked, watching, and allergic foods on `/feeding`

### Requirement: Entry Guard near-time duplicate and sleep overlap detection
The system SHALL evaluate Daily Record writes for near-time suspected duplicates within an inclusive ±15 minute window across feeding, care, and health (temperature and medicine) records and for strict interval overlaps across sleep records strictly under `:babyId`, exempting legitimate co-occurring care patterns and skipping `growth` and `teeth` records.

#### Scenario: Flag suspected near-time duplicates across feeding, care, and health
- **WHEN** an authenticated User submits a Daily Record within `±15 minutes` (inclusive, earlier or later) of an existing `:babyId` record matching the same duplicate class (`formula`↔`formula`, `breast/bottle`↔`breast/bottle`, `breast/direct`↔`breast/direct` across any side, same trimmed case-insensitive `solid_food`, overlapping `diaper_kind` where `pee`/`poop`/`both` share pee or poop, `bath`↔`bath`, same trimmed case-insensitive `care_title`, `temperature`↔`temperature`, or same trimmed case-insensitive `medicine_name`) without `?force=true`
- **THEN** the server responds with HTTP 409, `code: "ENTRY_GUARD_WARNING"`, a Chinese summary `error`, and structured duplicate warnings (listing up to 3 closest matches ordered by proximity plus total match count and signed minute delta) without persisting the record

#### Scenario: Allow legitimate co-occurring feeding, care, and health exceptions
- **WHEN** an authenticated User submits a record within `±15 minutes` of an existing `:babyId` record across an exempt pair (`breast/direct`↔`formula`, `breast/direct`↔`breast/bottle`, `breast/bottle`↔`formula`, `solid`↔any milk, distinct `solid_food`, pure `pee`↔pure `poop`, distinct `care_title`, or distinct `medicine_name`), or submits a `growth` or `teeth` record
- **THEN** Entry Guard does not flag a duplicate and the server persists the record immediately with HTTP 201

#### Scenario: Flag strict sleep interval overlap while allowing adjacent non-overlapping sleep
- **WHEN** an authenticated User submits a `sleep` record whose interval strictly overlaps an existing `:babyId` sleep record (`new.started_at < old.ended_at` and `new.ended_at > old.started_at`, across `nap` and `night`), versus submitting an endpoint-touching (`new.started_at == old.ended_at`) or non-overlapping adjacent sleep record (such as resuming sleep 10 minutes after waking)
- **THEN** the overlapping submission returns HTTP 409 with `code: "ENTRY_GUARD_WARNING"` and structured overlap warnings (including overlap minutes and existing interval) without persisting, whereas touching or non-overlapping sleep persists with HTTP 201

### Requirement: Entry Guard numeric outlier detection
The system SHALL evaluate Daily Record numeric fields on feeding, sleep, and temperature writes against baby-scoped historical medians and physiological guardrails, returning HTTP 409 with `code: "ENTRY_GUARD_WARNING"` and structured outlier details when a value is suspiciously abnormal without persisting the record.

#### Scenario: Flag abnormal milk volume and direct breastfeeding duration using baby history and cold-start fallbacks
- **WHEN** an authenticated User submits a bottle milk feed (`formula` or `breast/bottle`) with `amount_ml < 10`, `amount_ml > 300` while `:babyId` has fewer than 5 recent milk records, or `amount_ml > min(350, max(2*M, M+80))` (and always `> 350`) where `M` is the median of `:babyId`'s latest up to 30 milk records, or submits `breast/direct` with `duration_min > 60` (cold start) or `> max(2.5*M, 60)` (when `>= 5` recent direct feeds exist), versus normal low top-up milk (e.g., 30 ml) or brief comfort feeds (e.g., 3 min)
- **THEN** abnormal values return HTTP 409 with `code: "ENTRY_GUARD_WARNING"` and structured outlier details (including observed value and baseline reference) without persisting, while normal low top-ups and brief comfort feeds persist with HTTP 201

#### Scenario: Flag abnormal nap, night sleep, and extreme body temperature values
- **WHEN** an authenticated User submits a `nap` with duration `< 5` or `> 240` minutes, a `night` sleep with duration `< 30` or `> 900` minutes, or a `temperature` `< 35.5` or `>= 40.5` ℃, versus a clinically common fever such as `38.6` ℃
- **THEN** out-of-guardrail durations and extreme temperatures return HTTP 409 with `code: "ENTRY_GUARD_WARNING"` without persisting, whereas `38.6` ℃ does not trigger a numeric outlier warning

### Requirement: Entry Guard soft-confirmation override, edit dirty-field scoping, and atomic batch evaluation
The system SHALL enforce Entry Guard after hard HTTP 400 validation across single create, edit (excluding self and scoping checks to changed fields), and atomic batch create (including intra-batch duplicates), returning all triggered warnings in one HTTP 409 response and allowing confirmed persistence via `?force=true` while still rejecting invalid payloads with HTTP 400.

#### Scenario: Persist confirmed record via force override while still rejecting invalid payloads
- **WHEN** an authenticated User submits a valid record triggering both a near-time duplicate and a numeric outlier, then retries the same request with `?force=true`, and separately submits an invalid payload (such as `amount_ml: 0` or future timestamp beyond clock skew) with `?force=true`
- **THEN** the initial valid request returns HTTP 409 with `code: "ENTRY_GUARD_WARNING"` aggregating all warnings and zero persistence, the `?force=true` retry persists and returns HTTP 201, and the invalid payload still returns HTTP 400 with zero persistence

#### Scenario: Scope edit Entry Guard to exclude self and skip unchanged dimensions
- **WHEN** an authenticated User updates an existing record via `PUT /api/babies/:babyId/records/:category/:id` modifying only non-guard fields (such as `note`, stool attributes, solid acceptance, or medicine dosage) on an existing outlier or near-duplicate record, versus changing timestamp, subtype/identity, or guarded numeric values to collide with another record or become an outlier
- **THEN** editing only non-guard fields succeeds with HTTP 200 without re-triggering Entry Guard and never collides with itself, whereas modifying guarded fields returns HTTP 409 until confirmed with `?force=true`

#### Scenario: Evaluate batch create atomically across persisted records and intra-batch items
- **WHEN** an authenticated User submits `POST /api/babies/:babyId/records/batch` containing a mix of clean items and items that conflict with persisted `:babyId` records, duplicate another item in the same batch, or trigger a numeric outlier, and later retries with `?force=true` (while also verifying sibling baby records do not interfere)
- **THEN** the unforced batch returns HTTP 409 with `code: "ENTRY_GUARD_WARNING"` aggregating per-item warnings and persists zero rows across `feeding_records` and `care_records`, the `?force=true` retry persists all items atomically with HTTP 201, and records belonging to another `:babyId` never trigger warnings

### Requirement: Deterministic medicine alternation and routine prediction
The system SHALL infer next-medicine predictions from an independent 30-day `:babyId` medicine lookback, detecting cross-day rotations (with sequential continuation and same-day group suppression), 24-hour intra-day short-interval alternations, and ±2-hour daily routines using whitespace/case-insensitive name matching, latest non-empty dosage, confidence gating, and today-taken flags.

#### Scenario: Predict next medicine in cross-day alternating or rotating sequence
- **WHEN** `:babyId` has at least 3 consecutive cross-day alternating records (such as `维生素 AD` → `维生素 D3` → `维生素 AD`, tolerating whitespace differences like `维生素AD` and stray one-off medicines, or a 3-item cycle `A→B→C→A`), including when a day was skipped, and no medicine in that rotation group has been logged today in the requested timezone
- **THEN** `GET /api/babies/:babyId/records/defaults?tz=<IANA>` returns a `high`-confidence `health.predicted_medicine` targeting the next medicine in sequence with its latest display spelling, latest non-empty dosage, Chinese reason hint, and places it first in `health.ranked_medicines`

#### Scenario: Suppress same-day repeat prefill while flagging taken medicines
- **WHEN** `:babyId` has an established cross-day `维生素 AD` / `维生素 D3` rotation and has already logged `维生素 AD` today in the requested local timezone
- **THEN** the server does not return `维生素 D3` as a `high`-confidence prefill for today, marks `维生素 AD` with `taken_today: true` and the rotation group with `group_done_today: true`, and demotes those completed-today medicines behind unlogged medicines in `health.ranked_medicines` while keeping `health.recent_medicines` intact

#### Scenario: Predict intra-day short-interval alternation and time-slot routine medicines
- **WHEN** `:babyId` logs short-interval alternating fever medicines within 24 hours (such as `布洛芬` → `对乙酰氨基酚` → `布洛芬`) once at least 70% of the observed median interval has elapsed, or logs a daily time-slot routine medicine at least 3 times within `±2 hours` of the current local time (≥ 60% window share) and has not taken it today
- **THEN** the server returns the corresponding `high`-confidence `health.predicted_medicine` with a Chinese reason hint while keeping below-threshold histories at `low` confidence (ranking chips without claiming high-confidence prefill)

### Requirement: Fever-aware body temperature prediction and dynamic chips
The system SHALL compute body temperature predictions for `:babyId` from an independent 30-day temperature lookback by distinguishing active 24-hour fever monitoring (any reading `>= 37.3 ℃`, predicting the latest reading) from normal baseline checks (median of recent `< 37.3 ℃` readings, falling back to `36.6 ℃`), and returning dynamic temperature quick chips combining personal values with core fever thresholds.

#### Scenario: Use normal temperature baseline when no recent fever occurred
- **WHEN** `:babyId` has recent normal readings around `36.5 ℃` plus an older fever reading of `38.8 ℃` recorded more than 24 hours ago (even when many temperature records exist alongside medicines)
- **THEN** `health.temperature` returns `mode: "normal"`, `value_c: 36.5` (not `38.8`), and dynamic `presets` incorporating the baby's normal values alongside core fever thresholds (`37.3`, `38.0`, `38.5`), while preserving `health.last_temperature_c` for backward compatibility

#### Scenario: Track latest temperature and neighbor presets during active 24-hour fever monitoring
- **WHEN** `:babyId` has a fever reading of `38.6 ℃` recorded within the last 24 hours
- **THEN** `health.temperature` returns `mode: "fever"`, `value_c: 38.6`, a Chinese fever-monitoring reason hint, and dynamic `presets` centered around the recent reading alongside core fever thresholds

### Requirement: Time-of-day habit prediction across feeding, sleep, care, and default subtypes
The system SHALL compute ±2-hour circular rolling time-of-day predictions for `:babyId` across independent 30-day feeding, sleep, and care lookbacks—covering time-slot milk volume, median direct breastfeeding duration, solid food habits, learned nap/night boundaries, time-slot sleep duration medians and presets, custom care cadence (never prefilling stool attributes), and high-confidence default subtypes.

#### Scenario: Predict time-of-day feeding volume, median breast duration, and solid habits
- **WHEN** `:babyId` habitually drinks `120 ml` in daytime and `150 ml` around `21:00`, averages a median `15 min` direct breastfeed despite one `3 min` comfort feed, or eats `高铁米粉` at least 3 times around `12:00` (≥ 60% window share)
- **THEN** querying defaults near `21:00` returns `feeding.suggested_milk_ml: 150` and `feeding.suggested_breast_duration_min: 15`, and querying near `12:00` returns `feeding.suggested_subtype: "solid"` with `high`-confidence `feeding.predicted_solid` and time-slot-ranked solids

#### Scenario: Learn baby sleep boundary, time-slot median duration, and habitual duration chips
- **WHEN** `:babyId` consistently takes `45 min` morning naps around `10:00`, `90 min` afternoon naps around `15:00`, and starts night sleep around `19:30`
- **THEN** querying defaults returns a baby-learned `sleep.suggested_subtype`, a time-slot-specific `sleep.suggested_duration_min` with a Chinese reason hint, and habitual `nap_duration_presets` / `night_duration_presets` rounded to 5/15 minutes

#### Scenario: Predict custom care routines and default subtypes without prefilling stool details
- **WHEN** `:babyId` routinely bathes around `19:30` (not yet bathed today) or logs a recurring custom care title (such as nightly `抚触按摩` or periodic `剪指甲`) and separately has a due morning supplement without recent fever
- **THEN** `care.suggested_subtype` selects `"bath"` near `19:30`, `care.predicted_other` / `care.ranked_other_titles` promote the habitual custom care title without returning any prefilled stool consistency or color, and `health.suggested_subtype` selects `"medicine"` when a routine supplement is due without recent fever (or `"temperature"` during active fever monitoring)

### Requirement: Predicted time chips from habitual clock clusters and stable intervals
The system SHALL return up to 2 high-confidence predicted time suggestions per active daily record subtype in the requested local timezone, derived from 15-minute rounded habitual clock-time clusters and elapsed stable interval projections (last timestamp plus median interval), while filtering out future timestamps and suggestions within 10 minutes of current time.

#### Scenario: Suggest habitual clock-time and elapsed interval time chips per subtype
- **WHEN** `:babyId` routinely records temperature around `08:00` on at least 3 days or logs fever re-checks at a stable 4-hour interval, and defaults are queried after those target moments have passed
- **THEN** `health.time_suggestions["temperature"]` returns up to 2 ordered `TimeSuggestion` items with RFC3339 `recorded_at`, concise Chinese `label`, and `source` (`"habit_clock"` or `"interval"`)

#### Scenario: Filter future timestamps and near-now redundant time suggestions
- **WHEN** a habitual clock-time cluster or interval projection falls after current time `now` or within 10 minutes of `now` in the requested local timezone
- **THEN** the server omits that suggestion from `time_suggestions` so no future or redundant near-now time chips are returned
