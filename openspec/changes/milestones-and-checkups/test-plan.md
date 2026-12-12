# Test Plan: Growth Milestones and Pediatric Checkups

## Unit Tests

- `backend/internal/growth/validate_test.go`:
  - Validates milestone category/title/date bounds (`loc` timezone today vs future), checkup details non-empty, length bounds, and `next_checkup_date` strictly after `checkup_date` and within 5 years.

## Integration Tests

- `backend/internal/integration/growth_milestones_test.go`:
  - `TestGrowthMilestonesAndCheckupsCRUDLifecycle`: covers `growth-milestones / Developmental milestone and pediatric checkup CRUD / Create, list, update, and delete milestones and pediatric checkups`.
  - `TestGrowthMilestonesAndCheckupsPermissionsAndValidationGuards`: covers `growth-milestones / Caregiver permission matrix and validation guards for growth archives / Reject unauthorized roles, future dates, and invalid milestone/checkup inputs`.
