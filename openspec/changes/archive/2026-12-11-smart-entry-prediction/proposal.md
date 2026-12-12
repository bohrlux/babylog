# Proposal

## Why

BabyLog's current **Smart Defaults** (`GET /api/babies/:babyId/records/defaults`) rely only on single-latest values, flat frequencies, and fixed lookback counts without local timezone, time-of-day, cadence, or sequence awareness. As a result, a fever recorded days ago still prefills `38.8 ℃` during routine temperature checks, alternating daily supplements such as Vitamin AD and Vitamin D3 leave the medicine input blank while placing yesterday's already-given supplement first on the `/health` one-tap bar, and caregivers who routinely log at habitual clock times or stable intervals still have to adjust timestamps and subtypes manually.

## What Changes

- **Timezone-aware deterministic prediction engine on Smart Defaults (`daily-records`)**:
  - Extend `GET /api/babies/:babyId/records/defaults` with optional IANA `?tz=` query support (default `Asia/Shanghai`, rejecting invalid timezones with HTTP `400`) and strictly backward-compatible additive prediction fields computed from independent 30-day per-subtype lookbacks (preventing fever temperature bursts from evicting daily medication history) and a circular `±2 hour` rolling time-of-day window.
  - Add **medicine alternation and routine prediction**: detect cross-day rotations (`A→B→A→B`, `A→B→C→A`, `A→A→B`) with sequence-based continuation across skipped days, same-day rotation-group suppression (preventing accidental double-dosing), intra-day short-interval alternation during fever care (`≥ 70%` of median interval within 24 hours), `±2h` daily time-slot routines, whitespace/case-insensitive name normalization preserving the latest display spelling and latest non-empty dosage, tolerance of stray temporary medicines, and per-medicine `taken_today` / `group_done_today` status.
  - Add **fever-aware temperature prediction**: distinguish 24-hour active fever monitoring (`≥ 37.3 ℃` → latest temperature + fever-neighbor presets) from normal baseline checks (median of recent `< 37.3 ℃` readings, fallback `36.6 ℃` + baby-personalized presets alongside core fever thresholds `37.3 / 38.0 / 38.5`).
  - Add **time-of-day feeding, sleep, and care predictions plus default subtype selection**: time-slot milk volume and top-3 milk presets, median direct breastfeeding duration (preserving left/right alternation), time-slot solid food ranking and high-confidence prefill, learned baby-specific nap/night boundary and time-slot sleep duration medians with habitual duration chips, custom care (`other`) time-slot/cadence ranking and high-confidence title prefill (strictly keeping diaper default at `pee` and never prefilling stool consistency or color), and high-confidence default `suggested_subtype` per category.
  - Add **predicted time chips**: up to 2 high-confidence time suggestions per active subtype combining 15-minute rounded habitual clock-time clusters and elapsed stable interval projections (`last + interval`), filtering future timestamps and times within 10 minutes of `now`.
- **Context-aware prediction UX across Quick Record, Health one-tap bar, and Dashboard feeding tile (`dashboard-insights`)**:
  - Upgrade `QuickRecordDrawer` in live create mode (today) to prefill high-confidence predictions with concise reason hints and inline clear controls (falling back to ranked quick chips on low confidence), auto-select high-confidence default subtypes only when no explicit subtype was requested, surface subtype-scoped predicted time chips alongside existing offset chips while keeping default timestamps anchored to `now`, render dynamic temperature and sleep duration chips, and isolate historical-anchor (`initialAnchor`), `edit`, and `duplicate` modes from today-scoped predictions.
  - Upgrade `/health`'s top one-tap medicine bar to highlight high-confidence due medicines with a brief reason cue and demote already-logged / completed-rotation-group medicines to the end with a muted `今日已记` marker while keeping them clickable.
  - Reuse upgraded time-slot milk volume and median direct breastfeeding duration inside the existing Dashboard feeding one-tap tile without altering the 4-tile Dashboard layout or Batch Backfill drawer.

## Capabilities

### New Capabilities

### Modified Capabilities

- `daily-records`: Add optional `?tz=` support and deterministic, backward-compatible prediction metadata to `GET /api/babies/:babyId/records/defaults` covering medicine alternation/routines, fever-aware temperature baselines, time-of-day feeding/sleep/care habits, default subtype suggestions, and habitual/interval predicted time chips.
- `dashboard-insights`: Add high-confidence prefill with reason hints and inline clear, predicted time chips, dynamic temperature/sleep chips, smart default subtype selection, historical/edit/duplicate isolation in Quick Record, due/already-taken guidance on `/health`'s one-tap medicine bar, and upgraded feeding defaults reuse on Dashboard's existing feeding one-tap tile.

## Impact

- **Database**: None (zero schema migrations; queries existing `feeding_records`, `sleep_records`, `care_records`, and `health_records` tables strictly scoped by `baby_id`).
- **Backend**: Adds pure prediction logic under `backend/internal/records/` (`predict.go`, `predict_test.go`), updates `backend/internal/records/{model,defaults}.go`, `backend/internal/httpapi/records_handler.go`, `backend/internal/integration/daily_records_test.go`, and `docs/testing-guide.md`.
- **Frontend**: Updates `src/lib/records.ts` (pass `tz: true` on `useSmartDefaultsQuery` and additive prediction types), `src/lib/record-codecs.ts`, `src/lib/dashboard.ts`, `src/components/quick-record/codecs/{draft,health,feeding,sleep,care}.ts`, `src/components/quick-record/{health,feeding,sleep,care}-fields.tsx`, `src/components/quick-record/time-offset-picker.tsx`, `src/components/quick-record-drawer.tsx`, `src/routes/_app/health.tsx`, and frontend L1 tests in `tests/codecs/` and `tests/lib/`.
- **Docs**: Updates `GLOSSARY.md` (`Smart Defaults` definition) if warranted to reflect time-aware and sequence-aware predictions.
