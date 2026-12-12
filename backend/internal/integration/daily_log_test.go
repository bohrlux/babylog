package integration_test

import (
	"net/http"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/dailylog"
	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/vaccines"
)

func shanghaiClock(year int, month time.Month, day, hour, minute int) time.Time {
	return time.Date(year, month, day, hour, minute, 0, 0, time.FixedZone("CST", 8*3600))
}

/*
 * Spec: daily-log / Timezone-aware daily log aggregation for single-day and multi-day ranges / Aggregate a full day of daily records, growth milestones, and vaccines in local timezone
 * 测试场景：验证单日每日日志按本地时区完整聚合四类日常记录、生长长牙、已完成与已预约疫苗，并排除未预约待接种剂次与其他宝宝数据。
 * 业务背景：家长在复盘宝宝一整天的照护与接种全貌时，需要在一个接口内拿到当日精确汇总、无时刻全天事项与按本地时刻排列的统一时间轴，同时保证多宝宝严格隔离与跨时区归日准确。
 * 前置数据：
 * - 时钟与时区：2026-12-12 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：目标宝宝小汤圆与同账号另一个宝宝小团子（出生日期均为 2026-07-15）
 * - 前置业务记录：小汤圆在 2026-12-10 写入跨 UTC 日界线配方奶、亲喂、辅食、白天小睡、尿布、洗澡、体温、用药、生长测量与长牙记录，初始化疫苗后标记 1 剂已完成、1 剂带 09:30 预约时间、1 剂无时刻预约并保留其余待接种剂次；另在今日 12-12 写入 1 笔配方奶；小团子在 12-10 写入干扰喂养记录
 * 测试目标：
 * 1. 验证查询 2026-12-10 单日返回完整当日汇总、全天事项（生长/长牙/已完成疫苗/无时刻预约疫苗）与按本地时刻升序的时间轴（含 09:30 预约疫苗），且不包含待接种疫苗与小团子数据。
 * 2. 验证同一份数据切换为 tz=UTC 查询 2026-12-09 时，跨 UTC 日界线的 12-10 00:30+08 喂养准确归入 UTC 2026-12-09，以及省略起止日期时默认返回本地今天 2026-12-12。
 */
