package records

import (
	"testing"
	"time"
)

func requireFloatPtr(t *testing.T, p *float64, want float64, label string) {
	t.Helper()
	if p == nil {
		t.Fatalf("%s 期望 %.1f，实际为 nil", label, want)
	}
	if *p != want {
		t.Fatalf("%s 期望 %.1f，实际 %.1f", label, want, *p)
	}
}

func TestEntryGuardDuplicateMatchingAndWindow(t *testing.T) {
	t.Run("喂养相似与例外矩阵", func(t *testing.T) {
		cases := []struct {
			name string
			a    FeedingInput
			b    FeedingInput
			want bool
		}{
			{
				name: "配方奶与配方奶命中",
				a:    FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(90)},
				b:    FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(120)},
				want: true,
			},
			{
				name: "瓶喂母乳与瓶喂母乳命中",
				a:    FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeBottle), AmountML: intPtrVal(80)},
				b:    FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeBottle), AmountML: intPtrVal(60)},
				want: true,
			},
			{
				name: "亲喂左与亲喂右命中（防首页换侧直记误连点）",
				a:    FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeDirect), BreastSide: strPtr(BreastSideLeft), DurationMin: intPtrVal(15)},
				b:    FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeDirect), BreastSide: strPtr(BreastSideRight), DurationMin: intPtrVal(15)},
				want: true,
			},
			{
				name: "同名辅食去空白与大小写不敏感命中",
				a:    FeedingInput{Subtype: FeedingSubtypeSolid, SolidFood: strPtr("  Apple Puree ")},
				b:    FeedingInput{Subtype: FeedingSubtypeSolid, SolidFood: strPtr("apple puree")},
				want: true,
			},
			{
				name: "亲喂接配方奶放行",
				a:    FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeDirect), BreastSide: strPtr(BreastSideLeft), DurationMin: intPtrVal(15)},
				b:    FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(60)},
				want: false,
			},
			{
				name: "亲喂接瓶喂母乳放行",
				a:    FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeDirect), BreastSide: strPtr(BreastSideLeft), DurationMin: intPtrVal(15)},
				b:    FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeBottle), AmountML: intPtrVal(50)},
				want: false,
			},
			{
				name: "瓶喂母乳接配方奶放行",
				a:    FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeBottle), AmountML: intPtrVal(60)},
				b:    FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(30)},
				want: false,
			},
			{
				name: "辅食配配方奶放行",
				a:    FeedingInput{Subtype: FeedingSubtypeSolid, SolidFood: strPtr("米粉")},
				b:    FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(90)},
				want: false,
			},
			{
				name: "异名辅食放行",
				a:    FeedingInput{Subtype: FeedingSubtypeSolid, SolidFood: strPtr("米粉")},
				b:    FeedingInput{Subtype: FeedingSubtypeSolid, SolidFood: strPtr("苹果泥")},
				want: false,
			},
		}

		for _, tc := range cases {
			if got := isFeedingDuplicateClass(tc.a, tc.b); got != tc.want {
				t.Errorf("%s: 期望 %v，实际 %v", tc.name, tc.want, got)
			}
			if got := isFeedingDuplicateClass(tc.b, tc.a); got != tc.want {
				t.Errorf("%s（对称方向）: 期望 %v，实际 %v", tc.name, tc.want, got)
			}
		}
	})

	t.Run("护理相似与例外矩阵", func(t *testing.T) {
		cases := []struct {
			name string
			a    CareInput
			b    CareInput
			want bool
		}{
			{
				name: "嘘嘘与嘘嘘命中",
				a:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPee)},
				b:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPee)},
				want: true,
			},
			{
				name: "便便与便便命中",
				a:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPoop)},
				b:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPoop)},
				want: true,
			},
			{
				name: "混合尿布与嘘嘘命中",
				a:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindBoth)},
				b:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPee)},
				want: true,
			},
			{
				name: "混合尿布与便便命中",
				a:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindBoth)},
				b:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPoop)},
				want: true,
			},
			{
				name: "纯嘘嘘与纯便便互为例外放行",
				a:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPee)},
				b:    CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPoop)},
				want: false,
			},
			{
				name: "洗澡与洗澡命中",
				a:    CareInput{Subtype: CareSubtypeBath},
				b:    CareInput{Subtype: CareSubtypeBath},
				want: true,
			},
			{
				name: "同名自定义护理去空白忽略大小写命中",
				a:    CareInput{Subtype: CareSubtypeOther, CareTitle: strPtr(" Tummy Time ")},
				b:    CareInput{Subtype: CareSubtypeOther, CareTitle: strPtr("tummy time")},
				want: true,
			},
			{
				name: "异名自定义护理放行",
				a:    CareInput{Subtype: CareSubtypeOther, CareTitle: strPtr("抚触")},
				b:    CareInput{Subtype: CareSubtypeOther, CareTitle: strPtr("剪指甲")},
				want: false,
			},
		}

		for _, tc := range cases {
			if got := isCareDuplicateClass(tc.a, tc.b); got != tc.want {
				t.Errorf("%s: 期望 %v，实际 %v", tc.name, tc.want, got)
			}
		}
	})

	t.Run("健康相似与生长排除矩阵", func(t *testing.T) {
		cases := []struct {
			name string
			a    HealthInput
			b    HealthInput
			want bool
		}{
			{
				name: "体温与体温无论差值均命中",
				a:    HealthInput{Subtype: HealthSubtypeTemperature, TemperatureC: floatPtrVal(38.5)},
				b:    HealthInput{Subtype: HealthSubtypeTemperature, TemperatureC: floatPtrVal(37.2)},
				want: true,
			},
			{
				name: "同名药品去空白忽略大小写命中",
				a:    HealthInput{Subtype: HealthSubtypeMedicine, MedicineName: strPtr(" 维生素 D3 ")},
				b:    HealthInput{Subtype: HealthSubtypeMedicine, MedicineName: strPtr("维生素 d3")},
				want: true,
			},
			{
				name: "异名药品放行",
				a:    HealthInput{Subtype: HealthSubtypeMedicine, MedicineName: strPtr("维生素 D3")},
				b:    HealthInput{Subtype: HealthSubtypeMedicine, MedicineName: strPtr("益生菌")},
				want: false,
			},
			{
				name: "生长与长牙排除",
				a:    HealthInput{Subtype: HealthSubtypeGrowth, WeightKg: floatPtrVal(6.5)},
				b:    HealthInput{Subtype: HealthSubtypeGrowth, WeightKg: floatPtrVal(6.5)},
				want: false,
			},
			{
				name: "长牙排除",
				a:    HealthInput{Subtype: HealthSubtypeTeeth, ToothNote: strPtr("下中切牙")},
				b:    HealthInput{Subtype: HealthSubtypeTeeth, ToothNote: strPtr("下中切牙")},
				want: false,
			},
		}

		for _, tc := range cases {
			if got := isHealthDuplicateClass(tc.a, tc.b); got != tc.want {
				t.Errorf("%s: 期望 %v，实际 %v", tc.name, tc.want, got)
			}
		}
	})

	t.Run("±15分钟精确边界、同距按最新ID破平局与截断前3条", func(t *testing.T) {
		incoming := time.Date(2026, 12, 8, 6, 30, 0, 0, time.UTC)
		cands := []pointCandidate{
			{id: 1, recordedAt: "2026-12-08T06:14:59Z", ts: incoming.Add(-15*time.Minute - time.Second), summary: "超窗前1秒"},
			{id: 2, recordedAt: "2026-12-08T06:15:00Z", ts: incoming.Add(-15 * time.Minute), summary: "恰好前15分"},
			{id: 3, recordedAt: "2026-12-08T06:25:00Z", ts: incoming.Add(-5 * time.Minute), summary: "前5分旧ID"},
			{id: 4, recordedAt: "2026-12-08T06:30:10Z", ts: incoming.Add(10 * time.Second), summary: "同一时刻"},
			{id: 5, recordedAt: "2026-12-08T06:35:00Z", ts: incoming.Add(5 * time.Minute), summary: "后5分新ID"},
			{id: 6, recordedAt: "2026-12-08T06:45:00Z", ts: incoming.Add(15 * time.Minute), summary: "恰好后15分"},
			{id: 7, recordedAt: "2026-12-08T06:45:01Z", ts: incoming.Add(15*time.Minute + time.Second), summary: "超窗后1秒"},
		}

		w := buildNearDuplicateWarning(string(WindowCategoryFeeding), "配方奶 90 ml", nil, incoming, cands)
		if w == nil {
			t.Fatal("预期命中近时重复告警，实际为 nil")
		}
		if w.TotalMatches != 5 {
			t.Fatalf("预期命中总数 5（包含 -15m00s 与 +15m00s，排除 ±15m01s），实际 %d", w.TotalMatches)
		}
		if len(w.Matches) != 3 {
			t.Fatalf("预期最多截断返回 3 条，实际 %d", len(w.Matches))
		}
		// 排序顺序：id=4 (+10s -> delta 0)；id=5 与 id=3 同距 5 分钟，按 ID 降序先 id=5 (+5) 再 id=3 (-5)。
		wantIDs := []int64{4, 5, 3}
		wantDeltas := []int{0, 5, -5}
		for i := range 3 {
			if w.Matches[i].ID != wantIDs[i] {
				t.Errorf("第 %d 条匹配期望 ID=%d，实际 %d", i, wantIDs[i], w.Matches[i].ID)
			}
			if w.Matches[i].DeltaMin == nil || *w.Matches[i].DeltaMin != wantDeltas[i] {
				t.Errorf("第 %d 条匹配期望 delta_min=%d，实际 %v", i, wantDeltas[i], w.Matches[i].DeltaMin)
			}
		}

		// 单独验证恰好 +15m00s 边界命中。
		wRightEdge := buildNearDuplicateWarning(string(WindowCategoryFeeding), "配方奶 90 ml", nil, incoming, []pointCandidate{
			{id: 6, recordedAt: "2026-12-08T06:45:00Z", ts: incoming.Add(15 * time.Minute), summary: "恰好后15分"},
		})
		if wRightEdge == nil || len(wRightEdge.Matches) != 1 || wRightEdge.Matches[0].DeltaMin == nil || *wRightEdge.Matches[0].DeltaMin != 15 {
			t.Fatalf("恰好 +15m00s 边界应命中且 delta_min=+15，实际 %+v", wRightEdge)
		}
	})
}

