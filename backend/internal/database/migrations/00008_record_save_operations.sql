-- +goose Up
-- 保存回执与业务记录同事务提交；回执不外键关联业务行，撤销后仍能阻止重复创建。
CREATE TABLE record_save_operations (
    user_id INTEGER NOT NULL,
    baby_id INTEGER NOT NULL REFERENCES baby_profiles(id) ON DELETE CASCADE,
    operation_id TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    result TEXT NOT NULL,
    refs TEXT NOT NULL,
    PRIMARY KEY (user_id, baby_id, operation_id)
);

-- +goose Down
DROP TABLE record_save_operations;
