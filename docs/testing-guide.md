# BabyLog 测试体系与编写指南

本文档是 BabyLog 测试分层、编写规范、环境隔离、数据生成、中文场景注释模板与 OpenSpec 场景追溯的单一权威指南，适用于常驻后端 Go 测试、前端 L1 纯逻辑单测、开发期临时 UI 视觉预览及 OpenSpec `test-plan.md`。

## 1. 测试范围与边界

- **纳入 Git 的常驻自动化测试包含两类**：
  1. **后端 Go 测试**（纯单元测试、底层持久化专项、API 全链路集成测试与 CLI 进程测试），经 `pnpm test:go` 运行；
  2. **前端 L1 纯 TS 逻辑单元测试**（位于根目录 `tests/`，基于精确版本固定的 `vitest`，严格运行在纯 `node` 环境），经 `pnpm test:web` 运行。
  两者共同纳入默认 `pnpm test`（`pnpm test:web && pnpm test:go`）与 CI，运行总耗时控制在数秒内。
- **严守前端纯逻辑边界，不维护常驻 DOM / 组件渲染测试**：
  - `src/` 目录严禁出现 `*.test.*`、`*.spec.*` 或 `__tests__/`；前端单测统一隔离在 `tests/**/*.test.ts`（共用纯 TS 夹具放 `tests/helpers/`）；
  - 严禁在 `package.json`、`vitest.config.ts` 或 `tests/` 中引入 `jsdom`、`happy-dom`、`@testing-library/*` 或非 `node` 的 `@vitest-environment` 覆写（由 `scripts/lint-guardrails.sh` §11 自动拦截）；
  - UI 视觉与交互验收仍归维护者手动验证；开发期免登录视觉预览统一在系统临时目录（`$TMPDIR`）经 `pnpm verify:ui` 执行并立即清理，操作手册见 [temp-verification.md](temp-verification.md)。
- **浏览器 L4 E2E 测试（预留层级）**：当前阶段不引入 Playwright 等浏览器端到端自动化测试，保留为后续按需扩展的预留层级。
- **零 Go 第三方测试依赖与克制生产代码侵入**：后端仅使用 Go 标准库 `testing`、`net/http/httptest`、`t.TempDir()` 与项目既有依赖注入能力（`httpapi.Options`、`WithClock`）；前端不为测试制造未在 `src/` 消费的死导出（`scripts/check-unused-exports.mjs` 仅扫描 `src/`），仅允许抽离真正被生产组件复用的纯计算函数。

## 2. 测试分层定位（L1~L4 四层模型）

避免在不同层级重复验证同一套业务规则，各层测试各司其职；日常本地命令保持快速执行，防静默跳过守卫与覆盖率棘轮通过独立命令暴露并在 CI 与发版流水线强制串联：

| 层级 | 位置 | 验证目标与职责范围 | 运行命令 |
| --- | --- | --- | --- |
| **L1 前端纯 TS 逻辑单测（纯 Node，无 DOM）** | `tests/{lib,codecs,stores}/*.test.ts` | 业务表单 codec（默认值、DTO 回填、校验边界、三态空值序列化）、Entry Guard 告警解析与格式化、WHO 生长曲线与自然日去重、日期解析与数值步进单调性、疫苗状态/日历与 `.ics` 生成、一键直记状态机及可脱离 DOM 的核心 Zustand Store（如浮层槽位锁与切娃联动）。 | 本地：`pnpm test:web`<br>防跳过/禁 `.only` 守卫：`pnpm test:web:guard` |
| **L1 后端 Go 纯单元测试（无 DB/IO）** | `backend/internal/<domain>/*_test.go` | 高密度输入校验表驱动、时区与跨午夜切分算法、疫苗月龄钳位与 7 态提醒边界、内置目录完整性、环境变量加载、纯累加函数。 | 本地：`pnpm test:go`<br>守卫与覆盖率：`pnpm test:go:guard`、`pnpm test:go:coverage` |
| **L2 底层持久化/基础设施专项** | `backend/internal/<domain>/store_test.go`（极少量） | 仅覆盖 HTTP 层无法直接表达的底层不变量：SQLite 目录 `0700`/文件 `0600` 权限与 WAL 模式、旧版 Node.js scrypt 哈希兼容、`ReadWindow` 底层窗口边界与多 `babyID` 隔离等。常规 CRUD、筛选与业务流不在此层重复测试。 | 本地：`pnpm test:go`<br>竞态/覆盖率：`pnpm test:race`、`pnpm test:go:coverage` |
| **L2 API 全链路集成测试（核心主力）** | `backend/internal/integration/*_test.go` | 以黑盒 App 视角经真实 `httpapi.NewRouter` + 独立临时 SQLite + `FakeClock` 验证全部 OpenSpec Given-When-Then 业务流程、跨模块真实使用闭环、并发唯一键、事务原子回滚、权限/建档门禁、安全中间件及落库终态。 | 本地：`pnpm test:integration`<br>守卫/竞态/覆盖率：`pnpm test:go:guard`、`pnpm test:race`、`pnpm test:go:coverage` |
| **L3 真实二进制与部署冒烟测试** | `backend/cmd/babylog/cli_test.go`、`scripts/smoke-binary.sh`、`.github/workflows/release.yml` | ① CLI 与进程集成测试（`admin init`、`user` 生命周期、`serve` 重启持久化、`SIGTERM` 优雅退出、`version`）；② 带 `-tags embedwebui` 的单二进制隔离黑盒冒烟（`GET /` 内嵌 SPA、未认证会话、登录安全 Cookie、持 Cookie 访问 `/api/babies` 与 `SIGTERM` 退出码 0）；③ 发版容器只读根文件系统（`--read-only --cap-drop ALL`）启动与优雅停机冒烟。 | CLI：`pnpm test:go` / `pnpm test:race`<br>单二进制冒烟：`pnpm build && pnpm smoke:binary`<br>容器冒烟：`release.yml` 自动执行 |
| **L4 浏览器 E2E 测试（当前暂不实施，预留层级）** | — | 当前阶段暂不引入 Playwright 等浏览器端到端自动化测试，预留后续按需扩展；UI 视觉与交互通过维护者手动验收及 `pnpm verify:ui` 保障。 | 预留层级（视觉自查用 `pnpm verify:ui`） |

### 前端 L1 单测编写约定（`tests/`）

