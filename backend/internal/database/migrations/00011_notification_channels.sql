-- +goose Up
-- 宝宝级后台推送通道配置与幂等投递去重记录表；随宝宝删除级联清理。
CREATE TABLE notification_channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    provider TEXT NOT NULL CHECK(provider IN ('webhook', 'bark', 'ntfy', 'wecom', 'feishu')),
    target_url TEXT NOT NULL,
    secret TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    notify_reminders INTEGER NOT NULL DEFAULT 1,
    notify_vaccines INTEGER NOT NULL DEFAULT 1,
    feeding_alert_hours INTEGER NOT NULL DEFAULT 0,
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    last_status TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    last_sent_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX notification_channels_baby ON notification_channels(baby_id);
CREATE INDEX notification_channels_enabled ON notification_channels(enabled);

CREATE TABLE notification_deliveries (
    channel_id INTEGER NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
    dedupe_key TEXT NOT NULL,
    delivered_at TEXT NOT NULL,
    PRIMARY KEY (channel_id, dedupe_key)
);

CREATE INDEX notification_deliveries_at ON notification_deliveries(delivered_at);

-- +goose Down
DROP TABLE IF EXISTS notification_deliveries;
DROP TABLE IF EXISTS notification_channels;
