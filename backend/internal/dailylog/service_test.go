package dailylog

import (
	"errors"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/vaccines"
)

func strPtr(v string) *string     { return &v }
func intPtr(v int) *int           { return &v }
func floatPtr(v float64) *float64 { return &v }

func mustLocation(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatalf("加载时区 %s 失败: %v", name, err)
	}
	return loc
}

func TestResolveDateRange(t *testing.T) {
	t.Parallel()
	shanghai := mustLocation(t, "Asia/Shanghai")
	ny := mustLocation(t, "America/New_York")
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, shanghai)

	cases := []struct {
		name          string
		startRaw      string
		endRaw        string
		requireBounds bool
		loc           *time.Location
		wantStart     string
		wantEnd       string
		wantTotalDays int
		wantErr       bool
	}{
		{
			name:          "省略起止回退本地今天",
			requireBounds: false,
			loc:           shanghai,
			wantStart:     "2026-12-12",
			wantEnd:       "2026-12-12",
			wantTotalDays: 1,
		},
		{
			name:          "必填模式省略起止被拒绝",
			requireBounds: true,
			loc:           shanghai,
			wantErr:       true,
		},
		{
			name:     "仅传开始日期被拒绝",
			startRaw: "2026-12-10",
			loc:      shanghai,
			wantErr:  true,
		},
		{
			name:    "仅传结束日期被拒绝",
			endRaw:  "2026-12-10",
			loc:     shanghai,
			wantErr: true,
		},
		{
			name:     "不存在日期2月30日被拒绝",
			startRaw: "2026-02-28",
			endRaw:   "2026-02-30",
			loc:      shanghai,
			wantErr:  true,
		},
		{
			name:     "结束早于开始被拒绝",
			startRaw: "2026-12-12",
			endRaw:   "2026-12-10",
			loc:      shanghai,
			wantErr:  true,
		},
		{
			name:          "恰好90天边界放行",
			startRaw:      "2026-09-14",
			endRaw:        "2026-12-12",
			requireBounds: true,
			loc:           shanghai,
			wantStart:     "2026-09-14",
			wantEnd:       "2026-12-12",
			wantTotalDays: 90,
		},
		{
			name:          "91天超限被拒绝",
			startRaw:      "2026-09-13",
			endRaw:        "2026-12-12",
			requireBounds: true,
			loc:           shanghai,
			wantErr:       true,
		},
		{
			name:          "跨夏令时日期步进准确计数",
			startRaw:      "2026-03-07",
			endRaw:        "2026-03-10",
			requireBounds: true,
			loc:           ny,
			wantStart:     "2026-03-07",
			wantEnd:       "2026-03-10",
			wantTotalDays: 4,
		},
		{
			name:          "允许查询未来预约日期",
			startRaw:      "2026-12-18",
			endRaw:        "2026-12-20",
			requireBounds: true,
			loc:           shanghai,
			wantStart:     "2026-12-18",
			wantEnd:       "2026-12-20",
			wantTotalDays: 3,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dr, err := resolveDateRange(tc.startRaw, tc.endRaw, tc.requireBounds, now, tc.loc)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("预期返回校验错误，实际 nil")
				}
				var ve *ValidationError
				if !errors.As(err, &ve) || ve.Error() == "" {
					t.Fatalf("预期返回 *ValidationError，实际 %T: %v", err, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("预期成功，实际报错: %v", err)
			}
			if dr.startKey != tc.wantStart || dr.endKey != tc.wantEnd || dr.totalDays != tc.wantTotalDays {
				t.Fatalf("解析结果不符: got=(%s..%s, %d天) want=(%s..%s, %d天)",
					dr.startKey, dr.endKey, dr.totalDays, tc.wantStart, tc.wantEnd, tc.wantTotalDays)
			}
		})
	}
}

