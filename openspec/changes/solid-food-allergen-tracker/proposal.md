# Solid Food Allergen Tracker

## Why

When introducing solid foods at 6+ months, caregivers need to track first-try foods, watch for allergic/mild reactions during a 3-day observation window, and review a consolidated list of unlocked ingredients.

## What Changes

- Add optional `first_try` (bool) and `reaction` (`none | watch | allergic | null`) fields to `feeding_records` (`00012_solid_allergen_tracking.sql`), cleared automatically when subtype changes away from `solid`.
- Add `GET /api/babies/:babyId/records/feeding/solids-summary` grouping solid foods per baby with try counts, first/last try timestamps, reaction precedence (`allergic > watch > none > unknown`), and 72-hour observation window status.
- Add first-try & reaction inputs to Quick Record feeding form and render an Unlocked Ingredient Library card on `/feeding`.

## Capabilities

### Modified Capabilities

- `daily-records`: Persist `first_try`/`reaction` on solid feeding records and serve per-baby solid allergen summary alongside feeding UI enhancements.

## Impact

- Database: `backend/internal/database/migrations/00012_solid_allergen_tracking.sql`.
- Backend: `backend/internal/records/{model.go,validate.go,store.go,validate_test.go}`, `backend/internal/httpapi/records_handler.go`, `backend/internal/integration/daily_records_test.go`.
- Frontend: `src/lib/records.ts`, `src/components/quick-record/{codecs/feeding.ts,feeding-fields.tsx}`, `src/components/feeding/solids-allergen-card.tsx`, `src/routes/_app/feeding.tsx`.
