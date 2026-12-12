# Test Plan: Sick Visit Summary

## Unit Tests

- `backend/internal/records/visit_summary_test.go`:
  - `TestParseVisitSummaryHours`: validates default `72`, supported `24`/`48`/`72`/`168`, and rejects `"0"`, `"36"`, `"abc"`.
  - `TestBuildVisitSummaryPureAggregation`: verifies medicine case-insensitive grouping, `elapsed_min` non-negative clamping under small future skew, peak fever selection, and 3-day daily intake/abnormal stool counts.

## Integration Tests

- `backend/internal/integration/health_visit_summary_test.go`:
  - `TestHealthVisitSummaryAggregationAndMedicineElapsed`: covers `health-visit-summary / Aggregate temperature trend, medicine elapsed intervals, 3-day intake, and latest weight / Compute visit summary across 72h window, medicine intervals, 3-day care, and weight fallback` — verifies window filtering, peak temp & `fever_count`, grouped `medicine_latest` with elapsed minutes, 3 local day buckets across UTC boundary, growth weight vs birth-weight fallback, and baby isolation.
  - `TestHealthVisitSummaryAuthAndParamGuards`: covers `health-visit-summary / Authenticated access and parameter validation for visit summary / Reject invalid hours parameter and unauthorized visit summary requests` — verifies 401 unauthenticated, 404 foreign baby, 400 invalid `hours`/`tz`.
