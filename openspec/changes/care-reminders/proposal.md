# 照护提醒待办

## Why

DEV-03：提醒页目前仅提供占位说明。家长需要安排用药、儿保和自定义事项，并将已发生的用药与健康记录关联。

## What Changes

- 新增宝宝作用域提醒计划与逐次完成/跳过历史。
- 支持一次性、每日、每周及计划时区、截止日期、暂停/恢复。
- 用药确认与健康记录在同一事务内保存；同一计划本地日期唯一，重试不重复记药。
- 应用内今日、即将到期、已处理视图和首页入口；日历导出独立于后台推送。

## Capabilities

### New Capabilities

- `care-reminders`: baby-scoped plans, occurrences and medicine completion.

## Impact

新增数据库迁移、提醒领域/API、前端页面与日历导出；复用已有宝宝权限、记录校验和 UI 原语。
