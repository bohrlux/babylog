package records

import (
	"math"
	"slices"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

func shanghaiLoc(t *testing.T) *time.Location {
	t.Helper()
	loc, err := timeutil.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("加载 Asia/Shanghai 时区失败：%v", err)
	}
	return loc
}

func makeLocalISO(loc *time.Location, year int, month time.Month, day, hour, minute int) string {
	return timeutil.FormatUTC(time.Date(year, month, day, hour, minute, 0, 0, loc))
}

func makeMedRec(name, dosage, recordedAt string) HealthRecord {
	n := name
	var d *string
	if dosage != "" {
		v := dosage
		d = &v
	}
	return HealthRecord{
		Subtype:        HealthSubtypeMedicine,
		MedicineName:   &n,
		MedicineDosage: d,
		RecordedAt:     recordedAt,
	}
}

func makeTempRec(temp float64, recordedAt string) HealthRecord {
	v := temp
	return HealthRecord{
		Subtype:      HealthSubtypeTemperature,
		TemperatureC: &v,
		RecordedAt:   recordedAt,
	}
}

func TestPredictMedicinePatterns(t *testing.T) {
	loc := shanghaiLoc(t)
	// 所有测试时间按 recorded_at DESC 传入，与数据库查询排序一致。

	t.Run("跨日 AD 与 D3 隔日交替支持去空格归一化、偶发临时药抗干扰及漏服一天顺延", func(t *testing.T) {
		now := time.Date(2026, 12, 11, 9, 15, 0, 0, loc)
		meds := []HealthRecord{
			// 12-09 吃了 AD（跳过 12-10 一天），12-08 吃了 D3（同日偶发退烧药布洛芬），12-07 吃了无空格 维生素AD。
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 9, 9, 0)),
			makeMedRec("布洛芬", "2.5 ml", makeLocalISO(loc, 2026, 12, 8, 15, 0)),
			makeMedRec("维生素 D3", "2 粒", makeLocalISO(loc, 2026, 12, 8, 9, 5)),
			makeMedRec("维生素AD", "1 粒", makeLocalISO(loc, 2026, 12, 7, 8, 55)),
		}
		pred, ranked := predictMedicine(meds, nil, now, loc)
		if pred == nil {
			t.Fatalf("预期命中跨日交替预测，实际为 nil")
		}
		if pred.Name != "维生素 D3" || pred.Dosage != "2 粒" || pred.Confidence != ConfidenceHigh || pred.Pattern != MedicinePatternCrossDayCycle {
			t.Fatalf("跨日 AD/D3 交替预测结果不符：%+v", pred)
		}
		if len(ranked) < 2 || ranked[0].Name != "维生素 D3" || ranked[0].TakenToday || ranked[0].GroupDoneToday {
			t.Fatalf("ranked_medicines 应将今日待服 维生素 D3 置顶且未标记已服：%+v", ranked)
		}
	})

	t.Run("3 药轮换 A→B→C→A 与重复周期 A→A→B→A 精准续接", func(t *testing.T) {
		now := time.Date(2026, 12, 11, 9, 0, 0, 0, loc)
		abc := []HealthRecord{
			makeMedRec("维生素 A", "1 滴", makeLocalISO(loc, 2026, 12, 10, 9, 0)),
			makeMedRec("维生素 C", "1 片", makeLocalISO(loc, 2026, 12, 9, 9, 0)),
			makeMedRec("维生素 B", "1 袋", makeLocalISO(loc, 2026, 12, 8, 9, 0)),
			makeMedRec("维生素 A", "1 滴", makeLocalISO(loc, 2026, 12, 7, 9, 0)),
		}
		predABC, _ := predictMedicine(abc, nil, now, loc)
		if predABC == nil || predABC.Name != "维生素 B" || predABC.Pattern != MedicinePatternCrossDayCycle {
			t.Fatalf("3 药轮换预期预测 维生素 B，实际：%+v", predABC)
		}

		aab := []HealthRecord{
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 10, 9, 0)),
			makeMedRec("维生素 D3", "1 粒", makeLocalISO(loc, 2026, 12, 9, 9, 0)),
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 8, 9, 0)),
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 7, 9, 0)),
		}
		predAAB, _ := predictMedicine(aab, nil, now, loc)
		if predAAB == nil || predAAB.Name != "维生素 AD" || predAAB.Pattern != MedicinePatternCrossDayCycle {
			t.Fatalf("A→A→B→A 重复周期预期预测 维生素 AD，实际：%+v", predAAB)
		}
	})

	t.Run("同日已服轮换组任一药品时抑制重复预填，并将组内药品降权保留在 ranked_medicines 末尾", func(t *testing.T) {
		now := time.Date(2026, 12, 11, 14, 0, 0, 0, loc)
		meds := []HealthRecord{
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 11, 9, 0)),
			makeMedRec("益生菌", "1 袋", makeLocalISO(loc, 2026, 12, 10, 20, 0)),
			makeMedRec("维生素 D3", "1 粒", makeLocalISO(loc, 2026, 12, 10, 9, 0)),
			makeMedRec("益生菌", "1 袋", makeLocalISO(loc, 2026, 12, 9, 20, 0)),
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 9, 9, 0)),
			makeMedRec("益生菌", "1 袋", makeLocalISO(loc, 2026, 12, 8, 20, 0)),
			makeMedRec("维生素 D3", "1 粒", makeLocalISO(loc, 2026, 12, 8, 9, 0)),
		}
		pred, ranked := predictMedicine(meds, nil, now, loc)
		if pred != nil {
			t.Fatalf("今天已记 AD 且 14:00 非益生菌时段，预期不强填药品，实际：%+v", pred)
		}
		if len(ranked) != 3 || ranked[0].Name != "益生菌" {
			t.Fatalf("未服的益生菌应排在已完成轮换组之前：%+v", ranked)
		}
		// AD 应同时标记 taken_today 与 group_done_today，D3 应标记 group_done_today。
		var adPreset, d3Preset *MedicinePreset
		for i := range ranked {
			if ranked[i].Name == "维生素 AD" {
				adPreset = &ranked[i]
			}
			if ranked[i].Name == "维生素 D3" {
				d3Preset = &ranked[i]
			}
		}
		if adPreset == nil || !adPreset.TakenToday || !adPreset.GroupDoneToday {
			t.Fatalf("维生素 AD 应标记 taken_today & group_done_today：%+v", adPreset)
		}
		if d3Preset == nil || d3Preset.TakenToday || !d3Preset.GroupDoneToday {
			t.Fatalf("维生素 D3 应标记 group_done_today=true 且 taken_today=false：%+v", d3Preset)
		}

		// 晚上 20:00 独立触发 ±2h 晚间常服益生菌，不受早晨 AD/D3 轮换组已完成影响。
		eveningNow := time.Date(2026, 12, 11, 20, 10, 0, 0, loc)
		eveningPred, eveningRanked := predictMedicine(meds, nil, eveningNow, loc)
		if eveningPred == nil || eveningPred.Name != "益生菌" || eveningPred.Pattern != MedicinePatternTimeSlot || eveningPred.Confidence != ConfidenceHigh {
			t.Fatalf("晚间 20:10 应高置信预测益生菌，实际：%+v", eveningPred)
		}
		if eveningRanked[0].Name != "益生菌" {
			t.Fatalf("晚间 ranked 首项应为益生菌：%+v", eveningRanked)
		}

		// 若既有 AD/D3 跨日轮换组在今日误连记了与昨日相同的 AD，仍应识别原轮换组并将同组 D3 标为 group_done_today 降权。
		accidentalRepeatMeds := []HealthRecord{
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 11, 9, 0)),
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 10, 9, 0)),
			makeMedRec("维生素 D3", "1 粒", makeLocalISO(loc, 2026, 12, 9, 9, 0)),
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 8, 9, 0)),
			makeMedRec("益生菌", "1 袋", makeLocalISO(loc, 2026, 12, 10, 20, 0)),
		}
		repeatPred, repeatRanked := predictMedicine(accidentalRepeatMeds, nil, now, loc)
		if repeatPred != nil {
			t.Fatalf("今日误重复记 AD 后不应继续强填 D3，实际：%+v", repeatPred)
		}
		if len(repeatRanked) != 3 || repeatRanked[0].Name != "益生菌" {
			t.Fatalf("今日误重复记 AD 后未服益生菌应排在 AD/D3 轮换组之前：%+v", repeatRanked)
		}
		var repeatAD, repeatD3 *MedicinePreset
		for i := range repeatRanked {
			if repeatRanked[i].Name == "维生素 AD" {
				repeatAD = &repeatRanked[i]
			}
			if repeatRanked[i].Name == "维生素 D3" {
				repeatD3 = &repeatRanked[i]
			}
		}
		if repeatAD == nil || !repeatAD.TakenToday || !repeatAD.GroupDoneToday {
			t.Fatalf("重复记 AD 应同时标为 taken_today 与 group_done_today：%+v", repeatAD)
		}
		if repeatD3 == nil || repeatD3.TakenToday || !repeatD3.GroupDoneToday {
			t.Fatalf("同轮换组 D3 应标为 group_done_today=true：%+v", repeatD3)
		}
	})

	t.Run("近 24h 短间隔退烧药交替在达到 70% 中位间隔后触发，未达间隔不触发", func(t *testing.T) {
		meds := []HealthRecord{
			makeMedRec("布洛芬", "2.5 ml", makeLocalISO(loc, 2026, 12, 11, 16, 0)),
			makeMedRec("对乙酰氨基酚", "3 ml", makeLocalISO(loc, 2026, 12, 11, 12, 0)),
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 11, 9, 0)),
			makeMedRec("布洛芬", "2.5 ml", makeLocalISO(loc, 2026, 12, 11, 8, 0)),
		}
		// 仅过去 2 小时（< 4h * 70% = 2.8h），不应触发。
		earlyNow := time.Date(2026, 12, 11, 18, 0, 0, 0, loc)
		if earlyPred, _ := predictMedicine(meds, nil, earlyNow, loc); earlyPred != nil {
			t.Fatalf("距上次退烧药不足 70%% 间隔不应触发预填，实际：%+v", earlyPred)
		}
		// 过去 3 小时（>= 2.8h），应高置信推荐对乙酰氨基酚。
		dueNow := time.Date(2026, 12, 11, 19, 0, 0, 0, loc)
		duePred, _ := predictMedicine(meds, nil, dueNow, loc)
		if duePred == nil || duePred.Name != "对乙酰氨基酚" || duePred.Dosage != "3 ml" || duePred.Pattern != MedicinePatternIntradayAlternation {
			t.Fatalf("距上次退烧药达 75%% 间隔应推荐对乙酰氨基酚，实际：%+v", duePred)
		}
	})

	t.Run("样本不足 3 条或单次下午临时药穿插时不误判为跨日交替", func(t *testing.T) {
		now := time.Date(2026, 12, 11, 9, 0, 0, 0, loc)
		meds := []HealthRecord{
			makeMedRec("维生素 D3", "1 粒", makeLocalISO(loc, 2026, 12, 10, 9, 0)),
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 9, 9, 0)),
		}
		pred, ranked := predictMedicine(meds, nil, now, loc)
		if pred != nil {
			t.Fatalf("仅 2 条历史不应产出高置信预填，实际：%+v", pred)
		}
		if len(ranked) != 2 {
			t.Fatalf("ranked_medicines 仍应保留 2 条记录：%+v", ranked)
		}

		// 早晨 AD 中间漏服一天、该天下午偶发一次布洛芬，不应将布洛芬误判为与 AD 跨日交替。
		strayMeds := []HealthRecord{
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 10, 9, 0)),
			makeMedRec("布洛芬", "2.5 ml", makeLocalISO(loc, 2026, 12, 9, 15, 30)),
			makeMedRec("维生素 AD", "1 粒", makeLocalISO(loc, 2026, 12, 8, 9, 0)),
		}
		if strayPred, _ := predictMedicine(strayMeds, nil, now, loc); strayPred != nil {
			t.Fatalf("单次下午临时药不应与早晨 AD 形成跨日交替预填，实际：%+v", strayPred)
		}
	})
}

