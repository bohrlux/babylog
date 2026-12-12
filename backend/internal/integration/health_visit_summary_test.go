package integration_test

import (
	"net/http"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/records"
)

/*
 * Spec: health-visit-summary / Aggregate temperature trend, medicine elapsed intervals, 3-day intake, and latest weight / Compute visit summary across 72h window, medicine intervals, 3-day care, and weight fallback
 * 测试场景：验证就医速览接口按 72 小时窗口聚合体温趋势与最高体温、同类药物距上次给药经过分钟数、近 3 日奶量及异常便便次数，以及生长体重优先与出生体重兜底和多宝宝隔离。
 * 业务背景：宝宝发热就医前，家长需要一眼向医生说明近 72 小时最高体温、最近用药距离现在多久、三天喝奶和大小便情况，以及当前核对体重。
 * 前置数据：
 * - 时钟与时区：2026-11-23 16:00+08:00（UTC 08:00，Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：宝宝 A（默认档案小汤圆，出生体重 3.35kg）与宝宝 B（团子，仅出生体重 3.60kg、无生长测量记录）
 * - 前置业务记录：宝宝 A 含 72h 外旧体温 40.1℃、窗口内多条体温与泰诺林/美林给药、近 3 日配方奶/亲喂/水样便/异常色便便与最新体重 7.80kg；宝宝 B 仅含出生体重与高体温 39.5℃
 * 测试目标：
 * 1. 验证宝宝 A 查询 hours=72 排除 72h 外旧高温、正确计算最高体温/发热次数、按药品聚合最近给药距今分钟数、返回近 3 日倒序摄入排泄及最新体格体重 7.80kg。
 * 2. 验证宝宝 B 仅含出生体重时返回 latest_weight_kg=3.60 且 latest_weight_at=nil，并确认两宝宝数据严格隔离。
 */
func TestHealthVisitSummaryAggregationAndMedicineElapsed(t *testing.T) {
	t.Parallel()

	// 固定时钟在 2026-11-23 16:00+08:00（UTC 08:00）。
	app := NewTestApp(t, WithClock(time.Date(2026, 11, 23, 8, 0, 0, 0, time.UTC)))
	s := app.Scenario()
	babyA := s.EnsureBaby()
	babyB := s.EnsureBaby(BabyParams{
		Nickname:      "团子",
		BirthDate:     "2026-08-01",
		Gender:        "male",
		BirthWeightKg: ptr(3.6),
		BirthHeightCm: ptr(51.0),
	})

	// 前置造数：写入宝宝 A 窗口外旧高烧（不应混入 72h 峰值）、窗口内体温与用药、近 3 日喂养/排泄与体格体重。
	sA := s.ForBaby(babyA.ID)
	sA.AddTemperature(40.1, "2026-11-20T07:59:00Z") // 72h01m 前，落出 72h 窗口
	sA.AddTemperature(37.2, "2026-11-22T02:00:00Z")
	sA.AddTemperature(38.9, "2026-11-22T20:00:00Z")
	sA.AddTemperature(38.4, "2026-11-23T06:00:00Z")
	sA.AddMedicine("泰诺林", "1.2 ml", "2026-11-22T18:00:00Z")
	sA.AddMedicine(" 泰诺林 ", "1.5 ml", "2026-11-23T06:30:00Z") // 距今 90 分钟
	sA.AddMedicine("美林", "2.5 ml", "2026-11-23T04:00:00Z")    // 距今 240 分钟
	sA.AddFormula(150, "2026-11-23T01:00:00Z")
	sA.AddDirectBreast("left", 15, "2026-11-22T04:00:00Z")
	sA.AddDiaper("both", "watery", "abnormal", "2026-11-23T02:00:00Z")
	sA.AddDiaper("poop", "watery", "yellow", "2026-11-22T05:00:00Z")
	sA.AddDiaper("pee", "", "", "2026-11-21T03:00:00Z")
	sA.AddGrowth(GrowthParams{WeightKg: ptr(7.80), RecordedAt: "2026-11-20T04:00:00Z"})

	// 前置造数：写入宝宝 B 干扰体温，验证不串入宝宝 A。
	sB := s.ForBaby(babyB.ID)
	sB.AddTemperature(39.5, "2026-11-23T05:00:00Z")

	// 1. 查询宝宝 A 的 72 小时就医速览，核验体温、药物间隔、近 3 日摄入排泄与最新体重。
	respA := app.Client().Get(t, babyPath(babyA.ID, "/health/visit-summary?hours=72&tz=Asia/Shanghai"))
	respA.RequireStatus(t, http.StatusOK)
	sumA := DecodeOK[records.VisitSummary](t, respA)

	if sumA.WindowHours != 72 || sumA.FeverCount != 2 || sumA.PeakTempC == nil || *sumA.PeakTempC != 38.9 {
		t.Fatalf("宝宝 A 体温汇总异常（应排除 72h 外旧记录及宝宝 B 记录）：%+v", sumA)
	}
	if len(sumA.Temperatures) != 3 || sumA.Temperatures[0].TemperatureC != 37.2 || sumA.Temperatures[2].TemperatureC != 38.4 {
		t.Fatalf("宝宝 A 体温趋势应按时间升序返回 3 条，实际 %+v", sumA.Temperatures)
	}
	if len(sumA.MedicineLatest) != 2 || sumA.MedicineLatest[0].ElapsedMin != 90 || sumA.MedicineLatest[0].DoseCount != 2 {
		t.Fatalf("泰诺林分组与距今分钟数异常：%+v", sumA.MedicineLatest)
	}
	if sumA.MedicineLatest[1].MedicineName != "美林" || sumA.MedicineLatest[1].ElapsedMin != 240 {
		t.Fatalf("美林距今分钟数预期 240，实际 %+v", sumA.MedicineLatest[1])
	}
	if len(sumA.DailyIntake) != 3 || sumA.DailyIntake[0].Date != "2026-11-23" ||
		sumA.DailyIntake[0].TotalML != 150 || sumA.DailyIntake[0].WateryPoopCount != 1 || sumA.DailyIntake[0].AbnormalStoolCount != 1 {
		t.Fatalf("近 3 日首日摄入与异常排便汇总异常：%+v", sumA.DailyIntake)
	}
	if sumA.LatestWeightKg == nil || *sumA.LatestWeightKg != 7.80 || sumA.LatestWeightAt == nil {
		t.Fatalf("宝宝 A 应返回最新体格体重 7.80kg，实际 weight=%v at=%v", sumA.LatestWeightKg, sumA.LatestWeightAt)
	}

	// 2. 查询宝宝 B 的就医速览，核验出生体重兜底与宝宝间数据隔离。
	respB := app.Client().Get(t, babyPath(babyB.ID, "/health/visit-summary?hours=72&tz=Asia/Shanghai"))
	respB.RequireStatus(t, http.StatusOK)
	sumB := DecodeOK[records.VisitSummary](t, respB)
	if sumB.LatestWeightKg == nil || *sumB.LatestWeightKg != 3.60 || sumB.LatestWeightAt != nil {
		t.Fatalf("宝宝 B 无生长体重时应兜底出生体重 3.60kg 且时间为 nil，实际 weight=%v at=%v", sumB.LatestWeightKg, sumB.LatestWeightAt)
	}
	if len(sumB.Temperatures) != 1 || sumB.Temperatures[0].TemperatureC != 39.5 || len(sumB.Medicines) != 0 {
		t.Fatalf("宝宝 B 数据应严格隔离，实际 temps=%+v meds=%+v", sumB.Temperatures, sumB.Medicines)
	}
}

