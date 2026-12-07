-- +goose Up
-- 逐宝宝显式授权；原user_id归属不迁移，历史记录来源保留NULL。
CREATE TABLE baby_caregivers (
 baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('manager','recorder','viewer')),
 PRIMARY KEY(baby_id,user_id)
);
CREATE TABLE care_invitations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
 inviter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('manager','recorder','viewer')),
 status TEXT NOT NULL CHECK(status IN ('pending','accepted','cancelled')),
 expires_at TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE INDEX care_invitations_target ON care_invitations(target_id,status);
ALTER TABLE feeding_records ADD COLUMN created_by_id INTEGER;
ALTER TABLE feeding_records ADD COLUMN created_by TEXT;
ALTER TABLE feeding_records ADD COLUMN updated_by_id INTEGER;
ALTER TABLE feeding_records ADD COLUMN updated_by TEXT;
ALTER TABLE sleep_records ADD COLUMN created_by_id INTEGER;
ALTER TABLE sleep_records ADD COLUMN created_by TEXT;
ALTER TABLE sleep_records ADD COLUMN updated_by_id INTEGER;
ALTER TABLE sleep_records ADD COLUMN updated_by TEXT;
ALTER TABLE care_records ADD COLUMN created_by_id INTEGER;
ALTER TABLE care_records ADD COLUMN created_by TEXT;
ALTER TABLE care_records ADD COLUMN updated_by_id INTEGER;
ALTER TABLE care_records ADD COLUMN updated_by TEXT;
ALTER TABLE health_records ADD COLUMN created_by_id INTEGER;
ALTER TABLE health_records ADD COLUMN created_by TEXT;
ALTER TABLE health_records ADD COLUMN updated_by_id INTEGER;
ALTER TABLE health_records ADD COLUMN updated_by TEXT;

-- +goose Down
-- 不自动丢弃归属历史；回退使用DEV-01备份恢复。
SELECT RAISE(ABORT, 'DEV-08 requires verified backup restore for rollback');
