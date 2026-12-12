# Design: Solid Food Allergen Tracker

1. **Migration (`00012_solid_allergen_tracking.sql`)**: Add `first_try INTEGER NOT NULL DEFAULT 0 CHECK (first_try IN (0, 1))` and `reaction TEXT CHECK (reaction IS NULL OR reaction IN ('none', 'watch', 'allergic'))` to `feeding_records`.
2. **Backend (`records`)**:
   - Extend `FeedingRecord`, `FeedingInput`, `validateFeeding`, `buildFeedingRecord`, `feedingUpdateCols`, `UpdateFeeding`.
   - `GetSolidsSummary` queries baby's `solid` feeding records ascending by `recorded_at ASC, id ASC`, groups by case-insensitive trimmed `solid_food`, determines `first_tried_at`, precedence `allergic > watch > none > unknown`, `in_observation` (`< 72h` since `first_tried_at` when non-allergic), counts, and priority sorting.
   - Register `GET /feeding/solids-summary` on `/records` router group.
3. **Frontend**:
   - Quick Record `FeedingFields` (`Checkbox` + `label htmlFor` for `firstTry`, `ChoiceCardButton` for `reaction`) + `codecs/feeding.ts` (`feedingFormFromRecord`, `validateAndBuildFeedingSubmission`).
   - `<SolidsAllergenCard />` on `src/routes/_app/feeding.tsx`.
