# Test Plan: Auto Backup, Admin Snapshot Download, and Baby JSON Data Export/Import

## Unit Tests

- `backend/internal/config/config_test.go`:
  - Validates defaults, duration bounds (`15m..720h`), keep bounds (`1..365`), and rejecting `BABYLOG_AUTO_BACKUP_DIR == DataDir`.

## Integration Tests

- `backend/internal/integration/data_backup_test.go`:
  - `TestBackupAutoRollingAndAdminWebDownload`: covers `data-backup / Scheduled rolling SQLite auto-backup / Create rolling backups and download verified Web snapshot archive as admin`.
- `backend/internal/integration/data_export_test.go`:
  - `TestDataExportAndImportJSONRoundTripAndIdempotency`: covers `data-export / Per-baby JSON data export and atomic duplicate-skipping import / Export baby JSON bundle, import atomically into target baby, and skip duplicates`.
