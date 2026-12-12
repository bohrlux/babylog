-- +goose Up
-- 发育里程碑与儿保体检档案表；随宝宝档案删除自动级联清理。
CREATE TABLE growth_milestones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('gross_motor', 'fine_motor', 'language', 'social', 'other')),
    title TEXT NOT NULL,
    achieved_date TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by TEXT,
    updated_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_growth_milestones_baby_date ON growth_milestones(baby_id, achieved_date DESC, id DESC);

CREATE TABLE checkup_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
    checkup_date TEXT NOT NULL,
    clinic_name TEXT NOT NULL DEFAULT '',
    doctor_name TEXT NOT NULL DEFAULT '',
    hemoglobin TEXT NOT NULL DEFAULT '',
    vitamin_d_note TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    next_checkup_date TEXT,
    created_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by TEXT,
    updated_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_checkup_records_baby_date ON checkup_records(baby_id, checkup_date DESC, id DESC);

-- +goose Down
DROP TABLE IF EXISTS checkup_records;
DROP TABLE IF EXISTS growth_milestones;
