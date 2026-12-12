# Pumping and Freezer Milk Stash

## Why

Pumping parents need to record each pumping session (left/right/total ml), track refrigerated vs. frozen milk inventory with expiry windows, prioritize FIFO consumption, and convert consumed bags into bottle breast milk feeding records in one tap.

## What Changes

- Add `milk_stash_bags` table (`00013_milk_stash.sql`) with FIFO indexing and cascade delete on baby removal.
- Add `backend/internal/milkstash` and `/api/babies/:babyId/milk-stash` endpoints (`GET`, `POST`, `PUT /:id`, `POST /:id/consume`, `DELETE /:id`) enforcing caregiver role permissions (`recorder`+ writable, `viewer` read-only) and atomic bottle feeding creation upon consumption.
- Add pumping & freezer milk stash management card on `/feeding`.

## Capabilities

### New Capabilities

- `milk-stash`: Pumping volume tracking, cold/freezer stash inventory, FIFO expiry hints, and atomic consume-to-feeding flow.

## Impact

- Database: `backend/internal/database/migrations/00013_milk_stash.sql`.
- Backend: `backend/internal/records/store.go`, `backend/internal/milkstash/*`, `backend/internal/baby/caregivers.go`, `backend/internal/httpapi/{milk_stash_handler.go,json_helpers.go,router.go}`.
- Frontend: `src/lib/milk-stash.ts`, `src/components/feeding/milk-stash-section.tsx`, `src/routes/_app/feeding.tsx`.