func TestBuildDailyLogAndCrossMidnight(t *testing.T) {
	t.Parallel()
	shanghai := mustLocation(t, "Asia/Shanghai")
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, shanghai)

	t.Run("单日全品类聚合并正确分离全天与时间轴", func(t *testing.T) {
		dr, err := resolveDateRange("2026-12-10", "2026-12-10", true, now, shanghai)
		if err != nil {
			t.Fatalf("构造范围失败: %v", err)
		}

		snap := &records.WindowSnapshot{
			Feedings: []records.FeedingRecord{
				{ID: 10, Subtype: records.FeedingSubtypeFormula, AmountML: intPtr(120), RecordedAt: "2026-12-10T01:30:00Z"},                                                  // 09:30+08
				{ID: 11, Subtype: records.FeedingSubtypeBreast, FeedingMode: strPtr(records.FeedingModeDirect), DurationMin: intPtr(15), RecordedAt: "2026-12-09T16:00:10Z"}, // 00:00+08
			},
			Sleeps: []records.SleepRecord{
				// 前夜 21:30 入睡至今日 06:30 醒来（今日占 390 分钟）
				{ID: 20, Subtype: records.SleepSubtypeNight, StartedAt: "2026-12-09T13:30:00Z", EndedAt: "2026-12-09T22:30:00Z", DurationMin: 540},
				// 今日 21:30 入睡至明日 00:00 恰好结束（仅占今日 150 分钟，不延续次日）
				{ID: 21, Subtype: records.SleepSubtypeNight, StartedAt: "2026-12-10T13:30:00Z", EndedAt: "2026-12-10T16:00:00Z", DurationMin: 150},
			},
			Cares: []records.CareRecord{
				{ID: 30, Subtype: records.CareSubtypeDiaper, DiaperKind: strPtr(records.DiaperKindBoth), RecordedAt: "2026-12-10T01:30:00Z"}, // 09:30+08
			},
			Healths: []records.HealthRecord{
				{ID: 40, Subtype: records.HealthSubtypeTemperature, TemperatureC: floatPtr(37.8), RecordedAt: "2026-12-10T04:00:00Z"}, // 12:00+08
				{ID: 41, Subtype: records.HealthSubtypeMedicine, MedicineName: strPtr("维生素D3"), RecordedAt: "2026-12-10T04:15:00Z"},   // 12:15+08
			},
			Growths: []records.HealthRecord{
				{ID: 50, Subtype: records.HealthSubtypeTeeth, ToothNote: strPtr("下中切牙"), RecordedAt: "2026-12-10T04:00:00Z"},
				{ID: 51, Subtype: records.HealthSubtypeGrowth, WeightKg: floatPtr(7.8), RecordedAt: "2026-12-10T04:00:00Z"},
			},
		}

		doses := []vaccines.RangeDose{
			{
				Dose: vaccines.DoseRecord{
					ID: 60, VaccineName: "五联疫苗", DoseNumber: 2, TotalDoses: 4, Category: vaccines.CategoryOptional,
					Status: vaccines.StatusCompleted, VaccinatedAt: strPtr("2026-12-10"),
				},
				AlertState: vaccines.AlertCompleted,
			},
			{
				Dose: vaccines.DoseRecord{
					ID: 61, VaccineName: "乙肝疫苗", DoseNumber: 3, TotalDoses: 3, Category: vaccines.CategoryNIP,
					Status: vaccines.StatusScheduled, ScheduledDate: strPtr("2026-12-10"), ScheduledTime: strPtr("09:30"),
				},
				AlertState: vaccines.AlertScheduledOverdue,
			},
			{
				Dose: vaccines.DoseRecord{
					ID: 62, VaccineName: "轮状病毒疫苗", DoseNumber: 1, TotalDoses: 3, Category: vaccines.CategoryOptional,
					Status: vaccines.StatusScheduled, ScheduledDate: strPtr("2026-12-10"),
				},
				AlertState: vaccines.AlertScheduledOverdue,
			},
		}

		resp := buildDailyLogResponse(dr, "2026-12-12", shanghai, snap, doses)
		if resp.ActiveDays != 1 || len(resp.Days) != 1 {
			t.Fatalf("预期 1 个活跃日，实际 active=%d len=%d", resp.ActiveDays, len(resp.Days))
		}
		day := resp.Days[0]

		// 校验全天事项顺序：growth -> teeth -> completed vaccine -> untimed scheduled vaccine
		wantAllDay := []string{KindGrowth, KindTeeth, KindVaccine, KindVaccine}
		if len(day.AllDayItems) != len(wantAllDay) {
			t.Fatalf("全天事项数量不符: got=%d want=%d", len(day.AllDayItems), len(wantAllDay))
		}
		for i, k := range wantAllDay {
			if day.AllDayItems[i].Kind != k {
				t.Fatalf("第 %d 项全天事项类型不符: got=%s want=%s", i, day.AllDayItems[i].Kind, k)
			}
		}
		if day.AllDayItems[2].Vaccine == nil || day.AllDayItems[3].Vaccine == nil ||
			day.AllDayItems[2].Vaccine.Status != vaccines.StatusCompleted || day.AllDayItems[3].Vaccine.Status != vaccines.StatusScheduled {
			t.Fatalf("全天疫苗排序应先已接种后已预约")
		}

		// 校验时间轴顺序：延续睡眠(00:00) -> 00:00 喂养 -> 09:30 喂养 -> 09:30 护理 -> 09:30 预约疫苗 -> 12:00 体温 -> 12:15 用药 -> 21:30 睡眠
		wantKinds := []string{KindSleep, KindFeeding, KindFeeding, KindCare, KindVaccine, KindHealth, KindHealth, KindSleep}
		if len(day.Timeline) != len(wantKinds) {
			t.Fatalf("时间轴数量不符: got=%d want=%d", len(day.Timeline), len(wantKinds))
		}
		for i, k := range wantKinds {
			if day.Timeline[i].Kind != k {
				t.Fatalf("时间轴第 %d 项类型不符: got=%s (%s) want=%s", i, day.Timeline[i].Kind, day.Timeline[i].TimeHHMM, k)
			}
		}
		firstSleep := day.Timeline[0].Sleep
		if firstSleep == nil || !firstSleep.StartsPrev || firstSleep.EndsNext || firstSleep.DayMinutes != 390 {
			t.Fatalf("前日延续睡眠投影错误: %+v", firstSleep)
		}
		lastSleep := day.Timeline[7].Sleep
		if lastSleep == nil || lastSleep.StartsPrev || lastSleep.EndsNext || lastSleep.DayMinutes != 150 {
			t.Fatalf("恰好 00:00 结束的睡眠不应标记 EndsNext: %+v", lastSleep)
		}
		if day.Summary.Sleep.TotalMin != 540 || day.Summary.TempCount != 1 || day.Summary.MedicineCount != 1 || day.Summary.GrowthCount != 2 || day.Summary.VaccineCount != 3 {
			t.Fatalf("当日汇总不符: %+v", day.Summary)
		}
	})

	t.Run("多日空天省略、日期倒序与活跃日均值", func(t *testing.T) {
		dr, err := resolveDateRange("2026-12-06", "2026-12-12", true, now, shanghai)
		if err != nil {
			t.Fatalf("构造范围失败: %v", err)
		}
		snap := &records.WindowSnapshot{
			Feedings: []records.FeedingRecord{
				{ID: 1, Subtype: records.FeedingSubtypeFormula, AmountML: intPtr(600), RecordedAt: "2026-12-07T02:00:00Z"},
				{ID: 2, Subtype: records.FeedingSubtypeFormula, AmountML: intPtr(800), RecordedAt: "2026-12-10T02:00:00Z"},
				{ID: 3, Subtype: records.FeedingSubtypeBreast, FeedingMode: strPtr(records.FeedingModeDirect), DurationMin: intPtr(30), RecordedAt: "2026-12-10T04:00:00Z"},
			},
			Sleeps: []records.SleepRecord{
				// 12-07 2h, 12-11 4h -> 2 个睡眠活跃日，日均 3.0h
				{ID: 4, Subtype: records.SleepSubtypeNap, StartedAt: "2026-12-07T05:00:00Z", EndedAt: "2026-12-07T07:00:00Z", DurationMin: 120},
				{ID: 5, Subtype: records.SleepSubtypeNap, StartedAt: "2026-12-11T05:00:00Z", EndedAt: "2026-12-11T09:00:00Z", DurationMin: 240},
			},
		}

		resp := buildDailyLogResponse(dr, "2026-12-12", shanghai, snap, nil)
		if resp.TotalDays != 7 || resp.ActiveDays != 3 {
			t.Fatalf("活跃天数不符: total=%d active=%d", resp.TotalDays, resp.ActiveDays)
		}
		if resp.Days[0].Date != "2026-12-11" || resp.Days[1].Date != "2026-12-10" || resp.Days[2].Date != "2026-12-07" {
			t.Fatalf("多日排序应为最近日期在前: %s, %s, %s", resp.Days[0].Date, resp.Days[1].Date, resp.Days[2].Date)
		}
		if resp.RangeSummary.AvgMilkML != 700 || resp.RangeSummary.AvgDirectBreastMin != 30 || resp.RangeSummary.AvgSleepHours != 3.0 {
			t.Fatalf("活跃日均值不符: %+v", resp.RangeSummary)
		}

		emptyResp := buildDailyLogResponse(dr, "2026-12-12", shanghai, &records.WindowSnapshot{}, nil)
		if emptyResp.Days == nil || len(emptyResp.Days) != 0 {
			t.Fatalf("空窗口应返回非 nil 空切片")
		}
	})

	t.Run("跨夜睡眠双日切分、单日不泄漏相邻日与空子切片非 nil 契约", func(t *testing.T) {
		// 12-10 21:30+08 至 12-11 06:30+08（540 分钟：10 日 150 分钟 / 11 日 390 分钟）
		snap := &records.WindowSnapshot{
			Sleeps: []records.SleepRecord{
				{ID: 70, Subtype: records.SleepSubtypeNight, StartedAt: "2026-12-10T13:30:00Z", EndedAt: "2026-12-10T22:30:00Z", DurationMin: 540},
			},
		}

		drBoth, err := resolveDateRange("2026-12-10", "2026-12-11", true, now, shanghai)
		if err != nil {
			t.Fatalf("构造双日范围失败: %v", err)
		}
		both := buildDailyLogResponse(drBoth, "2026-12-12", shanghai, snap, nil)
		if len(both.Days) != 2 || both.Days[0].Date != "2026-12-11" || both.Days[1].Date != "2026-12-10" {
			t.Fatalf("双日切分结果异常: %+v", both.Days)
		}
		if both.Days[0].AllDayItems == nil || len(both.Days[0].AllDayItems) != 0 || len(both.Days[0].Timeline) != 1 || both.Days[0].Timeline[0].Sleep == nil {
			t.Fatalf("12-11 应含非 nil 空全天切片与 1 条延续睡眠: %+v", both.Days[0])
		}
		if s11 := both.Days[0].Timeline[0].Sleep; !s11.StartsPrev || s11.EndsNext || s11.DayMinutes != 390 || both.Days[0].Timeline[0].TimeHHMM != "00:00" {
			t.Fatalf("12-11 跨夜延续投影异常: %+v", s11)
		}
		if len(both.Days[1].Timeline) != 1 || both.Days[1].Timeline[0].Sleep == nil {
			t.Fatalf("12-10 应含 1 条入睡记录: %+v", both.Days[1])
		}
		if s10 := both.Days[1].Timeline[0].Sleep; s10.StartsPrev || !s10.EndsNext || s10.DayMinutes != 150 || both.Days[1].Timeline[0].TimeHHMM != "21:30" {
			t.Fatalf("12-10 跨夜入睡投影异常: %+v", s10)
		}

		// 仅查 12-10 单日时不得把 12-11 泄漏进响应；另验证仅有全天事项时 Timeline 恒为非 nil 空切片。
		drSingle, err := resolveDateRange("2026-12-10", "2026-12-10", true, now, shanghai)
		if err != nil {
			t.Fatalf("构造单日范围失败: %v", err)
		}
		single := buildDailyLogResponse(drSingle, "2026-12-12", shanghai, snap, nil)
		if len(single.Days) != 1 || single.Days[0].Date != "2026-12-10" {
			t.Fatalf("单日查询不应泄漏相邻日: %+v", single.Days)
		}

		allDayOnly := buildDailyLogResponse(drSingle, "2026-12-12", shanghai, &records.WindowSnapshot{
			Growths: []records.HealthRecord{
				{ID: 71, Subtype: records.HealthSubtypeGrowth, WeightKg: floatPtr(7.9), RecordedAt: "2026-12-10T04:00:00Z"},
			},
		}, nil)
		if len(allDayOnly.Days) != 1 || allDayOnly.Days[0].Timeline == nil || len(allDayOnly.Days[0].Timeline) != 0 {
			t.Fatalf("仅含全天事项时 Timeline 应为非 nil 空切片: %+v", allDayOnly.Days)
		}
	})

	t.Run("夏令时回拨日按真实时间顺序排列而非钟点字典序", func(t *testing.T) {
		ny := mustLocation(t, "America/New_York")
		dr, err := resolveDateRange("2026-11-01", "2026-11-01", true, now, ny)
		if err != nil {
			t.Fatalf("构造范围失败: %v", err)
		}
		snap := &records.WindowSnapshot{
			Feedings: []records.FeedingRecord{
				// 01:15 EST（后发生）
				{ID: 2, Subtype: records.FeedingSubtypeFormula, AmountML: intPtr(100), RecordedAt: "2026-11-01T06:15:00Z"},
				// 01:45 EDT（先发生，早 30 分钟）
				{ID: 1, Subtype: records.FeedingSubtypeFormula, AmountML: intPtr(120), RecordedAt: "2026-11-01T05:45:00Z"},
			},
		}
		resp := buildDailyLogResponse(dr, "2026-11-01", ny, snap, nil)
		if len(resp.Days) != 1 || len(resp.Days[0].Timeline) != 2 {
			t.Fatalf("预期返回 1 天 2 条记录，实际 %+v", resp.Days)
		}
		if resp.Days[0].Timeline[0].Feeding == nil || resp.Days[0].Timeline[1].Feeding == nil ||
			resp.Days[0].Timeline[0].Feeding.ID != 1 || resp.Days[0].Timeline[0].TimeHHMM != "01:45" ||
			resp.Days[0].Timeline[1].Feeding.ID != 2 || resp.Days[0].Timeline[1].TimeHHMM != "01:15" {
			t.Fatalf("夏令时回拨日顺序应先 01:45 EDT 后 01:15 EST，实际 %+v", resp.Days[0].Timeline)
		}
	})
}

