# Test Plan: Solid Food Allergen Tracker

## Unit Tests

- `backend/internal/records/validate_test.go`:
  - Verify `validateFeeding` accepts `first_try` + `none`/`watch`/`allergic` on `solid`, rejects invalid `reaction`, and clears `first_try`/`reaction` on `breast`/`formula`.
  - Verify pure `buildSolidsSummaryFromRecords` handles case-insensitive food merging, reaction precedence (`allergic > watch > none > unknown`), 72h observation window boundary, and sorting.

## Integration Tests

- `backend/internal/integration/daily_records_test.go`:
  - `TestRecordsSolidFoodFirstTryAndAllergenSummary`: covers `daily-records / Solid food first-try allergen tracking and unlocked ingredient summary / Persist first-try allergen fields and compute solids summary`.
