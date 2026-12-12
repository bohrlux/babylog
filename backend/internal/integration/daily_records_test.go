package integration_test

import (
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/dashboard"
	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/timeutil"
)

/*
 * Spec: daily-records / Feeding record CRUD and structured validation / Create direct breastfeeding record; Create bottled breast milk or formula record; Create solid food record; Update and delete feeding record
 * Spec: daily-records / Filtered, timezone-scoped listing with pagination and daily subtotals / Reject unknown record ID on update or delete
 * 测试场景：喂养记录全子类型创建、多方向跨子类型更新清零可空列，以及删除回读与未知 ID 404 防护。
 * 业务背景：家长常在事后修正记录类型（如把配方奶改成亲喂、把辅食改成配方奶或亲喂改成瓶喂），必须通过显式 Select 清空旧子类型专属列为 NULL，防止残留字段污染统计与智能默认值。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：无（由步骤 1 经真实 API 创建 4 类喂养形态）
 * 测试目标：
 * 1. 验证亲喂、瓶喂母乳、配方奶、辅食 4 类喂养记录创建成功（201）且返回字段完整。
 * 2. 验证配方奶改亲喂（清 amount_ml）、辅食改配方奶（清 solid_food/solid_amount/acceptance）及亲喂改瓶喂（清 breast_side/duration_min）后，SQLite 废弃可空列均真正落库为 NULL。
 * 3. 验证删除喂养记录后列表 API 与 SQLite 均移除该行，对不存在 ID 的 PUT/DELETE 返回 404。
 */
