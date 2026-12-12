-- +goose Up
-- 按宝宝配置温和的喂养与换尿布间隔预警阈值（小时；0 表示关闭，允许范围 0..24）。
ALTER TABLE baby_profiles ADD COLUMN feeding_warn_hours INTEGER NOT NULL DEFAULT 0 CHECK (feeding_warn_hours >= 0 AND feeding_warn_hours <= 24);
ALTER TABLE baby_profiles ADD COLUMN diaper_warn_hours INTEGER NOT NULL DEFAULT 0 CHECK (diaper_warn_hours >= 0 AND diaper_warn_hours <= 24);

-- +goose Down
ALTER TABLE baby_profiles DROP COLUMN diaper_warn_hours;
ALTER TABLE baby_profiles DROP COLUMN feeding_warn_hours;
