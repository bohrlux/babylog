# Test Plan: Background Push Notifications

## Unit Tests

- `backend/internal/notifications/sender_test.go`:
  - `TestValidateTargetURL`: validate http/https URLs, length bounds, whitespace rejection, scheme rejection, and `169.254.169.254` blocking.
  - `TestBuildProviderRequest`: verify JSON/header payloads for `webhook`, `bark`, `ntfy`, `wecom`, and `feishu` (including deterministic HMAC-SHA256 `sign` calculation).

## Integration Tests

- `backend/internal/integration/background_notifications_test.go`:
  - `TestNotificationsChannelCRUDAndTestSend` (`background-notifications / Manager-scoped notification channel CRUD / Manage notification channels with secret masking` + `background-notifications / Test notification delivery and provider payload formatting / Send test notification and record delivery status`): create/list/update (preserve/replace/clear secret)/delete and test send against both 200 and 500 `httptest.NewServer` targets with DB verification.
  - `TestNotificationsBackgroundDispatcherDeduplication` (`background-notifications / Deduplicated background dispatch for reminders, vaccines, and feeding intervals / Dispatch reminder, vaccine, and feeding alerts once without duplicate storms`): seed reminders, vaccines, and feeding records via HTTP API, invoke `Dispatcher.RunOnce` twice, verify deduplication, handled reminder suppression, and new-feed interval reset.
  - `TestNotificationsPermissionAndValidationGuards` (`background-notifications / Manager-scoped notification channel CRUD / Enforce caregiver permission and input validation on notification channels`): verify 401, `recorder`/`viewer` 403 on GET & POST, foreign baby 404, invalid inputs, and 11th channel 400 zero dirty writes.