- **独立配置与显式导入**：由独立 [vitest.config.ts](../vitest.config.ts) 驱动（显式锁定 `environment: 'node'` 与 `resolve: { tsconfigPaths: true }`，不复用挂载了 React/Router/Tailwind 插件链的 `vite.config.ts`）；测试文件统一显式 `import { describe, expect, it, vi } from 'vitest'`，不启用全局注入以免污染 `src/` 类型环境。
- **按职责分目录**：`tests/lib/`（对应 `src/lib/`）、`tests/codecs/`（对应特性表单 `*-codec.ts` 与 `quick-record/codecs/*`）、`tests/stores/`（对应 `src/stores/`），多文件复用的纯 TS 夹具放 `tests/helpers/`。
- **断言领域不变量与时区无关**：围绕真实业务边界（如 `1 <= durationMin <= 1440`、`min < stepMin` 步进单调性、三态空值省略 vs 清空、`75 octets` UTF-8 折行、锁槽位归属）编写正常、边界与负向断言；涉及本地时间的用例须使用本地日期构造往返校验并配合 `vi.useFakeTimers()` 固定时钟，确保在 `TZ=UTC` 与 `TZ=Asia/Shanghai` 下结果完全一致。
- **状态隔离与中文注释**：含 Zustand Store、模块 Spy 或假时钟的测试必须在 `beforeEach` / `afterEach` 中复位状态；`tests/` 与 `vitest.config.ts` 已纳入 `pnpm check`、Biome 与 `scripts/check-comments.mjs` 静态校验，注释统一使用简洁中文并严守反历史叙事规范。

## 3. 断言、时间与造数红线

- **从真实业务/使用场景出发**：围绕家长或管理员的真实使用闭环设计用例，用场景生成器准备该场景必需的前置数据，再对关键业务结果、跨模块联动与落库终态做完整查证；不写空洞的“为覆盖率凑数”调用。
- **断言真实可观察结果**：验证 HTTP 状态码、关键响应头/Cookie 属性、JSON 契约字段、具体中文错误语义与持久化终态；不以刚写入的内存结构体作为唯一断言，也不冻结无关动态 ID。
- **写操作必须回读验证落库终态**：测试 `Update`（尤其跨子类型切换清空可空列为 `NULL`）、`Delete`、`BatchUpdate` 事务回滚、会话过期清理时，须通过 API 回读或只读 SQLite 查询核验落库终态。
- **业务前置数据 100% 经真实对外 HTTP API 构造**：使用 `internal/integration` 的 `Scenario` 生成器通过真实 API 建立宝宝档案、日常记录与疫苗上下文；**严禁通过测试 SQL 直接插入业务行伪造上下文**。数据库直接访问仅限两种场景：① `NewTestApp` 初始化默认管理员账号（复用预计算真实 `scrypt` 模板）与默认测试会话（`authStore.CreateSession`）；② 写操作后的**只读落库终态断言**。
- **确定性时间，严禁 `sleep`**：凡涉及跨零点、多日趋势、未来时钟偏移、疫苗 7 态提醒窗口演进与 7 天会话过期的用例，统一使用 `FakeClock`（`WithClock` / `Advance`）注入全部 Store 与 Service，彻底消除宿主机日期依赖与等待抖动；累计 `Advance` 超过 7 天（会话 TTL）后须调用 `app.Relogin()` 按真实流程续期会话。
- **先核对接口与领域契约再写集成断言**：编写或迁移 API 集成测试前，先核对目标 `backend/internal/httpapi/*_handler.go` 及对应领域 `backend/internal/<domain>/{model,validate,catalog}.go` 中的真实 JSON 字段、合法枚举、模板码与错误映射，不凭记忆猜测，也不按底层 Service 内部兜底逻辑推断 HTTP 行为。
- **防错解码与判空防 panic**：响应体反序列化统一使用 `DecodeOK` / `DecodeStatus`（先断言 HTTP 状态码再解包，禁止跳过状态码直接反序列化）；断言解引用可空指针或访问切片末项前须先判空/判长并 `t.Fatalf`；测试底座不提前预留零调用选项或辅助函数（按需引入、及时清理）。
- **禁止源码文本测试**：严禁通过读取源码文本、正则匹配或 AST 特征推断业务逻辑正确性，也不得以读取单个 SQL 迁移文件代替 `database.Open` 真实迁移执行。

## 4. 目录结构、命名规范与阅读顺序

### 4.1 集成测试目录与 OpenSpec 映射

`backend/internal/integration/`（`package integration_test`，仅包含 `*_test.go` 文件，零生产二进制体积开销）遵循统一命名约定：

- **单能力业务场景文件**：`<capability>_test.go` 与 `openspec/specs/<capability>/spec.md` 一一对应（`capability` 连字符转为下划线，如 `baby-profile` → `baby_profile_test.go`）。
- **跨模块真实使用闭环文件**：`cross_module_journeys_test.go`，覆盖跨越认证、宝宝档案、日常记录、首页看板与疫苗管理的端到端用户旅程。
- **共用支撑与基础设施文件**：`harness_test.go`（`FakeClock`、`TestApp`、`AppClient`、泛型只读 SQLite 回读断言）、`scenario_test.go`（纯真实 API 的 `Scenario` 数据生成器）、`security_and_static_test.go`（全局安全中间件与 SPA/路径穿越防护）。
- `scripts/check-spec-refs.mjs` 与 `scripts/check-comments.mjs`（均已接入 `pnpm lint`）自动校验全部 `Spec:` 引用、场景注释模板、步骤编号一致性与集成测试中文注释规范。

### 4.2 用例粒度与阅读顺序

- **单场景单函数**：每个顶层 `func Test...` 对应一个独立完整的业务场景并启用 `t.Parallel()`，独占各自的 `NewTestApp(t, ...)`，用例间严禁共享状态或依赖执行顺序；**不在集成测试顶层函数内用 `t.Run` 拼接多主题巨型聚合用例**，确保每条用例都拥有独立的前置数据清单与 1:1 对应的编号步骤（同类负向输入表驱动可在对应步骤内使用 `for _, tc := range ...`）。
- **统一排列顺序**：同一文件内按 **「正常主流程 → 边界/变体 → 失败/拒绝」** 排列，函数声明顺序与下方索引表保持一致。

### 4.3 集成测试场景索引表（推荐阅读顺序）

