# daily-records Specification Delta

## ADDED Requirements

### Requirement: Solid food first-try allergen tracking and unlocked ingredient summary
The system SHALL accept optional `first_try` (bool) and `reaction` (`none | watch | allergic`) on solid feeding writes (clearing both on non-solid subtypes, rejecting invalid reactions with HTTP 400), and provide `GET /api/babies/:babyId/records/feeding/solids-summary` grouping normalized food names with `try_count`, `first_tried_at`, `last_tried_at`, `latest_acceptance`, `reaction_status`, 72h `in_observation`, and aggregate counts.

#### Scenario: Persist first-try allergen fields and compute solids summary
- **WHEN** an authenticated User submits solid feeding records with `first_try: true` and `reaction` (`none | watch | allergic`), later updates one away from `solid`, and queries `GET /api/babies/:babyId/records/feeding/solids-summary`
- **THEN** solid records persist `first_try` and `reaction`, non-solid updates clear them to `false`/`null`, invalid `reaction` returns HTTP 400, and `solids-summary` returns accurate per-food observation status and `unlocked_count`/`watching_count`/`allergic_count` scoped strictly to `:babyId`

### Requirement: First-try allergen fields and unlocked ingredient library UI
The web application SHALL allow toggling `首次尝试` and selecting `排敏观察` status in Quick Record when `subtype === "solid"`, show first-try and reaction badges in feeding rows, and display an Unlocked Ingredient Library card on `/feeding` with status filters and 3-day observation hints.

#### Scenario: Track solid food allergen reaction and review unlocked foods on feeding page
- **WHEN** a caregiver records a solid food marked as `首次尝试` with an observation reaction and navigates to `/feeding`
- **THEN** the web application sends `first_try` and `reaction`, displays status badges on the feeding timeline, and summarizes unlocked, watching, and allergic foods on `/feeding`
