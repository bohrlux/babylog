# Design: Care Rhythm Thresholds

1. **Migration (`00015_care_rhythm_thresholds.sql`)**: Add `feeding_warn_hours` and `diaper_warn_hours` (`INTEGER NOT NULL DEFAULT 0 CHECK (0..24)`) to `baby_profiles`.
2. **Backend (`baby`)**: Expose `feeding_warn_hours` and `diaper_warn_hours` on `Profile`, optional `*int` on `UpsertInput` (omitted preserves stored value on update; explicit `0` resets via GORM `.Select(...)`; outside `0..24` rejects HTTP 400).
3. **Frontend**:
   - Extend `BabyProfile`, `BabyUpsertInput`, `BabyProfileDraft`, and form helpers in `src/lib/baby.ts`.
   - Render optional threshold fields with quick chips in `BabyProfileFormFields` (`showCareThresholds`) enabled on `/settings`.
   - Extend `buildDashboardKpiCards` in `src/lib/dashboard.ts` with optional `thresholds`, applying `alertTone: 'warning'` and gentle hint text on `今日喂养`/`今日护理` cards when elapsed duration is in `[thresholdHours, 48h)`, and render soft warning card border/tint in `src/routes/_app/dashboard.tsx`.