| 分组 | 文件与测试函数 | 类别 | 中文场景说明 |
| --- | --- | --- | --- |
| 账号认证 | `auth_test.go` / `TestAuthLoginRestoreAndLogoutClosedLoop` | 正常主流程 | 匿名探测、登录签发安全 Cookie、会话恢复与多设备/多用户单端登出隔离 |
| 账号认证 | `auth_test.go` / `TestAuthSessionRotationOnRelogin` | 边界/变体 | 持有效会话重复登录轮换令牌并吊销旧 Cookie |
| 账号认证 | `auth_test.go` / `TestAuthSessionExpirationCleanup` | 边界/变体 | 推进时钟超 7 天后受保护接口 401 清 Cookie 且会话探测清理过期行 |
| 账号认证 | `auth_test.go` / `TestAuthForcedAndSelfServicePasswordChangeClosedLoop` | 正常主流程 | 强制改密门禁 403 `PASSWORD_CHANGE_REQUIRED`（放行登出）、401 `INVALID_CREDENTIALS`、拒同密码与强制/常规改密踢他端 |
| 账号认证 | `auth_test.go` / `TestAuthInvalidCredentialsThrottleAndDisabledGuards` | 失败/拒绝 | 错误凭据、停用用户密码通过后 403、连续失败限流 429、未初始化管理员 401 与畸形 Cookie 清除 |
| 用户管理 | `user_management_test.go` / `TestAdminUserManagementLifecycleClosedLoop` | 正常主流程 | 管理员列表零隐私泄露、创建普通用户、重置密码吊销会话与待改密门禁、停用即时吊销与启用数据无损 |
| 用户管理 | `user_management_test.go` / `TestAdminUserManagementRoleAndSelfProtectionGuards` | 失败/拒绝 | 匿名 401、普通用户 403 越权拦截、非法入参/编号 400、未知用户 404 与管理员自保防停用/重置 |
| 宝宝档案 | `baby_profile_test.go` / `TestBabyProfileOnboardingAndUpdateClosedLoop` | 正常主流程 | 空列表探测、首次与多宝宝建档、允许同户重名、更新刷新 `updated_at` 与清空可选出生体格落库 `NULL` |
| 宝宝档案 | `baby_profile_test.go` / `TestBabyProfileTimezoneTodayBirthDateBoundary` | 边界/变体 | 同一 UTC 时刻按 UTC 与 Asia/Shanghai 校验本地当天出生日及省略出生体格建档 |
| 宝宝档案 | `baby_profile_test.go` / `TestBabyProfileDefaultClinicTriStateUpdate` | 边界/变体 | `default_clinic_name` 裁剪设置、省略保留、超 80 字拒绝与空串清空 |
| 宝宝档案 | `baby_profile_test.go` / `TestBabyProfileHardDeleteCascadeAndCrossUserGuards` | 边界/变体 | 硬删除级联清空 5 张子表与删至最后宝宝归空、双向跨账号读写删 404 及管理员不可改删他人宝宝 |
| 宝宝档案 | `baby_profile_test.go` / `TestBabyProfileCareRhythmThresholds` | 边界/变体 | 按宝宝配置喂养与排尿温和预警阈值（0..24）：建档持久化、省略保留、修改归零及越界 400 |
| 宝宝档案 | `baby_profile_test.go` / `TestBabyProfileAuthOnboardingValidationAndLimitGuards` | 失败/拒绝 | 未认证 401、待改密 403、未知宝宝 404、非法入参/编号/时区 400 零脏写与单用户 10 宝宝上限第 11 个拒绝 |
| 日常记录 | `daily_records_test.go` / `TestFeedingCRUDSubtypeClearingAndNotFound` | 正常主流程 | 四类喂养形态创建、跨子类型切换清零可空列与删除 404 |
| 日常记录 | `daily_records_test.go` / `TestSleepCRUDDurationRecalcAndCrossMidnightList` | 正常主流程 | 睡眠创建算时长、更新重算、删除 404 及跨夜列表交集与双日小计切分 |
| 日常记录 | `daily_records_test.go` / `TestCareCRUDSubtypeClearingAndFilteredList` | 正常主流程 | 尿布/洗澡/其他护理 CRUD、便便改嘘嘘清零列及列表筛选分页与每日小计 |
| 日常记录 | `daily_records_test.go` / `TestHealthAndGrowthCRUDSubtypeClearing` | 正常主流程 | 体温/用药/生长/长牙 CRUD、多方向跨子类型清零废弃列与删除 404 |
| 日常记录 | `daily_records_test.go` / `TestRecordsBatchCreateAtomicityAndSummaryIntegration` | 正常主流程 | 批量补录混合/单边与 20 条上限原子落库，联动验证列表、每日小计、看板、默认值与多宝宝隔离 |
| 日常记录 | `daily_records_test.go` / `TestFeedingAndHealthFilteredPaginationSummaries` | 边界/变体 | 喂养 7d/30d 过滤、超尾页空 JSON、稀疏跨月分页完整小计、健康逗号多子类型隔离与非法 token 400 |
| 日常记录 | `daily_records_test.go` / `TestRecordsSmartDefaultsStarterAndEvolution` | 边界/变体 | 空历史冷启动默认值与多品类历史演进（Top-3 奶量破平局、亲喂换侧、辅食/用药去重保最新份量剂量、睡眠中位数、护理去重限 5 条） |
| 日常记录 | `daily_records_test.go` / `TestRecordsKeywordSearchAndCustomDateRange` | 边界/变体 | 四类记录关键词搜索（含通配符转义）、自定义本地日期闭区间与匹配每日小计 |
| 日常记录 | `daily_records_test.go` / `TestRecordsSmartDefaultsMedicineAlternationAndRoutines` | 边界/变体 | 跨日 AD/D3 交替（含空格归一化、偶发抗干扰、漏服顺延）、同日抑制与降权、近 24h 短间隔退烧交替、晚间常服及多宝宝隔离 |
| 日常记录 | `daily_records_test.go` / `TestRecordsSmartDefaultsTemperatureAndTimeSuggestions` | 边界/变体 | 智能默认值非法时区 400、体温与用药独立回溯、常态中位数/发烧观测态双模体温与动态胶囊，以及习惯钟点/稳定间隔时间胶囊过滤 |
| 日常记录 | `daily_records_test.go` / `TestRecordsSolidFoodFirstTryAndAllergenSummary` | 正常主流程 | 辅食首尝与排敏状态落库、非法状态 400、已解锁/观察中/过敏食材汇总、跨子类型清空与多宝宝隔离 |
| 日常记录 | `daily_records_test.go` / `TestRecordsSmartDefaultsTimeOfDayFeedingSleepCareAndSubtypes` | 边界/变体 | 四类记录 ±2h 时段预测（分时段奶量、中位亲喂、午间辅食、自学习睡眠时长胶囊、晚间洗澡与多日周期护理）及跨时区切换 |
| 日常记录 | `daily_records_test.go` / `TestRecordsEntryGuardDuplicateMatrixAndSleepOverlap` | 边界/变体 | Entry Guard ±15 分钟疑似重复截断、前/同/后方向、育儿例外与生长放行及睡眠严格重叠判定 |
| 日常记录 | `daily_records_test.go` / `TestRecordsEntryGuardNumericOutliersAndBaselines` | 边界/变体 | Entry Guard 奶量/亲喂冷启动与历史中位数基线、小睡/夜觉异常时长与极端体温离群判定 |
| 日常记录 | `daily_records_test.go` / `TestRecordsEntryGuardForceOverrideAndEditScoping` | 边界/变体 | Entry Guard 多告警聚合、`?force=true` 放行不绕过 400 硬校验与编辑脏字段精准作用域 |
| 日常记录 | `daily_records_test.go` / `TestRecordsEntryGuardBatchAtomicityAndBabyIsolation` | 边界/变体 | Entry Guard 批量补录局部/批内冲突整批回滚、`?force=true` 原子落库与多宝宝隔离 |
| 日常记录 | `daily_records_test.go` / `TestRecordsAuthOnboardingAndQueryParamGuards` | 失败/拒绝 | 未认证 401、未知/跨宝宝与跨账号 `:babyId` 404、非法列表查询参数/`:id` 400 |
| 日常记录 | `daily_records_test.go` / `TestRecordsFutureClockSkewAndInvalidPayloads` | 失败/拒绝 | 四大品类 POST/PUT 超前 5 分钟未来时间与非法载荷全部 400 零脏写 |
| 日常记录 | `daily_records_test.go` / `TestRecordsBatchCreateValidationRollbackAndAuthGuards` | 失败/拒绝 | 批量补录鉴权/强制改密/跨宝宝隔离、空批与超限拒绝及混合非法项整事务回滚零脏写 |
| 日常记录 | `daily_records_test.go` / `TestRecordsSearchAndCustomDateValidationGuards` | 失败/拒绝 | 互斥范围、单边/非法/倒序/超366天日期及超80字关键词全部返回 400 |
| 保存确认 | `reliable_record_save_test.go` / `TestReliableRecordSaveReconcile` | 正常主流程 | 响应丢失、并发去重、批量/睡眠/健康回读与数据库重开后的原回执 |
| 宝宝照护者 | `baby_caregivers_test.go` / `TestBabyCaregiversInviteAndRevoke` | 正常主流程 | 指定账号/宝宝接受、撤回和旧邀请重放不恢复，管理员无默认访问 |
| 宝宝照护者 | `baby_caregivers_test.go` / `TestBabyCaregiversPermissionMatrix` | 边界/变体 | 三角色读写/导出/计时/提醒/管理矩阵、来源回读 |
| 宝宝照护者 | `baby_caregivers_test.go` / `TestBabyCaregiversInvitationGuards` | 失败/拒绝 | 取消、七天到期与邀请者撤权后拒绝 |
| 记录来源 | `record_attribution_test.go` / `TestCaregiverRecordAttribution` | 跨模块主流程 | 四类记录创建/修改和计时确认来源持久化 |
| 照护交接 | `care_handoff_test.go` / `TestCareHandoffWindow` | 正常主流程 | 12/24小时、自选开始、跨午夜起止边界、未来/类别/宝宝过滤及空窗 |
| 照护交接 | `care_handoff_test.go` / `TestCareHandoffUpdatesAndPermissions` | 边界/变体 | 原记录修正/删除、睡眠结束、提醒完成及查看者撤权后回读 |
| 保存确认 | `reliable_record_save_test.go` / `TestReliableRecordSaveGuards` | 边界/变体 | 载荷冲突、跨账号/宝宝隔离、撤销后不重建、会话过期与30天期限 |
| 保存确认 | `reliable_record_save_test.go` / `TestReliableRecordSaveRollback` | 失败/拒绝 | 非法批次/未知字段拒绝及回执写入故障下业务事务整体回滚 |
| 首页看板 | `dashboard_insights_test.go` / `TestDashboardSummaryTimezoneSplitAndMedicine` | 正常主流程 | 跨 UTC 日界线喂养、跨夜睡眠切分、多条今日用药聚合与跨时区查询对比 |
| 首页看板 | `dashboard_insights_test.go` / `TestDashboardSevenDayTrendsAndCareRhythm` | 正常主流程 | 7 日连续趋势空日零填充、跨夜双日切分、瓶喂与亲喂分列、5 时段全覆盖、窗口起点与 `days=1/14/90` 边界校验 |
| 首页看板 | `dashboard_insights_test.go` / `TestDashboardMultiDimensionTrendsAndPeriodSummary` | 正常主流程 | 30 日多维趋势拆解（喂养/睡眠昼夜/排泄/体温用药）与周期洞察摘要（侧别均衡、辅食接受度、睡眠连续性、便便关注与空窗冷启动） |
| 首页看板 | `dashboard_insights_test.go` / `TestDashboardGrowthPartialResolutionAndColdStart` | 边界/变体 | 无记录冷启动全零校验、出生体格兜底与体重/身高/头围跨记录独立解析及出牙统计 |
| 首页看板 | `dashboard_insights_test.go` / `TestDashboardSummaryLastSleepEndedAt` | 边界/变体 | 跨时间窗口解析最近睡醒时间、修正/删除回退与多宝宝隔离 |
| 首页看板 | `dashboard_insights_test.go` / `TestDashboardAuthOnboardingAndTimezoneGuards` | 失败/拒绝 | `summary`/`trends` 未认证 401、待改密 403、未知/跨账号 `:babyId` 404 与非法时区 400 |
| 每日日志 | `daily_log_test.go` / `TestDailyLogSingleDayFullAggregationAndTimezone` | 正常主流程 | 单日全品类照护/生长/疫苗聚合、全天事项与时间轴分层、待接种排除、跨时区归日与默认今天查询 |
| 每日日志 | `daily_log_test.go` / `TestDailyLogCrossMidnightSleepSplitAndBoundary` | 正常主流程 | 跨夜睡眠双日切分与分段时长标记对齐小计，以及恰好 00:00 结束不污染次日 |
| 每日日志 | `daily_log_test.go` / `TestDailyLogMultiDayRangeAveragesAndFutureVaccines` | 正常主流程 | 多日区间省略空天、降序排列、活跃日均值口径、未来预约疫苗窗口与空白区间空切片 |
| 每日日志 | `daily_log_test.go` / `TestDailyLogCalendarMarkersAndNoLazySeeding` | 边界/变体 | 新宝宝日历查询零 NIP 懒初始化落库，整月跨夜双日/已接种/预约/双点升序标记与多宝宝隔离 |
| 每日日志 | `daily_log_test.go` / `TestDailyLogAuthScopeAndQueryParamGuards` | 失败/拒绝 | 每日日志与日历接口匿名 401、待强制改密 403 `PASSWORD_CHANGE_REQUIRED`、越权 404 与非法参数/超 90 天 400 |
| 数据导出 | `data_export_test.go` / `TestDataExportMultiSheetXLSXAndSanitization` | 正常主流程 | 自定义/默认/366 天多 Sheet `.xlsx` 导出、空记录与头注入清洗、跨夜睡眠汇总、多宝宝隔离与公式前缀中和 |
| 数据导出 | `data_export_test.go` / `TestDataExportAndImportJSONRoundTripAndIdempotency` | 正常主流程 | 单宝宝 JSON 导出往返、目标宝宝原子导入、重复导入自然键去重、非法项整批回滚与非管理者 403 拦截 |
| 数据导出 | `data_export_test.go` / `TestDataExportAuthScopeAndQueryParamGuards` | 失败/拒绝 | 导出接口未认证 401、待强制改密 403、未知/跨用户 `:babyId` 404 与非法时区/日期/跨度/分类参数 400 |
| 就医速览 | `health_visit_summary_test.go` / `TestHealthVisitSummaryAggregationAndMedicineElapsed` | 正常主流程 | 72h 体温峰值与趋势、按药分组距今分钟数、近 3 日摄入排泄与异常便便、体格/出生体重兜底及多宝宝隔离 |
| 就医速览 | `health_visit_summary_test.go` / `TestHealthVisitSummaryAuthAndParamGuards` | 失败/拒绝 | 未认证 401、跨账号 `:babyId` 404 与非法 `hours`/`tz` 参数 400 |
| 数据备份 | `data_backup_test.go` / `TestBackupConcurrentSnapshotRestoreJourney` | 跨模块主流程 | API 并发批次与 checkpoint 期间生成快照，恢复后核对档案、疫苗和记录，继续写入并重开回读 |
| 数据备份 | `data_backup_test.go` / `TestBackupAutoRollingAndAdminWebDownload` | 正常主流程 | 定时自动备份按 `keep` 滚动淘汰旧快照并校验通过，管理员 Web `.zip` 下载与非管理员 403 拦截 |
| 数据备份 | `data_backup_test.go` / `TestBackupRejectsCorruptionAndExistingTargets` | 失败/拒绝 | 缺失源、已有目标、不可写父路径、取消、损坏清单与数据库、旁路日志拒绝，源库完整性保留；POSIX 权限分支待 Linux 执行 |
| 照护提醒 | `care_reminders_test.go` / `TestCareRemindersMedicineJourney` | 正常主流程 | 计划修订、暂停恢复、并发只记一次用药、无效用药回滚、历史与删除后重试不重建 |
| 照护提醒 | `care_reminders_test.go` / `TestCareRemindersIsolationAndResume` | 边界/变体 | 体检实际完成、未来时间/日程拒绝、跨账号读写处理隔离、暂停 60 天后有界恢复 |
| 后台推送 | `background_notifications_test.go` / `TestNotificationsChannelCRUDAndTestSend` | 正常主流程 | 推送通道 CRUD、密钥脱敏与三态更新、测试推送成功/失败状态落库与级联删除 |
| 后台推送 | `background_notifications_test.go` / `TestNotificationsBackgroundDispatcherDeduplication` | 正常主流程 | 后台调度单轮扫描提醒/疫苗/喂养间隔、去重防轰炸与新喂养重置间隔 |
| 后台推送 | `background_notifications_test.go` / `TestNotificationsPermissionAndValidationGuards` | 失败/拒绝 | 匿名 401、可记录/仅查看 403、外宝宝 404、SSRF/协议/参数校验与 10 条上限 400 |
| 睡眠计时 | `live_sleep_test.go` / `TestLiveSleepLifecycle` | 跨模块主流程 | 唯一进行中、重开恢复、修正冲突、无效及超 24 小时结束拒绝、双设备并发完成一次、跨午夜小计及取消无记录 |
| 亲喂计时 | `live_breastfeeding_test.go` / `TestLiveBreastfeedingLifecycle` | 跨模块主流程 | 左右分段、暂停重开恢复、版本/跨宝宝保护、并发结束一次、总时长与侧别/默认值回读、删除后不重建 |
| 亲喂计时 | `live_breastfeeding_test.go` / `TestLiveBreastfeedingCancellation` | 失败/拒绝 | 非法分钟拒绝保留原计时、取消不生成记录 |
| 母乳库存 | `milk_stash_test.go` / `TestMilkStashLifecycleAndAtomicBottleConsume` | 正常主流程 | 吸奶入库自动求和、FIFO 排序与临期计数、解冻切换、原子消耗并同步瓶喂母乳、重复消耗 409 与多宝宝隔离 |
| 母乳库存 | `milk_stash_test.go` / `TestMilkStashPermissionsConflictsAndValidationGuards` | 失败/拒绝 | 匿名 401、外账号 404、仅查看 403、编辑已消耗 409 及非法容量/未来时间/筛选 400 |
| 成长里程碑 | `growth_milestones_test.go` / `TestGrowthMilestonesAndCheckupsCRUDLifecycle` | 正常主流程 | 发育里程碑与儿保体检档案 CRUD、按日期倒序回读、清空可选复查日与跨宝宝隔离 |
| 成长里程碑 | `growth_milestones_test.go` / `TestGrowthMilestonesAndCheckupsPermissionsAndValidationGuards` | 失败/拒绝 | 匿名 401、外账号 404、仅查看 403、未来日期/非法分类/空明细/倒序复查日与非法时区 400 |
| 疫苗管理 | `vaccine_management_test.go` / `TestVaccinesSeedClampingAndSevenAlertStates` | 正常主流程 | 幂等初始化 22 剂 NIP、月末 1/31→2/28 钳位、推进时钟演进 7 态提醒及 `next_focus` 优先级与同日合并 |
| 疫苗管理 | `vaccine_management_test.go` / `TestVaccinesOptionalTemplatesCustomAndDeletion` | 正常主流程 | 默认/定制模板导入、重复 409、`flu` 阶段文案、单剂改月龄契约、删中间剂重排、整套/逐剂移出再导入及非法/404 拒绝 |
| 疫苗管理 | `vaccine_management_test.go` / `TestVaccinesSingleDoseTransitionsAndValidation` | 正常主流程 | 单剂 `pending → scheduled → completed → pending` 清空废弃列、`recent_clinics` Top-3 去重排序与越界接种日期 400 |
| 疫苗管理 | `vaccine_management_test.go` / `TestVaccinesBatchOperationsAtomicityAndDetailSemantics` | 边界/变体 | 产院两针批量确认不污染默认门诊、批量三态字段保留/清空、批量完成保细节 vs 预约清细节、含非法 ID 整事务回滚 |
| 疫苗管理 | `vaccine_management_test.go` / `TestVaccinesDefaultClinicAndAutoRemember` | 边界/变体 | 常去门诊独立接口（设置/同步/超长 400/清空）、产院不污染 → 首次常规自动记住 → 偶发不覆盖 → 显式置顶覆写 → 批量预约自动记住 |
| 疫苗管理 | `vaccine_management_test.go` / `TestVaccinesConcurrentSeedAndTemplateGuards` | 边界/变体 | 并发首访 NIP 初始化幂等 22 剂、并发重复导入自费模板严格一成 201 一败 409 |
| 疫苗管理 | `vaccine_management_test.go` / `TestVaccinesAuthOnboardingAndTimezoneGuards` | 失败/拒绝 | 疫苗端点未认证 401、待改密 403、跨宝宝/跨账号读写删与批量混入 404、多宝宝模板隔离与非法时区/`:id` 400 |
| 跨模块闭环 | `cross_module_journeys_test.go` / `TestNewParentFirstDayClosedLoop` | 跨模块主流程 | 登录 → 建档 → 首页首访初始化疫苗 → 全天多品类照护 → 看板/趋势/默认值联动 → 预约常规疫苗同步默认门诊 |
| 跨模块闭环 | `cross_module_journeys_test.go` / `TestRecordEditAndDeleteCrossModuleRollback` | 跨模块边界 | 修改/删除发烧体温、删除最新亲喂、删除唯一手工体重后，看板健康观察、出生体格兜底与默认值换侧建议实时回退 |
| 跨模块闭环 | `cross_module_journeys_test.go` / `TestBabyBirthDateCorrectionRecalculatesVaccines` | 跨模块边界 | 更正宝宝出生日期后，未手填 `planned_date` 的待接种疫苗自动按新出生日重算排期与状态，手动 `planned_date` 与已接种剂次不变 |
| 跨模块闭环 | `cross_module_journeys_test.go` / `TestMultiUserMultiBabyFullIsolationJourney` | 跨模块主流程 | 管理员创建普通用户 → 强制改密 → 双娃记录/看板/趋势/疫苗严格按 `:babyId` 隔离 → 管理员与用户间零越权 |
| 安全与基础设施 | `security_and_static_test.go` / `TestAPISecurityGuards` | 安全防线 | POST/PUT/PATCH/DELETE 跨源与 `Origin: null` 403、无 Origin 放行、415、413（含 chunked）、未知字段/尾随 JSON 400、405、404 与 Panic 500 |
| 安全与基础设施 | `security_and_static_test.go` / `TestStaticAssetsAndSPAFallback` | 基础设施 | SPA 回退 `index.html`（GET/HEAD）、PWA 缓存策略、ETag 304/gzip 协商、路径穿越/反斜杠/符号链接 404、非 GET 405、空字节 400 与未构建提示 |
| CLI 与进程 | `cmd/babylog/cli_test.go` / `TestCLIAdminInitSuccessAndDuplicateGuard` | 正常主流程 | 真实二进制 `admin init` 保留密码空格仅裁单个 CRLF、自定义用户名、重复拒绝保留原账号及相对路径默认 `admin` 初始化认证 |
| CLI 与进程 | `cmd/babylog/cli_test.go` / `TestCLIAdminInitInvalidPasswordAndArgsGuards` | 失败/拒绝 | 拒绝过短/超长密码文件、目录路径、非法参数与非法用户名，并验证 SQLite 零管理员落库 |
| CLI 与进程 | `cmd/babylog/cli_test.go` / `TestCLIServeRestartPersistenceLifecycle` | 正常主流程 | 编译产物启动监听、登录建档写入记录、`SIGTERM` 优雅退出并复用同目录重启回读数据完好 |
| CLI 与进程 | `cmd/babylog/cli_test.go` / `TestCLIUserLifecycleAndAdminRecovery` | 正常主流程 | `babylog user` 全闭环、`--force-change`、启停用业务数据无损、管理员救灾恢复、拒停管理员及负向参数校验 |
| CLI 与进程 | `cmd/babylog/cli_test.go` / `TestCLIVersionMetadata` | 基础设施 | 验证开发态默认版本输出、非法参数用法提示及 `-ldflags` 注入发布版本元数据 |

