-- +goose Up
-- 为辅食记录补充“首次尝试”标记与“排敏/过敏反应观察”状态；非辅食子类型保持默认值 0 / NULL。
ALTER TABLE feeding_records ADD COLUMN first_try INTEGER NOT NULL DEFAULT 0 CHECK (first_try IN (0, 1));
ALTER TABLE feeding_records ADD COLUMN reaction TEXT CHECK (reaction IS NULL OR reaction IN ('none', 'watch', 'allergic'));

-- +goose Down
ALTER TABLE feeding_records DROP COLUMN reaction;
ALTER TABLE feeding_records DROP COLUMN first_try;