func TestDailyLogSingleDayFullAggregationAndTimezone(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t, WithClock(shanghaiClock(2026, 12, 12, 10, 0)))
	s := app.Scenario()
	babyA := s.EnsureBaby(BabyParams{Nickname: "小汤圆", BirthDate: "2026-07-15"})
	babyB := s.EnsureBaby(BabyParams{Nickname: "小团子", BirthDate: "2026-07-15"})
	sA := s.ForBaby(babyA.ID)
	sB := s.ForBaby(babyB.ID)

	// 前置造数：小汤圆在 2026-12-10 写入全品类照护与里程碑数据（含跨 UTC 零点的 00:30+08 喂养）。
	sA.AddFormula(120, "2026-12-09T16:30:00Z", "夜奶配方")                 // 12-10 00:30+08
	sA.AddDirectBreast("left", 18, "2026-12-09T23:45:00Z")             // 12-10 07:45+08
	sA.AddSolid("高铁米粉", "半碗", "like", "2026-12-10T04:00:00Z")          // 12-10 12:00+08
	sA.AddSleep("nap", "2026-12-10T01:00:00Z", "2026-12-10T02:30:00Z") // 12-10 09:00-10:30+08
	sA.AddDiaper("both", "soft", "yellow", "2026-12-10T01:30:00Z")     // 12-10 09:30+08
	sA.AddBath("2026-12-10T11:30:00Z")                                 // 12-10 19:30+08
	sA.AddTemperature(37.6, "2026-12-10T05:00:00Z")                    // 12-10 13:00+08
	sA.AddTemperature(38.2, "2026-12-10T08:00:00Z")                    // 12-10 16:00+08
	sA.AddMedicine("维生素 D3", "1 粒", "2026-12-10T00:30:00Z")            // 12-10 08:30+08
	sA.AddGrowth(GrowthParams{WeightKg: ptr(7.8), HeightCm: ptr(67.5), RecordedAt: "2026-12-10T04:00:00Z"})
	sA.AddTooth("下中切牙萌出", "2026-12-10T04:00:00Z")

	// 前置造数：初始化小汤圆疫苗并分别设置已完成、带时刻已预约与无时刻已预约（其余保持 pending）。
	vacOverview := sA.SeedVaccines("Asia/Shanghai")
	if len(vacOverview.Doses) < 4 {
		t.Fatalf("预期初始化至少 4 剂疫苗，实际 %d", len(vacOverview.Doses))
	}
	sA.UpdateVaccineDose(vacOverview.Doses[0].ID, vaccines.UpdateDoseInput{
		Status:       vaccines.StatusCompleted,
		VaccinatedAt: ptr("2026-12-10"),
		ClinicName:   "社区卫生服务中心",
		Site:         "左大腿",
		Reaction:     "无异常",
		Note:         "接种顺利",
	})
	sA.UpdateVaccineDose(vacOverview.Doses[1].ID, vaccines.UpdateDoseInput{
		Status:        vaccines.StatusScheduled,
		ScheduledDate: ptr("2026-12-10"),
		ScheduledTime: ptr("09:30"),
		ClinicName:    "妇幼保健院",
	})
	sA.UpdateVaccineDose(vacOverview.Doses[2].ID, vaccines.UpdateDoseInput{
		Status:        vaccines.StatusScheduled,
		ScheduledDate: ptr("2026-12-10"),
		ClinicName:    "社区卫生服务中心",
	})

	// 前置造数：小汤圆今日 12-12 写入 1 笔喂养用于验证默认当天查询，小团子在 12-10 写入隔离干扰记录。
	sA.AddFormula(150, "2026-12-12T00:30:00Z")
	sB.AddFormula(220, "2026-12-10T02:00:00Z", "小团子专属")

	// 1. 查询小汤圆 2026-12-10 单日日志，核验汇总口径、全天事项、时间轴排序、待接种排除与多宝宝隔离。
	resp := app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-12-10&end=2026-12-10&tz=Asia/Shanghai"))
	got := DecodeOK[dailylog.Response](t, resp)

	if got.StartDate != "2026-12-10" || got.EndDate != "2026-12-10" || got.Today != "2026-12-12" {
		t.Fatalf("日期元信息异常：got=%+v", got)
	}
	if got.TotalDays != 1 || got.ActiveDays != 1 || len(got.Days) != 1 {
		t.Fatalf("预期单日 1 个活跃日，实际 total=%d active=%d len=%d", got.TotalDays, got.ActiveDays, len(got.Days))
	}
	day := got.Days[0]
	if day.Summary.Feeding.TotalML != 120 || day.Summary.Feeding.DirectBreastMin != 18 || day.Summary.Feeding.SolidCount != 1 {
		t.Fatalf("当日喂养汇总异常：%+v", day.Summary.Feeding)
	}
	if day.Summary.Sleep.TotalMin != 90 || day.Summary.Sleep.NapCount != 1 {
		t.Fatalf("当日睡眠汇总异常：%+v", day.Summary.Sleep)
	}
	if day.Summary.Care.PeeCount != 1 || day.Summary.Care.PoopCount != 1 || day.Summary.Care.BathCount != 1 {
		t.Fatalf("当日护理汇总异常：%+v", day.Summary.Care)
	}
	if day.Summary.MaxTempC == nil || *day.Summary.MaxTempC != 38.2 || day.Summary.TempCount != 2 || day.Summary.MedicineCount != 1 {
		t.Fatalf("当日健康汇总异常：%+v", day.Summary)
	}
	if day.Summary.GrowthCount != 2 || day.Summary.VaccineCount != 3 {
		t.Fatalf("当日生长或疫苗计数异常：growth=%d vaccine=%d", day.Summary.GrowthCount, day.Summary.VaccineCount)
	}

	// 核验全天事项仅含生长、长牙、已完成疫苗、无时刻预约疫苗共 4 项（不含 pending 与带时刻预约疫苗）。
	if len(day.AllDayItems) != 4 {
		t.Fatalf("预期 4 项全天事项，实际 %d: %+v", len(day.AllDayItems), day.AllDayItems)
	}
	if day.AllDayItems[0].Kind != dailylog.KindGrowth ||
		day.AllDayItems[1].Kind != dailylog.KindTeeth ||
		day.AllDayItems[2].Kind != dailylog.KindVaccine || day.AllDayItems[2].Vaccine == nil || day.AllDayItems[2].Vaccine.Status != vaccines.StatusCompleted ||
		day.AllDayItems[3].Kind != dailylog.KindVaccine || day.AllDayItems[3].Vaccine == nil || day.AllDayItems[3].Vaccine.Status != vaccines.StatusScheduled {
		t.Fatalf("全天事项顺序或状态异常：%+v", day.AllDayItems)
	}

	// 核验时间轴按本地时刻严格升序且含 09:30 预约疫苗，同时排除小团子 220ml 喂养。
	if len(day.Timeline) != 10 {
		t.Fatalf("预期 10 项时间轴记录，实际 %d", len(day.Timeline))
	}
	foundTimedVaccine := false
	for i := 0; i < len(day.Timeline); i++ {
		item := day.Timeline[i]
		if i > 0 && item.TimeHHMM < day.Timeline[i-1].TimeHHMM {
			t.Fatalf("时间轴未按本地时刻升序：idx=%d %s < %s", i, item.TimeHHMM, day.Timeline[i-1].TimeHHMM)
		}
		if item.Feeding != nil && item.Feeding.AmountML != nil && *item.Feeding.AmountML == 220 {
			t.Fatalf("时间轴混入了其他宝宝小团子的喂养记录")
		}
		if item.Kind == dailylog.KindVaccine && item.Vaccine != nil && item.TimeHHMM == "09:30" {
			foundTimedVaccine = true
			if item.Vaccine.AlertState != vaccines.AlertScheduledOverdue {
				t.Fatalf("12-10 已预约疫苗在 12-12 应派生为 scheduled_overdue，实际 %s", item.Vaccine.AlertState)
			}
		}
	}
	if !foundTimedVaccine {
		t.Fatalf("带 09:30 时刻的预约疫苗未进入时间轴")
	}

	// 2. 切换 UTC 时区查询 2026-12-09 验证跨日界线归属，并验证省略起止参数默认返回本地今天 2026-12-12。
	utcResp := app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-12-09&end=2026-12-09&tz=UTC"))
	utcGot := DecodeOK[dailylog.Response](t, utcResp)
	if len(utcGot.Days) != 1 || utcGot.Days[0].Summary.Feeding.TotalML != 120 {
		t.Fatalf("UTC 时区下 12-09 应包含 16:30Z 配方奶 120ml，实际 %+v", utcGot.Days)
	}

	defaultResp := app.Client().Get(t, babyPath(babyA.ID, "/daily-log?tz=Asia/Shanghai"))
	defaultGot := DecodeOK[dailylog.Response](t, defaultResp)
	if defaultGot.StartDate != "2026-12-12" || defaultGot.EndDate != "2026-12-12" || len(defaultGot.Days) != 1 || defaultGot.Days[0].Summary.Feeding.TotalML != 150 {
		t.Fatalf("省略起止日期应默认返回本地今天 12-12 的 150ml 喂养，实际 %+v", defaultGot)
	}
}