## 5. 中文场景注释模板与用例内注释规范

### 5.1 顶层中文场景块注释模板

`backend/internal/integration/` 中的全部业务与安全集成测试用例（排除 `harness_test.go`、`scenario_test.go`）在 `func Test...` 前必须使用如下中文块注释：

```go
/*
 * Spec: <capability> / <Requirement> / <Scenario>
 * 测试场景：一句话概括本次端到端业务场景。
 * 业务背景：从家长/管理员真实使用出发，说明该场景为何发生及要守护的核心不变量。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：小汤圆（2026-07-15，female，出生 3.35kg / 50.2cm）
 * - 前置业务记录：通过 Scenario 准备的记录或疫苗状态（无则写「无」）
 * 测试目标：
 * 1. 验证被测动作的 HTTP 状态码、响应契约或拒绝错误语义。
 * 2. 验证回读 API 或 SQLite 落库终态符合业务规则（拒绝场景写明无脏写/已回滚）。
 */
```

- **多 Scenario 引用**：单个函数覆盖同一 Requirement 下多个关联 Scenario 时，可在 `Spec:` 行用 `;` 分隔或分多行 `Spec:` 列出。
- **无 OpenSpec 基础设施用例**：若集成测试覆盖全局基础设施（如静态资源托管与 SPA 回退），以 `范围：基础设施（无对应 OpenSpec 规格）` 替代 `Spec:` 行，避免触发 `Spec:` 引用校验报错。

