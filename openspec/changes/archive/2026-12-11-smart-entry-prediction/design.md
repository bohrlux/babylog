# Technical Design

## Context

See [proposal.md](proposal.md) for motivation. Currently `records.Store.GetSmartDefaults` (`backend/internal/records/defaults.go`) runs four fixed-limit SQLite queries without timezone or clock awareness (`60` feedings, `20` sleeps, `40` combined temperature+medicine health rows, `30` custom care rows) and returns flat recency/frequency values. This causes fever temperature spikes to linger into normal days, shared `40`-row health scans to evict daily supplement history during fevers, alternating medicines (`维生素 AD` / `维生素 D3`) to remain unpredicted and mis-ordered on `/health`, and Quick Record to ignore time-of-day routines and habitual timestamps.

All prediction logic must remain purely deterministic, zero-configuration, strictly scoped to `:babyId`, and 100% backward-compatible with existing `GET /api/babies/:babyId/records/defaults` JSON fields.

## Goals / Non-Goals

- **Goals**:
  - Extend `GET /api/babies/:babyId/records/defaults` with optional `?tz=<IANA>` (reusing `parseTimezoneQuery`, default `Asia/Shanghai`, rejecting invalid `tz` with HTTP `400`) and additive prediction fields while keeping every existing `SmartDefaults` field semantically unchanged.
  - Keep all statistical inference pure, deterministic, and unit-testable in Go (`backend/internal/records/predict.go`) with zero schema migrations or external dependencies.
  - Provide independent 30-day per-subtype bounded lookbacks and a circular `±2h` rolling local time-of-day window across Health (temperature + medicine), Feeding, Sleep, and Care.
  - Surface predictions cleanly across `QuickRecordDrawer` (high-confidence auto-prefill + reason hint + inline clear, low-confidence chip ranking, subtype-scoped predicted time chips, dynamic temperature/sleep chips, smart default subtype, strict historical/edit/duplicate isolation), `/health`'s one-tap medicine bar, and Dashboard's existing first feeding one-tap tile.
- **Non-Goals**:
  - Manual schedule/reminder configuration UI, push notifications, or new database tables.
  - Modifying Growth (`/growth`), Vaccination (`/vaccines`), Dashboard 4-tile grid layout, or Batch Backfill drawer layout.
  - Re-fetching or overwriting user-edited Quick Record fields when the caregiver manually adjusts time inside the drawer.
  - Auto-prefilling diaper stool consistency or stool color.
  - Aggressive medical synonym guessing (e.g., mapping `伊可新` to `维生素 AD`).

## Decisions

### 1. Timezone-Aware Endpoint & Backward-Compatible Additive DTO Contract

- **Decision**:
  - Update `recordsHandler.getDefaults` to parse optional `?tz=` via existing `parseTimezoneQuery(c)` (`Asia/Shanghai` fallback, HTTP `400` on invalid IANA timezone) and pass `*time.Location` into `Store.GetSmartDefaults(ctx, babyID, loc)`. Use `s.now().In(loc)` as the reference clock so `FakeClock` in integration tests controls time deterministically.
  - Preserve every existing JSON key and value semantics on `SmartDefaults` (`last_milk_ml`, `frequent_milk_ml`, `last_feeding_subtype`, `last_milk_subtype`, `last_breast_mode`, `last_breast_duration_min`, `last_breast_side`, `suggested_breast_side`, `recent_solids`, `suggested_nap_min`, `suggested_night_min`, `last_temperature_c`, `recent_medicines`, `recent_other_titles`).
  - Add additive prediction fields:
    - Shared types: `PredictionConfidence` (`"high" | "low"`), `TimeSuggestion` (`{ recorded_at, label, source: "habit_clock" | "interval" }`).
    - `HealthDefaults`:
      - `suggested_subtype?: "temperature" | "medicine"`, `suggested_subtype_reason?: string`
      - `temperature`: `{ value_c, mode: "fever" | "normal" | "starter", confidence, reason, presets: number[] }`
      - `predicted_medicine?: { name, dosage, confidence, reason, pattern: "cross_day_cycle" | "intraday_alternation" | "time_slot" }`
      - `ranked_medicines`: `[]MedicinePreset` (each with `name`, `dosage`, `taken_today?: bool`, `group_done_today?: bool`)
      - `time_suggestions?: Record<"temperature" | "medicine", TimeSuggestion[]>`
    - `FeedingDefaults`:
      - `suggested_subtype?: "formula" | "breast" | "solid"`, `suggested_subtype_reason?: string`
      - `suggested_milk_ml?: number`, `suggested_milk_reason?: string`
      - `time_slot_frequent_milk_ml?: number[]`
      - `suggested_breast_duration_min`: `number` (median of recent direct feeds, fallback `15`)
      - `predicted_solid?: { food, amount, confidence, reason }`
      - `ranked_solids?: []SolidFoodPreset`
      - `time_suggestions?: Record<"formula" | "breast" | "solid", TimeSuggestion[]>`
    - `SleepDefaults`:
      - `suggested_subtype?: "nap" | "night"`
      - `suggested_duration_min?: number`, `suggested_duration_reason?: string`
      - `nap_duration_presets?: number[]`, `night_duration_presets?: number[]`
    - `CareDefaults`:
      - `suggested_subtype?: "diaper" | "bath" | "other"`, `suggested_subtype_reason?: string`
      - `predicted_other?: { title, confidence, reason }`
      - `ranked_other_titles?: string[]`
      - `time_suggestions?: Record<"diaper" | "bath" | "other", TimeSuggestion[]>`
