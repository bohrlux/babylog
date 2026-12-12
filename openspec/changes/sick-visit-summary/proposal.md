# Sick Visit Summary

## Why

When taking an unwell baby to the clinic, caregivers need a single scannable summary of recent fever trends, antipyretic/medicine dosing elapsed time, 3-day milk intake and excretion counts, and latest weight—plus printable and saveable PNG cards for doctors or family handoff.

## What Changes

- Add `GET /api/babies/:babyId/health/visit-summary?hours=<24|48|72|168>&tz=<IANA>` returning temperature readings, peak fever summary, per-medicine latest dose & elapsed minutes, 3-day intake/diaper summary, and latest weight (with birth-weight fallback).
- Add a `/visit-summary` workspace linked from `/health` with print layout, plain-text copy, and 2x PNG summary export, always displaying a non-medical-advice disclaimer.

## Capabilities

### New Capabilities

- `health-visit-summary`: Structured sick-visit clinical summary endpoint and printable/exportable web view.

## Impact

- Backend: `backend/internal/records/visit_summary.go`, `backend/internal/records/visit_summary_test.go`, `backend/internal/httpapi/visit_summary_handler.go`, `backend/internal/httpapi/router.go`.
- Frontend: `src/lib/visit-summary.ts`, `src/routes/_app/visit-summary.tsx`, `src/routes/_app/health.tsx`, `src/routeTree.gen.ts`.
