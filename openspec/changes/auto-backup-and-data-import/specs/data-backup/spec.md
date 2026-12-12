# data-backup Specification Delta

## ADDED Requirements

### Requirement: Scheduled rolling SQLite auto-backup
The system SHALL support `BABYLOG_AUTO_BACKUP_INTERVAL` (empty/`0` disabled, or `15m..720h`), `BABYLOG_AUTO_BACKUP_DIR` (default `<dataDir>/auto-backups`, refusing equal to `dataDir`), and `BABYLOG_AUTO_BACKUP_KEEP` (`1..365`, default `7`), creating verified snapshots via `RunAutoBackup` and pruning oldest `auto-*` backup directories exceeding `keep`.

#### Scenario: Create rolling backups and download verified Web snapshot archive as admin
- **WHEN** `RunAutoBackup` executes repeatedly with `keep: 2` and an authenticated admin posts `POST /api/admin/backups/download` while a regular user attempts the same endpoint
- **THEN** only the newest 2 `auto-*` directories remain with valid manifests, the admin receives HTTP 200 with a `.zip` containing verified `babylog.sqlite` and `manifest.json`, and the non-admin receives HTTP 403