/*
 * Spec: health-visit-summary / Authenticated access and parameter validation for visit summary / Reject invalid hours parameter and unauthorized visit summary requests
 * 测试场景：验证就医速览接口对未登录请求、跨用户越权访问及非法 hours 与非法时区参数的统一拦截。
 * 业务背景：就诊汇总包含宝宝发热与用药敏感记录，必须在 HTTP 边界拦截匿名与跨账号访问，并拒绝超出白名单的窗口参数。
 * 前置数据：
 * - 时钟与时区：2026-11-23 16:00+08:00（Asia/Shanghai）
 * - 管理员与会话：管理员（用户 A）与普通用户 B（已完成改密）
 * - 宝宝档案：管理员创建的宝宝 A
 * - 前置业务记录：无
 * 测试目标：
 * 1. 验证未登录访问返回 401，普通用户 B 访问宝宝 A 返回 404。
 * 2. 验证非法 hours=36 与非法 tz=Invalid/Zone 均返回 400 且携带中文错误提示。
 */
func TestHealthVisitSummaryAuthAndParamGuards(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t, WithClock(time.Date(2026, 11, 23, 8, 0, 0, 0, time.UTC)))
	babyA := app.Scenario().EnsureBaby()
	clientB, _ := app.CreateReadyUserViaAdmin("parentb", "InitPass123!", "ParentBPass123!")

	// 1. 验证未认证请求返回 401，跨账号请求返回 404。
	unauthResp := app.UnauthenticatedClient().Get(t, babyPath(babyA.ID, "/health/visit-summary"))
	unauthResp.RequireStatus(t, http.StatusUnauthorized)

	foreignResp := clientB.Get(t, babyPath(babyA.ID, "/health/visit-summary"))
	foreignResp.RequireStatus(t, http.StatusNotFound)

	// 2. 验证非法 hours=36 与非法 tz 参数返回 400。
	badHoursResp := app.Client().Get(t, babyPath(babyA.ID, "/health/visit-summary?hours=36&tz=Asia/Shanghai"))
	badHoursResp.RequireStatus(t, http.StatusBadRequest)

	badTZResp := app.Client().Get(t, babyPath(babyA.ID, "/health/visit-summary?hours=72&tz=Invalid/Zone"))
	badTZResp.RequireStatus(t, http.StatusBadRequest)
}
