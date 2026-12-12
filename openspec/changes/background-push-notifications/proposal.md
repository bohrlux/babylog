# Background Push Notifications

## Why

Self-hosted parents on NAS/home servers need lock-screen alerts for care reminders, upcoming/overdue vaccines, and prolonged feeding intervals even when BabyLog is closed. Supporting standard push channels (Webhook, Bark, ntfy, WeCom, Feishu) gives high delivery reliability with zero third-party SaaS dependency.

## What Changes

- Add SQLite migration `00011_notification_channels.sql` for per-baby `notification_channels` and deduplication `notification_deliveries`.
- Add `backend/internal/notifications` package (channel validation, safe outbound HTTP sender, store CRUD + test delivery, and 60s deduplicated background dispatcher).
- Restrict `/api/babies/:babyId/notifications*` to `owner` / `manager` caregivers with secret masking (`has_secret`).
- Add notification channel settings UI under `/settings` and link to it from `/reminders`.

## Capabilities

### New Capabilities

- `background-notifications`: Manager-scoped push channel configuration, test delivery, and deduplicated background dispatching.

### Modified Capabilities

- `care-reminders`: Reference optional background notification channels in the reminder workspace.

## Impact

- Database: `00011_notification_channels.sql`.
- Backend: `notifications` package, `baby.AllowsAction`, `httpapi`, `cmd/babylog/serve.go`, `integration/background_notifications_test.go`, `docs/testing-guide.md`.
- Frontend: `src/lib/notifications.ts`, `src/components/settings/notifications-section.tsx`, `src/routes/_app/settings.tsx`, `src/routes/_app/reminders.tsx`.
