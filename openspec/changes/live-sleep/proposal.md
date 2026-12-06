# 进行中睡眠

## Why

DEV-04：宝宝睡着时先记开始，醒来时再确认结束，减少事后回忆时间的负担。

## What Changes

- 保存每宝宝唯一进行中睡眠，支持修正、取消、结束。
- 结束在事务内创建正式记录；重试不会重复计入。
- 首页和睡眠页共享状态，锁屏后按时间戳恢复时长。

## Capabilities

### New Capabilities

- `live-sleep`: durable sleep sessions with atomic completion.

## Impact

新增记录领域睡眠会话表与接口、共享状态卡片；现有补录和已完成统计口径保持。
