# Design: Auto Backup, Admin Snapshot Download, and Baby JSON Data Export/Import

1. **Auto-Backup (`config`, `database`, `serve.go`)**:
   - Config parses `BABYLOG_AUTO_BACKUP_INTERVAL` (`15m..720h` or disabled), `BABYLOG_AUTO_BACKUP_DIR`, and `BABYLOG_AUTO_BACKUP_KEEP` (`1..365`).
   - `RunAutoBackup` invokes `CreateBackup` into a unique `auto-YYYYMMDD-HHMMSSZ` directory and prunes excess `auto-*` non-symlink directories. `BuildBackupArchiveZip` creates a temporary verified backup and zips `babylog.sqlite` + `manifest.json`.
   - `adminBackupHandler` mounts `POST /api/admin/backups/download` under `requireAdminMiddleware()`.
2. **Per-Baby JSON Export & Import (`records/import.go`, `export/json_bundle.go`, `httpapi/export_handler.go`)**:
   - `GET /api/babies/:babyId/export/json` returns a downloadable JSON attachment.
   - `POST /api/babies/:babyId/import/json` (up to 2 MiB JSON body, manager/owner only via `baby.AllowsAction`) validates every entry with existing validators (`validateFeeding`, `validateSleep`, `validateCare`, `validateHealth`), inserts atomically skipping exact duplicates, and rolls back completely on error.
3. **Frontend & Contract Audit**:
   - Update `src/lib/http.ts` (`apiFetchBlob` POST support) and `scripts/audit-api-contract.mjs` (`apiFetchBlob` call extraction + self-test).
   - Add `<SettingsBackupDataSection />` in `src/routes/_app/settings.tsx`.
