# background-notifications Specification

## Purpose

Provides manager-scoped push notification channels (Webhook, Bark, ntfy, WeCom, Feishu) and deduplicated background dispatching for reminders, vaccines, and feeding intervals.

## Requirements

### Requirement: Manager-scoped notification channel CRUD
The system SHALL provide `/api/babies/:babyId/notifications` CRUD (up to 10 channels per baby) for `webhook`, `bark`, `ntfy`, `wecom`, and `feishu`. Responses SHALL mask credentials via `has_secret`; updates SHALL preserve, replace, or clear secrets. Only `owner` and `manager` roles may access or modify channels (`recorder` and `viewer` receive 403, foreign babies 404). URLs SHALL require `http`/`https` without `169.254.169.254`, valid IANA timezones, and `feeding_alert_hours` within `0..24`.

#### Scenario: Manage notification channels with secret masking
- **WHEN** an authorized manager creates, lists, updates (preserving or clearing secret), and deletes a notification channel under `:babyId`
- **THEN** responses return `has_secret` without exposing the plaintext secret, tri-state secret updates persist accurately, and deletion removes the channel

#### Scenario: Enforce caregiver permission and input validation on notification channels
- **WHEN** a `recorder`, `viewer`, unauthenticated user, or foreign user calls `/api/babies/:babyId/notifications`, or a manager submits an invalid URL/metadata IP, provider, timezone, feeding alert hours, or 11th channel
- **THEN** the server rejects with 403, 401, 404, or 400 respectively without persisting invalid data

### Requirement: Test notification delivery and provider payload formatting
The system SHALL provide `POST /api/babies/:babyId/notifications/:id/test` (manager-only) to send a test message formatted for the configured provider, recording `last_status`, `last_sent_at`, and `last_error` without logging URLs or secrets.

#### Scenario: Send test notification and record delivery status
- **WHEN** an authorized manager invokes `POST /api/babies/:babyId/notifications/:id/test` against a reachable or failing endpoint
- **THEN** the server dispatches the provider-formatted payload and persists `last_status`, `last_sent_at`, and sanitized `last_error`

### Requirement: Deduplicated background dispatch for reminders, vaccines, and feeding intervals
The background dispatcher SHALL evaluate enabled channels to send alerts for due unprocessed reminders (15-minute window), due/overdue vaccines (after local 09:00), and feeding intervals exceeding `feeding_alert_hours` (within 24 hours of the last feed), deduplicating every alert via `notification_deliveries`.

#### Scenario: Dispatch reminder, vaccine, and feeding alerts once without duplicate storms
- **WHEN** `RunOnce` executes twice with due reminders, due vaccines after 09:00 local time, and a baby exceeding `feeding_alert_hours`, and then a new feed resets the interval
- **THEN** each alert fires at most once per deduplication key, completed reminders never fire, and a new feed allows the next interval alert after the threshold elapses again

### Requirement: Notification channel management interface
The web application SHALL render a background notification channel section in `/settings` for baby managers (`owner`/`manager`) supporting create, edit, enable/disable, test send, and delete, and provide a shortcut link from `/reminders`.

#### Scenario: Configure and test a notification channel in settings
- **WHEN** a baby manager opens `/settings`, adds or edits a push channel, triggers a test send, or deletes a channel
- **THEN** the client updates the channel list, displays masked secret status and delivery feedback, and links back from `/reminders`
