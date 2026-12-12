# Record Keyword Search and Custom Date Filter

## Why

Caregivers reviewing medical history or food reactions often need to find specific notes, medicines, or solid foods (e.g., "美林", "鸡蛋") or inspect an arbitrary historical date range beyond fixed `today / 7d / 30d / all` presets.

## What Changes

- Add optional `q` keyword search and mutually exclusive `start`/`end` inclusive local date bounds (up to 366 days) to all four `/api/babies/:babyId/records/*` list endpoints, applying the same filters to both paginated items and `daily_summaries`.
- Add debounced keyword search input, custom start/end `DatePicker` controls, and one-tap filter reset to `RecordListPage`.

## Capabilities

### Modified Capabilities

- `daily-records`: Add keyword search and custom inclusive local date range parameters with frontend filter controls.

## Impact

- Backend: `records.ListFilter`, `records.Store`, `httpapi.parseListFilter`, `records/validate_test.go`, `integration/daily_records_test.go`, `docs/testing-guide.md`.
- Frontend: `src/lib/records.ts`, `src/components/record-list-page.tsx`.