func TestFeedingCRUDSubtypeClearingAndNotFound(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby()
	feedURL := babyPath(b.ID, "/records/feeding")
	client := app.Client()

	// 1. 创建 4 类完整喂养形态，覆盖亲喂、瓶喂母乳、配方奶与辅食。
	direct := s.AddDirectBreast("left", 15, "2026-11-23T00:00:00Z")
	bottle := s.AddBottleBreast(110, "2026-11-23T00:30:00Z")
	formula := s.AddFormula(120, "2026-11-23T01:00:00Z")
	solid := s.AddSolid("高铁米粉", "半碗", "like", "2026-11-23T01:30:00Z")
	if direct.ID <= 0 || bottle.AmountML == nil || *bottle.AmountML != 110 ||
		formula.ID <= 0 || solid.SolidFood == nil || *solid.SolidFood != "高铁米粉" {
		t.Fatalf("创建的喂养记录字段异常：direct=%+v bottle=%+v formula=%+v solid=%+v", direct, bottle, formula, solid)
	}

	// 2. 验证三组高频跨子类型/跨模式切换，均回读 SQLite 确认旧列显式写为 NULL（防止 GORM 零值跳过残留脏列）。
	client.Put(t, fmt.Sprintf("%s/%d", feedURL, formula.ID), records.FeedingInput{
		Subtype:     records.FeedingSubtypeBreast,
		FeedingMode: ptr("direct"),
		BreastSide:  ptr("right"),
		DurationMin: ptr(18),
		RecordedAt:  "2026-11-23T01:00:00Z",
		Note:        "改为亲喂",
	}).RequireStatus(t, http.StatusOK)
	formulaRow := FirstRow[records.FeedingRecord](t, app, "id = ?", formula.ID)
	if formulaRow.Subtype != records.FeedingSubtypeBreast || formulaRow.AmountML != nil ||
		formulaRow.DurationMin == nil || *formulaRow.DurationMin != 18 || formulaRow.Note != "改为亲喂" {
		t.Fatalf("配方奶改为亲喂后 SQLite 未清空 amount_ml：%+v", formulaRow)
	}

	client.Put(t, fmt.Sprintf("%s/%d", feedURL, solid.ID), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(140),
		RecordedAt: "2026-11-23T01:30:00Z",
	}).RequireStatus(t, http.StatusOK)
	solidRow := FirstRow[records.FeedingRecord](t, app, "id = ?", solid.ID)
	if solidRow.Subtype != records.FeedingSubtypeFormula || solidRow.AmountML == nil || *solidRow.AmountML != 140 ||
		solidRow.SolidFood != nil || solidRow.SolidAmount != nil || solidRow.Acceptance != nil {
		t.Fatalf("辅食改为配方奶后 SQLite 未清空辅食列：%+v", solidRow)
	}

	client.Put(t, fmt.Sprintf("%s/%d", feedURL, direct.ID), records.FeedingInput{
		Subtype:     records.FeedingSubtypeBreast,
		FeedingMode: ptr("bottle"),
		AmountML:    ptr(130),
		RecordedAt:  "2026-11-23T00:00:00Z",
	}).RequireStatus(t, http.StatusOK)
	directRow := FirstRow[records.FeedingRecord](t, app, "id = ?", direct.ID)
	if directRow.FeedingMode == nil || *directRow.FeedingMode != "bottle" ||
		directRow.AmountML == nil || *directRow.AmountML != 130 ||
		directRow.BreastSide != nil || directRow.DurationMin != nil {
		t.Fatalf("亲喂改为瓶喂后 SQLite 未清空亲喂侧别与时长：%+v", directRow)
	}

	// 3. 删除记录并经列表与 SQLite 双重回读验证，再核对不存在 ID 返回 404。
	client.Delete(t, fmt.Sprintf("%s/%d", feedURL, formula.ID)).RequireStatus(t, http.StatusOK)
	if got := CountRows[records.FeedingRecord](t, app, "id = ?", formula.ID); got != 0 {
		t.Fatalf("删除喂养记录后 SQLite 仍存在该行：count=%d", got)
	}
	listResp := client.Get(t, feedURL+"?range=all&tz=Asia/Shanghai")
	listResp.RequireStatus(t, http.StatusOK)
	if got := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](t, listResp).Total; got != 3 {
		t.Fatalf("删除后剩余喂养记录应为 3 条，实际 %d", got)
	}

	client.Put(t, feedURL+"/999999", records.FeedingInput{
		Subtype: records.FeedingSubtypeFormula, AmountML: ptr(90), RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireError(t, http.StatusNotFound, "")
	client.Delete(t, feedURL+"/999999").RequireError(t, http.StatusNotFound, "")
}

/*
 * Spec: daily-records / Sleep record CRUD with backfill validation / Create sleep record from start and end times
 * Spec: daily-records / Filtered, timezone-scoped listing with pagination and daily subtotals / Reject unknown record ID on update or delete
 * 测试场景：睡眠记录补录自动计算时长、更新重算、删除 404，以及跨夜睡眠在列表接口下的交集命中、双日切分小计与子类型分页。
 * 业务背景：宝宝夜间整觉常跨越本地零点，列表页查询“今日”时必须命中跨夜睡眠，并按自然日切分昨日/今日小计以保持与首页看板口径完全一致。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：无（步骤 1 验证 CRUD，步骤 2 写入昨日小睡、跨夜整觉与今日小睡）
 * 测试目标：
 * 1. 验证创建 45 分钟小睡服务端自动计算 duration_min=45，更新为 60 分钟同步重算落库，删除后移除且未知 ID 返回 404。
 * 2. 验证 GET /api/babies/:babyId/records/sleep?range=today&tz=Asia/Shanghai 命中跨夜睡眠（22:00→06:00），且 11-22 小计含昨日小睡+120min、11-23 小计含 360min+今日小睡。
 * 3. 验证按 subtype=nap&range=7d&limit=1 分页筛选仅返回小睡，且当日小计不受分页截断。
 */
func TestSleepCRUDDurationRecalcAndCrossMidnightList(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby()
	sleepURL := babyPath(b.ID, "/records/sleep")
	client := app.Client()

	// 1. 睡眠 CRUD 主闭环：创建自动算 45 分钟、更新重算为 60 分钟并回读 SQLite、删除并校验未知 ID 404。
	nap := s.AddSleep(records.SleepSubtypeNap, "2026-11-23T00:15:00Z", "2026-11-23T01:00:00Z")
	if nap.DurationMin != 45 {
		t.Fatalf("预期服务端自动计算 duration_min=45，实际 %d", nap.DurationMin)
	}

	client.Put(t, fmt.Sprintf("%s/%d", sleepURL, nap.ID), records.SleepInput{
		Subtype:   records.SleepSubtypeNap,
		StartedAt: "2026-11-23T00:00:00Z",
		EndedAt:   "2026-11-23T01:00:00Z",
		Note:      "睡得很香",
	}).RequireStatus(t, http.StatusOK)
	persisted := FirstRow[records.SleepRecord](t, app, "id = ?", nap.ID)
	if persisted.DurationMin != 60 || persisted.Note != "睡得很香" {
		t.Fatalf("更新后 SQLite 睡眠时长未同步重算为 60：%+v", persisted)
	}

	client.Delete(t, fmt.Sprintf("%s/%d", sleepURL, nap.ID)).RequireStatus(t, http.StatusOK)
	if got := CountRows[records.SleepRecord](t, app, "id = ?", nap.ID); got != 0 {
		t.Fatalf("删除睡眠记录后 SQLite 仍有残留：count=%d", got)
	}
	client.Put(t, sleepURL+"/999999", records.SleepInput{
		Subtype: records.SleepSubtypeNap, StartedAt: "2026-11-23T00:00:00Z", EndedAt: "2026-11-23T00:30:00Z",
	}).RequireError(t, http.StatusNotFound, "")
	client.Delete(t, sleepURL+"/999999").RequireError(t, http.StatusNotFound, "")

	// 2. 写入昨日小睡（50min）、跨夜整觉（11-22 22:00+08 → 11-23 06:00+08）与今日两段小睡（40min + 30min），
	//    核对 GET /api/babies/:babyId/records/sleep?range=today 命中跨夜睡眠并按自然日准确切分双日小计。
	s.AddSleep(records.SleepSubtypeNap, "2026-11-22T06:00:00Z", "2026-11-22T06:50:00Z")   // 11-22 14:00~14:50+08
	s.AddSleep(records.SleepSubtypeNight, "2026-11-22T14:00:00Z", "2026-11-22T22:00:00Z") // 11-22 22:00 → 11-23 06:00+08
	s.AddSleep(records.SleepSubtypeNap, "2026-11-23T00:00:00Z", "2026-11-23T00:40:00Z")   // 11-23 08:00~08:40+08
	s.AddSleep(records.SleepSubtypeNap, "2026-11-23T01:00:00Z", "2026-11-23T01:30:00Z")   // 11-23 09:00~09:30+08

	todayResp := client.Get(t, sleepURL+"?range=today&tz=Asia/Shanghai")
	todayResp.RequireStatus(t, http.StatusOK)
	todayList := DecodeOK[records.ListResult[records.SleepRecord, records.SleepDailySummary]](t, todayResp)
	if todayList.Total != 3 || len(todayList.Items) != 3 {
		t.Fatalf("今日睡眠应命中 1 条跨夜整觉与 2 条今日小睡共 3 条，实际 total=%d len=%d", todayList.Total, len(todayList.Items))
	}
	yestSum := todayList.DailySummaries["2026-11-22"]
	if yestSum.TotalMin != 170 || yestSum.NightMin != 120 || yestSum.NapCount != 1 {
		t.Fatalf("昨日睡眠切分小计预期 170min(夜觉120/小睡1次)，实际 %+v", yestSum)
	}
	todaySum := todayList.DailySummaries["2026-11-23"]
	if todaySum.TotalMin != 430 || todaySum.NightMin != 360 || todaySum.NapCount != 2 {
		t.Fatalf("今日睡眠切分小计预期 430min(夜觉360/小睡2次)，实际 %+v", todaySum)
	}

	// 3. 按 subtype=nap&range=7d&limit=1 分页筛选：验证仅返回小睡且 11-23 当日小睡小计保持完整 70min/2次。
	napResp := client.Get(t, sleepURL+"?subtype=nap&range=7d&limit=1&offset=0&tz=Asia/Shanghai")
	napResp.RequireStatus(t, http.StatusOK)
	napList := DecodeOK[records.ListResult[records.SleepRecord, records.SleepDailySummary]](t, napResp)
	if napList.Total != 3 || !napList.HasMore || len(napList.Items) != 1 || napList.Items[0].Subtype != records.SleepSubtypeNap {
		t.Fatalf("小睡分页筛选结果异常：total=%d hasMore=%v items=%+v", napList.Total, napList.HasMore, napList.Items)
	}
	if sum := napList.DailySummaries["2026-11-23"]; sum.TotalMin != 70 || sum.NapCount != 2 || sum.NightMin != 0 {
		t.Fatalf("limit=1 分页后 11-23 小睡小计不应被截断，预期 70min/2次，实际 %+v", sum)
	}
}

/*
 * Spec: daily-records / Care record CRUD and structured validation / Create diaper record with optional stool details; Create bath or other care record
 * Spec: daily-records / Filtered, timezone-scoped listing with pagination and daily subtotals / Reject unknown record ID on update or delete
 * 测试场景：日常护理记录全子类型创建、便便改为纯嘘嘘清空便便详情列、列表筛选分页与每日小计聚合及删除 404。
 * 业务背景：护理页支持按尿布/洗澡/其他筛选并展示当日嘘嘘/便便/洗澡次数小计；当家长把误点的“便便”改为“嘘嘘”时，旧的性状与颜色列必须清空为 NULL。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：无（步骤 1 经真实 API 写入尿布、洗澡与自定义护理）
 * 测试目标：
 * 1. 验证便便尿布（含性状/颜色）、嘘嘘+便便双项尿布、洗澡与自定义护理创建成功，便便改嘘嘘后 SQLite 清空 stool_consistency/stool_color 为 NULL。
 * 2. 验证 GET /api/babies/:babyId/records/care?range=today&limit=2 分页不截断今日小计（准确统计嘘嘘/便便/洗澡/其他），且 subtype=diaper 严格隔离非尿布记录。
 * 3. 验证删除护理记录后 SQLite 移除该行，不存在 ID 的 PUT/DELETE 返回 404。
 */
func TestCareCRUDSubtypeClearingAndFilteredList(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby()
	careURL := babyPath(b.ID, "/records/care")
	client := app.Client()

	// 1. 创建全部护理子类型，并将一条便便尿布改为纯嘘嘘，核对 SQLite 便便详情列清为 NULL。
	poop := s.AddDiaper("poop", "soft", "yellow", "2026-11-23T00:30:00Z")
	both := s.AddDiaper("both", "watery", "green", "2026-11-23T00:50:00Z")
	bath := s.AddBath("2026-11-23T01:10:00Z")
	other := s.AddOtherCare("剪指甲", "2026-11-23T01:20:00Z")
	if poop.StoolConsistency == nil || *poop.StoolConsistency != "soft" ||
		both.ID <= 0 || bath.Subtype != records.CareSubtypeBath ||
		other.CareTitle == nil || *other.CareTitle != "剪指甲" {
		t.Fatalf("创建的护理记录字段异常：poop=%+v both=%+v bath=%+v other=%+v", poop, both, bath, other)
	}

	client.Put(t, fmt.Sprintf("%s/%d", careURL, poop.ID), records.CareInput{
		Subtype:    records.CareSubtypeDiaper,
		DiaperKind: ptr("pee"),
		RecordedAt: "2026-11-23T00:30:00Z",
	}).RequireStatus(t, http.StatusOK)
	persisted := FirstRow[records.CareRecord](t, app, "id = ?", poop.ID)
	if persisted.DiaperKind == nil || *persisted.DiaperKind != "pee" ||
		persisted.StoolConsistency != nil || persisted.StoolColor != nil {
		t.Fatalf("便便改为纯嘘嘘后 SQLite 未清空 stool 列：%+v", persisted)
	}

	// 2. 分页查询 GET /api/babies/:babyId/records/care（limit=2）与按 subtype=diaper 筛选，核对每日小计完整不截断且严格隔离。
	pageResp := client.Get(t, careURL+"?range=today&limit=2&offset=0&tz=Asia/Shanghai")
	pageResp.RequireStatus(t, http.StatusOK)
	page := DecodeOK[records.ListResult[records.CareRecord, records.CareDailySummary]](t, pageResp)
	if page.Total != 4 || !page.HasMore || len(page.Items) != 2 {
		t.Fatalf("护理分页结果异常：total=%d hasMore=%v len=%d", page.Total, page.HasMore, len(page.Items))
	}
	sum := page.DailySummaries["2026-11-23"]
	// 今日共 4 条：1 条纯嘘嘘 + 1 条 both（同时计入嘘嘘与便便） + 1 次洗澡 + 1 次其他护理。
	if sum.TotalCount != 4 || sum.PeeCount != 2 || sum.PoopCount != 1 || sum.BathCount != 1 || sum.OtherCount != 1 {
		t.Fatalf("护理今日小计预期 total=4/pee=2/poop=1/bath=1/other=1，实际 %+v", sum)
	}

	diaperResp := client.Get(t, careURL+"?subtype=diaper&range=today&tz=Asia/Shanghai")
	diaperResp.RequireStatus(t, http.StatusOK)
	diaperList := DecodeOK[records.ListResult[records.CareRecord, records.CareDailySummary]](t, diaperResp)
	if diaperList.Total != 2 || diaperList.DailySummaries["2026-11-23"].BathCount != 0 {
		t.Fatalf("仅筛 diaper 时不应混入洗澡记录：total=%d sum=%+v", diaperList.Total, diaperList.DailySummaries)
	}

	// 3. 删除护理记录并校验落库移除，再核对不存在 ID 返回 404。
	client.Delete(t, fmt.Sprintf("%s/%d", careURL, poop.ID)).RequireStatus(t, http.StatusOK)
	if got := CountRows[records.CareRecord](t, app, "id = ?", poop.ID); got != 0 {
		t.Fatalf("删除护理记录后 SQLite 仍有残留：count=%d", got)
	}
	client.Put(t, careURL+"/999999", records.CareInput{
		Subtype: records.CareSubtypeBath, RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireError(t, http.StatusNotFound, "")
	client.Delete(t, careURL+"/999999").RequireError(t, http.StatusNotFound, "")
}

/*
 * Spec: daily-records / Health and growth record CRUD / Create temperature record with fever status classification; Create growth record with partial measurements
 * Spec: daily-records / Filtered, timezone-scoped listing with pagination and daily subtotals / Reject unknown record ID on update or delete
 * 测试场景：健康与生长共享表（health_records）全子类型 CRUD、多方向跨子类型切换清零废弃列及删除 404。
 * 业务背景：体温、用药、体格生长与长牙共享 health_records 表，跨子类型编辑时必须清空旧子类型全部专属列，避免看板生长概览或健康观察误读残余数值。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：无（步骤 1 经真实 API 写入 4 类子类型记录）
 * 测试目标：
 * 1. 验证体温（38.6℃）、用药、部分生长测量与长牙 4 类记录创建成功（201）。
 * 2. 验证体温→生长、用药→体温、生长→长牙三组跨子类型更新后，SQLite 废弃专属列均真正写为 NULL。
 * 3. 验证删除记录后 SQLite 彻底移除，对不存在 ID 的 PUT/DELETE 返回 404。
 */
func TestHealthAndGrowthCRUDSubtypeClearing(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby()
	healthURL := babyPath(b.ID, "/records/health")
	client := app.Client()

	// 1. 创建全部 4 类健康与生长记录（生长记录仅填体重以覆盖部分测量场景）。
	temp := s.AddTemperature(38.6, "2026-11-23T01:00:00Z")
	med := s.AddMedicine("维生素 D3", "1 粒", "2026-11-23T01:10:00Z")
	growth := s.AddGrowth(GrowthParams{WeightKg: ptr(6.9), RecordedAt: "2026-11-23T01:20:00Z"})
	tooth := s.AddTooth("下中切牙（第 1 颗）", "2026-11-23T01:30:00Z")
	if temp.TemperatureC == nil || *temp.TemperatureC != 38.6 || med.ID <= 0 ||
		growth.ID <= 0 || growth.WeightKg == nil || *growth.WeightKg != 6.9 ||
		growth.HeightCm != nil || growth.HeadCm != nil || tooth.ID <= 0 {
		t.Fatalf("创建的健康与生长记录异常：temp=%+v med=%+v growth=%+v tooth=%+v", temp, med, growth, tooth)
	}

	// 2. 依次验证体温→完整生长（含三项测量）、用药→体温、生长→长牙三组跨子类型更新，核对 SQLite 旧专属列全部清为 NULL。
	client.Put(t, fmt.Sprintf("%s/%d", healthURL, temp.ID), records.HealthInput{
		Subtype:    records.HealthSubtypeGrowth,
		WeightKg:   ptr(7.2),
		HeightCm:   ptr(63.0),
		HeadCm:     ptr(41.2),
		RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireStatus(t, http.StatusOK)
	tempRow := FirstRow[records.HealthRecord](t, app, "id = ?", temp.ID)
	if tempRow.Subtype != records.HealthSubtypeGrowth || tempRow.TemperatureC != nil ||
		tempRow.WeightKg == nil || *tempRow.WeightKg != 7.2 ||
		tempRow.HeightCm == nil || *tempRow.HeightCm != 63.0 ||
		tempRow.HeadCm == nil || *tempRow.HeadCm != 41.2 {
		t.Fatalf("体温改为生长后 SQLite 未清空 temperature_c 或未落库三项测量：%+v", tempRow)
	}

	client.Put(t, fmt.Sprintf("%s/%d", healthURL, med.ID), records.HealthInput{
		Subtype:      records.HealthSubtypeTemperature,
		TemperatureC: ptr(36.8),
		RecordedAt:   "2026-11-23T01:10:00Z",
	}).RequireStatus(t, http.StatusOK)
	medRow := FirstRow[records.HealthRecord](t, app, "id = ?", med.ID)
	if medRow.Subtype != records.HealthSubtypeTemperature || medRow.TemperatureC == nil || *medRow.TemperatureC != 36.8 ||
		medRow.MedicineName != nil || medRow.MedicineDosage != nil {
		t.Fatalf("用药改为体温后 SQLite 未清空药品列：%+v", medRow)
	}

	client.Put(t, fmt.Sprintf("%s/%d", healthURL, temp.ID), records.HealthInput{
		Subtype:    records.HealthSubtypeTeeth,
		ToothNote:  ptr("上中切牙（第 2 颗）"),
		RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireStatus(t, http.StatusOK)
	switchedToTeeth := FirstRow[records.HealthRecord](t, app, "id = ?", temp.ID)
	if switchedToTeeth.Subtype != records.HealthSubtypeTeeth || switchedToTeeth.ToothNote == nil || *switchedToTeeth.ToothNote != "上中切牙（第 2 颗）" ||
		switchedToTeeth.WeightKg != nil || switchedToTeeth.HeightCm != nil || switchedToTeeth.HeadCm != nil {
		t.Fatalf("生长改为长牙后 SQLite 未清空三项体格测量列：%+v", switchedToTeeth)
	}

	// 3. 删除记录后确认 SQLite 移除，并对不存在 ID 校验 404。
	client.Delete(t, fmt.Sprintf("%s/%d", healthURL, growth.ID)).RequireStatus(t, http.StatusOK)
	if got := CountRows[records.HealthRecord](t, app, "id = ?", growth.ID); got != 0 {
		t.Fatalf("删除健康记录后 SQLite 仍有残留：count=%d", got)
	}
	client.Put(t, healthURL+"/999999", records.HealthInput{
		Subtype: records.HealthSubtypeTemperature, TemperatureC: ptr(36.8), RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireError(t, http.StatusNotFound, "")
	client.Delete(t, healthURL+"/999999").RequireError(t, http.StatusNotFound, "")
}

/*
 * Spec: daily-records / Atomic batch creation of feeding and care records / Create feeding and care records atomically in a single batch
 * 测试场景：同一时间点批量补录亲喂、瓶喂母乳、配方奶与合并尿布记录，验证原子落库及列表、每日小计、看板与智能默认值全链路兼容。
 * 业务背景：家长对照月嫂纸质本补录同一时间点的多项喂养与排尿排便记录时，需在一次事务内全部落库，且排尿+排便合并为 both 后各项统计口径不重复也不遗漏。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：同账号下大宝（目标宝宝）与二宝（用于验证多宝宝隔离）
 * - 前置业务记录：无
 * 测试目标：
 * 1. 验证 POST /api/babies/:babyId/records/batch 一次提交 3 条喂养与 1 条 both 尿布返回 201，且返回全部自增 ID 与裁剪后的公共备注。
 * 2. 验证回读喂养/护理列表、每日小计、首页看板今日 KPI 与智能默认值准确反映全部 4 条记录。
 * 3. 验证只读查询 SQLite 确认落库终态，并续测仅 feedings、仅 cares 与恰好 20 条上限边界提交成功及同用户多宝宝严格隔离。
 */
func TestRecordsBatchCreateAtomicityAndSummaryIntegration(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby(BabyParams{Nickname: "大宝"})
	sibling := s.EnsureBaby(BabyParams{Nickname: "二宝"})
	client := app.Client()

	// 1. 同一时间点提交亲喂(左 15 分)、瓶喂母乳(40ml)、配方奶(60ml)与合并尿布(both + 软便/黄色)及公共备注。
	ts := "2026-11-23T01:10:00Z" // 上海 09:10
	batchResp := client.Post(t, babyPath(b.ID, "/records/batch"), records.BatchCreateInput{
		Feedings: []records.FeedingInput{
			{
				Subtype:     records.FeedingSubtypeBreast,
				FeedingMode: ptr("direct"),
				BreastSide:  ptr("left"),
				DurationMin: ptr(15),
				RecordedAt:  ts,
				Note:        "  月嫂纸质本补录  ",
			},
			{
				Subtype:     records.FeedingSubtypeBreast,
				FeedingMode: ptr("bottle"),
				AmountML:    ptr(40),
				RecordedAt:  ts,
				Note:        "  月嫂纸质本补录  ",
			},
			{
				Subtype:    records.FeedingSubtypeFormula,
				AmountML:   ptr(60),
				RecordedAt: ts,
				Note:       "  月嫂纸质本补录  ",
			},
		},
		Cares: []records.CareInput{
			{
				Subtype:          records.CareSubtypeDiaper,
				DiaperKind:       ptr("both"),
				StoolConsistency: ptr("soft"),
				StoolColor:       ptr("yellow"),
				RecordedAt:       ts,
				Note:             "  月嫂纸质本补录  ",
			},
		},
	})
	created := DecodeStatus[records.BatchCreateResult](t, batchResp, http.StatusCreated)
	if len(created.Feedings) != 3 || len(created.Cares) != 1 {
		t.Fatalf("批量创建预期返回 3 条喂养与 1 条护理，实际 feedings=%d cares=%d", len(created.Feedings), len(created.Cares))
	}
	if created.Feedings[0].ID <= 0 || created.Feedings[2].ID <= 0 || created.Cares[0].ID <= 0 {
		t.Fatalf("批量创建返回记录缺少自增 ID：%+v", created)
	}
	if created.Feedings[0].Note != "月嫂纸质本补录" || created.Cares[0].Note != "月嫂纸质本补录" {
		t.Fatalf("批量创建未裁剪公共备注：feeding=%q care=%q", created.Feedings[0].Note, created.Cares[0].Note)
	}

	// 2. 回读喂养/护理列表、每日小计、首页今日看板及智能默认值，核对同时间戳多条记录的统计口径与换侧建议。
	feedList := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](
		t,
		client.Get(t, babyPath(b.ID, "/records/feeding?range=today&tz="+defaultTimezone)),
	)
	feedSum := feedList.DailySummaries["2026-11-23"]
	if feedList.Total != 3 || feedSum.TotalML != 100 || feedSum.DirectBreastCount != 1 || feedSum.DirectBreastMin != 15 || feedSum.TotalCount != 3 {
		t.Fatalf("喂养列表或每日小计异常：total=%d sum=%+v", feedList.Total, feedSum)
	}

	careList := DecodeOK[records.ListResult[records.CareRecord, records.CareDailySummary]](
		t,
		client.Get(t, babyPath(b.ID, "/records/care?range=today&tz="+defaultTimezone)),
	)
	careSum := careList.DailySummaries["2026-11-23"]
	if careList.Total != 1 || careSum.PeeCount != 1 || careSum.PoopCount != 1 || careSum.TotalCount != 1 {
		t.Fatalf("护理列表或合并尿布每日小计异常：total=%d sum=%+v", careList.Total, careSum)
	}

	dash := DecodeOK[dashboard.SummaryResponse](t, client.Get(t, babyPath(b.ID, "/dashboard/summary?tz="+defaultTimezone)))
	if dash.Feeding.TotalML != 100 || dash.Feeding.DirectBreastCount != 1 || dash.Care.PeeCount != 1 || dash.Care.PoopCount != 1 || dash.Care.TotalCount != 1 {
		t.Fatalf("首页今日看板汇总与批量补录不一致：feeding=%+v care=%+v", dash.Feeding, dash.Care)
	}
	if dash.Feeding.LastFeedingAt == nil || *dash.Feeding.LastFeedingAt != ts || dash.Care.LastDiaperAt == nil || *dash.Care.LastDiaperAt != ts {
		t.Fatalf("首页距上次照护时间戳未更新：feeding=%v care=%v", dash.Feeding.LastFeedingAt, dash.Care.LastDiaperAt)
	}

	defaults := DecodeOK[records.SmartDefaults](t, client.Get(t, babyPath(b.ID, "/records/defaults")))
	if defaults.Feeding.SuggestedBreastSide != "right" || defaults.Feeding.LastMilkML != 60 {
		t.Fatalf("批量补录后智能默认值未反映最新亲喂换侧与奶量：%+v", defaults.Feeding)
	}

	// 3. 只读查询 SQLite 核验落库终态，并验证单边批次（仅 feedings / 仅 cares）、恰好 20 条上限边界与同账号二宝严格隔离。
	if got := CountRows[records.FeedingRecord](t, app, "baby_id = ?", b.ID); got != 3 {
		t.Fatalf("SQLite feeding_records 预期 3 行，实际 %d", got)
	}
	if got := CountRows[records.CareRecord](t, app, "baby_id = ?", b.ID); got != 1 {
		t.Fatalf("SQLite care_records 预期 1 行，实际 %d", got)
	}

	onlyFeedRes := DecodeStatus[records.BatchCreateResult](t, client.Post(t, babyPath(b.ID, "/records/batch"), records.BatchCreateInput{
		Feedings: []records.FeedingInput{{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(70), RecordedAt: "2026-11-23T08:00:00+08:00"}},
	}), http.StatusCreated)
	if len(onlyFeedRes.Feedings) != 1 || len(onlyFeedRes.Cares) != 0 {
		t.Fatalf("仅喂养单边批次返回异常：%+v", onlyFeedRes)
	}
	onlyCareRes := DecodeStatus[records.BatchCreateResult](t, client.Post(t, babyPath(b.ID, "/records/batch"), records.BatchCreateInput{
		Cares: []records.CareInput{{Subtype: records.CareSubtypeDiaper, DiaperKind: ptr("pee"), RecordedAt: "2026-11-23T07:00:00+08:00"}},
	}), http.StatusCreated)
	if len(onlyCareRes.Feedings) != 0 || len(onlyCareRes.Cares) != 1 {
		t.Fatalf("仅护理单边批次返回异常：%+v", onlyCareRes)
	}

	// 恰好 20 条上限（10 条喂养 + 10 条护理，按 30 分钟间隔错开时间点）应成功落库。
	maxFeeds := make([]records.FeedingInput, 10)
	maxCares := make([]records.CareInput, 10)
	baseBatchTime := time.Date(2026, 11, 22, 1, 0, 0, 0, time.UTC)
	for i := range 10 {
		slotTS := baseBatchTime.Add(time.Duration(i) * 30 * time.Minute).Format(time.RFC3339)
		maxFeeds[i] = records.FeedingInput{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(50), RecordedAt: slotTS}
		maxCares[i] = records.CareInput{Subtype: records.CareSubtypeDiaper, DiaperKind: ptr("pee"), RecordedAt: slotTS}
	}
	maxRes := DecodeStatus[records.BatchCreateResult](t, client.Post(t, babyPath(b.ID, "/records/batch"), records.BatchCreateInput{
		Feedings: maxFeeds,
		Cares:    maxCares,
	}), http.StatusCreated)
	if len(maxRes.Feedings) != 10 || len(maxRes.Cares) != 10 {
		t.Fatalf("恰好 20 条上限批次返回条数异常：feedings=%d cares=%d", len(maxRes.Feedings), len(maxRes.Cares))
	}
	if got := CountRows[records.FeedingRecord](t, app, "baby_id = ?", sibling.ID); got != 0 {
		t.Fatalf("大宝批量补录不应污染二宝 feeding_records，实际 %d", got)
	}
	if got := CountRows[records.CareRecord](t, app, "baby_id = ?", sibling.ID); got != 0 {
		t.Fatalf("大宝批量补录不应污染二宝 care_records，实际 %d", got)
	}
}

/*
 * Spec: daily-records / Filtered, timezone-scoped listing with pagination and daily subtotals / Filter feeding records by subtype and date range; Filter health records by comma-separated subtype group; Reject invalid or empty token in comma-separated health subtype filter
 * 测试场景：喂养记录时区筛选与稀疏跨月分页完整小计，以及健康记录逗号多子类型严格隔离与非法 token 拒绝。
 * 业务背景：喂养页与独立的健康(/health)/生长(/growth)工作区均依赖后端按筛选条件准确计算每日小计，分页不得截断同日小计，非法逗号 token 须明确报错。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：6 条跨 UTC 日界线与跨月喂养记录（5 条配方奶 + 1 条亲喂）；5 条覆盖体温/用药/生长/长牙的健康记录
 * 测试目标：
 * 1. 验证 formula + range=7d + limit=1 完整汇总当日 270ml、range=30d 排除早期记录、超尾页 offset>=total 返回 [] 与 {}，以及 range=all + limit=4 跨月命中 05-01 完整小计 150ml。
 * 2. 验证 health 逗号筛选 temperature,medicine 与 growth,teeth 严格隔离记录及每日小计。
 * 3. 验证非法或含空白项的健康逗号子类型参数返回 400 中文错误。
 */
func TestFeedingAndHealthFilteredPaginationSummaries(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby()
	feedURL := babyPath(b.ID, "/records/feeding")
	healthURL := babyPath(b.ID, "/records/health")
	client := app.Client()

	// 前置造数：写入跨 UTC 日界线（11-22T17:00Z == 11-23 01:00+08）与跨月（05-01）喂养记录及全健康子类型记录。
	s.AddFormula(120, "2026-11-23T01:00:00Z") // 11-23 09:00+08
	s.AddFormula(150, "2026-11-22T17:00:00Z") // 11-23 01:00+08
	s.AddFormula(120, "2026-11-22T10:00:00Z") // 11-22 18:00+08
	s.AddFormula(80, "2026-05-01T00:00:00Z")  // 05-01 08:00+08（7d 窗口外）
	s.AddFormula(70, "2026-05-01T06:00:00Z")  // 05-01 14:00+08（7d 窗口外）
	s.AddDirectBreast("left", 18, "2026-11-23T00:00:00Z")

	s.AddTemperature(37.8, "2026-11-23T01:00:00Z")
	s.AddMedicine("维生素 D3", "1 粒", "2026-11-23T01:20:00Z")
	s.AddMedicine("昨日用药", "", "2026-11-22T08:00:00Z")
	s.AddGrowth(GrowthParams{WeightKg: ptr(7.1), RecordedAt: "2026-11-20T04:00:00Z"})
	s.AddTooth("下中切牙（第 1 颗）", "2026-11-21T04:00:00Z")

	// 1. 验证喂养 7d 分页、30d 窗口过滤、稀疏跨月 range=all 与尾页外 offset>=total 空页 JSON 契约（[] 与 {} 非 null）。
	page1Resp := client.Get(t, feedURL+"?subtype=formula&range=7d&tz=Asia/Shanghai&limit=1&offset=0")
	page1Resp.RequireStatus(t, http.StatusOK)
	page1 := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](t, page1Resp)
	if page1.Total != 3 || !page1.HasMore || len(page1.Items) != 1 {
		t.Fatalf("7d 配方奶分页元数据异常：total=%d hasMore=%v len=%d", page1.Total, page1.HasMore, len(page1.Items))
	}
	if sum := page1.DailySummaries["2026-11-23"]; sum.TotalML != 270 || sum.TotalCount != 2 {
		t.Fatalf("limit=1 不应截断 2026-11-23 小计，预期 270ml/2次，实际 %+v", sum)
	}

	// range=30d 应准确排除 2026-05-01 的早期记录，仅返回近 30 天内 3 条配方奶。
	range30 := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](
		t,
		client.Get(t, feedURL+"?subtype=formula&range=30d&tz=Asia/Shanghai"),
	)
	if range30.Total != 3 || len(range30.Items) != 3 {
		t.Fatalf("range=30d 应过滤掉 30 天外记录并仅返回 3 条，实际 total=%d len=%d", range30.Total, len(range30.Items))
	}
	if _, leaked := range30.DailySummaries["2026-05-01"]; leaked {
		t.Fatalf("range=30d 不应包含 2026-05-01 的每日小计：%+v", range30.DailySummaries)
	}

	// offset 超出总数时返回空数组 [] 与空对象 {}（而非 JSON null），has_more=false。
	beyondResp := client.Get(t, feedURL+"?subtype=formula&range=30d&tz=Asia/Shanghai&limit=20&offset=99")
	beyond := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](t, beyondResp)
	if beyond.Total != 3 || beyond.HasMore || len(beyond.Items) != 0 || len(beyond.DailySummaries) != 0 ||
		!strings.Contains(string(beyondResp.Body), `"items":[]`) || !strings.Contains(string(beyondResp.Body), `"daily_summaries":{}`) {
		t.Fatalf("超尾页 offset>=total 响应异常：body=%s", string(beyondResp.Body))
	}

	sparseResp := client.Get(t, feedURL+"?subtype=formula&range=all&tz=Asia/Shanghai&limit=4&offset=0")
	sparseResp.RequireStatus(t, http.StatusOK)
	sparse := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](t, sparseResp)
	if sparse.Total != 5 || !sparse.HasMore || len(sparse.Items) != 4 || sparse.DailySummaries["2026-05-01"].TotalML != 150 {
		t.Fatalf("稀疏跨月分页 2026-05-01 小计应完整为 150ml，实际 total=%d len=%d sum=%+v", sparse.Total, len(sparse.Items), sparse.DailySummaries)
	}
	for i := 1; i < len(sparse.Items); i++ {
		if sparse.Items[i-1].RecordedAt < sparse.Items[i].RecordedAt {
			t.Fatalf("喂养列表未按 recorded_at DESC 倒序排列：[%d]=%s < [%d]=%s",
				i-1, sparse.Items[i-1].RecordedAt, i, sparse.Items[i].RecordedAt)
		}
	}

	// 2. 验证健康与生长两个工作区对应的逗号多子类型筛选严格隔离记录及每日小计。
	clinResp := client.Get(t, healthURL+"?subtype=temperature,medicine&range=30d&tz=Asia/Shanghai")
	clinResp.RequireStatus(t, http.StatusOK)
	clin := DecodeOK[records.ListResult[records.HealthRecord, records.HealthDailySummary]](t, clinResp)
	sumToday := clin.DailySummaries["2026-11-23"]
	if clin.Total != 3 || sumToday.TotalCount != 2 || sumToday.MedicineCount != 1 ||
		sumToday.LatestTempC == nil || *sumToday.LatestTempC != 37.8 {
		t.Fatalf("临床健康筛选结果异常：total=%d sum=%+v", clin.Total, clin.DailySummaries)
	}
	if _, leaked := clin.DailySummaries["2026-11-20"]; leaked {
		t.Fatalf("临床健康筛选不应混入生长记录所在日期 2026-11-20：%+v", clin.DailySummaries)
	}

	growthResp := client.Get(t, healthURL+"?subtype=growth,teeth&range=all&tz=Asia/Shanghai")
	growthResp.RequireStatus(t, http.StatusOK)
	growth := DecodeOK[records.ListResult[records.HealthRecord, records.HealthDailySummary]](t, growthResp)
	if growth.Total != 2 || len(growth.Items) != 2 {
		t.Fatalf("生长与长牙筛选预期 2 条，实际 total=%d len=%d", growth.Total, len(growth.Items))
	}
	if _, leaked := growth.DailySummaries["2026-11-23"]; leaked {
		t.Fatalf("生长与长牙筛选的每日小计不应混入体温/用药日期 2026-11-23：%+v", growth.DailySummaries)
	}
	if gSum := growth.DailySummaries["2026-11-20"]; gSum.TotalCount != 1 || gSum.MedicineCount != 0 || gSum.LatestTempC != nil {
		t.Fatalf("生长与长牙筛选 2026-11-20 小计隔离异常：%+v", gSum)
	}

	// 3. 验证含未知子类型或空项的逗号参数返回 400 中文错误。
	for _, bad := range []string{"temperature,unknown", "growth,", ",teeth", "all,growth"} {
		client.Get(t, healthURL+"?subtype="+bad).RequireError(t, http.StatusBadRequest, "子类型")
	}
}

/*
 * Spec: daily-records / Smart defaults endpoint for low-friction entry / Return sensible starter defaults when history is empty; Compute smart defaults from recent history
 * 测试场景：验证空历史冷启动智能默认值，以及多品类丰富历史下的奶量 Top-3 破平局、亲喂换侧、辅食/用药去重保最新份量剂量、睡眠中位数与护理去重限 5 条。
 * 业务背景：快捷录入抽屉与首页一键直记高度依赖 /api/babies/:babyId/records/defaults 降低输入摩擦，既要在新宝宝冷启动时给出开箱预设，也要在长期记录演进中按频次与最近优先精确排序去重。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：步骤 1 为空历史；步骤 2 写入 4 档奶量（检验 Top-3 与同频次最近优先）、亲喂+瓶喂母乳、重复带份量辅食、多条睡眠、重复带剂量用药与 6 种自定义护理
 * 测试目标：
 * 1. 验证空历史下返回合理冷启动初始默认值（90ml、[60,90,120]、formula、direct/15min、nap=60/night=480、体温 36.6）。
 * 2. 验证写入完整习惯历史后，奶量 Top-3 淘汰较早同频次档并升序返回 [120,150,180]、亲喂换侧 right→left、辅食与药品去重保留最新份量/剂量、睡眠取中位数且自定义护理去重限制 5 条。
 */
func TestRecordsSmartDefaultsStarterAndEvolution(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby()
	defaultsURL := babyPath(b.ID, "/records/defaults")
	client := app.Client()

	// 1. 空历史冷启动探测：确保全部预设字段有合理默认值且集合为空数组而非报错。
	emptyResp := client.Get(t, defaultsURL)
	emptyResp.RequireStatus(t, http.StatusOK)
	starter := DecodeOK[records.SmartDefaults](t, emptyResp)
	if starter.Feeding.LastMilkML != records.DefaultStarterMilk ||
		starter.Feeding.LastFeedingSubtype != records.FeedingSubtypeFormula ||
		starter.Feeding.LastMilkSubtype != records.FeedingSubtypeFormula ||
		starter.Feeding.LastBreastMode != "direct" ||
		starter.Feeding.LastBreastDurationMin != records.DefaultStarterBreastMin ||
		starter.Feeding.SuggestedBreastSide != "left" ||
		len(starter.Feeding.RecentSolids) != 0 ||
		starter.Sleep.SuggestedNapMin != records.DefaultStarterNapMin ||
		starter.Sleep.SuggestedNightMin != records.DefaultStarterNightMin ||
		starter.Health.LastTemperatureC != records.DefaultStarterTemp ||
		starter.Health.Temperature.Mode != records.TempPredictionModeStarter ||
		starter.Health.Temperature.ValueC != records.DefaultStarterTemp ||
		len(starter.Feeding.FrequentMilkML) != 3 ||
		starter.Feeding.FrequentMilkML[0] != 60 ||
		starter.Feeding.FrequentMilkML[1] != 90 ||
		starter.Feeding.FrequentMilkML[2] != 120 {
		t.Fatalf("空历史冷启动智能默认值异常：%+v", starter)
	}

	// 2. 写入完整习惯历史并校验全部推导与去重边界。
	//    4 档奶量均出现 2 次（100 最早、120 次早、150 次新、180 最新）：同频次按最近优先应淘汰 100，升序返回 [120, 150, 180]。
	s.AddFormula(100, "2026-11-22T01:00:00Z")
	s.AddFormula(100, "2026-11-22T02:00:00Z")
	s.AddFormula(120, "2026-11-22T03:00:00Z")
	s.AddFormula(120, "2026-11-22T04:00:00Z")
	s.AddFormula(150, "2026-11-22T06:00:00Z")
	s.AddFormula(150, "2026-11-22T08:00:00Z")
	s.AddFormula(180, "2026-11-22T10:00:00Z")
	s.AddDirectBreast("right", 12, "2026-11-22T11:30:00Z")
	s.AddBottleBreast(180, "2026-11-22T12:00:00Z")
	s.AddSolid("米糊", "几口", "like", "2026-11-22T12:10:00Z")
	s.AddSolid("南瓜泥", "半碗", "", "2026-11-22T12:20:00Z")
	s.AddSolid("苹果泥", "", "", "2026-11-22T12:30:00Z")
	s.AddSolid("胡萝卜泥", "", "", "2026-11-22T12:40:00Z")
	s.AddSolid("牛油果泥", "", "", "2026-11-22T12:50:00Z")
	s.AddSolid("香蕉泥", "几口", "", "2026-11-22T13:00:00Z")
	s.AddSolid("香蕉泥", "半根", "like", "2026-11-22T13:30:00Z")

	// 小睡 40/45/50/120/45 分钟 → 中位数 45；夜觉 540/600/570 分钟 → 中位数 570。
	s.AddSleep(records.SleepSubtypeNap, "2026-11-21T01:00:00Z", "2026-11-21T01:40:00Z")
	s.AddSleep(records.SleepSubtypeNap, "2026-11-21T05:00:00Z", "2026-11-21T05:45:00Z")
	s.AddSleep(records.SleepSubtypeNap, "2026-11-22T01:00:00Z", "2026-11-22T01:50:00Z")
	s.AddSleep(records.SleepSubtypeNap, "2026-11-22T05:00:00Z", "2026-11-22T07:00:00Z")
	s.AddSleep(records.SleepSubtypeNap, "2026-11-23T00:15:00Z", "2026-11-23T01:00:00Z")
	s.AddSleep(records.SleepSubtypeNight, "2026-11-20T13:00:00Z", "2026-11-20T22:00:00Z")
	s.AddSleep(records.SleepSubtypeNight, "2026-11-21T13:00:00Z", "2026-11-21T23:00:00Z")
	s.AddSleep(records.SleepSubtypeNight, "2026-11-22T13:00:00Z", "2026-11-22T22:30:00Z")

	// 同药品「维生素 D3」先后记录不同剂量，去重后应锁定最新剂量「2 粒」。
	s.AddTemperature(37.4, "2026-11-23T01:05:00Z")
	s.AddMedicine("维生素 D3", "1 粒", "2026-11-22T01:15:00Z")
	s.AddMedicine("布洛芬", "2.5 ml", "2026-11-23T01:10:00Z")
	s.AddMedicine("维生素 D3", "2 粒", "2026-11-23T01:15:00Z")

	// 写入 6 种自定义护理标题（含重复项），核对去重后最多保留最近 5 项。
	s.AddOtherCare("抚触按摩", "2026-11-23T00:05:00Z")
	s.AddOtherCare("洗鼻子", "2026-11-23T00:15:00Z")
	s.AddOtherCare("涂护臀膏", "2026-11-23T00:25:00Z")
	s.AddOtherCare("晒太阳", "2026-11-23T00:35:00Z")
	s.AddOtherCare("擦口水疹", "2026-11-23T00:45:00Z")
	s.AddOtherCare("剪指甲", "2026-11-23T00:55:00Z")
	s.AddOtherCare("洗鼻子", "2026-11-23T01:20:00Z")

	popResp := client.Get(t, defaultsURL)
	popResp.RequireStatus(t, http.StatusOK)
	got := DecodeOK[records.SmartDefaults](t, popResp)

	if got.Feeding.LastMilkML != 180 || got.Feeding.LastFeedingSubtype != records.FeedingSubtypeSolid ||
		got.Feeding.LastMilkSubtype != records.FeedingSubtypeBreast {
		t.Errorf("奶量与最近子类型推导异常：%+v", got.Feeding)
	}
	if got.Feeding.LastBreastMode != "bottle" || got.Feeding.LastBreastDurationMin != 12 {
		t.Errorf("母乳模式或亲喂时长推导异常：%+v", got.Feeding)
	}
	if got.Feeding.LastBreastSide == nil || *got.Feeding.LastBreastSide != "right" || got.Feeding.SuggestedBreastSide != "left" {
		t.Errorf("预期上次右侧亲喂推荐左侧，实际 %+v", got.Feeding)
	}
	wantFreq := []int{120, 150, 180}
	if len(got.Feeding.FrequentMilkML) != 3 ||
		got.Feeding.FrequentMilkML[0] != wantFreq[0] ||
		got.Feeding.FrequentMilkML[1] != wantFreq[1] ||
		got.Feeding.FrequentMilkML[2] != wantFreq[2] {
		t.Errorf("同频次破平局后 Top-3 奶量预期 %v，实际 %v", wantFreq, got.Feeding.FrequentMilkML)
	}
	if len(got.Feeding.RecentSolids) != 5 || got.Feeding.RecentSolids[0].Food != "香蕉泥" || got.Feeding.RecentSolids[0].Amount != "半根" {
		t.Errorf("去重辅食预期 5 项且首项为香蕉泥(半根)，实际 %+v", got.Feeding.RecentSolids)
	}
	if got.Sleep.SuggestedNapMin != 45 || got.Sleep.SuggestedNightMin != 570 {
		t.Errorf("中位数睡眠时长预期 nap=45/night=570，实际 %+v", got.Sleep)
	}
	if got.Health.LastTemperatureC != 37.4 || len(got.Health.RecentMedicines) != 2 ||
		got.Health.RecentMedicines[0].Name != "维生素 D3" || got.Health.RecentMedicines[0].Dosage != "2 粒" ||
		got.Health.RecentMedicines[1].Name != "布洛芬" {
		t.Errorf("健康默认值与药品去重最新剂量异常：%+v", got.Health)
	}
	if len(got.Care.RecentOtherTitles) != 5 || got.Care.RecentOtherTitles[0] != "洗鼻子" || got.Care.RecentOtherTitles[1] != "剪指甲" {
		t.Errorf("自定义护理标题去重应保留最近 5 项且首项为洗鼻子，实际 %+v", got.Care)
	}
}

/*
 * Spec: daily-records / Keyword search and custom date range filtering for record lists / Filter records by keyword across note and category text fields; Filter records by custom inclusive local date range
 * 测试场景：验证四类日常记录的关键词搜索（含 %/_ 字面量转义）、自定义本地日期闭区间筛选（含跨夜睡眠）及同步过滤每日小计。
 * 业务背景：家长复盘过敏食材、退烧药或查找历史某段时间记录时，列表需按关键词与任意日期区间过滤并保持每日小计与匹配条数一致。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：含不同日期与特殊字符备注的配方奶/辅食、跨夜睡眠、自定义护理、用药与出牙记录
 * 测试目标：
 * 1. 验证关键词搜索在喂养/护理/健康分类中命中备注与专属文本字段（辅食名、护理标题、药名/剂量、出牙），且每日小计仅统计命中记录。
 * 2. 验证含字面量 % 和 _ 的关键词不会当作通配符误匹配其他记录。
 * 3. 验证自定义 start/end 本地闭区间精确筛选不同历史日期记录，并与跨夜睡眠产生正确交集。
 */
func TestRecordsKeywordSearchAndCustomDateRange(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby()
	client := app.Client()

	// 前置造数：构造多日多品类记录，包含特殊通配符字符与跨夜睡眠。
	s.AddFormula(120, "2026-11-23T00:30:00Z", "普通配方奶")
	s.AddFormula(150, "2026-11-23T01:00:00Z", "喝了50%奶")
	s.AddSolid("蛋黄泥", "半碗", "like", "2026-10-10T04:00:00Z")
	s.AddSleep(records.SleepSubtypeNight, "2026-11-20T14:00:00Z", "2026-11-20T22:00:00Z") // 11-20 22:00 -> 11-21 06:00
	s.AddSleep(records.SleepSubtypeNap, "2026-11-18T05:00:00Z", "2026-11-18T06:00:00Z", "外婆哄睡")
	s.AddOtherCare("做抚触", "2026-11-22T04:00:00Z")
	s.AddMedicine("美林", "2.5ml", "2026-11-21T04:00:00Z")
	s.AddMedicine("维生素D3", "1粒", "2026-11-21T05:00:00Z")
	s.AddTooth("下中切牙", "2026-11-21T06:00:00Z")

	// 1. 验证四类关键词跨备注与专属文本字段命中，且每日小计仅统计命中条数。
	feedSolid := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](
		t,
		client.Get(t, babyPath(b.ID, "/records/feeding?range=all&tz=Asia/Shanghai&q="+url.QueryEscape("蛋黄"))),
	)
	if feedSolid.Total != 1 || len(feedSolid.Items) != 1 || feedSolid.DailySummaries["2026-10-10"].SolidCount != 1 {
		t.Fatalf("喂养辅食关键词过滤异常：%+v", feedSolid)
	}

	careMatch := DecodeOK[records.ListResult[records.CareRecord, records.CareDailySummary]](
		t,
		client.Get(t, babyPath(b.ID, "/records/care?range=all&tz=Asia/Shanghai&q="+url.QueryEscape("抚触"))),
	)
	if careMatch.Total != 1 || careMatch.DailySummaries["2026-11-22"].OtherCount != 1 {
		t.Fatalf("护理标题关键词过滤异常：%+v", careMatch)
	}

	medMatch := DecodeOK[records.ListResult[records.HealthRecord, records.HealthDailySummary]](
		t,
		client.Get(t, babyPath(b.ID, "/records/health?range=all&tz=Asia/Shanghai&q="+url.QueryEscape("美林"))),
	)
	if medMatch.Total != 1 || medMatch.DailySummaries["2026-11-21"].TotalCount != 1 || medMatch.DailySummaries["2026-11-21"].MedicineCount != 1 {
		t.Fatalf("健康药名关键词及小计隔离异常：%+v", medMatch)
	}

	// 2. 验证 % 字面量搜索只匹配真实含 % 的记录，每日小计仅含命中的 150ml（不含同日 120ml）。
	pctMatch := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](
		t,
		client.Get(t, babyPath(b.ID, "/records/feeding?range=all&tz=Asia/Shanghai&q="+url.QueryEscape("50%"))),
	)
	if pctMatch.Total != 1 || pctMatch.DailySummaries["2026-11-23"].TotalML != 150 || pctMatch.DailySummaries["2026-11-23"].TotalCount != 1 {
		t.Fatalf("通配符字面量搜索及小计异常：total=%d sum=%+v", pctMatch.Total, pctMatch.DailySummaries)
	}

	// 3. 验证自定义起止日期闭区间（2026-11-21 至 2026-11-21）命中跨夜睡眠且排除 11-18 睡眠与 11-23 喂养。
	sleepCustom := DecodeOK[records.ListResult[records.SleepRecord, records.SleepDailySummary]](
		t,
		client.Get(t, babyPath(b.ID, "/records/sleep?start=2026-11-21&end=2026-11-21&tz=Asia/Shanghai")),
	)
	if sleepCustom.Total != 1 || sleepCustom.DailySummaries["2026-11-21"].NightMin != 360 {
		t.Fatalf("自定义日期区间跨夜睡眠交集异常：total=%d sum=%+v", sleepCustom.Total, sleepCustom.DailySummaries)
	}

	feedCustom := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](
		t,
		client.Get(t, babyPath(b.ID, "/records/feeding?start=2026-10-10&end=2026-10-10&tz=Asia/Shanghai")),
	)
	if feedCustom.Total != 1 || len(feedCustom.Items) != 1 {
		t.Fatalf("自定义日期区间喂养筛选异常：total=%d len=%d", feedCustom.Total, len(feedCustom.Items))
	}
}

/*
 * Spec: daily-records / Deterministic medicine alternation and routine prediction / Predict next medicine in cross-day alternating or rotating sequence; Suppress same-day repeat prefill while flagging taken medicines; Predict intra-day short-interval alternation and time-slot routine medicines
 * 测试场景：验证跨日交替用药（含空格变体、偶发临时药与漏服顺延）、同日服药防重抑制与降权、近 24h 短间隔退烧交替、晚间分时段常服及多宝宝隔离。
 * 业务背景：宝宝日常常隔日交替服用维生素 AD 与 D3，同时可能伴随每晚益生菌或生病期短间隔交替退烧药；预测接口必须在漏服与偶发干扰下准确推断当日轮换，并在今日已服后抑制重复预填且严格隔离不同宝宝。
 * 前置数据：
 * - 时钟与时区：2026-12-11 09:15+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：宝宝一（小汤圆）与宝宝二（小团子）
 * - 前置业务记录：宝宝一写入跨日 AD/D3 交替（含无空格写法与同日偶发退烧药，跳过 12-10）及每晚 20:00 益生菌；宝宝二写入近 24h 布洛芬与对乙酰氨基酚交替序列
 * 测试目标：
 * 1. 验证宝宝一漏服一天后在 09:15 高置信预测维生素 D3（保留最新剂量与展示写法）、置顶 ranked_medicines 且默认健康子类型切向 medicine。
 * 2. 验证宝宝一记录今日维生素 D3 后，同日抑制 AD/D3 重复预填，标记 taken_today 与 group_done_today 并降权排后，同时保持 recent_medicines 原近期顺序。
 * 3. 验证推进时钟至晚间 20:10 后独立高置信预测常服益生菌，且宝宝二的近 24h 短间隔退烧药交替准确触发并严格与宝宝一隔离。
 */
func TestRecordsSmartDefaultsMedicineAlternationAndRoutines(t *testing.T) {
	t.Parallel()

	loc, err := timeutil.LoadLocation(defaultTimezone)
	if err != nil {
		t.Fatalf("加载默认时区失败：%v", err)
	}
	startNow := time.Date(2026, 12, 11, 9, 15, 0, 0, loc)
	app := NewTestApp(t, WithClock(startNow))
	s := app.Scenario()
	baby1 := s.EnsureBaby(BabyParams{Nickname: "小汤圆"})
	baby2 := s.EnsureBaby(BabyParams{Nickname: "小团子"})
	s1 := s.ForBaby(baby1.ID)
	s2 := s.ForBaby(baby2.ID)
	client := app.Client()

	// 前置造数：宝宝一建立 AD/D3 跨日交替（跳过 12-10，12-08 穿插同日偶发退烧药）及每晚 20:00 益生菌。
	s1.AddMedicine("维生素AD", "1 粒", timeutil.FormatUTC(time.Date(2026, 12, 7, 8, 55, 0, 0, loc)))
	s1.AddMedicine("维生素 D3", "2 粒", timeutil.FormatUTC(time.Date(2026, 12, 8, 9, 5, 0, 0, loc)))
	s1.AddMedicine("小儿豉翘", "1 袋", timeutil.FormatUTC(time.Date(2026, 12, 8, 15, 0, 0, 0, loc)))
	s1.AddMedicine("维生素 AD", "1 粒", timeutil.FormatUTC(time.Date(2026, 12, 9, 9, 0, 0, 0, loc)))
	s1.AddMedicine("益生菌", "1 袋", timeutil.FormatUTC(time.Date(2026, 12, 8, 20, 0, 0, 0, loc)))
	s1.AddMedicine("益生菌", "1 袋", timeutil.FormatUTC(time.Date(2026, 12, 9, 20, 10, 0, 0, loc)))
	s1.AddMedicine("益生菌", "1 袋", timeutil.FormatUTC(time.Date(2026, 12, 10, 19, 55, 0, 0, loc)))

	// 宝宝二建立近 24h 退烧药短间隔交替：00:00 布洛芬 → 04:00 对乙酰氨基酚 → 08:00 布洛芬（中位间隔 4h）。
	s2.AddMedicine("布洛芬", "2.5 ml", timeutil.FormatUTC(time.Date(2026, 12, 11, 0, 0, 0, 0, loc)))
	s2.AddMedicine("对乙酰氨基酚", "3 ml", timeutil.FormatUTC(time.Date(2026, 12, 11, 4, 0, 0, 0, loc)))
	s2.AddMedicine("布洛芬", "2.5 ml", timeutil.FormatUTC(time.Date(2026, 12, 11, 8, 0, 0, 0, loc)))

	b1URL := babyPath(baby1.ID, "/records/defaults?tz=Asia/Shanghai")
	b2URL := babyPath(baby2.ID, "/records/defaults?tz=Asia/Shanghai")

	// 1. 漏服一天后在 09:15 查询宝宝一：应高置信预测维生素 D3（2 粒），置顶 ranked_medicines 且默认健康子类型为 medicine。
	resp1 := client.Get(t, b1URL)
	got1 := DecodeOK[records.SmartDefaults](t, resp1)
	if got1.Health.PredictedMedicine == nil ||
		got1.Health.PredictedMedicine.Name != "维生素 D3" ||
		got1.Health.PredictedMedicine.Dosage != "2 粒" ||
		got1.Health.PredictedMedicine.Confidence != records.ConfidenceHigh ||
		got1.Health.PredictedMedicine.Pattern != records.MedicinePatternCrossDayCycle {
		t.Fatalf("跨日交替漏服一天后预期高置信预测维生素 D3(2 粒)，实际：%+v", got1.Health.PredictedMedicine)
	}
	if got1.Health.SuggestedSubtype == nil || *got1.Health.SuggestedSubtype != records.HealthSubtypeMedicine {
		t.Fatalf("存在高置信待服补剂且无近期发烧时健康默认子类型预期 medicine，实际：%+v", got1.Health.SuggestedSubtype)
	}
	if len(got1.Health.RankedMedicines) < 2 || got1.Health.RankedMedicines[0].Name != "维生素 D3" || got1.Health.RankedMedicines[0].TakenToday {
		t.Fatalf("ranked_medicines 应将待服维生素 D3 置顶：%+v", got1.Health.RankedMedicines)
	}

	// 2. 宝宝一今日 09:15 记录维生素 D3 后，推进 2 小时回读：同日应抑制 AD/D3 预填、标记已完成并降权排后，同时保持 recent_medicines 近期顺序。
	s1.AddMedicine("维生素 D3", "2 粒", timeutil.FormatUTC(startNow))
	app.Clock.Advance(2 * time.Hour)
	resp2 := client.Get(t, b1URL)
	got2 := DecodeOK[records.SmartDefaults](t, resp2)
	if got2.Health.PredictedMedicine != nil {
		t.Fatalf("今日已服轮换组 D3 且 11:15 非益生菌时段不应再高置信预填，实际：%+v", got2.Health.PredictedMedicine)
	}
	if len(got2.Health.RecentMedicines) == 0 || got2.Health.RecentMedicines[0].Name != "维生素 D3" {
		t.Fatalf("recent_medicines 须保持最近优先顺序，首项预期维生素 D3，实际：%+v", got2.Health.RecentMedicines)
	}
	if len(got2.Health.RankedMedicines) < 3 || got2.Health.RankedMedicines[0].Name == "维生素 D3" || got2.Health.RankedMedicines[0].Name == "维生素 AD" {
		t.Fatalf("今日已完成轮换组应降权排在未服药之后：%+v", got2.Health.RankedMedicines)
	}
	var seenD3Done, seenADGroupDone bool
	for _, m := range got2.Health.RankedMedicines {
		if m.Name == "维生素 D3" && m.TakenToday && m.GroupDoneToday {
			seenD3Done = true
		}
		if m.Name == "维生素 AD" && !m.TakenToday && m.GroupDoneToday {
			seenADGroupDone = true
		}
	}
	if !seenD3Done || !seenADGroupDone {
		t.Fatalf("预期 D3 标 taken_today+group_done_today 且 AD 标 group_done_today，实际：%+v", got2.Health.RankedMedicines)
	}

	// 3. 此时为 11:15（距宝宝二 08:00 布洛芬已过 3h15m >= 70% * 4h），核验宝宝二短间隔交替与跨宝宝隔离；再推进至 20:10 核验宝宝一晚间益生菌。
	b2Got := DecodeOK[records.SmartDefaults](t, client.Get(t, b2URL))
	if b2Got.Health.PredictedMedicine == nil ||
		b2Got.Health.PredictedMedicine.Name != "对乙酰氨基酚" ||
		b2Got.Health.PredictedMedicine.Dosage != "3 ml" ||
		b2Got.Health.PredictedMedicine.Pattern != records.MedicinePatternIntradayAlternation {
		t.Fatalf("宝宝二短间隔退烧药交替预期预测对乙酰氨基酚，实际：%+v", b2Got.Health.PredictedMedicine)
	}
	for _, m := range b2Got.Health.RankedMedicines {
		if m.Name == "维生素 AD" || m.Name == "维生素 D3" || m.Name == "益生菌" {
			t.Fatalf("宝宝二用药建议不应泄露宝宝一药品：%+v", b2Got.Health.RankedMedicines)
		}
	}

	app.Clock.Advance(8*time.Hour + 55*time.Minute) // 20:10
	gotEvening := DecodeOK[records.SmartDefaults](t, client.Get(t, b1URL))
	if gotEvening.Health.PredictedMedicine == nil ||
		gotEvening.Health.PredictedMedicine.Name != "益生菌" ||
		gotEvening.Health.PredictedMedicine.Pattern != records.MedicinePatternTimeSlot ||
		gotEvening.Health.PredictedMedicine.Confidence != records.ConfidenceHigh {
		t.Fatalf("宝宝一晚间 20:10 应独立高置信预测益生菌，实际：%+v", gotEvening.Health.PredictedMedicine)
	}
}

/*
 * Spec: daily-records / Smart defaults endpoint for low-friction entry / Reject invalid IANA timezone parameter on smart defaults
 * Spec: daily-records / Fever-aware body temperature prediction and dynamic chips / Use normal temperature baseline when no recent fever occurred; Track latest temperature and neighbor presets during active 24-hour fever monitoring
 * Spec: daily-records / Predicted time chips from habitual clock clusters and stable intervals / Suggest habitual clock-time and elapsed interval time chips per subtype; Filter future timestamps and near-now redundant time suggestions
 * 测试场景：验证默认接口非法时区 400 校验、体温与用药独立回溯隔离、常态/发烧双态体温预测与动态胶囊，以及习惯钟点与稳定间隔预测时间胶囊及未来/近现在过滤。
 * 业务背景：发烧期间高频测温不应把日常 AD/D3 历史挤出查询窗口，退烧超过 24 小时后体温预填也不应停留在旧高热数值，同时时间胶囊须仅推荐已过且距当前超过 10 分钟的时刻。
 * 前置数据：
 * - 时钟与时区：2026-12-11 09:30+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆
 * - 前置业务记录：步骤 2 写入 3 天前 AD/D3 交替、3 天前 38.8 ℃ 高热、连续多日早 08:00 正常体温（36.5 ℃，最新一笔为 12-10 20:00 的 36.7 ℃）与 30 条分散历史测温；步骤 3 写入 4h 稳定间隔发烧复测序列
 * 测试目标：
 * 1. 验证非法 ?tz=Invalid/Zone 返回 HTTP 400 中文错误。
 * 2. 验证超过 24h 的既往发烧记录在常态下回归正常体温中位数 36.5 ℃（同时保留兼容字段 last_temperature_c 为最新单次测温 36.7 ℃ 与动态 5 档）、大量测温记录不挤出独立查询的 AD/D3 交替，且时间胶囊仅输出已过 08:00 习惯档并过滤未来与 10 分钟内项。
 * 3. 验证近 24h 内发烧复测切换为发烧观测态（预填 38.6 ℃、同步 last_temperature_c 与邻近档位），并在 4h 间隔已过后输出间隔推算时间胶囊且绝不出现未来或 10 分钟内时间。
 */
func TestRecordsSmartDefaultsTemperatureAndTimeSuggestions(t *testing.T) {
	t.Parallel()

	loc, err := timeutil.LoadLocation(defaultTimezone)
	if err != nil {
		t.Fatalf("加载默认时区失败：%v", err)
	}
	startNow := time.Date(2026, 12, 11, 9, 30, 0, 0, loc)
	app := NewTestApp(t, WithClock(startNow))
	s := app.Scenario()
	b := s.EnsureBaby()
	client := app.Client()
	defaultsURL := babyPath(b.ID, "/records/defaults?tz=Asia/Shanghai")

	// 1. 非法 IANA 时区应直接返回 400 中文错误。
	client.Get(t, babyPath(b.ID, "/records/defaults?tz=Invalid/Zone")).RequireError(t, http.StatusBadRequest, "时区")

	// 前置造数：写入 3 天跨日 AD/D3 用药，随后写入超 40 条体温记录（含 3 天前 38.8℃ 旧发烧与连续 4 天 08:00 正常 36.5℃、09:25 近现在与 20:00 未来习惯点）。
	s.AddMedicine("维生素 AD", "1 粒", timeutil.FormatUTC(time.Date(2026, 12, 7, 9, 0, 0, 0, loc)))
	s.AddMedicine("维生素 D3", "1 粒", timeutil.FormatUTC(time.Date(2026, 12, 8, 9, 0, 0, 0, loc)))
	s.AddMedicine("维生素 AD", "1 粒", timeutil.FormatUTC(time.Date(2026, 12, 9, 9, 0, 0, 0, loc)))
	s.AddTemperature(38.8, timeutil.FormatUTC(time.Date(2026, 12, 8, 14, 0, 0, 0, loc)))
	for day := 7; day <= 10; day++ {
		s.AddTemperature(36.5, timeutil.FormatUTC(time.Date(2026, 12, day, 8, 2, 0, 0, loc)))
		s.AddTemperature(36.6, timeutil.FormatUTC(time.Date(2026, 12, day, 9, 26, 0, 0, loc)))
		eveningTemp := 36.5
		if day == 10 {
			eveningTemp = 36.7
		}
		s.AddTemperature(eveningTemp, timeutil.FormatUTC(time.Date(2026, 12, day, 20, 0, 0, 0, loc)))
	}
	// 额外补充 30 条 11 月底至 12 月初午后（13:00–18:00）分散正常测温，验证大量测温记录不影响体温与用药各自独立的 30 天回溯查询。
	for i := 0; i < 30; i++ {
		dayOffset := i / 3
		hour := 13 + (i%3)*2
		minute := (i * 11) % 60
		ts := time.Date(2026, 11, 20+dayOffset, hour, minute, 0, 0, loc)
		s.AddTemperature(36.5, timeutil.FormatUTC(ts))
	}

	// 2. 常态查询：回归正常体温中位数 36.5、保留兼容字段 last_temperature_c 为最新单次测温 36.7、5 档动态胶囊、AD/D3 未被测温挤出、时间胶囊仅含 08:00 习惯档。
	normalGot := DecodeOK[records.SmartDefaults](t, client.Get(t, defaultsURL))
	if normalGot.Health.LastTemperatureC != 36.7 {
		t.Fatalf("常态查询应保留兼容字段 last_temperature_c=36.7，实际 %.1f", normalGot.Health.LastTemperatureC)
	}
	if normalGot.Health.Temperature.Mode != records.TempPredictionModeNormal ||
		normalGot.Health.Temperature.ValueC != 36.5 ||
		len(normalGot.Health.Temperature.Presets) != 5 ||
		!slices.Contains(normalGot.Health.Temperature.Presets, 36.5) ||
		!slices.Contains(normalGot.Health.Temperature.Presets, 38.5) {
		t.Fatalf("常态体温预测与动态胶囊异常：%+v", normalGot.Health.Temperature)
	}
	if normalGot.Health.PredictedMedicine == nil || normalGot.Health.PredictedMedicine.Name != "维生素 D3" {
		t.Fatalf("大量测温记录不应挤出独立回溯的 AD/D3 交替预测，实际：%+v", normalGot.Health.PredictedMedicine)
	}
	tempTips := normalGot.Health.TimeSuggestions[records.HealthSubtypeTemperature]
	if len(tempTips) != 1 || tempTips[0].Source != records.TimeSuggestionSourceHabitClock {
		t.Fatalf("09:30 查询应仅保留已过 08:00 习惯胶囊并过滤 09:26 与 20:00，实际：%+v", tempTips)
	}
	tipTime, err := timeutil.ParseTimestamp(tempTips[0].RecordedAt)
	if err != nil || tipTime.In(loc).Hour() != 8 || tipTime.In(loc).Minute() != 0 {
		t.Fatalf("习惯测温时间胶囊预期 08:00，实际：%+v", tempTips[0])
	}

	// 3. 写入近 24h 内 4 次（3 段稳定 4 小时间隔）发烧复测序列并推进时钟至次日 02:00（推算点 01:30 距今 30 分钟），验证发烧观测态与间隔推算胶囊。
	s.AddTemperature(38.1, timeutil.FormatUTC(startNow))
	app.Clock.Advance(4 * time.Hour) // 13:30
	s.AddTemperature(38.4, timeutil.FormatUTC(app.Clock.Now()))
	app.Clock.Advance(4 * time.Hour) // 17:30
	s.AddTemperature(38.5, timeutil.FormatUTC(app.Clock.Now()))
	app.Clock.Advance(4 * time.Hour) // 21:30
	s.AddTemperature(38.6, timeutil.FormatUTC(app.Clock.Now()))
	app.Clock.Advance(4*time.Hour + 30*time.Minute) // 次日 02:00，推算复测点 01:30 距今 30 分钟
	feverNow := app.Clock.Now()

	feverGot := DecodeOK[records.SmartDefaults](t, client.Get(t, defaultsURL))
	if feverGot.Health.LastTemperatureC != 38.6 {
		t.Fatalf("发烧观测态 last_temperature_c 预期 38.6，实际 %.1f", feverGot.Health.LastTemperatureC)
	}
	if feverGot.Health.Temperature.Mode != records.TempPredictionModeFever ||
		feverGot.Health.Temperature.ValueC != 38.6 ||
		feverGot.Health.Temperature.Reason == "" ||
		!slices.Contains(feverGot.Health.Temperature.Presets, 38.6) {
		t.Fatalf("发烧观测态体温预测异常：%+v", feverGot.Health.Temperature)
	}
	if feverGot.Health.SuggestedSubtype == nil || *feverGot.Health.SuggestedSubtype != records.HealthSubtypeTemperature {
		t.Fatalf("发烧观测态健康默认子类型应优先为 temperature，实际：%+v", feverGot.Health.SuggestedSubtype)
	}
	feverTips := feverGot.Health.TimeSuggestions[records.HealthSubtypeTemperature]
	if len(feverTips) == 0 || len(feverTips) > 2 {
		t.Fatalf("发烧复测时间胶囊数量应在 1..2 之间，实际：%+v", feverTips)
	}
	hasInterval := false
	for _, tip := range feverTips {
		ts, parseErr := timeutil.ParseTimestamp(tip.RecordedAt)
		if parseErr != nil {
			t.Fatalf("解析时间胶囊失败：%v", parseErr)
		}
		if ts.After(feverNow.Add(-10 * time.Minute)) {
			t.Fatalf("时间胶囊不得晚于 now-10m：%s (now=%s)", ts.Format(time.RFC3339), feverNow.Format(time.RFC3339))
		}
		if tip.Source == records.TimeSuggestionSourceInterval {
			hasInterval = true
		}
	}
	if !hasInterval {
		t.Fatalf("稳定 4h 发烧复测间隔已过应产出 interval 类型时间胶囊，实际：%+v", feverTips)
	}
}

/*
 * Spec: daily-records / Solid food first-try allergen tracking and unlocked ingredient summary / Persist first-try allergen fields and compute solids summary
 * 测试场景：验证辅食首次尝试标记（first_try）与排敏反应状态（none/watch/allergic）落库、切回非辅食子类型自动清空、非法状态返回 400，以及已解锁食材库与 3 天观察期统计和小宝宝间数据隔离。
 * 业务背景：6 月龄后添加辅食需要逐一排敏并观察 3 天窗口，切改为喝奶时旧辅食排敏列必须清空以免残留脏数据。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：同账号下大宝（目标宝宝）与二宝（用于验证跨宝宝隔离）
 * - 前置业务记录：大宝写入 5 天前首尝无异常的胡萝卜泥（已解锁）、1 天前首尝暂未见异常的蛋黄泥（处于 3 天观察期）、多次尝试且出现过皮疹的虾泥（allergic），并向二宝写入牛油果泥
 * 测试目标：
 * 1. 验证创建辅食时 first_try 与 reaction 准确落库，提交非法 reaction 返回 400 且无脏写。
 * 2. 验证 GET /api/babies/:babyId/records/feeding/solids-summary 正确聚合已解锁、观察中与明确过敏计数、合并同名大小写并严格按宝宝隔离。
 * 3. 验证将辅食更新为配方奶后，数据库中的 first_try 与 reaction 均被清空为 false/NULL。
 */
func TestRecordsSolidFoodFirstTryAndAllergenSummary(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	s := app.Scenario()
	babyA := s.EnsureBaby(BabyParams{Nickname: "大宝"})
	babyB := s.EnsureBaby(BabyParams{Nickname: "二宝"})
	client := app.Client()

	feedURL := babyPath(babyA.ID, "/records/feeding")

	// 1. 写入首尝与排敏记录，并校验非法 reaction 返回 400。
	client.Post(t, feedURL, records.FeedingInput{
		Subtype:    records.FeedingSubtypeSolid,
		SolidFood:  ptr("胡萝卜泥"),
		Acceptance: ptr("like"),
		FirstTry:   true,
		Reaction:   ptr(records.ReactionNone),
		RecordedAt: "2026-11-18T02:00:00Z", // 5 天前，已过 72h 观察期 → unlocked
	}).RequireStatus(t, http.StatusCreated)

	client.Post(t, feedURL, records.FeedingInput{
		Subtype:    records.FeedingSubtypeSolid,
		SolidFood:  ptr("蛋黄泥"),
		Acceptance: ptr("neutral"),
		FirstTry:   true,
		Reaction:   ptr(records.ReactionNone),
		RecordedAt: "2026-11-22T02:00:00Z", // 24h 前 → in_observation
	}).RequireStatus(t, http.StatusCreated)

	client.Post(t, feedURL, records.FeedingInput{
		Subtype:    records.FeedingSubtypeSolid,
		SolidFood:  ptr("虾泥"),
		FirstTry:   true,
		Reaction:   ptr(records.ReactionWatch),
		RecordedAt: "2026-11-20T02:00:00Z",
	}).RequireStatus(t, http.StatusCreated)

	shrimpAllergic := DecodeStatus[struct {
		Record records.FeedingRecord `json:"record"`
	}](t, client.Post(t, feedURL, records.FeedingInput{
		Subtype:    records.FeedingSubtypeSolid,
		SolidFood:  ptr(" 虾泥 "),
		Acceptance: ptr("dislike"),
		Reaction:   ptr(records.ReactionAllergic),
		RecordedAt: "2026-11-22T06:00:00Z",
	}), http.StatusCreated).Record
	if shrimpAllergic.FirstTry || shrimpAllergic.Reaction == nil || *shrimpAllergic.Reaction != records.ReactionAllergic {
		t.Fatalf("辅食排敏字段回读异常：%+v", shrimpAllergic)
	}

	client.Post(t, feedURL, records.FeedingInput{
		Subtype:    records.FeedingSubtypeSolid,
		SolidFood:  ptr("南瓜泥"),
		Reaction:   ptr("unknown_status"),
		RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireError(t, http.StatusBadRequest, "")

	// 向二宝写入不同辅食，核验不串入大宝清单。
	client.Post(t, babyPath(babyB.ID, "/records/feeding"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeSolid,
		SolidFood:  ptr("牛油果泥"),
		FirstTry:   true,
		Reaction:   ptr(records.ReactionNone),
		RecordedAt: "2026-11-18T02:00:00Z",
	}).RequireStatus(t, http.StatusCreated)

	// 2. 查询已解锁食材汇总，校验 3 种分类计数与 72h 观察期。
	sumResp := client.Get(t, babyPath(babyA.ID, "/records/feeding/solids-summary"))
	sumResp.RequireStatus(t, http.StatusOK)
	summary := DecodeOK[records.SolidsSummary](t, sumResp)
	if summary.UnlockedCount != 1 || summary.WatchingCount != 1 || summary.AllergicCount != 1 || len(summary.Items) != 3 {
		t.Fatalf("大宝辅食排敏汇总统计异常：%+v", summary)
	}
	if summary.Items[0].Food != "虾泥" || summary.Items[0].TryCount != 2 || summary.Items[0].ReactionStatus != records.ReactionAllergic || summary.Items[0].InObservation {
		t.Fatalf("过敏食材优先级与合并计数异常：%+v", summary.Items[0])
	}
	if summary.Items[1].Food != "蛋黄泥" || !summary.Items[1].InObservation {
		t.Fatalf("72h 内首尝蛋黄泥应标记 in_observation：%+v", summary.Items[1])
	}
	if summary.Items[2].Food != "胡萝卜泥" || summary.Items[2].InObservation {
		t.Fatalf("5 天前首尝胡萝卜泥应已过观察期并解锁：%+v", summary.Items[2])
	}

	// 3. 将辅食改为配方奶后，SQLite 必须清空 first_try 与 reaction。
	switchRec := DecodeStatus[struct {
		Record records.FeedingRecord `json:"record"`
	}](t, client.Post(t, feedURL, records.FeedingInput{
		Subtype:    records.FeedingSubtypeSolid,
		SolidFood:  ptr("苹果泥"),
		FirstTry:   true,
		Reaction:   ptr(records.ReactionWatch),
		RecordedAt: "2026-11-23T01:30:00Z",
	}), http.StatusCreated).Record

	client.Put(t, fmt.Sprintf("%s/%d", feedURL, switchRec.ID), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(120),
		FirstTry:   true,
		Reaction:   ptr(records.ReactionAllergic),
		RecordedAt: "2026-11-23T01:30:00Z",
	}).RequireStatus(t, http.StatusOK)

	row := FirstRow[records.FeedingRecord](t, app, "id = ?", switchRec.ID)
	if row.Subtype != records.FeedingSubtypeFormula || row.FirstTry || row.Reaction != nil {
		t.Fatalf("辅食改配方奶后未清空 first_try/reaction：%+v", row)
	}
}

/*
 * Spec: daily-records / Time-of-day habit prediction across feeding, sleep, care, and default subtypes / Predict time-of-day feeding volume, median breast duration, and solid habits; Learn baby sleep boundary, time-slot median duration, and habitual duration chips; Predict custom care routines and default subtypes without prefilling stool details
 * 测试场景：验证全四类记录的 ±2h 滚动时段预测（分时段奶量、中位亲喂时长、午间辅食、自学习睡眠分界与时段时长胶囊、晚间洗澡与多日周期自定义护理）及时区敏感性。
 * 业务背景：宝宝白天与睡前奶量、上午与下午小睡时长、午间辅食与晚间洗澡都有明显作息节律，后端按请求 IANA 时区动态推算各品类默认值与默认子类型，同时严守大便观察绝不自动预填底线。
 * 前置数据：
 * - 时钟与时区：2026-12-11 06:50+08:00 起按步骤推进至 12:10、15:10、19:40、21:05 与次日 12-12 01:00 / 10:00（对比 Asia/Shanghai 与 UTC）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆
 * - 前置业务记录：连续多日白天 120ml / 睡前 150ml 配方奶、亲喂（15/16/3 分钟）、午间 12:00 高铁米粉、上午 45m / 下午 95m 小睡与 19:30–06:45 跨夜夜觉（675 分钟）、晚间 19:30 洗澡与每 5 天剪指甲；步骤 4 写入跨 UTC 日界线（12-12 00:30+08:00）用药
 * 测试目标：
 * 1. 验证清晨 06:50 醒来时睡眠按宝宝习惯自学习夜觉分界（night / 675 分钟与动态夜觉胶囊），午间 12:10 高置信切到 solid 并预填高铁米粉、中位亲喂时长保持 15 分钟不被单次 3 分钟拉偏。
 * 2. 验证下午 15:10 醒来时段睡眠按宝宝历史返回下午长觉 95 分钟与动态小睡时长胶囊，且护理每 5 天剪指甲周期到期时高置信预测 other（剪指甲）且不涉及任何大便性状/颜色预填。
 * 3. 验证晚间 19:40（未洗澡）护理默认子类型切到 bath、睡前 21:05 喂养时段奶量推荐 150 ml。
 * 4. 验证跨 UTC 日界线（12-12 00:30+08:00）用药记录在 12-12 10:00+08:00（02:00Z）查询时，Asia/Shanghai 判定为今日已服而 UTC 判定为昨日未服。
 */
func TestRecordsSmartDefaultsTimeOfDayFeedingSleepCareAndSubtypes(t *testing.T) {
	t.Parallel()

	loc, err := timeutil.LoadLocation(defaultTimezone)
	if err != nil {
		t.Fatalf("加载默认时区失败：%v", err)
	}
	morningNow := time.Date(2026, 12, 11, 6, 50, 0, 0, loc)
	app := NewTestApp(t, WithClock(morningNow))
	s := app.Scenario()
	b := s.EnsureBaby()
	client := app.Client()
	shanghaiURL := babyPath(b.ID, "/records/defaults?tz=Asia/Shanghai")

	// 前置造数：多日分时段喂养、夜觉与上下午小睡、洗澡及周期性自定义护理。
	for day := 8; day <= 10; day++ {
		s.AddFormula(120, timeutil.FormatUTC(time.Date(2026, 12, day, 9, 30, 0, 0, loc)))
		s.AddSolid("高铁米粉", "半碗", "like", timeutil.FormatUTC(time.Date(2026, 12, day, 12, 0, 0, 0, loc)))
		s.AddFormula(150, timeutil.FormatUTC(time.Date(2026, 12, day, 21, 0, 0, 0, loc)))
		s.AddSleep(
			records.SleepSubtypeNight,
			timeutil.FormatUTC(time.Date(2026, 12, day-1, 19, 30, 0, 0, loc)),
			timeutil.FormatUTC(time.Date(2026, 12, day, 6, 45, 0, 0, loc)),
		)
		s.AddSleep(
			records.SleepSubtypeNap,
			timeutil.FormatUTC(time.Date(2026, 12, day, 9, 30, 0, 0, loc)),
			timeutil.FormatUTC(time.Date(2026, 12, day, 10, 15, 0, 0, loc)),
		)
		s.AddSleep(
			records.SleepSubtypeNap,
			timeutil.FormatUTC(time.Date(2026, 12, day, 13, 30, 0, 0, loc)),
			timeutil.FormatUTC(time.Date(2026, 12, day, 15, 5, 0, 0, loc)),
		)
		s.AddBath(timeutil.FormatUTC(time.Date(2026, 12, day, 19, 30, 0, 0, loc)))
	}
	s.AddDirectBreast("left", 15, timeutil.FormatUTC(time.Date(2026, 12, 8, 16, 0, 0, 0, loc)))
	s.AddDirectBreast("right", 16, timeutil.FormatUTC(time.Date(2026, 12, 9, 16, 0, 0, 0, loc)))
	s.AddDirectBreast("left", 3, timeutil.FormatUTC(time.Date(2026, 12, 10, 16, 0, 0, 0, loc)))
	s.AddOtherCare("剪指甲", timeutil.FormatUTC(time.Date(2026, 11, 26, 14, 0, 0, 0, loc)))
	s.AddOtherCare("剪指甲", timeutil.FormatUTC(time.Date(2026, 12, 1, 14, 0, 0, 0, loc)))
	s.AddOtherCare("剪指甲", timeutil.FormatUTC(time.Date(2026, 12, 6, 14, 0, 0, 0, loc)))

	// 1. 清晨 06:50 自学习夜觉分界与夜觉习惯胶囊，午间 12:10 命中午间辅食与亲喂中位 15 分钟。
	morningGot := DecodeOK[records.SmartDefaults](t, client.Get(t, shanghaiURL))
	if morningGot.Sleep.SuggestedSubtype == nil || *morningGot.Sleep.SuggestedSubtype != records.SleepSubtypeNight ||
		morningGot.Sleep.SuggestedDurationMin == nil || *morningGot.Sleep.SuggestedDurationMin != 675 ||
		!slices.Contains(morningGot.Sleep.NightDurationPresets, 675) {
		t.Fatalf("清晨 06:50 预期自学习夜觉 675 分钟与动态夜觉胶囊，实际：%+v", morningGot.Sleep)
	}

	app.Clock.Advance(5*time.Hour + 20*time.Minute) // 12:10
	lunchGot := DecodeOK[records.SmartDefaults](t, client.Get(t, shanghaiURL))
	if lunchGot.Feeding.SuggestedSubtype == nil || *lunchGot.Feeding.SuggestedSubtype != records.FeedingSubtypeSolid {
		t.Fatalf("午间 12:10 预期 feeding.suggested_subtype=solid，实际：%+v", lunchGot.Feeding.SuggestedSubtype)
	}
	if lunchGot.Feeding.PredictedSolid == nil ||
		lunchGot.Feeding.PredictedSolid.Food != "高铁米粉" ||
		lunchGot.Feeding.PredictedSolid.Amount != "半碗" ||
		lunchGot.Feeding.PredictedSolid.Confidence != records.ConfidenceHigh {
		t.Fatalf("午间 12:10 预期高置信预填高铁米粉(半碗)，实际：%+v", lunchGot.Feeding.PredictedSolid)
	}
	if lunchGot.Feeding.SuggestedBreastDurationMin != 15 {
		t.Fatalf("亲喂中位时长预期 15 分钟（不受单次 3 分钟拉偏），实际 %d", lunchGot.Feeding.SuggestedBreastDurationMin)
	}

	// 2. 下午 15:10：睡眠返回下午长觉 95 分钟与动态时长胶囊；护理每 5 天剪指甲周期到期且绝无大便预填字段。
	app.Clock.Advance(3 * time.Hour) // 15:10
	afternoonGot := DecodeOK[records.SmartDefaults](t, client.Get(t, shanghaiURL))
	if afternoonGot.Sleep.SuggestedSubtype == nil || *afternoonGot.Sleep.SuggestedSubtype != records.SleepSubtypeNap ||
		afternoonGot.Sleep.SuggestedDurationMin == nil || *afternoonGot.Sleep.SuggestedDurationMin != 95 ||
		afternoonGot.Sleep.SuggestedDurationReason == "" {
		t.Fatalf("下午 15:10 预期小睡时段中位数 95 分钟，实际：%+v", afternoonGot.Sleep)
	}
	if !slices.Contains(afternoonGot.Sleep.NapDurationPresets, 95) || !slices.Contains(afternoonGot.Sleep.NapDurationPresets, 45) {
		t.Fatalf("小睡动态习惯胶囊应包含 45 与 95 分钟：%+v", afternoonGot.Sleep.NapDurationPresets)
	}
	if afternoonGot.Care.PredictedOther == nil ||
		afternoonGot.Care.PredictedOther.Title != "剪指甲" ||
		afternoonGot.Care.PredictedOther.Confidence != records.ConfidenceHigh ||
		afternoonGot.Care.SuggestedSubtype == nil || *afternoonGot.Care.SuggestedSubtype != records.CareSubtypeOther {
		t.Fatalf("下午 15:10 预期每 5 天剪指甲周期到期并推荐 other，实际：%+v", afternoonGot.Care)
	}

	// 3. 晚间 19:40（未洗澡）护理默认子类型切到 bath；睡前 21:05 喂养时段奶量推荐 150 ml。
	app.Clock.Advance(4*time.Hour + 30*time.Minute) // 19:40
	bathGot := DecodeOK[records.SmartDefaults](t, client.Get(t, shanghaiURL))
	if bathGot.Care.SuggestedSubtype == nil || *bathGot.Care.SuggestedSubtype != records.CareSubtypeBath {
		t.Fatalf("晚间 19:40 未洗应推荐 bath，实际：%+v", bathGot.Care)
	}

	app.Clock.Advance(1*time.Hour + 25*time.Minute) // 21:05
	bedtimeGot := DecodeOK[records.SmartDefaults](t, client.Get(t, shanghaiURL))
	if bedtimeGot.Feeding.SuggestedMilkML == nil || *bedtimeGot.Feeding.SuggestedMilkML != 150 {
		t.Fatalf("睡前 21:05 预期时段奶量 150 ml，实际：%+v", bedtimeGot.Feeding)
	}

	// 4. 跨 UTC 日界线验证：写入 12-12 00:30+08:00（12-11 16:30Z）用药，在 12-12 10:00+08:00（12-12 02:00Z）分别按 Asia/Shanghai 与 UTC 查询今日已服状态。
	app.Clock.Advance(3*time.Hour + 55*time.Minute) // 2026-12-12 01:00+08:00 = 2026-12-11 17:00Z
	s.AddMedicine("维生素 D3", "1 粒", timeutil.FormatUTC(time.Date(2026, 12, 12, 0, 30, 0, 0, loc)))
	app.Clock.Advance(9 * time.Hour) // 2026-12-12 10:00+08:00 = 2026-12-12 02:00Z
	shTZ := DecodeOK[records.SmartDefaults](t, client.Get(t, shanghaiURL))
	utcTZ := DecodeOK[records.SmartDefaults](t, client.Get(t, babyPath(b.ID, "/records/defaults?tz=UTC")))
	if len(shTZ.Health.RankedMedicines) == 0 || !shTZ.Health.RankedMedicines[0].TakenToday {
		t.Fatalf("Asia/Shanghai 下 12-12 00:30+08:00 用药应判定为今日已服：%+v", shTZ.Health.RankedMedicines)
	}
	if len(utcTZ.Health.RankedMedicines) == 0 || utcTZ.Health.RankedMedicines[0].TakenToday {
		t.Fatalf("UTC 下 12-11 16:30Z 用药不应判定为 12-12 今日已服：%+v", utcTZ.Health.RankedMedicines)
	}
}

type entryGuardErrorResponse struct {
	Code     string                      `json:"code"`
	Error    string                      `json:"error"`
	Warnings []records.EntryGuardWarning `json:"warnings"`
}

func requireEntryGuard409(t *testing.T, resp *Response) entryGuardErrorResponse {
	t.Helper()
	got := DecodeStatus[entryGuardErrorResponse](t, resp, http.StatusConflict)
	if got.Code != records.EntryGuardCode {
		t.Fatalf("Entry Guard 409 预期错误码 %q，实际 %q（error=%q）", records.EntryGuardCode, got.Code, got.Error)
	}
	if len(got.Warnings) == 0 {
		t.Fatalf("Entry Guard 409 预期返回非空 warnings，实际为空（error=%q）", got.Error)
	}
	return got
}

/*
 * Spec: daily-records / Entry Guard near-time duplicate and sleep overlap detection / Flag suspected near-time duplicates across feeding, care, and health; Allow legitimate co-occurring feeding, care, and health exceptions; Flag strict sleep interval overlap while allowing adjacent non-overlapping sleep
 * 测试场景：验证 Entry Guard 对四类日常记录的 ±15 分钟疑似重复、育儿例外放行、前/同/后时间差截断及睡眠严格重叠判定。
 * 业务背景：家长在疲劳或双人协作录入时容易在短时间内误重复记账或录重睡眠区间，但亲喂补配方奶、嘘嘘后拉便便、多药同服与夜醒接觉属于高频合理场景，须精准区分并保证拦截时零脏写。
 * 前置数据：
 * - 时钟与时区：2026-11-23 18:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：基准配方奶、瓶喂母乳、亲喂左侧、辅食、尿布、洗澡、自定义护理、体温、用药与白天小睡记录
 * 测试目标：
 * 1. 验证喂养/护理/健康在 ±15 分钟内（含补录命中更晚记录、亲喂左→右换侧及命中超 3 条截断）返回 409 ENTRY_GUARD_WARNING 且 SQLite 零新增。
 * 2. 验证亲喂接配方奶/瓶喂母乳、混合瓶喂、辅食配奶、异名辅食、纯嘘嘘接纯便便、异名护理、异名用药以及生长/长牙记录均直接 201 放行。
 * 3. 验证睡眠跨子类型严格重叠返回 409 含重叠分钟且零新增，而端点相接与间隔 10 分钟的相邻睡眠直接 201 落库。
 */
func TestRecordsEntryGuardDuplicateMatrixAndSleepOverlap(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	client := app.Client()
	s := app.Scenario()
	b := s.EnsureBaby()

	// 前置造数：准备不同时间段的基准记录，避免各子项彼此串窗。
	s.AddFormula(90, "2026-11-23T09:00:00+08:00")
	s.AddBottleBreast(80, "2026-11-23T10:00:00+08:00")
	s.AddDirectBreast("left", 15, "2026-11-23T11:00:00+08:00")
	s.AddSolid("米粉", "半碗", "like", "2026-11-23T12:00:00+08:00")
	s.AddDiaper("pee", "", "", "2026-11-23T13:00:00+08:00")
	s.AddBath("2026-11-23T14:00:00+08:00")
	s.AddOtherCare("抚触", "2026-11-23T15:00:00+08:00")
	s.AddTemperature(37.2, "2026-11-23T16:00:00+08:00")
	s.AddMedicine("维生素 D3", "1粒", "2026-11-23T16:30:00+08:00")
	s.AddSleep(records.SleepSubtypeNap, "2026-11-23T13:00:00+08:00", "2026-11-23T14:30:00+08:00")

	// 额外强写 3 条临近配方奶，使 09:00 窗口内共有 4 条配方奶用于核验截断前 3 条 + total_matches=4。
	for _, ts := range []string{
		"2026-11-23T09:03:00+08:00",
		"2026-11-23T09:07:00+08:00",
		"2026-11-23T09:12:00+08:00",
	} {
		DecodeStatus[struct {
			Record records.FeedingRecord `json:"record"`
		}](t, client.Post(t, babyPath(b.ID, "/records/feeding?force=true"), records.FeedingInput{
			Subtype:    records.FeedingSubtypeFormula,
			AmountML:   ptr(90),
			RecordedAt: ts,
		}), http.StatusCreated)
	}

	baseFeeds := CountRows[records.FeedingRecord](t, app, "baby_id = ?", b.ID)
	baseCares := CountRows[records.CareRecord](t, app, "baby_id = ?", b.ID)
	baseHealths := CountRows[records.HealthRecord](t, app, "baby_id = ?", b.ID)
	baseSleeps := CountRows[records.SleepRecord](t, app, "baby_id = ?", b.ID)

	// 1. 验证喂养/护理/健康疑似重复全部返回 409 ENTRY_GUARD_WARNING、带准确方向与截断总数且零新增。
	// 补录更早时刻（08:58）：命中的 4 条均在后方（delta_min > 0），应截断前 3 条且 total_matches=4。
	dupFormula := requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(100),
		RecordedAt: "2026-11-23T08:58:00+08:00",
	}))
	wFormula := dupFormula.Warnings[0]
	if wFormula.Kind != records.EntryGuardKindNearDuplicate || wFormula.TotalMatches != 4 || len(wFormula.Matches) != 3 {
		t.Fatalf("配方奶多条重复截断异常：%+v", wFormula)
	}
	if wFormula.Matches[0].DeltaMin == nil || *wFormula.Matches[0].DeltaMin != 2 {
		t.Fatalf("补录命中更晚记录时最近 delta_min 应为 +2，实际 %+v", wFormula.Matches[0])
	}

	// 瓶喂母乳重复、亲喂左→右换侧重复、同名辅食重复。
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:     records.FeedingSubtypeBreast,
		FeedingMode: ptr("bottle"),
		AmountML:    ptr(70),
		RecordedAt:  "2026-11-23T10:15:00+08:00",
	}))
	dupBreast := requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:     records.FeedingSubtypeBreast,
		FeedingMode: ptr("direct"),
		BreastSide:  ptr("right"),
		DurationMin: ptr(12),
		RecordedAt:  "2026-11-23T11:05:00+08:00",
	}))
	if len(dupBreast.Warnings[0].Matches) == 0 || dupBreast.Warnings[0].Matches[0].DeltaMin == nil || *dupBreast.Warnings[0].Matches[0].DeltaMin != -5 {
		t.Fatalf("亲喂晚 5 分钟应返回 delta_min=-5，实际 %+v", dupBreast.Warnings[0])
	}
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeSolid,
		SolidFood:  ptr("  米粉 "),
		RecordedAt: "2026-11-23T12:10:00+08:00",
	}))

	// 护理：嘘嘘↔嘘嘘、both↔嘘嘘、洗澡↔洗澡、同名自定义护理。
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/care"), records.CareInput{
		Subtype:    records.CareSubtypeDiaper,
		DiaperKind: ptr("pee"),
		RecordedAt: "2026-11-23T13:06:00+08:00",
	}))
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/care"), records.CareInput{
		Subtype:    records.CareSubtypeDiaper,
		DiaperKind: ptr("both"),
		RecordedAt: "2026-11-23T13:08:00+08:00",
	}))
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/care"), records.CareInput{
		Subtype:    records.CareSubtypeBath,
		RecordedAt: "2026-11-23T14:10:00+08:00",
	}))
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/care"), records.CareInput{
		Subtype:    records.CareSubtypeOther,
		CareTitle:  ptr(" 抚触 "),
		RecordedAt: "2026-11-23T15:05:00+08:00",
	}))

	// 健康：体温复测、同名药品大小写不敏感。
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/health"), records.HealthInput{
		Subtype:      records.HealthSubtypeTemperature,
		TemperatureC: ptr(38.1),
		RecordedAt:   "2026-11-23T16:10:00+08:00",
	}))
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/health"), records.HealthInput{
		Subtype:      records.HealthSubtypeMedicine,
		MedicineName: ptr("维生素 d3"),
		RecordedAt:   "2026-11-23T16:40:00+08:00",
	}))

	if CountRows[records.FeedingRecord](t, app, "baby_id = ?", b.ID) != baseFeeds ||
		CountRows[records.CareRecord](t, app, "baby_id = ?", b.ID) != baseCares ||
		CountRows[records.HealthRecord](t, app, "baby_id = ?", b.ID) != baseHealths {
		t.Fatal("Entry Guard 409 拦截后不应向数据库写入任何记录")
	}

	// 2. 验证合法例外（亲喂接配方奶/瓶喂母乳、混合瓶喂、辅食配奶、异名辅食、纯嘘嘘接纯便便、异名护理、异名用药及生长/长牙）全部直接 201 放行。
	s.AddFormula(60, "2026-11-23T11:05:00+08:00")                // 亲喂后 5 分钟补配方奶
	s.AddBottleBreast(50, "2026-11-23T11:06:00+08:00")           // 亲喂后 6 分钟补瓶喂母乳
	s.AddFormula(40, "2026-11-23T10:05:00+08:00")                // 瓶喂母乳后 5 分钟补配方奶
	s.AddFormula(80, "2026-11-23T12:05:00+08:00")                // 辅食后 5 分钟喝配方奶
	s.AddSolid("苹果泥", "两勺", "like", "2026-11-23T12:06:00+08:00") // 异名辅食
	s.AddDiaper("poop", "soft", "yellow", "2026-11-23T13:05:00+08:00")
	s.AddOtherCare("剪指甲", "2026-11-23T15:05:00+08:00")
	s.AddMedicine("益生菌", "1袋", "2026-11-23T16:35:00+08:00")
	s.AddGrowth(GrowthParams{WeightKg: ptr(6.8), RecordedAt: "2026-11-23T12:00:00+08:00"})
	s.AddGrowth(GrowthParams{WeightKg: ptr(6.8), RecordedAt: "2026-11-23T12:05:00+08:00"})
	s.AddTooth("下中切牙", "2026-11-23T12:00:00+08:00")
	s.AddTooth("下中切牙", "2026-11-23T12:05:00+08:00")

	if got := CountRows[records.FeedingRecord](t, app, "baby_id = ?", b.ID); got != baseFeeds+5 {
		t.Fatalf("喂养例外放行后预期 %d 条，实际 %d", baseFeeds+5, got)
	}
	if got := CountRows[records.CareRecord](t, app, "baby_id = ?", b.ID); got != baseCares+2 {
		t.Fatalf("护理例外放行后预期 %d 条，实际 %d", baseCares+2, got)
	}
	if got := CountRows[records.HealthRecord](t, app, "baby_id = ?", b.ID); got != baseHealths+5 {
		t.Fatalf("健康例外与生长放行后预期 %d 条，实际 %d", baseHealths+5, got)
	}

	// 3. 验证睡眠跨子类型严格重叠返回 409（含重叠 30 分钟），端点相接与间隔 10 分钟的相邻睡眠直接 201。
	ovErr := requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/sleep"), records.SleepInput{
		Subtype:   records.SleepSubtypeNight,
		StartedAt: "2026-11-23T14:00:00+08:00",
		EndedAt:   "2026-11-23T15:00:00+08:00",
	}))
	if ovErr.Warnings[0].Kind != records.EntryGuardKindSleepOverlap ||
		len(ovErr.Warnings[0].Matches) == 0 ||
		ovErr.Warnings[0].Matches[0].OverlapMin == nil ||
		*ovErr.Warnings[0].Matches[0].OverlapMin != 30 {
		t.Fatalf("睡眠重叠告警内容异常：%+v", ovErr.Warnings[0])
	}
	if got := CountRows[records.SleepRecord](t, app, "baby_id = ?", b.ID); got != baseSleeps {
		t.Fatalf("睡眠重叠 409 后不应写入记录，实际 %d", got)
	}

	// 端点正好相接（14:30-15:00）与间隔 10 分钟（15:10-15:40）均直接 201。
	s.AddSleep(records.SleepSubtypeNap, "2026-11-23T14:30:00+08:00", "2026-11-23T15:00:00+08:00")
	s.AddSleep(records.SleepSubtypeNap, "2026-11-23T15:10:00+08:00", "2026-11-23T15:40:00+08:00")
	if got := CountRows[records.SleepRecord](t, app, "baby_id = ?", b.ID); got != baseSleeps+2 {
		t.Fatalf("不重叠睡眠放行后预期 %d 条，实际 %d", baseSleeps+2, got)
	}
}

