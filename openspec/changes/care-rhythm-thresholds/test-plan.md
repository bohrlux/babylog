# Test Plan: Care Rhythm Thresholds

## Unit Tests

- `backend/internal/baby/baby_test.go`: verifies threshold validation (`0..24`, rejects `< 0` and `> 24`).

## Integration Tests

- `backend/internal/integration/baby_profile_test.go`:
  - `TestBabyProfileCareRhythmThresholds`: covers `baby-profile / Per-baby care rhythm warning thresholds / Persist, preserve, reset, and validate feeding and diaper thresholds`.