### 5.2 测试用例内的中文注释要求

1. **前置造数段**：在验证步骤前准备基础数据时，统一使用普通中文注释（如 `// 前置造数：...`），不占用 `// 1.` 编号。
2. **分段步骤注释与目标严格 1:1 对应**：每个 `测试目标` 编号（`1.`、`2.`…）必须在方法体内有且仅有一条对应的中文分段注释（`// 1. ...`、`// 2. ...`），由 `scripts/check-spec-refs.mjs` 自动校验。
3. **写清“意图与防漏点”而非复述代码**：步骤注释和关键断言注释重点写明业务意图、为什么在此刻查证或排除什么隐患（如跨 UTC 日界线归日、跨子类型清空可空列为 `NULL`、事务回滚零脏写、并发唯一索引保护）。
4. **全中文注释与清晰中文失败提示**：集成测试与 CLI 进程测试内禁止纯英文注释与英文分隔栏（由 `scripts/check-comments.mjs` 自动拦截）；`t.Fatalf`/`t.Errorf` 失败消息优先使用中文业务语义并附带实际观测值，便于排障一眼定位问题环节。
5. **纯单元测试**：保持简洁表驱动命名（中文 `name` 字段与中文 `t.Run` 名称），仅在复杂夹具或非直观边界补充意图注释，不强制套用集成测试块模板。