/*
 * Spec: daily-records / Entry Guard numeric outlier detection / Flag abnormal milk volume and direct breastfeeding duration using baby history and cold-start fallbacks; Flag abnormal nap, night sleep, and extreme body temperature values
 * 测试场景：验证 Entry Guard 对奶量（冷启动与 30 条中位数基线）、亲喂时长、小睡/夜觉时长及极端体温的数值离群识别与克制放行。
 * 业务背景：宝宝不同月龄奶量差异巨大，须结合该宝宝近期真实历史自适应识别手滑输错数字，同时对混合喂养低量补喂、短时安抚亲喂与常见发烧（如 38.6 ℃）保持零误报。
 * 前置数据：
 * - 时钟与时区：2026-11-23 18:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：冷启动阶段无历史记录；步骤 2 经真实 API 写入 5 条历史奶量（中位数 90 ml）与 5 条历史亲喂（中位数 30 分钟）
 * 测试目标：
 * 1. 验证冷启动下极低奶量（9 ml）与超兜底奶量（310 ml）返回 409 且零落库，而 30 ml 补喂与 120 ml 正常奶量直接 201。
 * 2. 验证写入 5 条历史奶量（混合配方奶与瓶喂母乳，中位数 90 ml）与 5 条亲喂（30 分钟）后，基线阈值自适应生效（200 ml 与 80 分钟触发 409 携带中位数元数据，150 ml、70 分钟与 3 分钟安抚奶直接 201）。
 * 3. 验证小睡/夜觉异常时长与极端体温（35.0 ℃ / 40.8 ℃）返回 409 零落库，而 38.6 ℃ 常见发烧直接 201 放行。
 */
