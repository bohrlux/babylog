# Tasks: Background Push Notifications

- [x] 1. Add OpenSpec change artifacts and sync `openspec/specs/background-notifications/spec.md` and `openspec/specs/care-reminders/spec.md`.
- [x] 2. Add migration `00011_notification_channels.sql` and implement `backend/internal/notifications` (`model.go`, `sender.go`, `store.go`, `dispatcher.go`, `sender_test.go`).
- [x] 3. Wire `baby.AllowsAction`, `httpapi` handler/router/error mapping, and `serve.go` background ticker, plus integration tests (`background_notifications_test.go`) and `docs/testing-guide.md`.
- [x] 4. Implement frontend `src/lib/notifications.ts`, `src/components/settings/notifications-section.tsx`, and mount in `/settings` + `/reminders`; run full verification suite.
