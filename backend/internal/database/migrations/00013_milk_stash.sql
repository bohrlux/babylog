-- +goose Up
-- 吸奶记录与冷藏/冷冻母乳库存台账；随宝宝删除级联清理，消耗关联瓶喂记录置空保留。
CREATE TABLE milk_stash_bags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
    pumped_at TEXT NOT NULL,
    left_ml INTEGER NOT NULL DEFAULT 0,
    right_ml INTEGER NOT NULL DEFAULT 0,
    amount_ml INTEGER NOT NULL,
    storage TEXT NOT NULL CHECK(storage IN ('fridge', 'freezer')),
    expires_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'in_stock' CHECK(status IN ('in_stock', 'thawed', 'consumed')),
    consumed_at TEXT,
    feeding_record_id INTEGER REFERENCES feeding_records(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by TEXT,
    updated_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_milk_stash_bags_baby_status_pumped ON milk_stash_bags(baby_id, status, pumped_at ASC, id ASC);

-- +goose Down
DROP TABLE IF EXISTS milk_stash_bags;
