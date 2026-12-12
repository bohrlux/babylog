# Wake Window Indicator

## Why

Parents soothing a baby rely less on cumulative sleep hours and more on how long the baby has been awake since the last sleep ended, along with a gentle age-based wake window reference.

## What Changes

- Expose `sleep.last_sleep_ended_at` on `GET /api/babies/:babyId/dashboard/summary` derived from the baby's latest completed sleep record.
- Compute and display live awake duration and age-based reference wake window on `/dashboard` and `/sleep`, switching to sleeping state when a live sleep session is active.

## Capabilities

### Modified Capabilities

- `dashboard-insights`: Add `sleep.last_sleep_ended_at` to dashboard summary and display the wake window indicator on dashboard and sleep views.

## Impact

- Backend: `records.LatestHighlights`, `records.Store.ReadLatestHighlights`, `dashboard.SleepSummary`, `dashboard.Service.GetSummary`.
- Frontend: `src/lib/dashboard.ts`, `src/lib/live-sleep.ts`, `src/components/wake-window-banner.tsx`, `src/routes/_app/dashboard.tsx`, `src/routes/_app/sleep.tsx`.
