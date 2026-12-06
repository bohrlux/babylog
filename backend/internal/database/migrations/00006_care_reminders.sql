-- +goose Up
-- 提醒计划按宝宝隔离；revision 防止多设备编辑互相覆盖。
CREATE TABLE reminder_plans (
    id INTEGER PRIMARY KEY,
    baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('medicine','checkup','custom')),
    title TEXT NOT NULL,
    start_date TEXT NOT NULL,
    local_time TEXT NOT NULL,
    timezone TEXT NOT NULL,
    recurrence TEXT NOT NULL CHECK (recurrence IN ('once','daily','weekly')),
    end_date TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    medicine_name TEXT NOT NULL DEFAULT '',
    medicine_dosage TEXT NOT NULL DEFAULT '',
    paused INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX reminder_plans_baby ON reminder_plans(baby_id);
-- 结果保存处理时文案；健康记录移除后不重建，日程唯一约束确保重复完成不会重复记药。
CREATE TABLE reminder_outcomes (
    id INTEGER PRIMARY KEY,
    plan_id INTEGER NOT NULL REFERENCES reminder_plans(id) ON DELETE CASCADE,
    local_date TEXT NOT NULL,
    scheduled_at TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('completed','skipped')),
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    handled_at TEXT NOT NULL,
    actual_at TEXT NOT NULL DEFAULT '',
    health_record_id INTEGER REFERENCES health_records(id) ON DELETE SET NULL,
    UNIQUE(plan_id, local_date)
);

-- +goose Down
DROP TABLE reminder_outcomes;
DROP TABLE reminder_plans;