func TestEntryGuardSleepOverlap(t *testing.T) {
	base := time.Date(2026, 12, 8, 6, 0, 0, 0, time.UTC)
	existing := []SleepRecord{
		{
			ID:        10,
			Subtype:   SleepSubtypeNap,
			StartedAt: base.Format(time.RFC3339),
			EndedAt:   base.Add(90 * time.Minute).Format(time.RFC3339), // 06:00 - 07:30
		},
	}

	cases := []struct {
		name           string
		subtype        string
		startOffset    time.Duration
		endOffset      time.Duration
		wantHit        bool
		wantOverlapMin int
	}{
		{
			name:           "跨子类型部分重叠（夜觉覆盖后 30 分钟）",
			subtype:        SleepSubtypeNight,
			startOffset:    60 * time.Minute,
			endOffset:      120 * time.Minute,
			wantHit:        true,
			wantOverlapMin: 30,
		},
		{
			name:           "包含重叠（新区间完整包住旧小睡 90 分钟）",
			subtype:        SleepSubtypeNight,
			startOffset:    -30 * time.Minute,
			endOffset:      120 * time.Minute,
			wantHit:        true,
			wantOverlapMin: 90,
		},
		{
			name:           "完全重叠（起止时刻完全相同）",
			subtype:        SleepSubtypeNap,
			startOffset:    0,
			endOffset:      90 * time.Minute,
			wantHit:        true,
			wantOverlapMin: 90,
		},
		{
			name:           "不足 1 分钟微重叠（20 秒）按 1 分钟钳位",
			subtype:        SleepSubtypeNap,
			startOffset:    89*time.Minute + 40*time.Second,
			endOffset:      120 * time.Minute,
			wantHit:        true,
			wantOverlapMin: 1,
		},
		{
			name:        "右端点首尾相接（07:30 接 07:30）放行",
			subtype:     SleepSubtypeNap,
			startOffset: 90 * time.Minute,
			endOffset:   120 * time.Minute,
			wantHit:     false,
		},
		{
			name:        "左端点首尾相接（06:00 接 06:00）放行",
			subtype:     SleepSubtypeNap,
			startOffset: -30 * time.Minute,
			endOffset:   0,
			wantHit:     false,
		},
		{
			name:        "相隔 10 分钟相邻睡眠放行",
			subtype:     SleepSubtypeNap,
			startOffset: 100 * time.Minute,
			endOffset:   150 * time.Minute,
			wantHit:     false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			st := base.Add(tc.startOffset)
			et := base.Add(tc.endOffset)
			w := buildSleepOverlapWarning(SleepInput{
				Subtype:   tc.subtype,
				StartedAt: st.Format(time.RFC3339),
				EndedAt:   et.Format(time.RFC3339),
			}, st, et, existing)
			if !tc.wantHit {
				if w != nil {
					t.Fatalf("预期无重叠告警，实际 %+v", w)
				}
				return
			}
			if w == nil || len(w.Matches) != 1 || w.Matches[0].OverlapMin == nil {
				t.Fatalf("预期命中 1 条重叠告警，实际 %+v", w)
			}
			if *w.Matches[0].OverlapMin != tc.wantOverlapMin {
				t.Fatalf("预期重叠 %d 分钟，实际 %d 分钟", tc.wantOverlapMin, *w.Matches[0].OverlapMin)
			}
		})
	}
}

