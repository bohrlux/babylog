## ADDED Requirements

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