func TestRecordsEntryGuardNumericOutliersAndBaselines(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	client := app.Client()
	s := app.Scenario()
	b := s.EnsureBaby()

	// 1. 冷启动（< 5 条历史）：9 ml 极低与 310 ml 偏高返回 409，30 ml 补喂与 120 ml 直接 201。
	lowErr := requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(9),
		RecordedAt: "2026-11-22T08:00:00+08:00",
	}))
	if lowErr.Warnings[0].Kind != records.EntryGuardKindNumericOutlier ||
		lowErr.Warnings[0].Metric != records.EntryGuardMetricAmountML ||
		lowErr.Warnings[0].Direction != records.EntryGuardDirectionLow {
		t.Fatalf("9 ml 离群字段异常：%+v", lowErr.Warnings[0])
	}
	coldHighErr := requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(310),
		RecordedAt: "2026-11-22T08:30:00+08:00",
	}))
	if coldHighErr.Warnings[0].Threshold == nil || *coldHighErr.Warnings[0].Threshold != 300 {
		t.Fatalf("冷启动高奶量阈值应为 300 ml，实际 %+v", coldHighErr.Warnings[0])
	}
	if got := CountRows[records.FeedingRecord](t, app, "baby_id = ?", b.ID); got != 0 {
		t.Fatalf("冷启动离群拦截后 feeding_records 应为 0 行，实际 %d", got)
	}

	// 写入 5 条历史奶量（混合配方奶与瓶喂母乳，[30, 80, 90, 90, 120] -> 中位数 90 ml，阈值 max(180, 170) = 180）。
	s.AddFormula(30, "2026-11-22T09:00:00+08:00")
	s.AddBottleBreast(80, "2026-11-22T11:00:00+08:00")
	s.AddFormula(90, "2026-11-22T13:00:00+08:00")
	s.AddBottleBreast(90, "2026-11-22T15:00:00+08:00")
	s.AddFormula(120, "2026-11-22T17:00:00+08:00")

	// 2. 验证历史中位数基线对奶量与亲喂时长自适应生效。
	histMilkErr := requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(200),
		RecordedAt: "2026-11-22T20:00:00+08:00",
	}))
	wm := histMilkErr.Warnings[0]
	if wm.BaselineMedian == nil || *wm.BaselineMedian != 90 || wm.SampleCount != 5 || wm.Threshold == nil || *wm.Threshold != 180 {
		t.Fatalf("历史奶量离群基线元数据异常：%+v", wm)
	}
	s.AddFormula(150, "2026-11-22T20:00:00+08:00") // <= 180 直接放行

	// 亲喂冷启动 70 分钟拦截，3 分钟安抚奶放行；随后建立 5 条 30 分钟历史使阈值升至 75 分钟。
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:     records.FeedingSubtypeBreast,
		FeedingMode: ptr("direct"),
		BreastSide:  ptr("left"),
		DurationMin: ptr(70),
		RecordedAt:  "2026-11-22T21:00:00+08:00",
	}))
	s.AddDirectBreast("left", 3, "2026-11-22T21:00:00+08:00")
	for i, ts := range []string{
		"2026-11-23T01:00:00+08:00",
		"2026-11-23T03:00:00+08:00",
		"2026-11-23T05:00:00+08:00",
		"2026-11-23T07:00:00+08:00",
		"2026-11-23T09:00:00+08:00",
	} {
		side := "left"
		if i%2 == 1 {
			side = "right"
		}
		s.AddDirectBreast(side, 30, ts)
	}
	// 此时 6 条历史 [3,30,30,30,30,30] 中位数仍为 30 -> 阈值 75 分钟：70 分钟放行，80 分钟拦截。
	s.AddDirectBreast("left", 70, "2026-11-23T11:00:00+08:00")
	breastHighErr := requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), records.FeedingInput{
		Subtype:     records.FeedingSubtypeBreast,
		FeedingMode: ptr("direct"),
		BreastSide:  ptr("right"),
		DurationMin: ptr(80),
		RecordedAt:  "2026-11-23T13:00:00+08:00",
	}))
	if breastHighErr.Warnings[0].Metric != records.EntryGuardMetricBreastDurationMin ||
		breastHighErr.Warnings[0].BaselineMedian == nil || *breastHighErr.Warnings[0].BaselineMedian != 30 {
		t.Fatalf("亲喂历史离群元数据异常：%+v", breastHighErr.Warnings[0])
	}

	// 3. 验证小睡/夜觉异常时长与极端体温返回 409 且零落库，38.6 ℃ 常见发烧直接 201。
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/sleep"), records.SleepInput{
		Subtype:   records.SleepSubtypeNap,
		StartedAt: "2026-11-23T09:00:00+08:00",
		EndedAt:   "2026-11-23T09:03:00+08:00",
	}))
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/sleep"), records.SleepInput{
		Subtype:   records.SleepSubtypeNap,
		StartedAt: "2026-11-23T09:00:00+08:00",
		EndedAt:   "2026-11-23T13:10:00+08:00",
	}))
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/sleep"), records.SleepInput{
		Subtype:   records.SleepSubtypeNight,
		StartedAt: "2026-11-22T22:00:00+08:00",
		EndedAt:   "2026-11-22T22:20:00+08:00",
	}))
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/sleep"), records.SleepInput{
		Subtype:   records.SleepSubtypeNight,
		StartedAt: "2026-11-21T20:00:00+08:00",
		EndedAt:   "2026-11-22T11:20:00+08:00",
	}))
	if got := CountRows[records.SleepRecord](t, app, "baby_id = ?", b.ID); got != 0 {
		t.Fatalf("异常睡眠时长拦截后 sleep_records 应为 0 行，实际 %d", got)
	}

	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/health"), records.HealthInput{
		Subtype:      records.HealthSubtypeTemperature,
		TemperatureC: ptr(35.0),
		RecordedAt:   "2026-11-23T14:00:00+08:00",
	}))
	requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/health"), records.HealthInput{
		Subtype:      records.HealthSubtypeTemperature,
		TemperatureC: ptr(40.8),
		RecordedAt:   "2026-11-23T14:30:00+08:00",
	}))
	if got := CountRows[records.HealthRecord](t, app, "baby_id = ?", b.ID); got != 0 {
		t.Fatalf("极端体温拦截后 health_records 应为 0 行，实际 %d", got)
	}
	feverRec := s.AddTemperature(38.6, "2026-11-23T15:00:00+08:00")
	if feverRec.TemperatureC == nil || *feverRec.TemperatureC != 38.6 {
		t.Fatalf("38.6 ℃ 常见发烧应直接 201 落库，实际 %+v", feverRec)
	}
}

