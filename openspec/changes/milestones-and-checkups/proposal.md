# Growth Milestones and Pediatric Checkups

## Why

Families want `/growth` to capture qualitative developmental milestones (first smile, rolling over, sitting, first words, walking) alongside structured pediatric checkup notes (clinic, doctor, hemoglobin, vitamin D advice, next follow-up date) rather than only physical dimensions and teething.

## What Changes

- Add `growth_milestones` and `checkup_records` tables (`00014_milestones_and_checkups.sql`) cascading on baby deletion.
- Add `backend/internal/growth` and `/api/babies/:babyId/milestones*` + `/api/babies/:babyId/checkups*` endpoints enforcing caregiver role permissions (`recorder`+ writable, `viewer` read-only) and timezone-aware date validation.
- Add Milestones and Checkups cards/drawers in `/growth`.

## Capabilities

### New Capabilities

- `growth-milestones`: Developmental milestone logging and pediatric checkup archives per Baby Profile.

## Impact

- Database: `backend/internal/database/migrations/00014_milestones_and_checkups.sql`.
- Backend: `backend/internal/growth/*`, `backend/internal/baby/caregivers.go`, `backend/internal/httpapi/{growth_handler.go,json_helpers.go,router.go}`, `backend/internal/integration/growth_milestones_test.go`.
- Frontend: `src/lib/growth-extras.ts`, `src/components/growth/{milestones-section.tsx,checkups-section.tsx}`, `src/routes/_app/growth.tsx`.