func TestPredictTemperatureAndPresets(t *testing.T) {
	loc := shanghaiLoc(t)
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, loc)

	t.Run("空历史返回 starter 模式与默认 5 档", func(t *testing.T) {
		got := predictTemperature(nil, now)
		if got.Mode != TempPredictionModeStarter || got.ValueC != DefaultStarterTemp || !slices.Equal(got.Presets, starterTempPresets) {
			t.Fatalf("空历史体温预测不符：%+v", got)
		}
	})

	t.Run("24 小时外曾发烧但近期正常时回落正常体温中位数，并保留核心发热阈值", func(t *testing.T) {
		temps := []HealthRecord{
			makeTempRec(36.4, makeLocalISO(loc, 2026, 12, 10, 20, 0)),
			makeTempRec(36.5, makeLocalISO(loc, 2026, 12, 10, 8, 0)),
			makeTempRec(36.5, makeLocalISO(loc, 2026, 12, 9, 8, 0)),
			makeTempRec(38.8, makeLocalISO(loc, 2026, 12, 8, 14, 0)),
		}
		got := predictTemperature(temps, now)
		if got.Mode != TempPredictionModeNormal || got.ValueC != 36.5 || got.Reason == "" {
			t.Fatalf("日常常态体温应回归正常中位数 36.5，实际：%+v", got)
		}
		if len(got.Presets) != 5 || !slices.IsSorted(got.Presets) {
			t.Fatalf("正常态动态体温胶囊应为 5 档升序：%+v", got.Presets)
		}
		for _, threshold := range []float64{36.5, 37.3, 38.0, 38.5} {
			if !slices.Contains(got.Presets, threshold) {
				t.Fatalf("正常态动态胶囊缺少基准/发热阈值 %.1f：%+v", threshold, got.Presets)
			}
		}
	})

	t.Run("近 24 小时有发热时进入发烧观测态并围绕最近体温生成邻近档", func(t *testing.T) {
		temps := []HealthRecord{
			makeTempRec(38.6, makeLocalISO(loc, 2026, 12, 11, 7, 0)),
			makeTempRec(38.2, makeLocalISO(loc, 2026, 12, 11, 3, 0)),
			makeTempRec(36.5, makeLocalISO(loc, 2026, 12, 9, 8, 0)),
		}
		got := predictTemperature(temps, now)
		if got.Mode != TempPredictionModeFever || got.ValueC != 38.6 || got.Reason == "" {
			t.Fatalf("发烧观测态应预填最近体温 38.6，实际：%+v", got)
		}
		if got.NormalBaselineC == nil || *got.NormalBaselineC != 36.5 {
			t.Fatalf("发烧观测态应附带正常体温基线 36.5 供往日补录隔离，实际：%+v", got.NormalBaselineC)
		}
		if len(got.Presets) != 5 || !slices.IsSorted(got.Presets) || !slices.Contains(got.Presets, 38.6) || !slices.Contains(got.Presets, 37.3) {
			t.Fatalf("发烧态动态胶囊异常：%+v", got.Presets)
		}
	})

	t.Run("近 2 小时内带轻微正时钟漂移的刚测体温应抑制默认切至体温子类型", func(t *testing.T) {
		temps := []HealthRecord{
			makeTempRec(36.5, timeutil.FormatUTC(now.Add(2*time.Minute))),
			makeTempRec(36.5, makeLocalISO(loc, 2026, 12, 10, 9, 0)),
			makeTempRec(36.5, makeLocalISO(loc, 2026, 12, 9, 9, 0)),
			makeTempRec(36.5, makeLocalISO(loc, 2026, 12, 8, 9, 0)),
		}
		tempPred := predictTemperature(temps, now)
		if sub := predictHealthSubtype(tempPred, nil, temps, nil, now, loc); sub != nil {
			t.Fatalf("刚录入带 +2m 漂移的体温后不应再次建议 temperature，实际：%+v", *sub)
		}
	})
}

