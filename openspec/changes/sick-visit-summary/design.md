# Design: Sick Visit Summary

1. **Backend Aggregation (`records/visit_summary.go`)**:
   - `BuildVisitSummary` resolves `hours` (`"" -> 72`, allowed `24|48|72|168`), queries `health_records` inside `[now - hours, now]` for `temperature` (ordered `recorded_at ASC, id ASC`) and `medicine` (ordered `recorded_at DESC, id DESC`), calculates `peak_temp_c` / `peak_temp_at` / `fever_count` (`>= 37.3`), groups medicines case-insensitively on trimmed `medicine_name` preserving the newest entry's display casing and clamping `elapsed_min` at `>= 0`.
   - Computes 3 consecutive local calendar days (`today`, `today-1`, `today-2` ordered descending) over `[day2Start, todayEnd)` in `loc`, reusing record accumulation logic for `total_ml`, `direct_breast_count`, `solid_count`, `pee_count`, `poop_count`, `watery_poop_count`, and `abnormal_stool_count`.
   - Resolves `latest_weight_kg` from `latestGrowthMetric(ctx, babyID, growthMetricWeight)` or falls back to `profile.BirthWeightKg` with `latest_weight_at = nil`.
2. **HTTP Handler (`httpapi/visit_summary_handler.go`)**:
   - `visitSummaryHandler.registerRoutes` registers `GET /visit-summary` on `babyGroup.Group("/health")`, reading `profile` and `loc` via `parseBabyTimezoneContext`.
3. **Frontend (`src/routes/_app/visit-summary.tsx`, `src/lib/visit-summary.ts`)**:
   - Reuses `createThemeColorResolver` and `sanitizeExportFilename` from `@/lib/chart-export` for dark/light-aware 2x PNG summary export, and adds a printable layout (`print:hidden` action bar) plus link button in `src/routes/_app/health.tsx`.