func TestEntryGuardNumericOutliers(t *testing.T) {
	t.Run("奶量极低、冷启动与奇偶历史中位数公式", func(t *testing.T) {
		// 极低值 < 10 命中（不附带无用 sample_count），10 ml 与 30 ml 补喂放行。
		wLow := evaluateMilkOutlier("配方奶 9 ml", nil, 9, []int{120, 120, 120, 120, 120})
		if wLow == nil || wLow.Direction != EntryGuardDirectionLow || wLow.SampleCount != 0 {
			t.Fatalf("9 ml 应触发偏低离群且不附带 sample_count，实际 %+v", wLow)
		}
		requireFloatPtr(t, wLow.Threshold, 10, "9 ml 阈值")

		if w := evaluateMilkOutlier("配方奶 10 ml", nil, 10, nil); w != nil {
			t.Fatalf("10 ml 不应触发偏低离群，实际 %+v", w)
		}
		if w := evaluateMilkOutlier("配方奶 30 ml", nil, 30, []int{120, 120, 120, 120, 120}); w != nil {
			t.Fatalf("30 ml 正常补喂不应误报，实际 %+v", w)
		}

		// 冷启动（< 5 条历史）：> 300 命中，300 放行。
		if w := evaluateMilkOutlier("配方奶 300 ml", nil, 300, []int{90, 90, 90, 90}); w != nil {
			t.Fatalf("冷启动 300 ml 不应触发离群，实际 %+v", w)
		}
		wCold := evaluateMilkOutlier("配方奶 301 ml", nil, 301, []int{90, 90, 90, 90})
		if wCold == nil || wCold.Direction != EntryGuardDirectionHigh || wCold.BaselineMedian != nil || wCold.SampleCount != 0 {
			t.Fatalf("冷启动 301 ml 应按 300 ml 兜底触发，实际 %+v", wCold)
		}
		requireFloatPtr(t, wCold.Threshold, 300, "冷启动阈值")

		// 非全等无序奇数样本：[150, 60, 120, 90, 180] -> 排序中位数 120 -> max(240, 200) = 240。
		oddHist := []int{150, 60, 120, 90, 180}
		if w := evaluateMilkOutlier("配方奶 240 ml", nil, 240, oddHist); w != nil {
			t.Fatalf("奇数样本中位数 120 时 240 ml 边界不应触发，实际 %+v", w)
		}
		wOdd := evaluateMilkOutlier("配方奶 241 ml", nil, 241, oddHist)
		if wOdd == nil || wOdd.SampleCount != 5 {
			t.Fatalf("奇数样本中位数 120 时 241 ml 应触发，实际 %+v", wOdd)
		}
		requireFloatPtr(t, wOdd.BaselineMedian, 120, "奇数样本中位数")
		requireFloatPtr(t, wOdd.Threshold, 240, "奇数样本阈值")

		// 偶数样本历史中位数：[50, 60, 60, 80, 90, 100] -> M = (60+80)/2 = 70 -> max(140, 150) = 150。
		evenHist := []int{90, 50, 100, 60, 80, 60}
		if w := evaluateMilkOutlier("配方奶 150 ml", nil, 150, evenHist); w != nil {
			t.Fatalf("偶数样本中位数 70 时 150 ml 边界不应触发，实际 %+v", w)
		}
		wEven := evaluateMilkOutlier("配方奶 151 ml", nil, 151, evenHist)
		if wEven == nil || wEven.SampleCount != 6 {
			t.Fatalf("偶数样本中位数 70 时 151 ml 应触发，实际 %+v", wEven)
		}
		requireFloatPtr(t, wEven.BaselineMedian, 70, "偶数样本中位数")
		requireFloatPtr(t, wEven.Threshold, 150, "偶数样本阈值")

		// 高月龄大奶量受 350 ml 绝对上限钳位：M = 200 -> min(350, max(400, 280)) = 350。
		highHist := []int{200, 200, 200, 200, 200}
		if w := evaluateMilkOutlier("配方奶 350 ml", nil, 350, highHist); w != nil {
			t.Fatalf("350 ml 边界不应触发，实际 %+v", w)
		}
		wCap := evaluateMilkOutlier("配方奶 351 ml", nil, 351, highHist)
		if wCap == nil {
			t.Fatal("351 ml 应触发 350 ml 上限，实际为 nil")
		}
		requireFloatPtr(t, wCap.Threshold, 350, "绝对上限阈值")
	})

	t.Run("亲喂时长冷启动与历史中位数", func(t *testing.T) {
		if w := evaluateDirectBreastOutlier("亲喂左侧 3 分钟", nil, 3, []int{15, 15, 15, 15, 15}); w != nil {
			t.Fatalf("短时安抚奶不应触发离群，实际 %+v", w)
		}
		wCold := evaluateDirectBreastOutlier("亲喂左侧 61 分钟", nil, 61, []int{15, 15})
		if wCold == nil || wCold.SampleCount != 0 {
			t.Fatalf("冷启动 61 分钟应按 60 分钟兜底触发，实际 %+v", wCold)
		}
		requireFloatPtr(t, wCold.Threshold, 60, "亲喂冷启动阈值")

		// 历史中位数 30 分钟 -> max(75, 60) = 75。
		hist := []int{35, 25, 30, 40, 20}
		if w := evaluateDirectBreastOutlier("亲喂左侧 75 分钟", nil, 75, hist); w != nil {
			t.Fatalf("中位数 30 分钟时 75 分钟边界不应触发，实际 %+v", w)
		}
		wHist := evaluateDirectBreastOutlier("亲喂左侧 76 分钟", nil, 76, hist)
		if wHist == nil || wHist.SampleCount != 5 {
			t.Fatalf("中位数 30 分钟时 76 分钟应触发，实际 %+v", wHist)
		}
		requireFloatPtr(t, wHist.BaselineMedian, 30, "亲喂历史中位数")
		requireFloatPtr(t, wHist.Threshold, 75, "亲喂历史阈值")
	})

	t.Run("小睡夜觉时长与体温极端生理边界", func(t *testing.T) {
		wNapLow := evaluateSleepOutlier(SleepSubtypeNap, 4)
		if wNapLow == nil || wNapLow.Direction != EntryGuardDirectionLow {
			t.Fatalf("小睡 4 分钟应触发偏短，实际 %+v", wNapLow)
		}
		requireFloatPtr(t, wNapLow.Threshold, 5, "小睡偏短阈值")

		if w := evaluateSleepOutlier(SleepSubtypeNap, 240); w != nil {
			t.Fatalf("小睡 240 分钟边界不应触发，实际 %+v", w)
		}
		wNapHigh := evaluateSleepOutlier(SleepSubtypeNap, 241)
		if wNapHigh == nil || wNapHigh.Direction != EntryGuardDirectionHigh {
			t.Fatalf("小睡 241 分钟应触发偏长，实际 %+v", wNapHigh)
		}
		requireFloatPtr(t, wNapHigh.Threshold, 240, "小睡偏长阈值")

		wNightLow := evaluateSleepOutlier(SleepSubtypeNight, 29)
		if wNightLow == nil || wNightLow.Direction != EntryGuardDirectionLow {
			t.Fatalf("夜觉 29 分钟应触发偏短，实际 %+v", wNightLow)
		}
		requireFloatPtr(t, wNightLow.Threshold, 30, "夜觉偏短阈值")

		wNightHigh := evaluateSleepOutlier(SleepSubtypeNight, 901)
		if wNightHigh == nil || wNightHigh.Direction != EntryGuardDirectionHigh {
			t.Fatalf("夜觉 901 分钟应触发偏长，实际 %+v", wNightHigh)
		}
		requireFloatPtr(t, wNightHigh.Threshold, 900, "夜觉偏长阈值")

		if w := evaluateTemperatureOutlier("体温 35.4 ℃", 35.4); w == nil || w.Direction != EntryGuardDirectionLow {
			t.Fatalf("35.4 ℃ 应触发极端低温提醒，实际 %+v", w)
		}
		if w := evaluateTemperatureOutlier("体温 38.6 ℃", 38.6); w != nil {
			t.Fatalf("38.6 ℃ 常见发烧不应触发离群提醒，实际 %+v", w)
		}
		if w := evaluateTemperatureOutlier("体温 40.5 ℃", 40.5); w == nil || w.Direction != EntryGuardDirectionHigh {
			t.Fatalf("40.5 ℃ 应触发极端高温提醒，实际 %+v", w)
		}
	})
}

