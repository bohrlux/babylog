# 当前宝宝数据刷新

## Why

DEV-02：多设备记录后，持续打开的记录列表和趋势可能停留在旧数据。需要恢复前台时更新过期数据，并显示刷新结果。

## What Changes

- 在已登录的宝宝业务页挂载统一刷新状态栏。
- 可见性恢复或窗口焦点恢复时仅刷新已激活且过期的宝宝查询，合并重复事件；手动刷新已激活查询。
- 刷新失败保留原数据与成功更新时间，趋势和汇总有缓存时继续显示。

## Capabilities

### New Capabilities

- `baby-data-refresh`: foreground and manual refresh of active baby queries.

## Impact

前端查询触发、布局状态栏、首页与统计错误展示；无后端接口变更。