func TestPredictTimeOfDayFeedingSleepCare(t *testing.T) {
	loc := shanghaiLoc(t)

	t.Run("跨午夜环形窗口距离连续", func(t *testing.T) {
		if d := circularMinuteDiff(23*60+30, 0*60+45); d != 75 {
			t.Fatalf("23:30 与 00:45 环形距离预期 75 分钟，实际 %d", d)
		}
		if d := circularMinuteDiff(0, 1439); d != 1 {
			t.Fatalf("00:00 与 23:59 环形距离预期 1 分钟，实际 %d", d)
		}
	})

	t.Run("喂养分时段奶量、中位亲喂时长与午间辅食预测", func(t *testing.T) {
		ml120, ml150 := 120, 150
		direct, left := FeedingModeDirect, BreastSideLeft
		d15, d16, d3 := 15, 16, 3
		rice, half := "高铁米粉", "半碗"

		feedings := []FeedingRecord{
			{Subtype: FeedingSubtypeFormula, AmountML: &ml150, RecordedAt: makeLocalISO(loc, 2026, 12, 10, 21, 0)},
			{Subtype: FeedingSubtypeFormula, AmountML: &ml150, RecordedAt: makeLocalISO(loc, 2026, 12, 9, 21, 10)},
			{Subtype: FeedingSubtypeFormula, AmountML: &ml150, RecordedAt: makeLocalISO(loc, 2026, 12, 8, 20, 50)},
			{Subtype: FeedingSubtypeFormula, AmountML: &ml120, RecordedAt: makeLocalISO(loc, 2026, 12, 10, 10, 0)},
			{Subtype: FeedingSubtypeFormula, AmountML: &ml120, RecordedAt: makeLocalISO(loc, 2026, 12, 9, 10, 15)},
			{Subtype: FeedingSubtypeFormula, AmountML: &ml120, RecordedAt: makeLocalISO(loc, 2026, 12, 8, 9, 50)},
			{Subtype: FeedingSubtypeBreast, FeedingMode: &direct, BreastSide: &left, DurationMin: &d3, RecordedAt: makeLocalISO(loc, 2026, 12, 10, 16, 0)},
			{Subtype: FeedingSubtypeBreast, FeedingMode: &direct, BreastSide: &left, DurationMin: &d15, RecordedAt: makeLocalISO(loc, 2026, 12, 9, 16, 0)},
			{Subtype: FeedingSubtypeBreast, FeedingMode: &direct, BreastSide: &left, DurationMin: &d16, RecordedAt: makeLocalISO(loc, 2026, 12, 8, 16, 0)},
			{Subtype: FeedingSubtypeSolid, SolidFood: &rice, SolidAmount: &half, RecordedAt: makeLocalISO(loc, 2026, 12, 10, 12, 0)},
			{Subtype: FeedingSubtypeSolid, SolidFood: &rice, SolidAmount: &half, RecordedAt: makeLocalISO(loc, 2026, 12, 9, 12, 10)},
			{Subtype: FeedingSubtypeSolid, SolidFood: &rice, SolidAmount: &half, RecordedAt: makeLocalISO(loc, 2026, 12, 8, 11, 55)},
		}

		// 睡前 21:05：应推荐 150ml 且亲喂中位时长抵抗单次 3 分钟拉偏仍为 15 分钟。
		bedtimeDefaults := FeedingDefaults{LastMilkML: 120, FrequentMilkML: []int{120, 150, 90}, LastBreastDurationMin: 3}
		applyFeedingPredictions(&bedtimeDefaults, feedings, time.Date(2026, 12, 11, 21, 5, 0, 0, loc), loc)
		if bedtimeDefaults.SuggestedMilkML == nil || *bedtimeDefaults.SuggestedMilkML != 150 {
			t.Fatalf("睡前 21:05 预期时段奶量 150ml，实际：%+v", bedtimeDefaults)
		}
		if bedtimeDefaults.SuggestedBreastDurationMin != 15 {
			t.Fatalf("亲喂中位时长预期 15 分钟，实际 %d", bedtimeDefaults.SuggestedBreastDurationMin)
		}

		// 午间 12:05：应推荐辅食子类型并高置信预填高铁米粉。
		lunchDefaults := FeedingDefaults{LastMilkML: 120, FrequentMilkML: []int{90, 120, 150}, LastBreastDurationMin: 15}
		applyFeedingPredictions(&lunchDefaults, feedings, time.Date(2026, 12, 11, 12, 5, 0, 0, loc), loc)
		if lunchDefaults.SuggestedSubtype == nil || *lunchDefaults.SuggestedSubtype != FeedingSubtypeSolid {
			t.Fatalf("午间 12:05 预期默认子类型 solid，实际：%+v", lunchDefaults.SuggestedSubtype)
		}
		if lunchDefaults.PredictedSolid == nil || lunchDefaults.PredictedSolid.Food != "高铁米粉" || lunchDefaults.PredictedSolid.Amount != "半碗" || lunchDefaults.PredictedSolid.Confidence != ConfidenceHigh {
			t.Fatalf("午间 12:05 预期高置信预填高铁米粉(半碗)，实际：%+v", lunchDefaults.PredictedSolid)
		}

		// 窗口内 ≥3 次奶量互不重复时回退中位数，文案应区分中位参考而非「常喝」。
		ml60, ml180 := 60, 180
		variedFeedings := []FeedingRecord{
			{Subtype: FeedingSubtypeFormula, AmountML: &ml60, RecordedAt: makeLocalISO(loc, 2026, 12, 10, 14, 0)},
			{Subtype: FeedingSubtypeFormula, AmountML: &ml120, RecordedAt: makeLocalISO(loc, 2026, 12, 9, 14, 10)},
			{Subtype: FeedingSubtypeFormula, AmountML: &ml180, RecordedAt: makeLocalISO(loc, 2026, 12, 8, 13, 55)},
		}
		variedDefaults := FeedingDefaults{LastMilkML: 60, FrequentMilkML: []int{60, 90, 120}}
		applyFeedingPredictions(&variedDefaults, variedFeedings, time.Date(2026, 12, 11, 14, 5, 0, 0, loc), loc)
		if variedDefaults.SuggestedMilkML == nil || *variedDefaults.SuggestedMilkML != 120 || variedDefaults.SuggestedMilkReason != "参考此时段中位奶量 120 ml" {
			t.Fatalf("无众数奶量窗口预期回退中位参考文案，实际：ml=%v reason=%q", variedDefaults.SuggestedMilkML, variedDefaults.SuggestedMilkReason)
		}
	})

	t.Run("睡眠自学习时段小睡/夜觉分界、中位数时长与动态习惯胶囊", func(t *testing.T) {
		sleeps := []SleepRecord{
			// 早上醒来的夜觉（结束于 06:45，虽已过 06:00 仍应按宝宝自身习惯判为 night，约 630 分钟）。
			{Subtype: SleepSubtypeNight, StartedAt: makeLocalISO(loc, 2026, 12, 9, 20, 15), EndedAt: makeLocalISO(loc, 2026, 12, 10, 6, 45), DurationMin: 630},
			{Subtype: SleepSubtypeNight, StartedAt: makeLocalISO(loc, 2026, 12, 8, 20, 0), EndedAt: makeLocalISO(loc, 2026, 12, 9, 6, 30), DurationMin: 630},
			{Subtype: SleepSubtypeNight, StartedAt: makeLocalISO(loc, 2026, 12, 7, 20, 30), EndedAt: makeLocalISO(loc, 2026, 12, 8, 6, 45), DurationMin: 615},
			// 上午短小睡（45 分钟）与下午长小睡（95 分钟）。
			{Subtype: SleepSubtypeNap, StartedAt: makeLocalISO(loc, 2026, 12, 10, 9, 30), EndedAt: makeLocalISO(loc, 2026, 12, 10, 10, 15), DurationMin: 45},
			{Subtype: SleepSubtypeNap, StartedAt: makeLocalISO(loc, 2026, 12, 9, 9, 20), EndedAt: makeLocalISO(loc, 2026, 12, 9, 10, 5), DurationMin: 45},
			{Subtype: SleepSubtypeNap, StartedAt: makeLocalISO(loc, 2026, 12, 8, 9, 30), EndedAt: makeLocalISO(loc, 2026, 12, 8, 10, 10), DurationMin: 40},
			{Subtype: SleepSubtypeNap, StartedAt: makeLocalISO(loc, 2026, 12, 10, 13, 30), EndedAt: makeLocalISO(loc, 2026, 12, 10, 15, 5), DurationMin: 95},
			{Subtype: SleepSubtypeNap, StartedAt: makeLocalISO(loc, 2026, 12, 9, 13, 30), EndedAt: makeLocalISO(loc, 2026, 12, 9, 15, 5), DurationMin: 95},
			{Subtype: SleepSubtypeNap, StartedAt: makeLocalISO(loc, 2026, 12, 8, 13, 40), EndedAt: makeLocalISO(loc, 2026, 12, 8, 15, 10), DurationMin: 90},
		}

		// 清晨 06:50 醒来：虽超过默认 06:00 阈值，应由历史学出 night 与 630 分钟。
		wakeDefaults := SleepDefaults{SuggestedNapMin: 60, SuggestedNightMin: 630}
		applySleepPredictions(&wakeDefaults, sleeps, time.Date(2026, 12, 11, 6, 50, 0, 0, loc), loc)
		if wakeDefaults.SuggestedSubtype == nil || *wakeDefaults.SuggestedSubtype != SleepSubtypeNight {
			t.Fatalf("清晨 06:50 应学习到夜觉子类型，实际：%+v", wakeDefaults.SuggestedSubtype)
		}
		if wakeDefaults.SuggestedDurationMin == nil || *wakeDefaults.SuggestedDurationMin != 630 || wakeDefaults.SuggestedDurationReason == "" {
			t.Fatalf("清晨 06:50 预期夜觉中位数 630 分钟，实际：%+v", wakeDefaults)
		}

		// 下午 15:10 醒来：应区分出下午长觉 95 分钟而非全局小睡中位数。
		afternoonDefaults := SleepDefaults{SuggestedNapMin: 60, SuggestedNightMin: 630}
		applySleepPredictions(&afternoonDefaults, sleeps, time.Date(2026, 12, 11, 15, 10, 0, 0, loc), loc)
		if afternoonDefaults.SuggestedSubtype == nil || *afternoonDefaults.SuggestedSubtype != SleepSubtypeNap || afternoonDefaults.SuggestedDurationMin == nil || *afternoonDefaults.SuggestedDurationMin != 95 {
			t.Fatalf("下午 15:10 预期小睡 95 分钟，实际：%+v", afternoonDefaults)
		}
		if !slices.Contains(afternoonDefaults.NapDurationPresets, 95) || !slices.Contains(afternoonDefaults.NapDurationPresets, 45) {
			t.Fatalf("小睡动态习惯胶囊应包含 45 与 95 分钟：%+v", afternoonDefaults.NapDurationPresets)
		}
	})

	t.Run("护理晚间洗澡时段与多日周期自定义护理（绝不预填大便细节）", func(t *testing.T) {
		nail := "剪指甲"
		baths := []CareRecord{
			{Subtype: CareSubtypeBath, RecordedAt: makeLocalISO(loc, 2026, 12, 10, 19, 30)},
			{Subtype: CareSubtypeBath, RecordedAt: makeLocalISO(loc, 2026, 12, 9, 19, 40)},
			{Subtype: CareSubtypeBath, RecordedAt: makeLocalISO(loc, 2026, 12, 8, 19, 20)},
		}
		others := []CareRecord{
			{Subtype: CareSubtypeOther, CareTitle: &nail, RecordedAt: makeLocalISO(loc, 2026, 12, 6, 14, 0)},
			{Subtype: CareSubtypeOther, CareTitle: &nail, RecordedAt: makeLocalISO(loc, 2026, 12, 1, 14, 0)},
			{Subtype: CareSubtypeOther, CareTitle: &nail, RecordedAt: makeLocalISO(loc, 2026, 11, 26, 14, 0)},
		}

		// 晚间 19:35 未洗澡：应推荐 bath。
		bathDefaults := CareDefaults{}
		applyCarePredictions(&bathDefaults, nil, baths, others, time.Date(2026, 12, 11, 19, 35, 0, 0, loc), loc)
		if bathDefaults.SuggestedSubtype == nil || *bathDefaults.SuggestedSubtype != CareSubtypeBath {
			t.Fatalf("晚间 19:35 未洗应推荐 bath，实际：%+v", bathDefaults.SuggestedSubtype)
		}

		// 下午 14:30（距上次每 5 天剪指甲刚好满 5 天）：应高置信预测剪指甲并切到 other。
		nailDefaults := CareDefaults{}
		applyCarePredictions(&nailDefaults, nil, baths, others, time.Date(2026, 12, 11, 14, 30, 0, 0, loc), loc)
		if nailDefaults.PredictedOther == nil || nailDefaults.PredictedOther.Title != "剪指甲" || nailDefaults.PredictedOther.Confidence != ConfidenceHigh {
			t.Fatalf("每 5 天周期到期应高置信预测剪指甲，实际：%+v", nailDefaults.PredictedOther)
		}
		if nailDefaults.SuggestedSubtype == nil || *nailDefaults.SuggestedSubtype != CareSubtypeOther {
			t.Fatalf("周期自定义护理到期且非洗澡时段应建议 other，实际：%+v", nailDefaults.SuggestedSubtype)
		}
	})
}

