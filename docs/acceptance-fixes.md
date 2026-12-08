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
- 收尾审查补充：规范化前拒绝根路径自身为链接或非目录，避免将链接目标当作待回收目录；对应回归同时核对拒绝后链接仍在。
- 补充验证：短路径环境 `go test -count=1 -run 'TestRecycleRejectsEscapingLink|TestStaticAssetsAndSPAFallback' -json ./internal/testutil ./internal/integration` 两项通过、退出0，证据 `bug001-root-guard.log`。全量 Go vet 退出0。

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

## BUG-004：空待办时缺少提醒导航

- 修复：将“提醒待办”加入“日常照护”主导航分组，移除其隐藏路由登记；入口不依赖今日/逾期待办数量。既有移动底栏四项不变，可通过展开的主菜单进入提醒页。
- 验证：修复前普通用户导航断言失败（提醒入口0个）；修复后普通用户、管理员入口唯一且位于日常照护组，路由标题与管理员菜单过滤正确，移动底栏保持四项。
- 规格：同步 care-reminders 主规格、活动变更和测试计划。
- 证据：`.artifacts/acceptance-fixes/bug004-before.log`、`bug004-after.log`。
- 维护者复测：没有任何提醒时，从桌面侧栏或手机展开菜单点击“提醒待办”，确认可进入空列表并按角色创建计划。

## 交付验证与复测入口

- Go：短路径环境全量测试229项通过、1项 Windows 不适用的 Unix SIGTERM 场景跳过、0失败。此次后端改动仅涉及测试回收工具，不改变运行服务的数据库与接口。
- 前端：TypeScript、全量 Biome（200个文件）、完整 guardrails（含 OpenSpec 25/25、Spec引用、中文注释、未用导出和API审计）及 Vite 生产构建全部退出0。pnpm 包装命令在当前进程因子进程找不到 node 失败，改用仓库同版本工具直调，没有声称 pnpm verify 命令本身成功。
- 浏览器：BUG-002 四角色12条断言、BUG-003 权限与降权113条断言通过；均为独立无头 Edge 和合成内存数据，不接触维护者测试库。
- 最终证据：`.artifacts/acceptance-fixes/types-final.log`、`biome-final.log`、`guardrails-final.log`、`build-final.log`。
- 4项问题各自验证后单独提交；维护者人工复测仍需填写原验收清单。报告中的真实手机/PWA、外部日历及 Linux 专项未被本次修复结果替代。
- 本机运行状态：新前端已构建到 `%LOCALAPPDATA%\BabylogTest\20261208-140157\web-acceptance-fixes-20261208`；自动审批拒绝停止旧服务并切换目录（仅返回 blocked by policy），该更新没有执行，21116服务仍为原版本。
- 清理：本轮 Go 工作目录、前端临时验证脚本及浏览器目录、失败复现遗留夹具均经链接审查后移入回收站；构建产物保留用于维护者复测。