/*
 * Spec: daily-log / Timezone-aware daily log aggregation for single-day and multi-day ranges / Split cross-midnight sleep onto both involved days with same-day duration markers
 * 测试场景：验证跨午夜睡眠在入睡日、醒来日与跨日区间查询中均准确投影当日占用分钟数与跨日标记，且恰好 00:00 结束的睡眠不污染次日。
 * 业务背景：宝宝夜觉天然跨午夜，每日日志须在两天同时展示并标明当日分段时长，才能与当日总睡眠小计严丝合缝并完整还原入睡与起床时刻。
 * 前置数据：
 * - 时钟与时区：2026-12-12 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：小汤圆（2026-07-15）
 * - 前置业务记录：一笔跨夜睡眠 12-10 21:30+08 至 12-11 06:30+08（540 分钟，10 日 150 分钟 / 11 日 390 分钟）；一笔恰好午夜结束的睡眠 12-08 21:00+08 至 12-09 00:00+08（180 分钟）
 * 测试目标：
 * 1. 验证单独查 12-10、单独查 12-11 与合查 12-10..12-11 时，跨夜睡眠均按 150/390 分钟精确切分且 starts_prev / ends_next / time_hhmm 与当日睡眠小计完全一致。
 * 2. 验证恰好 00:00 结束的睡眠仅出现在 12-08（ends_next=false）且 12-09 无幻影睡眠条目。
 */
