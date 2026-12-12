# data-export Specification Delta

## ADDED Requirements

### Requirement: Per-baby JSON data export and atomic duplicate-skipping import
The system SHALL provide `GET /api/babies/:babyId/export/json` returning a baby's lossless JSON bundle (`format_version`, `exported_at`, `baby_nickname`, `feedings`, `sleeps`, `cares`, `healths`) and manager/owner-only `POST /api/babies/:babyId/import/json` validating up to 2000 items atomically, skipping exact natural-key duplicates, and rolling back completely on any validation failure.

#### Scenario: Export baby JSON bundle, import atomically into target baby, and skip duplicates
- **WHEN** a manager/owner exports `GET /api/babies/:babyId/export/json`, imports the bundle twice into another baby via `POST /api/babies/:targetId/import/json`, and later submits a bundle containing an invalid item alongside valid items (or as a recorder/viewer)
- **THEN** the first import persists all records under `:targetId`, the second import reports `skipped_duplicates` with zero extra rows, invalid bundles return HTTP 400 with full rollback, and non-manager roles return HTTP 403

### Requirement: Backup download and baby JSON import/export controls in Settings
The web application SHALL render a Backup & Data Management card in `/settings` allowing caregivers to download a baby's JSON archive, managers/owners to preview and import a JSON archive file, and admins to download a full SQLite backup `.zip`.

#### Scenario: Download backup snapshot and import JSON bundle from Settings
- **WHEN** an admin clicks snapshot backup download or a baby manager uploads a valid JSON export file in `/settings`
- **THEN** the web application downloads the backup `.zip` or previews item counts and calls `POST /api/babies/:babyId/import/json`, displaying imported and skipped counts