func TestBuildTimeSuggestions(t *testing.T) {
	loc := shanghaiLoc(t)

	t.Run("习惯钟点聚类按 15 分钟归整，并过滤未来与 10 分钟内冗余项以及今日已记录槽", func(t *testing.T) {
		now := time.Date(2026, 12, 11, 10, 0, 0, 0, loc)
		timestamps := []time.Time{
			// 3 天均在 08:00 左右测温（07:58 / 08:03 / 08:01 → 归整 08:00）。
			time.Date(2026, 12, 10, 7, 58, 0, 0, loc).UTC(),
			time.Date(2026, 12, 9, 8, 3, 0, 0, loc).UTC(),
			time.Date(2026, 12, 8, 8, 1, 0, 0, loc).UTC(),
			// 3 天均在 09:55 左右（距 now=10:00 仅 5 分钟，应被 <10m 规则过滤）。
			time.Date(2026, 12, 10, 9, 55, 0, 0, loc).UTC(),
			time.Date(2026, 12, 9, 9, 56, 0, 0, loc).UTC(),
			time.Date(2026, 12, 8, 9, 54, 0, 0, loc).UTC(),
			// 3 天均在 20:00 左右（晚于 now=10:00，未来时刻应过滤）。
			time.Date(2026, 12, 10, 20, 0, 0, 0, loc).UTC(),
			time.Date(2026, 12, 9, 20, 5, 0, 0, loc).UTC(),
			time.Date(2026, 12, 8, 19, 58, 0, 0, loc).UTC(),
		}
		got := buildTimeSuggestions(timestamps, now, loc, "常测", 7*24*time.Hour, false)
		if len(got) != 1 {
			t.Fatalf("应只保留 08:00 这 1 条已过且距今超 10 分钟的习惯胶囊，实际：%+v", got)
		}
		parsed, err := timeutil.ParseTimestamp(got[0].RecordedAt)
		if err != nil {
			t.Fatalf("解析返回时间戳失败：%v", err)
		}
		localT := parsed.In(loc)
		if localT.Hour() != 8 || localT.Minute() != 0 || got[0].Source != TimeSuggestionSourceHabitClock || got[0].Label != "常测" {
			t.Fatalf("习惯钟点胶囊不符：local=%s item=%+v", localT.Format(time.RFC3339), got[0])
		}

		// 若今日 08:05 已测过温，则不再重复提示 08:00 习惯胶囊。
		withToday := append([]time.Time{time.Date(2026, 12, 11, 8, 5, 0, 0, loc).UTC()}, timestamps...)
		gotAfterToday := buildTimeSuggestions(withToday, now, loc, "常测", 7*24*time.Hour, false)
		if len(gotAfterToday) != 0 {
			t.Fatalf("今日 08:05 已记录后不应再提示 08:00 胶囊，实际：%+v", gotAfterToday)
		}
	})

	t.Run("稳定间隔推算上次加中位间隔，不稳定间隔不产出，总量最多 2 条", func(t *testing.T) {
		now := time.Date(2026, 12, 11, 17, 0, 0, 0, loc)
		// 稳定 4 小时间隔：00:00, 04:00, 08:00, 12:00 → 推算 16:00（距 17:00 已过去 1 小时）。
		stableTimes := []time.Time{
			time.Date(2026, 12, 11, 12, 0, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 8, 0, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 4, 0, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 0, 0, 0, 0, loc).UTC(),
		}
		got := buildTimeSuggestions(stableTimes, now, loc, "常测", 48*time.Hour, true)
		if len(got) != 1 || got[0].Source != TimeSuggestionSourceInterval || got[0].Label != "按 4h 间隔" {
			t.Fatalf("稳定 4h 间隔预期推算 16:00 胶囊，实际：%+v", got)
		}
		parsed, err := timeutil.ParseTimestamp(got[0].RecordedAt)
		if err != nil {
			t.Fatalf("解析间隔推算时间戳失败：%v", err)
		}
		if math.Abs(parsed.In(loc).Sub(time.Date(2026, 12, 11, 16, 0, 0, 0, loc)).Minutes()) > 0 {
			t.Fatalf("间隔推算时刻预期 16:00，实际 %s", parsed.In(loc).Format(time.RFC3339))
		}

		// 间隔剧烈波动（1h / 9h / 1h）不应产出间隔胶囊。
		erratic := []time.Time{
			time.Date(2026, 12, 11, 12, 0, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 11, 0, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 2, 0, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 1, 0, 0, 0, loc).UTC(),
		}
		if erraticGot := buildTimeSuggestions(erratic, now, loc, "常测", 48*time.Hour, true); len(erraticGot) != 0 {
			t.Fatalf("不稳定间隔不应产出时间胶囊，实际：%+v", erraticGot)
		}

		// 当习惯钟点（16:00）与间隔推算（16:10）相差 ≤20m 时：发烧态优先保留 interval，常态优先保留 habit_clock。
		bothSignals := []time.Time{
			// 今日 4h 稳定间隔：00:10, 04:10, 08:10, 12:10 → 间隔推算 16:10。
			time.Date(2026, 12, 11, 12, 10, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 8, 10, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 4, 10, 0, 0, loc).UTC(),
			time.Date(2026, 12, 11, 0, 10, 0, 0, loc).UTC(),
			// 连续 3 日 16:00 习惯钟点 → 习惯推算 16:00（距 16:10 仅 10 分钟）。
			time.Date(2026, 12, 10, 16, 0, 0, 0, loc).UTC(),
			time.Date(2026, 12, 9, 16, 2, 0, 0, loc).UTC(),
			time.Date(2026, 12, 8, 15, 58, 0, 0, loc).UTC(),
		}
		feverPref := buildTimeSuggestions(bothSignals, now, loc, "常测", 48*time.Hour, true)
		if len(feverPref) != 1 || feverPref[0].Source != TimeSuggestionSourceInterval {
			t.Fatalf("发烧观测态下 20 分钟内去重应优先保留 interval，实际：%+v", feverPref)
		}
		normalPref := buildTimeSuggestions(bothSignals, now, loc, "常测", 7*24*time.Hour, false)
		if len(normalPref) != 1 || normalPref[0].Source != TimeSuggestionSourceHabitClock {
			t.Fatalf("日常常态下 20 分钟内去重应优先保留 habit_clock，实际：%+v", normalPref)
		}
	})

	t.Run("午夜刚过时回看昨夜 3 小时内临近习惯钟点，并在跨午夜 ±30m 已记录时去重", func(t *testing.T) {
		afterMidnight := time.Date(2026, 12, 12, 0, 15, 0, 0, loc)
		lateHabit := []time.Time{
			time.Date(2026, 12, 10, 23, 45, 0, 0, loc).UTC(),
			time.Date(2026, 12, 9, 23, 42, 0, 0, loc).UTC(),
			time.Date(2026, 12, 8, 23, 48, 0, 0, loc).UTC(),
		}
		got := buildTimeSuggestions(lateHabit, afterMidnight, loc, "常喝", 7*24*time.Hour, false)
		if len(got) != 1 || got[0].Source != TimeSuggestionSourceHabitClock {
			t.Fatalf("00:15 应回看昨夜 23:45 习惯胶囊，实际：%+v", got)
		}
		parsed, err := timeutil.ParseTimestamp(got[0].RecordedAt)
		if err != nil {
			t.Fatalf("解析跨午夜习惯胶囊失败：%v", err)
		}
		localT := parsed.In(loc)
		if localT.Day() != 11 || localT.Hour() != 23 || localT.Minute() != 45 {
			t.Fatalf("预期返回昨夜 12-11 23:45，实际 %s", localT.Format(time.RFC3339))
		}

		// 若 12-12 00:05 已记录（距 12-11 23:45 仅 20 分钟），应去重不再提示。
		withJustLogged := append([]time.Time{time.Date(2026, 12, 12, 0, 5, 0, 0, loc).UTC()}, lateHabit...)
		if deduped := buildTimeSuggestions(withJustLogged, afterMidnight, loc, "常喝", 7*24*time.Hour, false); len(deduped) != 0 {
			t.Fatalf("跨午夜 ±30m 内已记录不应重复提示昨夜习惯，实际：%+v", deduped)
		}
	})
}