func TestDailyLogCrossMidnightSleepSplitAndBoundary(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t, WithClock(shanghaiClock(2026, 12, 12, 10, 0)))
	s := app.Scenario()
	babyA := s.EnsureBaby()
	sA := s.ForBaby(babyA.ID)

	// 前置造数：写入一笔标准跨夜睡眠与一笔恰好 00:00 结束的睡眠。
	sA.AddSleep(records.SleepSubtypeNight, "2026-12-10T13:30:00Z", "2026-12-10T22:30:00Z") // 12-10 21:30 ~ 12-11 06:30+08
	sA.AddSleep(records.SleepSubtypeNight, "2026-12-08T13:00:00Z", "2026-12-08T16:00:00Z") // 12-08 21:00 ~ 12-09 00:00+08

	// 1. 分别查 12-10、12-11 及 12-10..12-11 核验双日投影与当日睡眠小计完全对齐。
	d10 := DecodeOK[dailylog.Response](t, app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-12-10&end=2026-12-10&tz=Asia/Shanghai")))
	if len(d10.Days) != 1 || len(d10.Days[0].Timeline) != 1 || d10.Days[0].Timeline[0].Sleep == nil {
		t.Fatalf("12-10 预期 1 条睡眠记录，实际 %+v", d10.Days)
	}
	sp10 := d10.Days[0].Timeline[0].Sleep
	if d10.Days[0].Timeline[0].TimeHHMM != "21:30" || sp10.DayMinutes != 150 || sp10.StartsPrev || !sp10.EndsNext || d10.Days[0].Summary.Sleep.TotalMin != 150 {
		t.Fatalf("12-10 跨夜睡眠投影错误：time=%s span=%+v sum=%+v", d10.Days[0].Timeline[0].TimeHHMM, sp10, d10.Days[0].Summary.Sleep)
	}

	d11 := DecodeOK[dailylog.Response](t, app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-12-11&end=2026-12-11&tz=Asia/Shanghai")))
	if len(d11.Days) != 1 || len(d11.Days[0].Timeline) != 1 || d11.Days[0].Timeline[0].Sleep == nil {
		t.Fatalf("12-11 预期 1 条延续睡眠记录，实际 %+v", d11.Days)
	}
	sp11 := d11.Days[0].Timeline[0].Sleep
	if d11.Days[0].Timeline[0].TimeHHMM != "00:00" || sp11.DayMinutes != 390 || !sp11.StartsPrev || sp11.EndsNext || d11.Days[0].Summary.Sleep.TotalMin != 390 {
		t.Fatalf("12-11 跨夜睡眠投影错误：time=%s span=%+v sum=%+v", d11.Days[0].Timeline[0].TimeHHMM, sp11, d11.Days[0].Summary.Sleep)
	}

	both := DecodeOK[dailylog.Response](t, app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-12-10&end=2026-12-11&tz=Asia/Shanghai")))
	if both.ActiveDays != 2 || len(both.Days) != 2 || both.Days[0].Date != "2026-12-11" || both.Days[1].Date != "2026-12-10" {
		t.Fatalf("双日区间应返回降序两天，实际 %+v", both.Days)
	}
	if len(both.Days[0].Timeline) != 1 || both.Days[0].Timeline[0].Sleep == nil ||
		both.Days[0].Timeline[0].TimeHHMM != "00:00" || both.Days[0].Timeline[0].Sleep.DayMinutes != 390 ||
		!both.Days[0].Timeline[0].Sleep.StartsPrev || both.Days[0].Timeline[0].Sleep.EndsNext ||
		both.Days[0].Summary.Sleep.TotalMin != 390 {
		t.Fatalf("双日合查 12-11 跨夜睡眠投影或汇总不符：%+v", both.Days[0])
	}
	if len(both.Days[1].Timeline) != 1 || both.Days[1].Timeline[0].Sleep == nil ||
		both.Days[1].Timeline[0].TimeHHMM != "21:30" || both.Days[1].Timeline[0].Sleep.DayMinutes != 150 ||
		both.Days[1].Timeline[0].Sleep.StartsPrev || !both.Days[1].Timeline[0].Sleep.EndsNext ||
		both.Days[1].Summary.Sleep.TotalMin != 150 {
		t.Fatalf("双日合查 12-10 跨夜睡眠投影或汇总不符：%+v", both.Days[1])
	}

	// 2. 查 12-08..12-09 核验恰好 00:00 结束的睡眠仅落入 12-08 且不标记 EndsNext。
	boundary := DecodeOK[dailylog.Response](t, app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-12-08&end=2026-12-09&tz=Asia/Shanghai")))
	if boundary.ActiveDays != 1 || len(boundary.Days) != 1 || boundary.Days[0].Date != "2026-12-08" || len(boundary.Days[0].Timeline) != 1 {
		t.Fatalf("恰好 00:00 结束的睡眠不应污染 12-09，实际 %+v", boundary.Days)
	}
	sp08 := boundary.Days[0].Timeline[0].Sleep
	if sp08 == nil || sp08.DayMinutes != 180 || sp08.StartsPrev || sp08.EndsNext {
		t.Fatalf("12-08 零点边界睡眠标记错误：%+v", sp08)
	}
}

/*
 * Spec: daily-log / Timezone-aware daily log aggregation for single-day and multi-day ranges / Aggregate a multi-day range omitting empty days and computing active-day range averages
 * 测试场景：验证多日时间段查询省略无记录空白天、按最近日期降序排列、按指标活跃天数计算日均值，以及未来预约疫苗区间与全空区间返回规范结构。
 * 业务背景：家长在手机端切到近 7/30 天或自定义时间段查看时，既要跳过空白天避免刷屏、又需确保日均奶量/睡眠与统计分析页口径一致，同时能向未来查看已预约的接种计划。
 * 前置数据：
 * - 时钟与时区：2026-12-12 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：小汤圆（2026-07-15）
 * - 前置业务记录：12-06..12-12 仅 3 天有记录（12-07 两笔配方奶共 360ml + 小睡 2h + 尿布嘘嘘；12-10 两笔配方奶共 440ml + 亲喂 30 分钟 + 体温 38.4℃ + 用药 1 次；12-11 小睡 4h + 洗澡 1 次）；另将 1 剂疫苗预约在未来 2026-12-18 10:00
 * 测试目标：
 * 1. 验证 7 天窗口仅返回 3 个活跃日（降序）、total_days=7/active_days=3，且 range_summary 按各指标活跃天数精准计算日均值与累计值。
 * 2. 验证包含未来日期的查询能正常返回 12-18 预约疫苗，且完全空白区间返回 active_days=0 与非 null 空数组 days: []。
 */
func TestDailyLogMultiDayRangeAveragesAndFutureVaccines(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t, WithClock(shanghaiClock(2026, 12, 12, 10, 0)))
	s := app.Scenario()
	babyA := s.EnsureBaby()
	sA := s.ForBaby(babyA.ID)

	// 前置造数：仅在 7 天窗口中的 3 天写入数据，并预约一剂未来疫苗。
	sA.AddFormula(180, "2026-12-07T00:30:00Z")
	sA.AddFormula(180, "2026-12-07T03:30:00Z")
	sA.AddSleep(records.SleepSubtypeNap, "2026-12-07T05:00:00Z", "2026-12-07T07:00:00Z")
	sA.AddDiaper(records.DiaperKindPee, "", "", "2026-12-07T08:00:00Z")

	sA.AddFormula(220, "2026-12-10T00:30:00Z")
	sA.AddFormula(220, "2026-12-10T03:30:00Z")
	sA.AddDirectBreast(records.BreastSideRight, 30, "2026-12-10T05:00:00Z")
	sA.AddTemperature(38.4, "2026-12-10T06:00:00Z")
	sA.AddMedicine("布洛芬", "2.5ml", "2026-12-10T06:10:00Z")

	sA.AddSleep(records.SleepSubtypeNap, "2026-12-11T05:00:00Z", "2026-12-11T09:00:00Z")
	sA.AddBath("2026-12-11T11:00:00Z")

	vacOverview := sA.SeedVaccines("Asia/Shanghai")
	sA.UpdateVaccineDose(vacOverview.Doses[0].ID, vaccines.UpdateDoseInput{
		Status:        vaccines.StatusScheduled,
		ScheduledDate: ptr("2026-12-18"),
		ScheduledTime: ptr("10:00"),
		ClinicName:    "儿童医院",
	})

	// 1. 查询 7 天区间，校验省略空白天、最近日期在前及活跃日均值口径。
	got := DecodeOK[dailylog.Response](t, app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-12-06&end=2026-12-12&tz=Asia/Shanghai")))
	if got.TotalDays != 7 || got.ActiveDays != 3 || len(got.Days) != 3 {
		t.Fatalf("7 天区间活跃天数不符：total=%d active=%d len=%d", got.TotalDays, got.ActiveDays, len(got.Days))
	}
	if got.Days[0].Date != "2026-12-11" || got.Days[1].Date != "2026-12-10" || got.Days[2].Date != "2026-12-07" {
		t.Fatalf("多日顺序应为降序：%s, %s, %s", got.Days[0].Date, got.Days[1].Date, got.Days[2].Date)
	}
	rs := got.RangeSummary
	if rs.AvgMilkML != 400 || rs.AvgDirectBreastMin != 30 || rs.AvgSleepHours != 3.0 {
		t.Fatalf("活跃日均值不符：%+v", rs)
	}
	if rs.TotalPeeCount != 1 || rs.TotalBathCount != 1 || rs.MaxTempC == nil || *rs.MaxTempC != 38.4 || rs.TotalMedicineCount != 1 {
		t.Fatalf("时段累计指标不符：%+v", rs)
	}

	// 2. 查询包含未来日期的窗口与完全空白的窗口，核验预约疫苗返回与空数组契约。
	future := DecodeOK[dailylog.Response](t, app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-12-15&end=2026-12-20&tz=Asia/Shanghai")))
	if future.ActiveDays != 1 || len(future.Days) != 1 || future.Days[0].Date != "2026-12-18" || future.RangeSummary.VaccineCount != 1 {
		t.Fatalf("未来预约窗口应返回 12-18 预约疫苗，实际 %+v", future)
	}
	if len(future.Days[0].Timeline) != 1 || future.Days[0].Timeline[0].Vaccine == nil || future.Days[0].Timeline[0].Vaccine.AlertState != vaccines.AlertScheduledSoon {
		t.Fatalf("距今 6 天的未来预约应为 scheduled_soon，实际 %+v", future.Days[0].Timeline)
	}

	emptyResp := app.Client().Get(t, babyPath(babyA.ID, "/daily-log?start=2026-11-01&end=2026-11-05&tz=Asia/Shanghai"))
	emptyGot := DecodeOK[dailylog.Response](t, emptyResp)
	if emptyGot.ActiveDays != 0 || emptyGot.Days == nil || len(emptyGot.Days) != 0 {
		t.Fatalf("空白区间应返回空切片而非 nil：%+v", emptyGot)
	}
}

/*
 * Spec: daily-log / Calendar activity and scheduled vaccine date markers / Return ordered activity and scheduled vaccine markers across a month range
 * 测试场景：验证日历活跃与预约疫苗圆点标记接口的跨夜双日展开、双标记并存、多宝宝隔离，以及首次只读查询绝不触发 NIP 疫苗懒初始化写入。
 * 业务背景：移动端周历条与月历抽屉需要快速标出哪些天有记录或预约疫苗，该接口作为高频只读查询不得暗中写入 22 条待接种 NIP 疫苗行。
 * 前置数据：
 * - 时钟与时区：2026-12-12 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：从未访问疫苗页的新宝宝小汤圆，及另一个宝宝小团子
 * - 前置业务记录：步骤 1 前无任何疫苗行；步骤 2 为小汤圆写入日常记录、跨夜睡眠（12-10..12-11）、生长记录、1 剂已完成疫苗（12-03）、2 剂已预约疫苗（12-05 与日常记录同日并存、12-20 未来纯预约）；小团子在 12-02 写入记录
 * 测试目标：
 * 1. 验证对新宝宝直接请求 /daily-log/calendar 返回空标记且只读核验 SQLite vaccine_doses 行数仍为 0（不触发 NIP 懒初始化）。
 * 2. 验证写入多类记录与疫苗后，整月查询按日期升序准确标出跨夜双日、已接种记录点、预约点与同日双点，且不混入待接种疫苗与小团子数据。
 */
func TestDailyLogCalendarMarkersAndNoLazySeeding(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t, WithClock(shanghaiClock(2026, 12, 12, 10, 0)))
	s := app.Scenario()
	babyA := s.EnsureBaby(BabyParams{Nickname: "小汤圆"})
	babyB := s.EnsureBaby(BabyParams{Nickname: "小团子"})
	sA := s.ForBaby(babyA.ID)
	sB := s.ForBaby(babyB.ID)

	// 1. 对尚未初始化疫苗的新宝宝直接查询日历标记，确认不产生 NIP 懒初始化落库副作用。
	coldCal := DecodeOK[dailylog.CalendarResponse](t, app.Client().Get(t, babyPath(babyA.ID, "/daily-log/calendar?start=2026-12-01&end=2026-12-31&tz=Asia/Shanghai")))
	if coldCal.Dates == nil || len(coldCal.Dates) != 0 {
		t.Fatalf("新宝宝日历标记预期为空切片，实际 %+v", coldCal.Dates)
	}
	if cnt := CountRows[vaccines.DoseRecord](t, app, "baby_id = ?", babyA.ID); cnt != 0 {
		t.Fatalf("只读日历查询不应触发 NIP 懒初始化，实际 vaccine_doses 行数=%d", cnt)
	}

	// 2. 写入日常记录、跨夜睡眠、生长与疫苗，校验整月升序圆点标记与跨宝宝隔离。
	sA.AddFormula(120, "2026-12-05T02:00:00Z")
	sA.AddSleep(records.SleepSubtypeNight, "2026-12-10T14:00:00Z", "2026-12-10T22:00:00Z") // 12-10 22:00 ~ 12-11 06:00+08
	sA.AddGrowth(GrowthParams{WeightKg: ptr(7.5), RecordedAt: "2026-12-08T04:00:00Z"})

	vacOverview := sA.SeedVaccines("Asia/Shanghai")
	sA.UpdateVaccineDose(vacOverview.Doses[0].ID, vaccines.UpdateDoseInput{
		Status:       vaccines.StatusCompleted,
		VaccinatedAt: ptr("2026-12-03"),
	})
	sA.UpdateVaccineDose(vacOverview.Doses[1].ID, vaccines.UpdateDoseInput{
		Status:        vaccines.StatusScheduled,
		ScheduledDate: ptr("2026-12-05"),
	})
	sA.UpdateVaccineDose(vacOverview.Doses[2].ID, vaccines.UpdateDoseInput{
		Status:        vaccines.StatusScheduled,
		ScheduledDate: ptr("2026-12-20"),
	})

	sB.AddFormula(100, "2026-12-02T02:00:00Z")

	cal := DecodeOK[dailylog.CalendarResponse](t, app.Client().Get(t, babyPath(babyA.ID, "/daily-log/calendar?start=2026-12-01&end=2026-12-31&tz=Asia/Shanghai")))
	want := []dailylog.CalendarDateMarker{
		{Date: "2026-12-03", HasRecords: true, HasScheduledVaccine: false},
		{Date: "2026-12-05", HasRecords: true, HasScheduledVaccine: true},
		{Date: "2026-12-08", HasRecords: true, HasScheduledVaccine: false},
		{Date: "2026-12-10", HasRecords: true, HasScheduledVaccine: false},
		{Date: "2026-12-11", HasRecords: true, HasScheduledVaccine: false},
		{Date: "2026-12-20", HasRecords: false, HasScheduledVaccine: true},
	}
	if len(cal.Dates) != len(want) {
		t.Fatalf("整月日历标记数量不符：got=%+v want=%+v", cal.Dates, want)
	}
	for i := range want {
		if cal.Dates[i] != want[i] {
			t.Fatalf("第 %d 项日历标记不符：got=%+v want=%+v", i, cal.Dates[i], want[i])
		}
	}
}

/*
 * Spec: daily-log / Authenticated baby-scoped access to daily log endpoints / Reject unauthenticated, pending-password, or foreign-baby daily log requests
 * Spec: daily-log / Timezone-aware daily log aggregation for single-day and multi-day ranges / Reject invalid daily log query parameters
 * Spec: daily-log / Calendar activity and scheduled vaccine date markers / Reject invalid calendar marker query parameters
 * 测试场景：验证每日日志与日历标记两个接口的身份认证（401）、待强制改密门禁（403 code）、未知及跨账号宝宝隔离（404）与全部非法查询参数拦截（400）。
 * 业务背景：每日日志一次聚合全部照护与疫苗数据，必须在入口层守住会话认证、改密门禁、多用户行级归属隔离与 90 天查询边界。
 * 前置数据：
 * - 时钟与时区：2026-12-12 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：用户 A（admin）、待强制改密用户 P、已完成改密用户 B 及匿名客户端
 * - 宝宝档案：用户 A 建档小汤圆，用户 B 建档小团子
 * - 前置业务记录：无
 * 测试目标：
 * 1. 验证两个接口均拒绝匿名请求（401）、待强制改密用户（403 且 code == PASSWORD_CHANGE_REQUIRED）、未知宝宝与双向跨账号越权访问（含普通用户 B 访问管理员 A 宝宝、管理员 A 反向访问普通用户 B 宝宝均返回 404）。
 * 2. 验证 /daily-log 与 /daily-log/calendar 对非法时区、缺失起止日期、畸形或不存在日期、结束早于开始及超过 90 天（91 天）均返回 HTTP 400 中文校验错误。
 */
func TestDailyLogAuthScopeAndQueryParamGuards(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t, WithClock(shanghaiClock(2026, 12, 12, 10, 0)))
	anon := app.UnauthenticatedClient()
	clientA := app.Client()
	babyA := app.ScenarioFor(clientA).EnsureBaby(BabyParams{Nickname: "小汤圆"})
	clientPending, _ := app.CreateUserViaAdmin("DailyLogPending", "pending-init-secret-123")
	clientB, _ := app.CreateReadyUserViaAdmin("DailyLogUserB", "userb-init-secret-123", "userb-final-secret-456")
	babyB := app.ScenarioFor(clientB).EnsureBaby(BabyParams{Nickname: "小团子"})

	logPath := babyPath(babyA.ID, "/daily-log")
	calPath := babyPath(babyA.ID, "/daily-log/calendar?start=2026-12-01&end=2026-12-31")

	// 1. 校验两个接口的 401 匿名、403 强制改密（含精确 code）与 404 未知/双向跨账号隔离。
	for _, target := range []string{logPath, calPath} {
		anon.Get(t, target).RequireError(t, http.StatusUnauthorized, "")

		pendingBody := DecodeStatus[struct {
			Code  string `json:"code"`
			Error string `json:"error"`
		}](t, clientPending.Get(t, target), http.StatusForbidden)
		if pendingBody.Code != "PASSWORD_CHANGE_REQUIRED" || pendingBody.Error == "" {
			t.Fatalf("待强制改密门禁应返回 PASSWORD_CHANGE_REQUIRED，实际 %+v", pendingBody)
		}

		clientB.Get(t, target).RequireError(t, http.StatusNotFound, "")
	}
	clientA.Get(t, babyPath(babyB.ID, "/daily-log")).RequireError(t, http.StatusNotFound, "")
	clientA.Get(t, babyPath(babyB.ID, "/daily-log/calendar?start=2026-12-01&end=2026-12-31")).RequireError(t, http.StatusNotFound, "")
	clientA.Get(t, babyPath(999, "/daily-log")).RequireError(t, http.StatusNotFound, "")
	clientA.Get(t, babyPath(999, "/daily-log/calendar?start=2026-12-01&end=2026-12-31")).RequireError(t, http.StatusNotFound, "")

	// 2. 校验两个接口的全部非法查询参数均返回 HTTP 400 中文提示。
	invalidPaths := []string{
		babyPath(babyA.ID, "/daily-log?tz=Invalid/Zone"),
		babyPath(babyA.ID, "/daily-log?start=2026-12-10"),
		babyPath(babyA.ID, "/daily-log?end=2026-12-10"),
		babyPath(babyA.ID, "/daily-log?start=2026-02-30&end=2026-03-01"),
		babyPath(babyA.ID, "/daily-log?start=2026-12-12&end=2026-12-10"),
		babyPath(babyA.ID, "/daily-log?start=2026-09-13&end=2026-12-12"), // 91 天超限
		babyPath(babyA.ID, "/daily-log/calendar"),
		babyPath(babyA.ID, "/daily-log/calendar?start=2026-12-01"),
		babyPath(babyA.ID, "/daily-log/calendar?end=2026-12-31"),
		babyPath(babyA.ID, "/daily-log/calendar?start=bad&end=2026-12-31"),
		babyPath(babyA.ID, "/daily-log/calendar?start=2026-12-31&end=2026-12-01"),
		babyPath(babyA.ID, "/daily-log/calendar?start=2026-09-13&end=2026-12-12"), // 91 天超限
		babyPath(babyA.ID, "/daily-log/calendar?start=2026-12-01&end=2026-12-31&tz=Invalid/Zone"),
	}
	for _, p := range invalidPaths {
		clientA.Get(t, p).RequireError(t, http.StatusBadRequest, "")
	}
}
