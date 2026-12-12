# Test Plan: Record Keyword Search and Custom Date Filter

## Unit Tests

- `backend/internal/records/validate_test.go`:
  - `TestNormalizeSearchLikePattern`: verify trimming, lowercase folding, literal escaping of `\`, `%`, `_`, empty input, and >80 rune `ValidationError`.
  - `TestResolveCustomDateBounds`: verify inclusive local window conversion, DST/Asia-Shanghai bounds, and validation errors for partial, invalid, reversed, >366-day, and `range`-conflicting inputs.

## Integration Tests

- `backend/internal/integration/daily_records_test.go`:
  - `TestRecordsKeywordSearchAndCustomDateRange` (`daily-records / Keyword search and custom date range filtering for record lists / Filter records by keyword across note and category text fields; Filter records by custom inclusive local date range`): verify keyword matching across feeding/sleep/care/health fields, literal `%`/`_` search, custom inclusive local date range (including cross-midnight sleep overlap), pagination, and matching `daily_summaries`.
  - `TestRecordsSearchAndCustomDateValidationGuards` (`daily-records / Keyword search and custom date range filtering for record lists / Reject invalid keyword or custom date range parameters`): verify HTTP 400 rejections for conflicting `range` + `start`/`end`, missing pair, invalid dates, reversed range, >366 days, and >80-rune `q`.