func TestEntryGuardEditDirtyFieldScope(t *testing.T) {
	ts := "2026-12-08T06:00:00Z"

	// 喂养：备注/辅食份量/接受度为非脏字段；时间/奶量/亲喂侧别/辅食名称为对应维度脏字段。
	oldFeed := FeedingRecord{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(360), RecordedAt: ts, Note: ""}
	if dup, out := feedingEditGuardScope(oldFeed, FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(360), RecordedAt: ts, Note: "拍嗝顺利"}); dup || out {
		t.Fatalf("喂养仅改备注不应触发 Entry Guard，实际 dup=%v out=%v", dup, out)
	}
	if dup, out := feedingEditGuardScope(oldFeed, FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(400), RecordedAt: ts}); dup || !out {
		t.Fatalf("喂养仅改奶量应仅触发离群，实际 dup=%v out=%v", dup, out)
	}
	if dup, out := feedingEditGuardScope(oldFeed, FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(360), RecordedAt: "2026-12-08T06:05:00Z"}); !dup || out {
		t.Fatalf("喂养仅改时间应仅触发重复，实际 dup=%v out=%v", dup, out)
	}

	oldBreast := FeedingRecord{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeDirect), BreastSide: strPtr(BreastSideLeft), DurationMin: intPtrVal(15), RecordedAt: ts}
	if dup, out := feedingEditGuardScope(oldBreast, FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeDirect), BreastSide: strPtr(BreastSideRight), DurationMin: intPtrVal(15), RecordedAt: ts}); !dup || out {
		t.Fatalf("亲喂改侧别应触发 checkDup 且不触发 checkOutlier，实际 dup=%v out=%v", dup, out)
	}

	oldSolid := FeedingRecord{Subtype: FeedingSubtypeSolid, SolidFood: strPtr("米粉"), SolidAmount: strPtr("半碗"), Acceptance: strPtr(AcceptanceNeutral), RecordedAt: ts}
	if dup, out := feedingEditGuardScope(oldSolid, FeedingInput{Subtype: FeedingSubtypeSolid, SolidFood: strPtr("米粉"), SolidAmount: strPtr("一碗"), Acceptance: strPtr(AcceptanceLike), RecordedAt: ts}); dup || out {
		t.Fatalf("辅食仅改份量与接受度不应触发 Entry Guard，实际 dup=%v out=%v", dup, out)
	}
	if dup, out := feedingEditGuardScope(oldSolid, FeedingInput{Subtype: FeedingSubtypeSolid, SolidFood: strPtr("苹果泥"), SolidAmount: strPtr("半碗"), Acceptance: strPtr(AcceptanceNeutral), RecordedAt: ts}); !dup || out {
		t.Fatalf("辅食改名称应仅触发 checkDup，实际 dup=%v out=%v", dup, out)
	}

	// 睡眠：仅改备注 -> 不触发；仅改子类型 nap->night -> 仅触发时长离群。
	oldSleep := SleepRecord{Subtype: SleepSubtypeNap, StartedAt: ts, EndedAt: "2026-12-08T06:20:00Z", DurationMin: 20}
	if ov, out := sleepEditGuardScope(oldSleep, SleepInput{Subtype: SleepSubtypeNap, StartedAt: ts, EndedAt: "2026-12-08T06:20:00Z", Note: "睡得香"}, 20); ov || out {
		t.Fatalf("睡眠仅改备注不应触发，实际 ov=%v out=%v", ov, out)
	}
	if ov, out := sleepEditGuardScope(oldSleep, SleepInput{Subtype: SleepSubtypeNight, StartedAt: ts, EndedAt: "2026-12-08T06:20:00Z"}, 20); ov || !out {
		t.Fatalf("睡眠改子类型应仅触发时长离群，实际 ov=%v out=%v", ov, out)
	}

	// 护理：仅改便便性状/颜色/备注 -> 不触发；改排泄类型或自定义护理标题 -> 触发。
	oldCare := CareRecord{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPoop), RecordedAt: ts}
	if careEditGuardScope(oldCare, CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPoop), StoolColor: strPtr(StoolColorYellow), RecordedAt: ts, Note: "正常"}) {
		t.Fatal("护理仅改便便观察与备注不应触发 Entry Guard")
	}
	if !careEditGuardScope(oldCare, CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindBoth), RecordedAt: ts}) {
		t.Fatal("护理改排泄类型应触发 Entry Guard")
	}
	oldOtherCare := CareRecord{Subtype: CareSubtypeOther, CareTitle: strPtr("抚触"), RecordedAt: ts}
	if !careEditGuardScope(oldOtherCare, CareInput{Subtype: CareSubtypeOther, CareTitle: strPtr("剪指甲"), RecordedAt: ts}) {
		t.Fatal("自定义护理改标题应触发 Entry Guard")
	}

	// 健康：用药仅改剂量/大小写/备注 -> 不触发；改药品名或体温数值 -> 触发对应维度；生长记录永远不触发。
	oldMed := HealthRecord{Subtype: HealthSubtypeMedicine, MedicineName: strPtr("维生素 D3"), MedicineDosage: strPtr("1粒"), RecordedAt: ts}
	if dup, out := healthEditGuardScope(oldMed, HealthInput{Subtype: HealthSubtypeMedicine, MedicineName: strPtr("维生素 d3"), MedicineDosage: strPtr("2粒"), RecordedAt: ts, Note: "饭后"}); dup || out {
		t.Fatalf("用药仅改剂量/大小写/备注不应触发，实际 dup=%v out=%v", dup, out)
	}
	if dup, out := healthEditGuardScope(oldMed, HealthInput{Subtype: HealthSubtypeMedicine, MedicineName: strPtr("布洛芬"), MedicineDosage: strPtr("1粒"), RecordedAt: ts}); !dup || out {
		t.Fatalf("用药改药品名应仅触发 checkDup，实际 dup=%v out=%v", dup, out)
	}
	oldTemp := HealthRecord{Subtype: HealthSubtypeTemperature, TemperatureC: floatPtrVal(37.2), RecordedAt: ts}
	if dup, out := healthEditGuardScope(oldTemp, HealthInput{Subtype: HealthSubtypeTemperature, TemperatureC: floatPtrVal(40.8), RecordedAt: ts}); dup || !out {
		t.Fatalf("体温仅改数值应仅触发 checkOutlier，实际 dup=%v out=%v", dup, out)
	}
	oldGrowth := HealthRecord{Subtype: HealthSubtypeGrowth, WeightKg: floatPtrVal(6.5), RecordedAt: ts}
	if dup, out := healthEditGuardScope(oldGrowth, HealthInput{Subtype: HealthSubtypeGrowth, WeightKg: floatPtrVal(7.0), RecordedAt: "2026-12-08T07:00:00Z"}); dup || out {
		t.Fatalf("生长记录不应触发 Entry Guard，实际 dup=%v out=%v", dup, out)
	}
}