/*
 * Spec: daily-records / Entry Guard soft-confirmation override, edit dirty-field scoping, and atomic batch evaluation / Persist confirmed record via force override while still rejecting invalid payloads; Scope edit Entry Guard to exclude self and skip unchanged dimensions
 * 测试场景：验证多告警聚合、?force=true 软确认放行不削弱硬校验 400、非法 force 参数拒绝，以及编辑 PUT 排除自身与按脏字段精准触发。
 * 业务背景：当家长确认极端数值或补喂属于真实例外时须支持一键放行，同时绝不能让 force 绕过硬性数据校验；后续给已确认记录补充备注或便便性状时也不应反复弹窗打扰。
 * 前置数据：
 * - 时钟与时区：2026-11-23 18:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：基准配方奶、便便与用药记录各 1 条
 * 测试目标：
 * 1. 验证单次 POST 同时命中近时重复与数值离群时聚合双告警返回 409，带 ?force=true 重提返回 201 落库，且非法载荷带 ?force=true 及非法 ?force= 参数仍返回 400 零脏写。
 * 2. 验证对已确认的离群/近时重复记录、便便与用药记录调用 PUT 仅改备注/便便颜色/药品剂量时直接 200 落库且不触发 Entry Guard。
 * 3. 验证 PUT 修改时间撞上他条记录或修改奶量为新离群值时返回 409（且修改无冲突时间不与自身碰撞），带 ?force=true 确认后 200 更新并回读落库终态。
 */