## 6. 环境隔离与数据清理

- **后端测试**：`NewTestApp(t, ...)` 通过 `testutil.TempDir(t)` 创建独立目录并完整迁移，内建路径断言确保不触碰项目 `data/`；按逆序先关闭 HTTP 服务及 SQLite，再回收临时目录。回收前检查路径及链接，Windows 使用回收站，Linux 移动到用户 Trash；不执行物理删除。Windows 不验证 POSIX 权限位和 Unix SIGTERM，后者明确跳过并保留 Linux 验收。
- **前端 L1 单测**：纯内存 Node 进程执行，零磁盘数据库与浏览器依赖；用例间通过 `beforeEach` / `afterEach` 复位 Zustand Store、`vi.useRealTimers()` 与 Spy 状态，严禁依赖宿主机当前日期或单一时区。
- **前端临时视觉预览**：临时预览入口与截图必须放在仓库外的 `mktemp -d "${TMPDIR:-/tmp}/babylog-ui-preview.XXXXXX"`，审视后立即清理，不写入仓库、`.gitignore` 目录或 CI。`scripts/lint-guardrails.sh` 会静态放行 `tests/**/*.test.ts`（及 `tests/` 下纯 TS 辅助模块），同时拦截 `src/` 与非 `tests/` 目录下的游离前端测试文件、`*__temp_preview__*`、违禁 DOM 测试依赖（`jsdom`/`happy-dom`/`@testing-library/*`）及误入源码或 Git 索引的 `*.sqlite*` 文件。

