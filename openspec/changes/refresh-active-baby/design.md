# 设计

沿用 TanStack Query 的查询键与 `type: active` 过滤。刷新控制器只挂载在 `_app` 认证门禁通过后的宝宝页面，随已有 routeScopeKey 在切娃时卸载。监听 visibilitychange 与 focus，以可见性和一秒窗口合并触发；不改动全局认证查询策略。

`refetchQueries` 使用 `cancelRefetch: false` 复用进行中请求；前台刷新加 `stale: true`，手动刷新不限制过期。缓存订阅只处理当前宝宝的状态与观察者增减事件，不设置额外轮询。

统一状态栏以活跃查询中最早成功时间显示保守更新时间，部分查询尚未成功时不显示完整更新时间。已有表单 userTouched / dataUpdatedAt 守卫负责草稿保护；本变更不把刷新结果直接写入表单。
