# DEV-08 验证计划

## Unit Tests
权限矩阵纯函数表驱动；前端临时验证权限撤回缓存清理与角色守卫。

## Integration Tests
`backend/internal/integration/baby_caregivers_test.go` 经真实API创建不同账号与宝宝：
- Per-baby invitations / Accept and revoke an invitation：接受后仅指定宝宝可见；撤回及重复接受不恢复（A34/A35/A37）。
- Reject invalid invitation use：非目标、取消、到期、邀请者被移除拒绝（A35）。
- Caregiver permissions / Enforce the permission matrix：三角色读写改删/导出/计时/提醒/档案/成员矩阵、管理员无默认访问、离线保存入口拒绝和落库零变化（A36/A37）。
- Record attribution / Attribute creation and editing：两个用户、四类记录、计时/提醒生成、历史NULL保留，真实回读（A38）。
- 复用现有database包旧v4数据库迁移夹具升级至当前版本，核对归属/外键/历史NULL保留，再经真实HTTP修改后回读来源；不新造SQL业务夹具。备份恢复API回归（A34）。

## Verification
BUG-002 / Show baby deletion only to the owner：临时浏览器夹具分别渲染 owner、manager、recorder、viewer，核对整块删除警示与按钮仅 owner 存在；不只依赖按钮的 CSS 隐藏。

BUG-003 / Keep viewer care controls read-only：临时浏览器夹具检查记录行、计时空闲/进行中/暂停、提醒计划与待办操作；按实际可见性和 disabled 判定入口是否可用。核对 viewer 仍可阅读、刷新与导出；已打开的计时/提醒编辑抽屉在角色降为 viewer 后关闭，重新授权不恢复旧抽屉。

修改后格式化、类型/静态检查、构建、相关API回归及完整检查；测试清理须遵守回收站规则。真实多账号/多设备人工验收单独记录。