func TestBuildCalendarMarkers(t *testing.T) {
	t.Parallel()
	shanghai := mustLocation(t, "Asia/Shanghai")
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, shanghai)
	dr, err := resolveDateRange("2026-12-01", "2026-12-31", true, now, shanghai)
	if err != nil {
		t.Fatalf("构造范围失败: %v", err)
	}

	activity := &records.ActivityTimestamps{
		RecordedAt: []string{
			"2026-11-30T15:59:59Z", // 11-30 23:59+08（窗口外，应截断）
			"2026-12-05T01:00:00Z", // 12-05 09:00+08
		},
		Sleeps: []records.SleepInterval{
			// 跨 12-10 与 12-11 两天
			{StartedAt: "2026-12-10T14:00:00Z", EndedAt: "2026-12-10T22:00:00Z"},
			// 12-14 21:00 至 12-15 00:00 恰好结束，仅标记 12-14
			{StartedAt: "2026-12-14T13:00:00Z", EndedAt: "2026-12-14T16:00:00Z"},
		},
	}
	doses := []vaccines.RangeDose{
		{Dose: vaccines.DoseRecord{ID: 1, Status: vaccines.StatusCompleted, VaccinatedAt: strPtr("2026-12-03")}},
		{Dose: vaccines.DoseRecord{ID: 2, Status: vaccines.StatusScheduled, ScheduledDate: strPtr("2026-12-05")}},
		{Dose: vaccines.DoseRecord{ID: 3, Status: vaccines.StatusScheduled, ScheduledDate: strPtr("2026-12-20")}},
	}

	resp := buildCalendarResponse(dr, shanghai, activity, doses)
	want := []CalendarDateMarker{
		{Date: "2026-12-03", HasRecords: true, HasScheduledVaccine: false},
		{Date: "2026-12-05", HasRecords: true, HasScheduledVaccine: true},
		{Date: "2026-12-10", HasRecords: true, HasScheduledVaccine: false},
		{Date: "2026-12-11", HasRecords: true, HasScheduledVaccine: false},
		{Date: "2026-12-14", HasRecords: true, HasScheduledVaccine: false},
		{Date: "2026-12-20", HasRecords: false, HasScheduledVaccine: true},
	}
	if len(resp.Dates) != len(want) {
		t.Fatalf("日历标记数量不符: got=%+v want=%+v", resp.Dates, want)
	}
	for i := range want {
		if resp.Dates[i] != want[i] {
			t.Fatalf("第 %d 项标记不符: got=%+v want=%+v", i, resp.Dates[i], want[i])
		}
	}

	emptyResp := buildCalendarResponse(dr, shanghai, nil, nil)
	if emptyResp.Dates == nil || len(emptyResp.Dates) != 0 {
		t.Fatalf("空日历标记应返回非 nil 空切片")
	}
}