func TestEntryGuardDomainSummariesAndHelpers(t *testing.T) {
	// 验证浮点指针相等辅助函数（双 nil、单 nil、相等与不等）。
	if !equalFloatPtr(nil, nil) {
		t.Fatal("双 nil 浮点指针应判定相等")
	}
	if equalFloatPtr(floatPtrVal(36.8), nil) || equalFloatPtr(nil, floatPtrVal(36.8)) {
		t.Fatal("单侧 nil 浮点指针不应判定相等")
	}
	if !equalFloatPtr(floatPtrVal(36.8), floatPtrVal(36.8)) || equalFloatPtr(floatPtrVal(36.8), floatPtrVal(37.2)) {
		t.Fatal("浮点指针值比较结果异常")
	}

	// 验证亲喂侧别标签、喂养/护理/健康中文摘要全部子类型与空值分支。
	for _, tc := range []struct {
		name string
		got  string
		want string
	}{
		{"侧别-空", breastSideLabelCN(nil), ""},
		{"侧别-左", breastSideLabelCN(strPtr(BreastSideLeft)), "左侧"},
		{"侧别-右", breastSideLabelCN(strPtr(BreastSideRight)), "右侧"},
		{"侧别-双", breastSideLabelCN(strPtr(BreastSideBoth)), "双侧"},
		{"侧别-未知", breastSideLabelCN(strPtr("other")), ""},
		{"喂养-配方奶含奶量", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeFormula, AmountML: intPtrVal(120)}), "配方奶 120 ml"},
		{"喂养-配方奶无奶量", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeFormula}), "配方奶"},
		{"喂养-瓶喂含奶量", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeBottle), AmountML: intPtrVal(90)}), "瓶喂母乳 90 ml"},
		{"喂养-瓶喂无奶量", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeBottle)}), "瓶喂母乳"},
		{"喂养-亲喂含时长", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeDirect), BreastSide: strPtr(BreastSideLeft), DurationMin: intPtrVal(18)}), "亲喂左侧 18 分钟"},
		{"喂养-亲喂无时长", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: strPtr(FeedingModeDirect), BreastSide: strPtr(BreastSideRight)}), "亲喂右侧"},
		{"喂养-母乳未知方式", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeBreast}), "母乳"},
		{"喂养-辅食含名称", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeSolid, SolidFood: strPtr(" 米粉 ")}), "辅食 米粉"},
		{"喂养-辅食无名称", formatFeedingSummary(FeedingInput{Subtype: FeedingSubtypeSolid}), "辅食"},
		{"喂养-未知子类型", formatFeedingSummary(FeedingInput{Subtype: "other"}), "喂养"},
		{"护理-嘘嘘", formatCareSummary(CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPee)}), "嘘嘘"},
		{"护理-便便", formatCareSummary(CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindPoop)}), "便便"},
		{"护理-混合尿布", formatCareSummary(CareInput{Subtype: CareSubtypeDiaper, DiaperKind: strPtr(DiaperKindBoth)}), "嘘嘘 + 便便"},
		{"护理-尿布未知", formatCareSummary(CareInput{Subtype: CareSubtypeDiaper}), "换尿布"},
		{"护理-洗澡", formatCareSummary(CareInput{Subtype: CareSubtypeBath}), "洗澡"},
		{"护理-自定义含标题", formatCareSummary(CareInput{Subtype: CareSubtypeOther, CareTitle: strPtr(" 抚触 ")}), "抚触"},
		{"护理-自定义无标题", formatCareSummary(CareInput{Subtype: CareSubtypeOther}), "其他护理"},
		{"护理-未知子类型", formatCareSummary(CareInput{Subtype: "swim"}), "护理"},
		{"健康-体温含数值", formatHealthSummary(HealthInput{Subtype: HealthSubtypeTemperature, TemperatureC: floatPtrVal(38.4)}), "体温 38.4 ℃"},
		{"健康-体温无数值", formatHealthSummary(HealthInput{Subtype: HealthSubtypeTemperature}), "体温"},
		{"健康-用药含药名", formatHealthSummary(HealthInput{Subtype: HealthSubtypeMedicine, MedicineName: strPtr(" 维生素 D3 ")}), "维生素 D3"},
		{"健康-用药无药名", formatHealthSummary(HealthInput{Subtype: HealthSubtypeMedicine}), "用药"},
		{"健康-其他子类型", formatHealthSummary(HealthInput{Subtype: HealthSubtypeGrowth}), "健康记录"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.got != tc.want {
				t.Fatalf("%s: 期望 %q，实际 %q", tc.name, tc.want, tc.got)
			}
		})
	}
}