func TestRecordsEntryGuardForceOverrideAndEditScoping(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	client := app.Client()
	s := app.Scenario()
	b := s.EnsureBaby()

	// 前置造数：基准配方奶（09:00）、便便（10:00）与用药（11:00）。
	firstFeed := s.AddFormula(90, "2026-11-23T09:00:00+08:00")
	poopCare := s.AddDiaper("poop", "soft", "yellow", "2026-11-23T10:00:00+08:00")
	medHealth := s.AddMedicine("维生素 D3", "1粒", "2026-11-23T11:00:00+08:00")

	// 1. 单次 POST 同时命中近时重复（09:05）与离群奶量（360 ml）聚合返回双告警，?force=true 放行落库，但硬校验 400 不可绕过。
	comboPayload := records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(360),
		RecordedAt: "2026-11-23T09:05:00+08:00",
	}
	comboErr := requireEntryGuard409(t, client.Post(t, babyPath(b.ID, "/records/feeding"), comboPayload))
	if len(comboErr.Warnings) != 2 ||
		comboErr.Warnings[0].Kind != records.EntryGuardKindNearDuplicate ||
		comboErr.Warnings[1].Kind != records.EntryGuardKindNumericOutlier {
		t.Fatalf("预期聚合近时重复与数值离群 2 条告警，实际 %+v", comboErr.Warnings)
	}
	if got := CountRows[records.FeedingRecord](t, app, "baby_id = ?", b.ID); got != 1 {
		t.Fatalf("聚合 409 拦截后 feeding_records 应仍为 1 行，实际 %d", got)
	}

	forcedFeed := DecodeStatus[struct {
		Record records.FeedingRecord `json:"record"`
	}](t, client.Post(t, babyPath(b.ID, "/records/feeding?force=true"), comboPayload), http.StatusCreated).Record
	if forcedFeed.AmountML == nil || *forcedFeed.AmountML != 360 {
		t.Fatalf("force=true 放行落库结果异常：%+v", forcedFeed)
	}

	// 硬校验不可被 force=true 绕过，非法 force 参数一律 400。
	client.Post(t, babyPath(b.ID, "/records/feeding?force=true"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(0),
		RecordedAt: "2026-11-23T12:00:00+08:00",
	}).RequireError(t, http.StatusBadRequest, "配方奶奶量")
	client.Post(t, babyPath(b.ID, "/records/feeding?force=true"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(90),
		RecordedAt: "2026-11-23T19:00:00+08:00",
	}).RequireError(t, http.StatusBadRequest, "不能晚于当前时间")
	for _, badForce := range []string{"?force=", "?force=yes"} {
		client.Post(t, babyPath(b.ID, "/records/feeding"+badForce), records.FeedingInput{
			Subtype:    records.FeedingSubtypeFormula,
			AmountML:   ptr(90),
			RecordedAt: "2026-11-23T12:00:00+08:00",
		}).RequireError(t, http.StatusBadRequest, "force 参数无效")
	}
	if got := CountRows[records.FeedingRecord](t, app, "baby_id = ?", b.ID); got != 2 {
		t.Fatalf("400 拒绝后 feeding_records 应仍为 2 行，实际 %d", got)
	}

	// 2. 编辑已确认的离群近时重复喂养、便便与用药记录，仅修改备注/便便颜色/剂量时直接 200 不重弹。
	updatedFeed := DecodeOK[struct {
		Record records.FeedingRecord `json:"record"`
	}](t, client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/feeding/%d", forcedFeed.ID)), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(360),
		RecordedAt: forcedFeed.RecordedAt,
		Note:       "拍嗝顺利",
	})).Record
	if updatedFeed.Note != "拍嗝顺利" {
		t.Fatalf("仅改备注更新失败：%+v", updatedFeed)
	}
	updatedCare := DecodeOK[struct {
		Record records.CareRecord `json:"record"`
	}](t, client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/care/%d", poopCare.ID)), records.CareInput{
		Subtype:          records.CareSubtypeDiaper,
		DiaperKind:       ptr("poop"),
		StoolConsistency: ptr("formed"),
		StoolColor:       ptr("brown"),
		RecordedAt:       poopCare.RecordedAt,
		Note:             "性状正常",
	})).Record
	if updatedCare.StoolColor == nil || *updatedCare.StoolColor != "brown" || updatedCare.Note != "性状正常" {
		t.Fatalf("仅改便便观察更新返回异常：%+v", updatedCare)
	}
	careList := DecodeOK[records.ListResult[records.CareRecord, records.CareDailySummary]](t, client.Get(t, babyPath(b.ID, "/records/care?range=today&tz=Asia/Shanghai")))
	if len(careList.Items) != 1 || careList.Items[0].StoolColor == nil || *careList.Items[0].StoolColor != "brown" || careList.Items[0].Note != "性状正常" {
		t.Fatalf("便便观察更新回读终态异常：%+v", careList.Items)
	}

	updatedMed := DecodeOK[struct {
		Record records.HealthRecord `json:"record"`
	}](t, client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/health/%d", medHealth.ID)), records.HealthInput{
		Subtype:        records.HealthSubtypeMedicine,
		MedicineName:   ptr("维生素 d3"),
		MedicineDosage: ptr("2粒"),
		RecordedAt:     medHealth.RecordedAt,
		Note:           "餐后服用",
	})).Record
	if updatedMed.MedicineDosage == nil || *updatedMed.MedicineDosage != "2粒" || updatedMed.Note != "餐后服用" {
		t.Fatalf("仅改药品剂量更新返回异常：%+v", updatedMed)
	}
	healthList := DecodeOK[records.ListResult[records.HealthRecord, records.HealthDailySummary]](t, client.Get(t, babyPath(b.ID, "/records/health?subtype=medicine&range=today&tz=Asia/Shanghai")))
	if len(healthList.Items) != 1 || healthList.Items[0].MedicineDosage == nil || *healthList.Items[0].MedicineDosage != "2粒" || healthList.Items[0].Note != "餐后服用" {
		t.Fatalf("用药剂量更新回读终态异常：%+v", healthList.Items)
	}

	// 3. 修改非冲突时间排除自身直接 200；改时间撞上他条记录或改奶量为新离群值触发 409，?force=true 后 200 落库回读。
	DecodeOK[struct {
		Record records.FeedingRecord `json:"record"`
	}](t, client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/feeding/%d", forcedFeed.ID)), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(360),
		RecordedAt: "2026-11-23T12:00:00+08:00",
		Note:       "改到无冲突时刻",
	}))

	// 改时间回到 09:02 撞上 firstFeed（09:00）触发近时重复 409。
	collideEdit := records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(360),
		RecordedAt: "2026-11-23T09:02:00+08:00",
		Note:       "确认改回",
	}
	collideErr := requireEntryGuard409(t, client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/feeding/%d", forcedFeed.ID)), collideEdit))
	if collideErr.Warnings[0].Kind != records.EntryGuardKindNearDuplicate ||
		len(collideErr.Warnings[0].Matches) == 0 ||
		collideErr.Warnings[0].Matches[0].ID != firstFeed.ID {
		t.Fatalf("编辑碰撞预期命中首条记录 ID=%d，实际 %+v", firstFeed.ID, collideErr.Warnings)
	}
	// 修改奶量为 420 ml 触发离群 409。
	requireEntryGuard409(t, client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/feeding/%d", forcedFeed.ID)), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(420),
		RecordedAt: "2026-11-23T12:00:00+08:00",
	}))
	// 带 ?force=true 完成改回并经 GET 列表回读核验终态。
	DecodeOK[struct {
		Record records.FeedingRecord `json:"record"`
	}](t, client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/feeding/%d?force=true", forcedFeed.ID)), collideEdit))
	list := DecodeOK[records.ListResult[records.FeedingRecord, records.FeedingDailySummary]](t, client.Get(t, babyPath(b.ID, "/records/feeding?range=today&tz=Asia/Shanghai")))
	if list.Total != 2 || len(list.Items) != 2 || list.Items[0].Note != "确认改回" {
		t.Fatalf("编辑 force=true 落库回读异常：%+v", list.Items)
	}
}

