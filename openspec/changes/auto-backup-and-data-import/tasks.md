# Tasks: Auto Backup, Admin Snapshot Download, and Baby JSON Data Export/Import

- [x] 1. Create OpenSpec artifacts and sync `openspec/specs/data-backup/spec.md` & `openspec/specs/data-export/spec.md`.
- [x] 2. Implement auto-backup config/scheduler, admin `.zip` download, per-baby JSON export/import, and unit tests.
- [x] 3. Add `TestBackupAutoRollingAndAdminWebDownload` and `TestDataExportAndImportJSONRoundTripAndIdempotency` with `docs/testing-guide.md` updates.
- [x] 4. Update `src/lib/http.ts` & `scripts/audit-api-contract.mjs`, implement `src/lib/backup-import.ts`, `<SettingsBackupDataSection />`, wire `/settings`, and run full verification before committing.
