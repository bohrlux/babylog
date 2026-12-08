# 2026-12-08 人工验收问题修复记录

对应 [DEV-01～09 验收清单](development-acceptance-checklist.md)。问题来源为维护者提供的 `acceptance_report.md`，测试基线 `37072fd`。本记录保留报告问题编号；修复后的开发验证不替代维护者的设备复测。

## BUG-001：Windows 测试清理误判越界

- 报告现象：`TestStaticAssetsAndSPAFallback` 业务断言完成后，回收阶段报“拒绝回收含越界链接的目录”。
- 复现：默认 `C:\Windows\Temp` 下通过；将 TEMP/TMP 指向 `C:\Users\ADMINI~1\AppData\Local\Temp` 后，同一测试退出1并复现报告错误。
- 根因：测试链接位于 `dist` 内，其目标位于同一个测试根目录内。`EvalSymlinks` 将目标展开为 Windows 长路径，而回收根仍是短路径，字符串层级比较误判越界。
- 修复：比较前统一解析回收根和系统临时根；保留真实越界链接及临时根回收的拒绝规则。新增回归确认拒绝后目标文件与链接都保留；没有删除或豁免安全夹具链接。
- 验证：`CGO_ENABLED=0 GOFLAGS=-work go test -count=1 -json ./...` 在上述短路径环境退出0，229项测试/子测试通过、0失败、1项 Windows 不适用的 Unix SIGTERM 场景跳过。测试目录通过回收站清理。
- 证据：`.artifacts/acceptance-fixes/bug001-user-shortpath-before.log`、`bug001-full-after.log`。
- 维护者复测：重新运行原验收环境的全量 Go 测试，核对该测试及清理退出成功。

## BUG-002：非建档者残留删除警示

- 修复：设置页按 owner 条件渲染整块删除区域，包括分隔线、说明和按钮；其他角色不再保留无操作的危险提示。
- 验证：独立无头 Edge、纯内存合成账号和宝宝，四角色共12条断言通过；owner 保留删除入口，manager/recorder/viewer 均无该区域。TypeScript 类型检查退出0。
- 证据：`.artifacts/acceptance-fixes/bug002-browser-before.log`、`bug002-browser-after.log`。服务端渲染无法正确注入浏览器状态的初版脚本不作为产品结论，已改用浏览器验证。
- 规格：同步 baby-caregivers 主规格、活动变更与测试计划。
- 维护者复测：INV-05，分别查看四角色的设置页，确认仅建档者显示整个删除区。

## BUG-003：查看者仍可操作计时和提醒入口

- 复现与收敛：真实浏览器中，viewer 的睡眠、亲喂和提醒写入口可用，已复现。记录行的编辑、删除、再记一笔实际已由父容器隐藏，报告中的 DOM 节点计数不代表可见或可点击；该部分撤回缺陷判断，未修改列表实现。
- 修复：三处写按钮、表单及提交回调均检查当前可写权限；页面仍展示状态，允许刷新与日历导出。角色降为仅查看或切换宝宝时关闭并清除相关计时/提醒草稿。睡眠卡片由首页和睡眠页通过参数传入权限，保持仓库模块边界。
- 验证：独立无头 Edge 1280×900，四角色、计时空闲/进行中/暂停、提醒计划/待办及四类抽屉降权场景共113条断言通过，验证过程零写请求。TypeScript、修改文件 Biome、OpenSpec 25/25通过。
- 证据：`.artifacts/acceptance-fixes/bug003-browser-before.log`、`bug003-browser-final.log`、`bug003-types.log`、`bug003-openspec.log`。临时脚本已按实际视口、按钮可见性和状态完成修正，不把脚本定位失败计为产品失败。
- 维护者复测：INV-04，查看者检查睡眠/喂养/提醒入口；有记录权限的账号打开编辑抽屉后撤权，确认不能提交。

## 待处理

- BUG-004：提醒待办未进入主导航，空待办时缺少直接入口。