- **Rationale**: Existing clients and integration assertions (`TestRecordsSmartDefaultsStarterAndEvolution`) remain 100% unbroken while upgraded clients read the new fields with clean fallback to legacy fields.
- **Alternative considered**: Replacing `recent_medicines` or `last_milk_ml` in place. Rejected because changing recency semantics breaks existing API contract tests and blurs "last observed value" vs. "predicted next value".

### 2. Independent 30-Day Per-Subtype Lookbacks & Circular ±2h Rolling Window

- **Decision**:
  - Query each prediction input with an independent 30-day (`now - 30d`) bounded window strictly filtered by `baby_id`:
    - `feeding_records`: latest `120` rows in 30d (falling back to latest `60` unfiltered by age only for legacy fields if 30d is empty, preserving existing fallback semantics).
    - `sleep_records`: latest `60` rows in 30d (with legacy 20-row fallback for `suggested_nap_min` / `suggested_night_min`).
    - `health_records` split into **two separate queries**: `subtype = 'temperature'` (`LIMIT 60`) and `subtype = 'medicine'` (`LIMIT 60`) within 30d (plus legacy fallback query only if 30d is empty so older records still populate legacy `last_temperature_c` / `recent_medicines`).
    - `care_records`: separate bounded queries for `bath` (`LIMIT 40`), `other` (`LIMIT 60`), and `diaper` (`LIMIT 120`, used only for `time_suggestions`—never stool prefill).
  - Compute local time-of-day proximity via circular minute-of-day distance: `circDist(m1, m2) = min(|m1 - m2|, 1440 - |m1 - m2|) <= 120` minutes (`±2h`), smoothly spanning midnight without clock-hour edge cliffs.
- **Rationale**: Separating `temperature` and `medicine` queries eliminates the current bug where 4 days of frequent fever temperature checks push daily Vitamin AD/D3 records out of the shared 40-row limit.

### 3. Deterministic Prediction Algorithms (`backend/internal/records/predict.go`)