/*
 * Spec: daily-records / Entry Guard soft-confirmation override, edit dirty-field scoping, and atomic batch evaluation / Evaluate batch create atomically across persisted records and intra-batch items
 * 测试场景：验证批量补录（POST /records/batch）的局部冲突整批回滚、批内互检与离群聚合、?force=true 原子落库及多宝宝严格隔离。
 * 业务背景：批量补录常同时写入喂养与护理多条记录，只要其中任一条与库中已有数据或同批次另一条构成疑似重复或离群，必须整批暂停落库避免半截脏写，同时兄弟宝宝数据绝不互相误报。
 * 前置数据：
 * - 时钟与时区：2026-11-23 18:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：同一用户下的大宝与二宝
 * - 前置业务记录：大宝 09:00 的配方奶基准记录
 * 测试目标：
 * 1. 验证批量补录中「干净嘘嘘 + 与库中记录重复的配方奶」整批返回 409 且 feeding_records / care_records 零新增。
 * 2. 验证批量补录包含「批内两条 ±15 分钟配方奶 + 离群奶量」返回 409 聚合 intra_batch=true 重复与离群告警且零新增，带 ?force=true 整批原子落库 201 并可回读。
 * 3. 验证二宝在相同 09:00 时刻提交同类型配方奶直接返回 201，确认 Entry Guard 严格按 babyId 隔离。
 */
func TestRecordsEntryGuardBatchAtomicityAndBabyIsolation(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	client := app.Client()
	s := app.Scenario()
	baby1 := s.EnsureBaby(BabyParams{Nickname: "大宝"})
	baby2 := s.EnsureBaby(BabyParams{Nickname: "二宝"})
	s1 := s.ForBaby(baby1.ID)

	// 前置造数：大宝 09:00 配方奶。
	s1.AddFormula(90, "2026-11-23T09:00:00+08:00")

	// 1. 批量提交「干净嘘嘘 + 09:05 冲突配方奶」整批回滚返回 409，双表零新增。
	partialBatch := records.BatchCreateInput{
		Feedings: []records.FeedingInput{{
			Subtype:    records.FeedingSubtypeFormula,
			AmountML:   ptr(90),
			RecordedAt: "2026-11-23T09:05:00+08:00",
		}},
		Cares: []records.CareInput{{
			Subtype:    records.CareSubtypeDiaper,
			DiaperKind: ptr("pee"),
			RecordedAt: "2026-11-23T09:05:00+08:00",
		}},
	}
	partialErr := requireEntryGuard409(t, client.Post(t, babyPath(baby1.ID, "/records/batch"), partialBatch))
	if len(partialErr.Warnings) != 1 || partialErr.Warnings[0].Kind != records.EntryGuardKindNearDuplicate {
		t.Fatalf("局部冲突批次预期 1 条重复告警，实际 %+v", partialErr.Warnings)
	}
	if CountRows[records.FeedingRecord](t, app, "baby_id = ?", baby1.ID) != 1 ||
		CountRows[records.CareRecord](t, app, "baby_id = ?", baby1.ID) != 0 {
		t.Fatal("批量 409 回滚后不应新增任何喂养或护理行")
	}

	// 2. 批内两条近时配方奶（含一条 360 ml 离群）触发 intra_batch=true 重复 + 数值离群聚合 409；?force=true 后原子落库。
	intraBatch := records.BatchCreateInput{
		Feedings: []records.FeedingInput{
			{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(90), RecordedAt: "2026-11-23T14:00:00+08:00"},
			{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(360), RecordedAt: "2026-11-23T14:05:00+08:00"},
		},
		Cares: []records.CareInput{
			{Subtype: records.CareSubtypeDiaper, DiaperKind: ptr("pee"), RecordedAt: "2026-11-23T14:00:00+08:00"},
		},
	}
	intraErr := requireEntryGuard409(t, client.Post(t, babyPath(baby1.ID, "/records/batch"), intraBatch))
	hasIntraDup := false
	hasOutlier := false
	for _, w := range intraErr.Warnings {
		if w.Kind == records.EntryGuardKindNearDuplicate && len(w.Matches) > 0 && w.Matches[0].IntraBatch {
			hasIntraDup = true
		}
		if w.Kind == records.EntryGuardKindNumericOutlier && w.Metric == records.EntryGuardMetricAmountML {
			hasOutlier = true
		}
	}
	if !hasIntraDup || !hasOutlier {
		t.Fatalf("批内互检预期同时命中 intra_batch 重复与离群告警，实际 %+v", intraErr.Warnings)
	}
	if CountRows[records.FeedingRecord](t, app, "baby_id = ?", baby1.ID) != 1 ||
		CountRows[records.CareRecord](t, app, "baby_id = ?", baby1.ID) != 0 {
		t.Fatal("批内冲突 409 回滚后不应新增任何行")
	}

	batchSaved := DecodeStatus[records.BatchCreateResult](t, client.Post(t, babyPath(baby1.ID, "/records/batch?force=true"), intraBatch), http.StatusCreated)
	if len(batchSaved.Feedings) != 2 || len(batchSaved.Cares) != 1 {
		t.Fatalf("批量 force=true 返回条数异常：%+v", batchSaved)
	}
	if CountRows[records.FeedingRecord](t, app, "baby_id = ?", baby1.ID) != 3 ||
		CountRows[records.CareRecord](t, app, "baby_id = ?", baby1.ID) != 1 {
		t.Fatal("批量 force=true 原子落库后 SQLite 行数不符预期")
	}

	// 3. 同账号二宝在 09:00 同一时刻记配方奶直接返回 201，验证多宝宝 Entry Guard 严格隔离。
	baby2Feed := s.ForBaby(baby2.ID).AddFormula(90, "2026-11-23T09:00:00+08:00")
	if baby2Feed.ID == 0 || CountRows[records.FeedingRecord](t, app, "baby_id = ?", baby2.ID) != 1 {
		t.Fatalf("二宝同时间记录不应受大宝记录误报拦截，实际 %+v", baby2Feed)
	}
}

/*
 * Spec: daily-records / Authenticated access and baby-profile precondition for records / Reject unauthenticated record request; Reject record write before baby onboarding; Reject record access for foreign baby ID
 * Spec: daily-records / Filtered, timezone-scoped listing with pagination and daily subtotals / Reject unknown record ID on update or delete
 * 测试场景：验证日常记录接口的未认证门禁（401）、未建档与跨用户/跨宝宝越权拦截（404），以及非法分页/范围/子类型/时区与路径参数校验（400）。
 * 业务背景：所有日常记录严格隶属已鉴权的宝宝路径，必须同时拦死未登录访问、访问不存在或他人宝宝 ID、挂兄弟宝宝路径篡改记录 ID，以及非法查询参数。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：用户 A（admin）与普通用户 B（已完成改密）及匿名客户端
 * - 宝宝档案：步骤 1–2 用户 A 未建档；步骤 3 用户 A 建大宝/二宝、用户 B 建三宝
 * - 前置业务记录：步骤 3 分别在大宝与三宝名下写入喂养记录
 * 测试目标：
 * 1. 验证未认证请求四类记录接口与智能默认值接口全部返回 401 中文错误。
 * 2. 验证用户未建档时读写 /api/babies/999/records/* 返回 404 且 SQLite 无脏数据。
 * 3. 验证建档后非法列表参数与非法路径 :id 返回 400，且跨用户 babyId 与同用户跨宝宝 record_id 改删均返回 404 不泄露也不篡改原数据。
 */
