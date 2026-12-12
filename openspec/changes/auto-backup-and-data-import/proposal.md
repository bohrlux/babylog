# Auto Backup, Admin Snapshot Download, and Baby JSON Data Export/Import

## Why

Self-hosted families need unattended rolling backups so data is safe without manual CLI runs, administrators need a one-click Web snapshot download for off-site safekeeping, and parents need lossless JSON export/import to migrate or merge a baby's records safely.

## What Changes

- Add env-driven scheduled SQLite backup (`BABYLOG_AUTO_BACKUP_INTERVAL`, `BABYLOG_AUTO_BACKUP_DIR`, `BABYLOG_AUTO_BACKUP_KEEP`) with rolling retention started in `babylog serve`.
- Add admin-only `POST /api/admin/backups/download` returning a verified SQLite snapshot `.zip` archive.
- Add baby-scoped `GET /api/babies/:babyId/export/json` and manager/owner-only `POST /api/babies/:babyId/import/json` with strict validation, duplicate skipping, and atomic rollback.
- Add a Backup & Data Portability section to `/settings`.

## Capabilities

### Modified Capabilities

- `data-backup`: Add scheduled rolling backups and admin Web snapshot archive download.
- `data-export`: Add per-baby lossless JSON export and atomic duplicate-skipping JSON import.

## Impact

- Backend: `config/config.go`, `database/{database.go,backup.go}`, `cmd/babylog/serve.go`, `records/import.go`, `export/json_bundle.go`, `httpapi/{admin_backup_handler.go,export_handler.go,router.go}`.
- Frontend & Tooling: `scripts/audit-api-contract.mjs`, `src/lib/{http.ts,backup-import.ts}`, `src/components/settings/backup-data-section.tsx`, `src/routes/_app/settings.tsx`.