- **Medicine Alternation & Routine Prediction**:
  - **Normalization**: `normalizeMedicineKey(name)` removes all Unicode whitespace (`unicode.IsSpace`) and lowercases ASCII/Unicode (`strings.ToLower`). Display `Name` preserves the most recent recorded spelling; `Dosage` uses the most recent non-empty trimmed dosage for that normalized key.
  - **Same-day tracking**: Compute `todayKey` in `loc`; mark any normalized key logged on `todayKey` as `taken_today = true`.
  - **Priority 1 — Intra-day short-interval alternation (24h)**: Collect medicine records within `[now - 24h, now]`. If the tail contains at least 3 strictly alternating entries between 2 distinct normalized keys (`A→B→A`) with consecutive intervals in `[1h, 12h]`, compute median interval `M`. When elapsed time since the latest entry `>= 0.7 * M`, predict the opposite key with `confidence: "high"`, `pattern: "intraday_alternation"`, and concise Chinese reason (`近 24h 交替用药 · 上次用 <lastName>`).
  - **Priority 2 — Cross-day rotation / alternation (AD / D3, A→B→C, A→A→B)**:
    - Group 30-day medicine entries by local calendar date (`YYYY-MM-DD`). Filter out stray/temporary medicines that appear on only 1 distinct day when at least 2 other medicines appear on `>= 2` distinct days (protecting AD/D3 from one-off fever/cough meds).
    - Build the chronological daily sequence of remaining routine medicine keys (one primary entry per active day for candidate rotation analysis; if a day has both a morning routine group and an evening routine med, separate by distinct time clusters / non-overlapping time-of-day groups so evening probiotics do not break morning AD/D3!).
    - Test repeating cycle periods `p ∈ {2, 3}` on the sequence tail (excluding today's entry when inspecting prior days, or including today to detect completion): require at least `p + 1` consecutive tail entries matching `seq[i] == seq[i - p]` with at least 2 distinct keys in the cycle (`p=2`: `>= 3` entries like `A→B→A`; `p=3`: `>= 4` entries like `A→B→C→A` or `A→A→B→A`).
    - Identify `groupKeys` = unique keys in the detected cycle. If ANY key in `groupKeys` is `taken_today`, mark every key in `groupKeys` with `group_done_today = true` and **suppress** cross-day prediction for today.
    - Otherwise, predict `nextKey = cycle[(lastIdx + 1) % p]` (sequential continuation across skipped days!) with `confidence: "high"`, `pattern: "cross_day_cycle"`, reason `上次用 <lastName> · 今日轮到`.
  - **Priority 3 — Daily ±2h time-slot routine**: Among medicine records in the `±2h` window across distinct days (30d), find the top key with `>= 3` hits and `>= 60%` window share that is neither `taken_today` nor `group_done_today`. If found, emit `confidence: "high"`, `pattern: "time_slot"`, reason `此时段常服`.
  - **Low-confidence fallback**: If no high-confidence prediction is due, emit `predicted_medicine: nil` (or `confidence: "low"` only when needed for ordering); frontend never auto-prefills unless `confidence === "high"`.
  - **`ranked_medicines` ordering**: (1) `high`-confidence due medicine first, (2) other un-taken medicines ordered by window relevance then recency, (3) `taken_today` / `group_done_today` medicines demoted to the tail (capped at 5).

- **Temperature Prediction**:
  - Scan 30d temperature records. If any reading in `[now - 24h, now]` has `temperature_c >= 37.3`, set `mode: "fever"`, `value_c = latest.TemperatureC`, `confidence: "high"`, `reason: "发烧观测中 · 参考上次体温"`, and `presets` merging `[latest-0.3, latest, latest+0.3]` (clamped `[35.0, 41.5]`, 1 decimal) with `[37.3, 38.0, 38.5]` deduplicated to 5 ascending values.
  - Otherwise, collect up to latest 15 normal readings (`< 37.3 ℃`) in 30d. If `>= 1` normal readings exist, compute median rounded to `0.1 ℃`: `mode: "normal"`, `confidence: "high"` (if `>= 3` samples, else `"low"`), `reason: "参考近期正常体温"`, and `presets` combining baby's personal normal values (median + most frequent normal) with core fever thresholds `[37.3, 38.0, 38.5]` (filled from `[36.5, 36.8]` to 5 sorted values). If zero normal readings exist, return `mode: "starter"`, `value_c: 36.6`, `presets: [36.5, 36.8, 37.3, 38.0, 38.5]`.

- **Feeding, Sleep, Care & Default Subtypes**:
  - **Feeding**:
    - Within `±2h` rolling window (30d), if `>= 3` milk records exist: compute `suggested_milk_ml` as window mode (tie-break by recency) / median when dominant (`>= 60%` or median of window) and build `time_slot_frequent_milk_ml` (top 3 in window padded by overall frequent/defaults, sorted ascending); emit `suggested_milk_reason` when window value differs meaningfully or is high-confidence (`此时段常喝 X ml`).
    - Compute `suggested_breast_duration_min` as integer median of up to latest 15 direct feeds clamped `[1, 180]` (fallback `15`), preserving `suggested_breast_side` alternation.
    - Rank `ranked_solids` by window frequency + recency; if `solid` subtype has `>= 3` hits and `>= 60%` of window feedings, set `feeding.suggested_subtype = "solid"` (`此时段常吃辅食`). If a single solid food has `>= 3` hits and `>= 60%` of window solids, emit `predicted_solid` with `confidence: "high"`.
  - **Sleep**:
    - Anchor window matching on `ended_at` (Quick Record defaults to "just woke up"). If `>= 3` sleeps in 30d ended within `±2h` of `now` and one subtype (`nap`/`night`) holds `>= 60%` share, set `sleep.suggested_subtype`.
    - For the active subtype, if `>= 3` matching sleeps ended within `±2h` of `now`, compute `suggested_duration_min` via `medianRounded` (`5m` step `[15, 240]` for nap; `15m` step `[120, 720]` for night) with reason `参考近期此时段小睡/夜觉中位数 X 分钟`.
    - Compute `nap_duration_presets` (up to 6 ascending values merging top rounded habitual nap durations with `[30, 45, 60, 90, 120]`) and `night_duration_presets` (merging habitual night durations with `[360, 420, 480, 540]`).
  - **Care**:
    - If `bath` has `>= 3` distinct days in `±2h` window and no bath logged today, set `care.suggested_subtype = "bath"` (`此时段常洗澡`).
    - For `other` care titles, evaluate both `±2h` time-slot hits (`>= 3` hits, `>= 60%` share, not logged today) and periodic multi-day cadence (`>= 3` distinct days, median gap in `[2d, 14d]`, spread within `±40%`, elapsed `>= 85%` of median gap, not logged today) to populate `ranked_other_titles` and high-confidence `predicted_other`. If `care.suggested_subtype` is unset and `predicted_other` is `high` confidence, set `care.suggested_subtype = "other"`.
    - Diaper never sets `stool_consistency` or `stool_color` predictions.
  - **Health `suggested_subtype`**:
    - `temperature.mode == "fever"` → `"temperature"`
    - else if `predicted_medicine != nil && predicted_medicine.Confidence == "high"` → `"medicine"`
    - else if temperature has `>= 3` hits and `>= 60%` share in `±2h` window and was not logged in the last 2h → `"temperature"`
    - else `nil`.

- **Predicted Time Chips (`time_suggestions`, cap 2 per subtype)**:
  - **Habitual clock-time clusters (`source: "habit_clock"`)**: Cluster 30d subtype timestamps by local minute-of-day (greedy/sliding `±30 min` cluster radius). Any cluster covering `>= 3` distinct local days yields its median minute rounded to nearest `15` minutes mapped to today's local date (`YYYY-MM-DD HH:mm` in `loc`). Skip if already logged within `±30 min` today, or if `t > now - 10m`. Label by subtype (`常测` for temp, `常服` for medicine, `常吃` for feeding, `常记` for care).
  - **Stable interval projection (`source: "interval"`)**: Collect consecutive gaps in `[1h, 12h]` among the latest up to 10 records of that subtype (within 7d; for fever temperature, within 48h). When `>= 3` gaps exist and interquartile/median deviation is within `±40%` of median `M`, project `cand = lastAt + M` rounded to nearest `5` minutes. Keep only if `now - 12h <= cand <= now - 10m`. Label `按 <Xh/X分> 间隔`.
  - Deduplicate candidates within `20` minutes (preferring `interval` during active fever and `habit_clock` otherwise), sort newest-first, and cap at **2**.

### 4. Frontend Integration & Isolation Boundaries

- **Query freshness (`src/lib/records.ts`)**: Pass `{ tz: true, signal }` in `useSmartDefaultsQuery` so backend computes local-timezone predictions; existing `staleTime: 30_000` plus mutation invalidations keep predictions current.
- **Draft & Codec Isolation (`src/components/quick-record/codecs/draft.ts` & per-category codecs)**:
  - Define `isLiveTodayCreate = intent.mode === 'create' && !intent.initialAnchor`.
  - **Only when `isLiveTodayCreate === true`**:
    - Apply `suggested_subtype` when `intent.initialSubtype === undefined`.
    - Prefill high-confidence `medicine` (`name` + `dosage`), `solid` (`food` + `amount`), `other` (`careTitle`), time-slot `milk` (`suggested_milk_ml`), fever/normal `temperature` (`temperature.value_c`), and time-slot `sleep` (`suggested_subtype` + `suggested_duration_min`), tracking per-field auto-fill hints (`autoFillReason`) and `autoFilled` flags.
    - Expose subtype-scoped `time_suggestions` in `TimeOffsetPicker` alongside existing `刚刚 / 15分钟前 / 30分钟前 / 1小时前` chips.
  - **When `intent.initialAnchor` is present (historical date group backfill)**:
    - Disable today-dependent `suggested_subtype`, high-confidence text auto-prefill, and today's `time_suggestions`; retain historical date anchoring, relative steppers (`-1h/-15m/+15m/+1h`), generic baselines (normal temperature median, frequent milk, median sleep duration), and sorted quick chips.
  - **When `intent.mode === 'edit' | 'duplicate'`**: Preserve source record fields and existing anchoring strictly untouched.
  - **Clear & Stability Rules**:
    - Auto-filled text fields (`medicineName`, `solidFood`, `careTitle`) display a compact reason hint + inline `清空` button; editing, clearing, or picking another chip immediately clears the auto-fill hint and sets `userTouched = true` so background defaults refetches never overwrite manual input.
    - Switching category/subtype inside the drawer updates the active `time_suggestions` passed to `TimeOffsetPicker`, whereas manually changing date/time never re-fetches or overwrites form fields.
- **`/health` One-Tap Medicine Bar (`src/routes/_app/health.tsx`)**:
  - Extract a pure helper (e.g., `buildHealthOneTapMedicines(defaults)`) consumed by `/health` and covered by L1 Vitest tests.
  - Render up to 3 items from `ranked_medicines` (falling back to `recent_medicines`): if `predicted_medicine?.confidence === 'high'` matches the first item, highlight it with a `建议` badge and display the concise reason hint in the bar header; demoted `taken_today` / `group_done_today` items remain clickable at the tail with a muted `今日已记` tag.
- **Dashboard Adaptive Feeding One-Tap (`src/lib/dashboard.ts`)**:
  - Update `buildAdaptiveFeedingOneTap` to prefer `feeding.suggested_milk_ml ?? feeding.last_milk_ml` and `feeding.suggested_breast_duration_min || feeding.last_breast_duration_min` without changing the 4-tile Dashboard layout or labels.

## Risks / Trade-offs

- **Risk**: Mixed daily supplement routines (e.g., morning AD/D3 alternation + evening daily probiotics) could confuse a naive single-stream cycle detector → **Mitigation**: Partition cross-day medicine rotation analysis by time-of-day cluster / exclude daily-every-day single medicines from multi-drug cycle detection, and cover this exact scenario in unit and integration tests.
- **Risk**: Minor clock skew or stale browser cache around midnight could briefly show yesterday's `taken_today` flag → **Mitigation**: Existing 30-second TanStack Query `staleTime` + immediate invalidation on record writes ensures reopening Quick Record or focusing `/health` fetches fresh local-date state from the server.
- **Risk**: Adding predicted time chips to `TimeOffsetPicker` could crowd 390px mobile viewports → **Mitigation**: Hard cap of 2 predicted time chips, concise labels (`08:00 · 常测`), automatic filtering of redundant `<10m` items, and mandatory 390px mobile light/dark headless screenshot check before merge.
- **Risk**: Historical temperature records older than 30 days might leave legacy `last_temperature_c` empty if only 30d is queried → **Mitigation**: Keep lightweight fallback to latest single record when the 30-day window has zero rows so legacy fields preserve exact backward compatibility.

## Migration Plan

Zero database migrations or config changes required. Deploying the updated binary immediately enables `?tz=` and additive prediction fields on `GET /api/babies/:babyId/records/defaults`; older cached frontend assets ignore unknown JSON keys seamlessly.