## 7. OpenSpec `test-plan.md` 联动规范

编写 OpenSpec 变更的 `test-plan.md` 与执行 `apply` 验收时遵守：

- **Unit Tests**：列出纯计算、校验规则、状态机、表单 codec、核心 Store 或底层不变量用例——同时涵盖后端 `backend/internal/<domain>/*_test.go` 与前端 `tests/{lib,codecs,stores}/*.test.ts`；若本次变更仅涉及常规接口编排、简单 CRUD 或纯样式调整，无新增纯逻辑时写 `None` 并说明原因，不为普通 CRUD 重复新增 `store_test.go`。
- **Integration Tests**：直接映射到 `backend/internal/integration/<capability>_test.go`（或 `cross_module_journeys_test.go`），明确引用的 `capability / requirement / scenario`、使用的 `Scenario` 前置数据、真实 HTTP 请求与落库回读断言。
- **审查核对**：勾选含测试的 task 前，逐条比对 `test-plan.md` 与测试实现（后端含 `Spec:` 注释与真实写入回读断言，前端含边界与负向输入断言），确认无空洞兜底断言。

## 8. 测试变更评审与防退化治理

### 8.1 变更判定口径（先体系层、后断言层）

评审新增或修改的测试代码时，先审体系层结构、再审单条断言细节：

1. **用例归属**：用例是否落在正确的 L1 / L2 / L3 层级（前端纯 TS 逻辑在 `tests/`、Go 纯计算在 `*_test.go`、底层存储不变量在 `store_test.go`、API 业务流在 `internal/integration/`、进程/二进制验证在 L3），避免跨层漂移或同规则多层重复堆砌。
2. **断言强度**：断言是否覆盖真实可观察行为（HTTP 状态码、安全 Cookie 属性、结构化错误 `code`、JSON 字段、写后回读或只读 SQLite 落库终态、拒绝路径零脏写），而不是仅校验无报错、切片长度或刚写入的内存值。
3. **环境确定性**：是否彻底消除宿主机日期、本地时区与调度竞态依赖（后端统一 `FakeClock` 禁 `time.Sleep`，前端固定 `vi.useFakeTimers()` 并在 `TZ=UTC` 与 `TZ=Asia/Shanghai` 下一致，并发用例不在 worker goroutine 内调用 `t.Fatalf`）。
4. **数据隔离**：用例间是否零共享可变状态、数据库与临时文件是否严格落在 `t.TempDir()` / `$TMPDIR` 并自动清理、绝不触碰项目 `data/`。

### 8.2 修改测试的 3 条红线

1. **不削弱断言**：禁止为了快速让改动通过而删减断言、放宽错误码或状态码校验、用弱断言（如 `toBeTruthy` / 仅查非空）替代精确字段与终态校验，或将失败场景改成容忍异常返回。
2. **不静默跳过**：禁止在任何层级使用 `t.Skip`（包括 `t.Run` 表驱动子测试）、条件编译/过滤绕开用例，或保留前端 `it.skip` / `describe.skip` / `it.todo` / 孤立 `.only`（由 `pnpm test:go:guard` 与 `pnpm test:web:guard` 在 CI 硬门禁自动阻断）。
3. **不下调覆盖率阈值**：禁止在 `scripts/go-coverage-baseline.json` 中下调总基线或任何生产包下限；新增生产包必须显式纳入基线或说明理由列入排除清单。

### 8.3 9 项测试有效性检查清单（与 `.opencodereview/rule.json` 锚定）

人工代码审查与 OpenCodeReview 语义审查（规则单一事实来源：[`.opencodereview/rule.json`](../.opencodereview/rule.json)）共用以下 9 项核查锚点：

