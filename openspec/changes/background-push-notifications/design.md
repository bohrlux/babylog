# Design: Background Push Notifications

1. **Schema (`00011_notification_channels.sql`)**:
   - `notification_channels`: baby-scoped config (`provider`, `target_url`, `secret`, `enabled`, `notify_reminders`, `notify_vaccines`, `feeding_alert_hours`, `timezone`, delivery tracking columns).
   - `notification_deliveries`: `(channel_id, dedupe_key)` primary key for idempotent dispatch plus `delivered_at` for 90-day retention pruning.
2. **Permissions**:
   - `baby.AllowsAction` gates all methods (including `GET`) on `/notifications` and `/notifications/*` to `owner` / `manager` only so webhook URLs remain invisible to `recorder` / `viewer`.
3. **Outbound Sender & Dispatcher**:
   - `http.Client` with 10s timeout and redirect rejection (`http.ErrUseLastResponse`); URL validator blocks non-http(s), control whitespace, and cloud metadata `169.254.169.254` (while allowing LAN/loopback IPs needed by self-hosted NAS users and `httptest`).
   - Provider formatting: `webhook` (JSON `{event,title,body,baby_name,sent_at}` + optional `Authorization: Bearer`), `bark` (`{title,body,group}`), `ntfy` (plain text body + `Title` header + optional Bearer), `wecom` (`{msgtype:"text", text:{content}}`), `feishu` (`{msg_type:"text", content:{text}}` + optional `timestamp`/`sign` HMAC-SHA256).
   - `Dispatcher.RunOnce` runs inside `serve.go` on a 60s ticker under the shutdown context, deduplicating via primary-key insert / `ON CONFLICT DO NOTHING` semantics.