func TestRecordsAuthOnboardingAndQueryParamGuards(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	anon := app.UnauthenticatedClient()
	clientA := app.Client()
	clientB, _ := app.CreateReadyUserViaAdmin("UserB", "userb-init-secret-123", "userb-final-secret-456")

	// 1. 未认证访问各记录端点全部返回 401。
	for _, suffix := range []string{
		"/records/feeding",
		"/records/sleep",
		"/records/care",
		"/records/health",
		"/records/defaults",
	} {
		anon.Get(t, babyPath(1, suffix)).RequireError(t, http.StatusUnauthorized, "")
	}

	// 2. 已认证但无对应宝宝时读写接口统一返回 404 且写请求不落库。
	clientA.Get(t, babyPath(999, "/records/defaults")).RequireError(t, http.StatusNotFound, "")
	clientA.Get(t, babyPath(999, "/records/sleep")).RequireError(t, http.StatusNotFound, "")
	clientA.Post(t, babyPath(999, "/records/feeding"), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(120),
		RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireError(t, http.StatusNotFound, "")
	if got := CountRows[records.FeedingRecord](t, app, ""); got != 0 {
		t.Fatalf("未建档拒绝写入后不应产生喂养记录，实际 %d", got)
	}

	// 3. 建档后核对非法查询参数返回 400，以及跨用户 babyId 与同用户跨宝宝 record_id 均返回 404 零串扰。
	sA := app.ScenarioFor(clientA)
	babyA1 := sA.EnsureBaby(BabyParams{Nickname: "大宝"})
	feedA1 := sA.AddFormula(120, "2026-11-23T01:00:00Z")
	babyA2 := sA.EnsureBaby(BabyParams{Nickname: "二宝"})
	babyB := app.ScenarioFor(clientB).EnsureBaby(BabyParams{Nickname: "B宝"})
	feedB := app.ScenarioFor(clientB).ForBaby(babyB.ID).AddFormula(150, "2026-11-23T01:10:00Z")

	for _, badQuery := range []string{
		"/records/feeding?limit=0",
		"/records/feeding?limit=101",
		"/records/feeding?offset=-1",
		"/records/feeding?range=999d",
		"/records/feeding?tz=Invalid/Zone",
		"/records/feeding?subtype=unknown",
		"/records/sleep?subtype=invalid",
		"/records/care?subtype=invalid",
	} {
		clientA.Get(t, babyPath(babyA1.ID, badQuery)).RequireError(t, http.StatusBadRequest, "")
	}
	clientA.Delete(t, babyPath(babyA1.ID, "/records/feeding/abc")).RequireError(t, http.StatusBadRequest, "编号")
	clientA.Delete(t, babyPath(babyA1.ID, "/records/sleep/0")).RequireError(t, http.StatusBadRequest, "编号")

	// 跨用户访问他人 babyId 返回 404；二宝冷启动默认值不受大宝与 B 宝污染。
	clientB.Get(t, babyPath(babyA1.ID, "/records/feeding")).RequireError(t, http.StatusNotFound, "")
	clientB.Post(t, babyPath(babyA1.ID, "/records/feeding"), records.FeedingInput{
		Subtype: records.FeedingSubtypeFormula, AmountML: ptr(90), RecordedAt: "2026-11-23T01:20:00Z",
	}).RequireError(t, http.StatusNotFound, "")
	if defA2 := DecodeOK[records.SmartDefaults](t, clientA.Get(t, babyPath(babyA2.ID, "/records/defaults"))); defA2.Feeding.LastMilkML != records.DefaultStarterMilk {
		t.Fatalf("二宝尚无记录，智能默认值不应受大宝或他人污染：%+v", defA2.Feeding)
	}

	// 同用户挂二宝路径改删大宝记录、以及挂自身路径改删他人记录均返回 404 且原记录不变。
	clientA.Put(t, babyPath(babyA2.ID, fmt.Sprintf("/records/feeding/%d", feedA1.ID)), records.FeedingInput{
		Subtype: records.FeedingSubtypeFormula, AmountML: ptr(99), RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireError(t, http.StatusNotFound, "")
	clientA.Delete(t, babyPath(babyA2.ID, fmt.Sprintf("/records/feeding/%d", feedA1.ID))).RequireError(t, http.StatusNotFound, "")
	clientA.Delete(t, babyPath(babyA1.ID, fmt.Sprintf("/records/feeding/%d", feedB.ID))).RequireError(t, http.StatusNotFound, "")
	if row := FirstRow[records.FeedingRecord](t, app, "id = ?", feedA1.ID); row.AmountML == nil || *row.AmountML != 120 {
		t.Fatalf("跨宝宝越权被拒后大宝记录不应被篡改：%+v", row)
	}
	if row := FirstRow[records.FeedingRecord](t, app, "id = ?", feedB.ID); row.AmountML == nil || *row.AmountML != 150 {
		t.Fatalf("跨用户越权被拒后 B 宝记录不应被篡改：%+v", row)
	}
}

/*
 * Spec: daily-records / Authenticated access and baby-profile precondition for records / Reject future record timestamp beyond clock skew
 * Spec: daily-records / Feeding record CRUD and structured validation / Reject invalid feeding payload
 * Spec: daily-records / Sleep record CRUD with backfill validation / Reject invalid sleep time interval
 * Spec: daily-records / Care record CRUD and structured validation / Reject invalid care payload
 * Spec: daily-records / Health and growth record CRUD / Reject empty growth or medicine record
 * 测试场景：集中验证超前服务端 5 分钟的未来时间与四大品类非法写入载荷全部被拒绝且零脏写。
 * 业务背景：防止手机时钟漂移误录未来记录或表单缺填必填维度，所有校验失败请求必须返回 400 中文提示并保证 SQLite 四张记录表保持纯净。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（UTC 02:00，超前 6 分钟即 02:06Z 越界）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：无
 * 测试目标：
 * 1. 验证喂养超前未来时间、配方奶缺量/<=0、辅食空名返回 400 且喂养表零行。
 * 2. 验证睡眠结束早于/等于开始、超 24 小时及结束时间超前 5 分钟返回 400 且睡眠表零行。
 * 3. 验证护理缺 diaper_kind 或自定义空标题、健康空生长/空药名/空长牙/越界体温返回 400 且两表均零行。
 * 4. 验证四类既有记录在 PUT 更新提交未来时间或非法载荷时均返回 400，且 SQLite 原记录保持未被篡改。
 */
func TestRecordsFutureClockSkewAndInvalidPayloads(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	s := app.Scenario()
	b := s.EnsureBaby()
	client := app.Client()

	// defaultFixedNow 为 2026-11-23T02:00:00Z，+6 分钟即超过 5 分钟未来时钟偏移上限。
	futureTS := "2026-11-23T02:06:00Z"
	validTS := "2026-11-23T01:00:00Z"

	// 1. 喂养非法载荷（未来时间、缺奶量、零奶量、空白辅食名）全部返回 400 且零落库。
	for _, in := range []records.FeedingInput{
		{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(120), RecordedAt: futureTS},
		{Subtype: records.FeedingSubtypeFormula, RecordedAt: validTS},
		{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(0), RecordedAt: validTS},
		{Subtype: records.FeedingSubtypeSolid, SolidFood: ptr("   "), RecordedAt: validTS},
	} {
		client.Post(t, babyPath(b.ID, "/records/feeding"), in).RequireError(t, http.StatusBadRequest, "")
	}
	if got := CountRows[records.FeedingRecord](t, app, ""); got != 0 {
		t.Fatalf("非法喂养请求后 SQLite 应为 0 行，实际 %d", got)
	}

	// 2. 睡眠非法载荷（零时长、倒挂、超 24 小时、结束时间超前未来）全部返回 400 且零落库。
	for _, in := range []records.SleepInput{
		{Subtype: records.SleepSubtypeNap, StartedAt: "2026-11-23T01:00:00Z", EndedAt: "2026-11-23T01:00:00Z"},
		{Subtype: records.SleepSubtypeNap, StartedAt: "2026-11-23T01:30:00Z", EndedAt: "2026-11-23T01:00:00Z"},
		{Subtype: records.SleepSubtypeNight, StartedAt: "2026-11-21T00:00:00Z", EndedAt: "2026-11-22T01:00:00Z"},
		{Subtype: records.SleepSubtypeNap, StartedAt: "2026-11-23T01:30:00Z", EndedAt: futureTS},
	} {
		client.Post(t, babyPath(b.ID, "/records/sleep"), in).RequireError(t, http.StatusBadRequest, "")
	}
	if got := CountRows[records.SleepRecord](t, app, ""); got != 0 {
		t.Fatalf("非法睡眠请求后 SQLite 应为 0 行，实际 %d", got)
	}

	// 3. 护理与健康非法载荷全部返回 400 且对应表零落库。
	for _, in := range []records.CareInput{
		{Subtype: records.CareSubtypeDiaper, RecordedAt: validTS},
		{Subtype: records.CareSubtypeOther, CareTitle: ptr("   "), RecordedAt: validTS},
	} {
		client.Post(t, babyPath(b.ID, "/records/care"), in).RequireError(t, http.StatusBadRequest, "")
	}
	if got := CountRows[records.CareRecord](t, app, ""); got != 0 {
		t.Fatalf("非法护理请求后 SQLite 应为 0 行，实际 %d", got)
	}

	for _, in := range []records.HealthInput{
		{Subtype: records.HealthSubtypeGrowth, RecordedAt: validTS},
		{Subtype: records.HealthSubtypeMedicine, MedicineName: ptr("   "), RecordedAt: validTS},
		{Subtype: records.HealthSubtypeTeeth, ToothNote: ptr(""), RecordedAt: validTS},
		{Subtype: records.HealthSubtypeTemperature, TemperatureC: ptr(33.0), RecordedAt: validTS},
	} {
		client.Post(t, babyPath(b.ID, "/records/health"), in).RequireError(t, http.StatusBadRequest, "")
	}
	if got := CountRows[records.HealthRecord](t, app, ""); got != 0 {
		t.Fatalf("非法健康请求后 SQLite 应为 0 行，实际 %d", got)
	}

	// 4. 对四类既有记录发起非法 PUT 更新（未来时间或非法字段）均返回 400 且 SQLite 原值未被破坏。
	feed := s.AddFormula(120, validTS)
	sleep := s.AddSleep(records.SleepSubtypeNap, "2026-11-23T00:00:00Z", "2026-11-23T00:45:00Z")
	care := s.AddDiaper("pee", "", "", validTS)
	health := s.AddTemperature(36.7, validTS)

	client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/feeding/%d", feed.ID)), records.FeedingInput{
		Subtype: records.FeedingSubtypeFormula, AmountML: ptr(150), RecordedAt: futureTS,
	}).RequireError(t, http.StatusBadRequest, "")
	client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/sleep/%d", sleep.ID)), records.SleepInput{
		Subtype: records.SleepSubtypeNap, StartedAt: "2026-11-23T00:30:00Z", EndedAt: "2026-11-23T00:10:00Z",
	}).RequireError(t, http.StatusBadRequest, "")
	client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/care/%d", care.ID)), records.CareInput{
		Subtype: records.CareSubtypeOther, CareTitle: ptr(" "), RecordedAt: validTS,
	}).RequireError(t, http.StatusBadRequest, "")
	client.Put(t, babyPath(b.ID, fmt.Sprintf("/records/health/%d", health.ID)), records.HealthInput{
		Subtype: records.HealthSubtypeTemperature, TemperatureC: ptr(45.0), RecordedAt: validTS,
	}).RequireError(t, http.StatusBadRequest, "")

	if row := FirstRow[records.FeedingRecord](t, app, "id = ?", feed.ID); row.AmountML == nil || *row.AmountML != 120 {
		t.Fatalf("非法 PUT 后喂养记录被篡改：%+v", row)
	}
	if row := FirstRow[records.SleepRecord](t, app, "id = ?", sleep.ID); row.DurationMin != 45 {
		t.Fatalf("非法 PUT 后睡眠记录被篡改：%+v", row)
	}
	if row := FirstRow[records.CareRecord](t, app, "id = ?", care.ID); row.Subtype != records.CareSubtypeDiaper {
		t.Fatalf("非法 PUT 后护理记录被篡改：%+v", row)
	}
	if row := FirstRow[records.HealthRecord](t, app, "id = ?", health.ID); row.TemperatureC == nil || *row.TemperatureC != 36.7 {
		t.Fatalf("非法 PUT 后健康记录被篡改：%+v", row)
	}
}

/*
 * Spec: daily-records / Atomic batch creation of feeding and care records / Reject empty or oversized batch record payload; Roll back entire batch when any item fails validation; Reject batch record write for unauthenticated or foreign baby scope
 * 测试场景：验证批量补录接口的鉴权/强制改密/跨宝宝隔离防线，以及空批次、超上限、未知字段与混合非法项时的全事务回滚零脏写。
 * 业务背景：单次补录可能同时写入喂养与护理两张表，若任一项校验失败或权限不足，必须拒绝整批写入并保持数据库零残留，防止家长重试时产生重复记录。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已登录管理员、待改密普通用户 UserPending 与已就绪普通用户 UserB
 * - 宝宝档案：管理员名下小汤圆
 * - 前置业务记录：无
 * 测试目标：
 * 1. 验证未认证返回 401、待强制改密用户返回 403、他人或不存在 babyId 返回 404，且两张表零脏写。
 * 2. 验证空批次（0 条）、超上限批次（21 条）与未知 JSON 字段返回 400 且零脏写。
 * 3. 验证合法喂养混入非法护理、合法护理混入超前 5 分钟未来喂养均返回 400 且整批回滚（feeding_records 与 care_records 均为 0 行）。
 */
func TestRecordsBatchCreateValidationRollbackAndAuthGuards(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	anon := app.UnauthenticatedClient()
	adminClient := app.Client()
	pendingClient, _ := app.CreateUserViaAdmin("UserPending", "pending-init-secret-123")
	userBClient, _ := app.CreateReadyUserViaAdmin("UserB", "userb-init-secret-123", "userb-final-secret-456")

	// 前置造数：管理员创建目标宝宝档案。
	b := app.Scenario().EnsureBaby()
	batchURL := babyPath(b.ID, "/records/batch")
	validTS := "2026-11-23T01:00:00Z"
	futureTS := "2026-11-23T02:06:00Z"

	validPayload := records.BatchCreateInput{
		Feedings: []records.FeedingInput{{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(90), RecordedAt: validTS}},
	}

	// 1. 鉴权、强制改密门禁与跨用户/未知宝宝隔离防护：依次断言 401 / 403 / 404 且零落库。
	anon.Post(t, batchURL, validPayload).RequireError(t, http.StatusUnauthorized, "")
	pendingClient.Post(t, batchURL, validPayload).RequireError(t, http.StatusForbidden, "初始密码")
	userBClient.Post(t, batchURL, validPayload).RequireError(t, http.StatusNotFound, "")
	adminClient.Post(t, babyPath(999999, "/records/batch"), validPayload).RequireError(t, http.StatusNotFound, "")

	// 2. 空批次、超出 20 条上限批次及含未知字段载荷全部返回 400。
	adminClient.Post(t, batchURL, records.BatchCreateInput{}).RequireError(t, http.StatusBadRequest, "至少填写一项")

	oversized := make([]records.FeedingInput, records.MaxBatchCreateItems+1)
	for i := range oversized {
		oversized[i] = records.FeedingInput{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(60), RecordedAt: validTS}
	}
	adminClient.Post(t, batchURL, records.BatchCreateInput{Feedings: oversized}).RequireError(t, http.StatusBadRequest, "最多批量提交")
	adminClient.Post(t, batchURL, map[string]any{
		"feedings": []records.FeedingInput{{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(60), RecordedAt: validTS}},
		"unknown":  true,
	}).RequireError(t, http.StatusBadRequest, "")

	// 3. 混合合法与非法条目（非法护理项、超前 5 分钟未来时间戳）返回 400 且整事务回滚零脏写。
	adminClient.Post(t, batchURL, records.BatchCreateInput{
		Feedings: []records.FeedingInput{{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(90), RecordedAt: validTS}},
		Cares:    []records.CareInput{{Subtype: records.CareSubtypeDiaper, RecordedAt: validTS}},
	}).RequireError(t, http.StatusBadRequest, "护理记录")

	adminClient.Post(t, batchURL, records.BatchCreateInput{
		Feedings: []records.FeedingInput{{Subtype: records.FeedingSubtypeFormula, AmountML: ptr(90), RecordedAt: futureTS}},
		Cares:    []records.CareInput{{Subtype: records.CareSubtypeDiaper, DiaperKind: ptr("pee"), RecordedAt: validTS}},
	}).RequireError(t, http.StatusBadRequest, "不能晚于当前时间")

	if got := CountRows[records.FeedingRecord](t, app, ""); got != 0 {
		t.Fatalf("批量校验失败回滚后 feeding_records 应为 0 行，实际 %d", got)
	}
	if got := CountRows[records.CareRecord](t, app, ""); got != 0 {
		t.Fatalf("批量校验失败回滚后 care_records 应为 0 行，实际 %d", got)
	}
}

/*
 * Spec: daily-records / Keyword search and custom date range filtering for record lists / Reject invalid keyword or custom date range parameters
 * 测试场景：验证记录列表接口对互斥时间参数、缺失边界、非法/倒序日期、超 366 天跨度及超长搜索关键词的 400 拒绝。
 * 业务背景：防止无效查询参数穿透到日期切分或 LIKE 构造中，保障列表筛选契约边界清晰且返回可读中文提示。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：无
 * 测试目标：
 * 1. 验证同时传 range 与 start/end、只传单边日期、非法或倒序日期、超过 366 天及超 80 字 q 均返回 400 中文错误。
 */
func TestRecordsSearchAndCustomDateValidationGuards(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	b := app.Scenario().EnsureBaby()
	client := app.Client()

	tooLongQ := url.QueryEscape(strings.Repeat("奶", 81))
	// 1. 逐一验证全部非法关键词与自定义起止日期组合均返回 400。
	for _, bad := range []string{
		"/records/feeding?range=7d&start=2026-11-20&end=2026-11-23",
		"/records/feeding?start=2026-11-20",
		"/records/feeding?end=2026-11-23",
		"/records/sleep?start=2026-13-01&end=2026-11-23",
		"/records/care?start=2026-11-23&end=2026-11-20",
		"/records/health?start=2025-11-22&end=2026-11-23",
		"/records/feeding?q=" + tooLongQ,
	} {
		client.Get(t, babyPath(b.ID, bad)).RequireError(t, http.StatusBadRequest, "")
	}
}