| 序号 | 检查项 | 核心核查要点 | 锚定 `.opencodereview/rule.json` 规则 |
| --- | --- | --- | --- |
| 1 | **分层与运行边界纯洁** | 前端严守纯 Node 零 DOM 依赖；后端纯单测禁 `database.Open`；集成测试保持单场景单函数 + `t.Parallel()`，不在顶层用 `t.Run` 拼巨型用例。 | `backend/**/*_test.go` #6、`tests/**/*.test.ts` #1 |
| 2 | **断言深度与目标一致** | 逐项核对每个 HTTP 动词、排序、全零填充、反向越权主体、正常/边界/负向输入，禁止弱断言与反向断言。 | `backend/**/*_test.go` #1、`tests/**/*.test.ts` #2 |
| 3 | **写后回读落库终态** | `Update`（含跨子类型清空可空列为 `NULL`）、`Delete`、`BatchUpdate` 事务回滚与会话过期清理须经 API 回读或只读 SQLite 查证；拒绝场景核验零脏写。 | `backend/**/*_test.go` #2 |
| 4 | **真实 HTTP API 造数与状态码先行** | 集成测试业务前置数据 100% 经 `Scenario`/真实对外 API 构造，严禁直接 SQL 插入业务行；响应须经 `DecodeOK`/`DecodeStatus` 先判状态码再解包，解引用前先判空判长。 | `backend/**/*_test.go` #3 |
| 5 | **全局分流错误 `code` 精准断言** | 凡 `src/lib/http.ts` 按结构化 `code` 做全局分流的接口（如 `INVALID_CREDENTIALS`、`PASSWORD_CHANGE_REQUIRED`），必须解码并断言精确 `code`。 | `backend/**/*_test.go` #5 |
| 6 | **并发测试协程安全** | 并发 worker goroutine 严禁直接或间接调用 `t.Fatalf`/`t.FailNow`，须收集结果并于 `wg.Wait()` 后由主协程统一断言。 | `backend/**/*_test.go` #4 |
| 7 | **确定性时间与状态复位** | 后端注入 `FakeClock` 且禁 `time.Sleep`，无 `FakeClock` 的真实进程 CLI 测试使用相对时间；前端复位 Zustand Store、Spy 与假时钟且跨时区结果一致。 | `backend/**/*_test.go` #4、`tests/**/*.test.ts` #3 |
| 8 | **零伪测试与零静默跳过** | 严禁读取源码文本/正则或单 SQL 文件替代真实运行与迁移；严禁 `t.Skip`、`.skip`/`.todo`/`.only` 及照抄被测实现或当下返回值凑期望。 | `backend/**/*_test.go` #1/#6、`tests/**/*.test.ts` #2 |
| 9 | **静态中文注释与规格追溯** | 集成测试补齐 `Spec:` 与 1:1 步骤编号；注释只陈述静态意图与防漏点，严禁历史叙事/修复旁白与过时说明。 | `backend/**/*_test.go` #7、`tests/**/*.test.ts` #4 |

### 8.4 覆盖率棘轮、防静默跳过下限与 PR 测试配套提醒维护规则

- **Go 覆盖率棘轮（`scripts/go-coverage-baseline.json` + `scripts/check-go-coverage.mjs`）**：
  - 采集口径固定为 `CGO_ENABLED=0 go test -count=1 -coverpkg=./internal/... -coverprofile=<tmp> ./internal/...`，按代码块键（`file:start,end`）跨测试包去重合并执行计数，确保 `internal/integration` 的黑盒集成覆盖正确计入各生产包；显式排除无生产语句包（`internal/integration`、`internal/database/migrations`）与条件编译嵌入包（`internal/webui`）。
  - **只升不降**：CI 与发版流水线将实测覆盖率与总基线及全部已登记生产包下限做精确比较，任一项低于下限即非零失败并在终端与 `$GITHUB_STEP_SUMMARY` 输出明细差值；严禁在任何 PR 中下调基线。合入后实测覆盖率上升时，鼓励在后续 PR 中按新实测值向下取整到 `0.1%` 同步上调基线以锁定收益。
  - **新增包强制登记**：在 `backend/internal/` 新增生产包时，必须在同一 PR 将其写入 `scripts/go-coverage-baseline.json` 的 `packages`（设初始实测下限）或说明理由列入 `exclude`，否则守卫自动报错防止形成覆盖盲区。
- **防静默跳过下限（`scripts/test-guard-baseline.json` + `scripts/check-go-test-guard.mjs` + `scripts/check-web-test-guard.mjs`）**：
  - Go 守卫以 `-count=1 -json ./...` 运行全仓测试：通过数仅统计顶层 `Test*` 函数（忽略含 `/` 的 `t.Run` 子测试，防止表驱动计数虚高），但任何顶层或 `t.Run` 子测试出现 `Action == "skip"` 一律判失败；前端守卫以 `--allowOnly=false` 运行 Vitest JSON 报告，强制 `pending == 0`、`todo == 0`、`failed == 0` 且通过数达标。
  - 新增测试稳定合入后可按实测上调 `scripts/test-guard-baseline.json` 下限；仅在合理合并冗余用例且未削弱断言覆盖时，才允许同步调整对应计数并在 PR 正文中列出合并前后用例映射，同时更新本文档 4.3 节索引表。
- **PR 测试配套提醒（CI `Test Change Advisory` + `scripts/check-pr-test-advisory.mjs`）**：
  - 仅在 `pull_request` 事件触发，按前后端独立配对检查：改动后端生产代码（`backend/internal/**/*.go`、`backend/cmd/**/*.go`，排除 `*_test.go`）但未改动 `backend/**/*_test.go`，或改动前端纯逻辑模块（`src/lib/**/*.ts`、`src/stores/**/*.ts`、`src/components/**/*-codec.ts`、`src/components/quick-record/codecs/**/*.ts`，排除 `.d.ts`）但未改动 `tests/**/*.test.ts` 时，仅向 `$GITHUB_STEP_SUMMARY` 写入提醒清单，**不发表 PR 评论、不打标签、不阻塞合并**。

## 9. 常用验证命令

```bash
# 运行前后端全部常驻测试（默认快速模式：依次执行前端 Vitest 纯逻辑单测 + 后端 Go 单测与集成测试）
pnpm test

# 仅运行前端 L1 Vitest 纯逻辑单测（纯 Node 环境，约 1 秒完成，支持本地 -t 过滤调试）
pnpm test:web

# 运行前端 Vitest 防静默跳过与禁 .only 守卫（CI 与发版流水线必跑）
pnpm test:web:guard

# 仅运行后端 Go 单元与集成测试（默认快速静默输出，无缓存验证可加 -count=1）
pnpm test:go

# 运行后端 Go 防静默跳过守卫（解析 go test -count=1 -json ./...，校验顶层通过下限与全层级零 skip）
pnpm test:go:guard

# 运行后端 Go 跨包合并覆盖率棘轮校验（CI 与发版流水线必跑，提交前可本地核验）
pnpm test:go:coverage

# 仅运行后端 API 集成测试（按需传 -v / -run 查看明细）
pnpm test:integration
cd backend && CGO_ENABLED=0 go test -v -run TestAuthLoginRestoreAndLogoutClosedLoop ./internal/integration/...

# 运行后端集成测试与 CLI 进程测试竞态检测（需本机支持 CGO，CI 默认执行）
pnpm test:race

# 构建含内嵌前端的单二进制并执行隔离黑盒冒烟（验证 embedwebui、认证 Cookie 与 SIGTERM 优雅退出）
pnpm build && pnpm smoke:binary

# 全仓静态检查（含 Biome、静态门禁、各守卫脚本 --self-test、staticcheck、Spec 引用、中文注释门禁与 OpenSpec 校验）与类型检查
pnpm lint && pnpm check

# 非交互式环境（如 CI / Agent 校验）可加 CI=true 前缀关闭 Vitest 进度动画并收紧校验输出
CI=true pnpm verify

# 可选：启用本地 Git pre-commit 门禁钩子
pnpm hooks:install
```
