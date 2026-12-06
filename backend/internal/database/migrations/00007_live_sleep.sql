-- +goose Up
-- 进行中睡眠独立保存；终态留存使结束重试不会重复生成记录。
CREATE TABLE sleep_sessions (
    id INTEGER PRIMARY KEY,
    baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
    subtype TEXT NOT NULL CHECK (subtype IN ('nap','night')),
    started_at TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('active','completed','cancelled')),
    revision INTEGER NOT NULL DEFAULT 1,
    record_id INTEGER REFERENCES sleep_records(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX sleep_sessions_one_active ON sleep_sessions(baby_id) WHERE status = 'active';

-- +goose Down
DROP TABLE sleep_sessions;
