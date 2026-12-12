## MODIFIED Requirements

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

## ADDED Requirements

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
