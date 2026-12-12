# Test Plan: Pumping and Freezer Milk Stash

## Unit Tests

- `backend/internal/milkstash/validate_test.go`:
  - Validates left/right auto-sum vs mismatch errors, bounds (`0..500`, `1..1000`), storage enum, default vs custom `expires_at`, future `pumped_at` rejection, and `expiring_soon` / `expired` threshold flags.

## Integration Tests

- `backend/internal/integration/milk_stash_test.go`:
  - `TestMilkStashLifecycleAndAtomicBottleConsume`: covers `milk-stash / Pumping bag CRUD, validation, and FIFO inventory overview / Create, update, list FIFO, and delete milk stash bags` and `milk-stash / Atomic bag consumption with optional bottle breast feeding record / Consume a stash bag atomically into a bottle feeding record`.
  - `TestMilkStashPermissionsConflictsAndValidationGuards`: covers `milk-stash / Caregiver permission matrix and validation guards for milk stash / Reject unauthorized roles, consumed-bag edits, and invalid payloads`.
