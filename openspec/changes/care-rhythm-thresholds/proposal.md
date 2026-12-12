# Care Rhythm Thresholds

## Why

Caregivers appreciate a calm visual cue on the dashboard when a baby's feeding or diaper gap exceeds a personalized threshold—without invasive alarms or rigid schedules.

## What Changes

- Add `feeding_warn_hours` and `diaper_warn_hours` (`0..24` hours, `0` = disabled) to `baby_profiles` (`00015_care_rhythm_thresholds.sql`) with tri-state `*int` semantics on `UpsertInput` (omitted preserves stored value, `0` disables, invalid rejects HTTP 400).
- Add threshold inputs and quick chips in `/settings` baby profile form.
- Highlight overdue `今日喂养` / `今日护理` KPI cards gently on `/dashboard` (`alertTone: 'warning'` when gap `>= threshold` and `< 48h`).

## Capabilities

### Modified Capabilities

- `baby-profile`: Store, validate, and return per-baby `feeding_warn_hours` and `diaper_warn_hours`.
- `dashboard-insights`: Gently highlight feeding and diaper KPI cards on `/dashboard` when configured thresholds are exceeded.

## Impact

- Database: `backend/internal/database/migrations/00015_care_rhythm_thresholds.sql`.
- Backend: `backend/internal/baby/{model.go,store.go,baby_test.go}`, `backend/internal/integration/baby_profile_test.go`.
- Frontend: `src/lib/{baby.ts,dashboard.ts}`, `src/components/baby/baby-profile-form-fields.tsx`, `src/components/settings/baby-profile-section.tsx`, `src/routes/_app/dashboard.tsx`.
