-- +goose Up
-- 左右分段与暂停状态持久化；终态回执防止重复结束，正式喂养仍是一条记录。
CREATE TABLE breastfeeding_sessions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
 status TEXT NOT NULL CHECK(status IN ('active','paused','completed','cancelled')),
 side TEXT NOT NULL CHECK(side IN ('left','right')),
 started_at TEXT NOT NULL,
 changed_at TEXT NOT NULL,
 segments_json TEXT NOT NULL DEFAULT '[]',
 revision INTEGER NOT NULL DEFAULT 1,
 left_min INTEGER NOT NULL DEFAULT 0,
 right_min INTEGER NOT NULL DEFAULT 0,
 record_id INTEGER REFERENCES feeding_records(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX breastfeeding_one_running ON breastfeeding_sessions(baby_id) WHERE status IN ('active','paused');

-- +goose Down
DROP TABLE breastfeeding_sessions;
