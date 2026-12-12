package records

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

// applyFeedingPredictions 基于 30 天喂养记录补齐 ±2h 时段奶量、中位亲喂时长、辅食预测、默认子类型与时间胶囊。
func applyFeedingPredictions(defaults *FeedingDefaults, feedings30d []FeedingRecord, now time.Time, loc *time.Location) {
	nowMin := localMinuteOfDay(now, loc)

	slotMLCounts := make(map[int]*milkVolumeStat)
	slotMLVals := make([]int, 0, 20)
	directDurs := make([]int, 0, 15)

	type solidSlotStat struct {
		food       string
		amount     string
		slotHits   int
		firstIndex int
	}
	solidStats := make(map[string]*solidSlotStat)
	solidOrder := make([]string, 0, 10)
	totalWindowFeedings := 0
	windowSolidCount := 0

	formulaTimes := make([]time.Time, 0, 32)
	breastTimes := make([]time.Time, 0, 32)
	solidTimes := make([]time.Time, 0, 16)

	for idx, f := range feedings30d {
		ts, err := timeutil.ParseTimestamp(f.RecordedAt)
		if err != nil {
			continue
		}
		inWindow := circularMinuteDiff(localMinuteOfDay(ts, loc), nowMin) <= predictWindowHalfMin
		if inWindow {
			totalWindowFeedings++
		}

		switch f.Subtype {
		case FeedingSubtypeFormula:
			formulaTimes = append(formulaTimes, ts)
		case FeedingSubtypeBreast:
			breastTimes = append(breastTimes, ts)
			if f.FeedingMode != nil && *f.FeedingMode == FeedingModeDirect && f.DurationMin != nil && *f.DurationMin > 0 && len(directDurs) < 15 {
				directDurs = append(directDurs, *f.DurationMin)
			}
		case FeedingSubtypeSolid:
			solidTimes = append(solidTimes, ts)
			if inWindow {
				windowSolidCount++
			}
			if f.SolidFood != nil {
				food := strings.TrimSpace(*f.SolidFood)
				key := normalizeTextKey(food)
				if key != "" {
					amt := ""
					if f.SolidAmount != nil {
						amt = strings.TrimSpace(*f.SolidAmount)
					}
					st, ok := solidStats[key]
					if !ok {
						st = &solidSlotStat{food: food, amount: amt, firstIndex: idx}
						solidStats[key] = st
						solidOrder = append(solidOrder, key)
					} else if st.amount == "" && amt != "" {
						st.amount = amt
					}
					if inWindow {
						st.slotHits++
					}
				}
			}
		}

		if inWindow && f.AmountML != nil && *f.AmountML > 0 {
			ml := *f.AmountML
			slotMLVals = append(slotMLVals, ml)
			if st, ok := slotMLCounts[ml]; ok {
				st.count++
			} else {
				slotMLCounts[ml] = &milkVolumeStat{ml: ml, count: 1, firstIndex: idx}
			}
		}
	}

	// 1. 亲喂时长中位数（无历史时回退既有最近时长或冷启动 15 分钟）。
	if len(directDurs) > 0 {
		medDur := medianOrdered(directDurs)
		if medDur < minBreastMin {
			medDur = minBreastMin
		}
		if medDur > maxBreastMin {
			medDur = maxBreastMin
		}
		defaults.SuggestedBreastDurationMin = medDur
	} else {
		defaults.SuggestedBreastDurationMin = defaults.LastBreastDurationMin
	}

	// 2. 当前 ±2h 时段习惯奶量与高频奶量胶囊。
	if len(slotMLVals) >= predictMinHabitHits {
		stats, top := rankTopMilkVolumes(slotMLCounts, defaults.FrequentMilkML, defaultMilkFallbackSizes)
		// 当窗口内存在明显众数（≥ 2 次）时取众数，否则取窗口中位数（按 5ml 对齐）并区分提示文案。
		suggestedML := stats[0].ml
		reason := fmt.Sprintf("此时段常喝 %d ml", suggestedML)
		if stats[0].count < 2 {
			suggestedML = medianRounded(slotMLVals, 5, minMilkML, maxMilkML)
			reason = fmt.Sprintf("参考此时段中位奶量 %d ml", suggestedML)
		}
		defaults.SuggestedMilkML = intPtrVal(suggestedML)
		defaults.SuggestedMilkReason = reason
		defaults.TimeSlotFrequentMilkML = top
	}

	// 3. 辅食时段排序、默认子类型与高置信辅食预填。
	if len(solidOrder) > 0 {
		rankedKeys := append([]string(nil), solidOrder...)
		sort.SliceStable(rankedKeys, func(i, j int) bool {
			a, b := solidStats[rankedKeys[i]], solidStats[rankedKeys[j]]
			if a.slotHits != b.slotHits {
				return a.slotHits > b.slotHits
			}
			return a.firstIndex < b.firstIndex
		})
		rankedSolids := make([]SolidFoodPreset, 0, min(maxRankedItems, len(rankedKeys)))
		for _, k := range rankedKeys {
			if len(rankedSolids) >= maxRankedItems {
				break
			}
			st := solidStats[k]
			rankedSolids = append(rankedSolids, SolidFoodPreset{Food: st.food, Amount: st.amount})
		}
		defaults.RankedSolids = rankedSolids

		topSolid := solidStats[rankedKeys[0]]
		if windowSolidCount >= predictMinHabitHits &&
			topSolid.slotHits >= predictMinHabitHits &&
			topSolid.slotHits*predictMinWindowShareD >= windowSolidCount*predictMinWindowShareN {
			defaults.PredictedSolid = &SolidPrediction{
				Food:       topSolid.food,
				Amount:     topSolid.amount,
				Confidence: ConfidenceHigh,
				Reason:     "此时段常吃辅食",
			}
		}
	}

	if windowSolidCount >= predictMinHabitHits &&
		totalWindowFeedings > 0 &&
		windowSolidCount*predictMinWindowShareD >= totalWindowFeedings*predictMinWindowShareN {
		defaults.SuggestedSubtype = strPtr(FeedingSubtypeSolid)
	}

	// 4. 按喂养子类型生成最多 2 个预测时间胶囊。
	timeMap := make(map[string][]TimeSuggestion)
	if list := buildTimeSuggestions(formulaTimes, now, loc, "常喂", 7*24*time.Hour, false); len(list) > 0 {
		timeMap[FeedingSubtypeFormula] = list
	}
	if list := buildTimeSuggestions(breastTimes, now, loc, "常喂", 7*24*time.Hour, false); len(list) > 0 {
		timeMap[FeedingSubtypeBreast] = list
	}
	if list := buildTimeSuggestions(solidTimes, now, loc, "常吃", 7*24*time.Hour, false); len(list) > 0 {
		timeMap[FeedingSubtypeSolid] = list
	}
	if len(timeMap) > 0 {
		defaults.TimeSuggestions = timeMap
	}
}

// applySleepPredictions 学习宝宝自身小睡/夜觉作息分界、±2h 时段中位数时长与动态习惯时长胶囊。
func applySleepPredictions(defaults *SleepDefaults, sleeps30d []SleepRecord, now time.Time, loc *time.Location) {
	nowMin := localMinuteOfDay(now, loc)

	windowNapDurs := make([]int, 0, 10)
	windowNightDurs := make([]int, 0, 10)
	allNapFreq := make(map[int]int)
	allNightFreq := make(map[int]int)

	for _, sl := range sleeps30d {
		if sl.DurationMin <= 0 {
			continue
		}
		endTS, err := timeutil.ParseTimestamp(sl.EndedAt)
		if err != nil {
			continue
		}
		inWakeWindow := circularMinuteDiff(localMinuteOfDay(endTS, loc), nowMin) <= predictWindowHalfMin

		switch sl.Subtype {
		case SleepSubtypeNap:
			rounded := roundClamp(sl.DurationMin, 5, 15, 240)
			allNapFreq[rounded]++
			if inWakeWindow {
				windowNapDurs = append(windowNapDurs, sl.DurationMin)
			}
		case SleepSubtypeNight:
			rounded := roundClamp(sl.DurationMin, 15, 120, 720)
			allNightFreq[rounded]++
			if inWakeWindow {
				windowNightDurs = append(windowNightDurs, sl.DurationMin)
			}
		}
	}

	// 按当前醒来时刻 ±2h 窗口学习宝宝自己的小睡/夜觉分界。
	totalWindow := len(windowNapDurs) + len(windowNightDurs)
	if totalWindow >= predictMinHabitHits {
		if len(windowNapDurs)*predictMinWindowShareD >= totalWindow*predictMinWindowShareN {
			defaults.SuggestedSubtype = strPtr(SleepSubtypeNap)
		} else if len(windowNightDurs)*predictMinWindowShareD >= totalWindow*predictMinWindowShareN {
			defaults.SuggestedSubtype = strPtr(SleepSubtypeNight)
		}
	}

	// 按目标子类型在当前 ±2h 时段内的中位数推算默认倒推时长与说明。
	targetSubtype := SleepSubtypeNap
	if defaults.SuggestedSubtype != nil {
		targetSubtype = *defaults.SuggestedSubtype
	} else {
		// 仅用于与前端默认兜底对齐：20:00–05:59 为夜间整觉。
		h := now.In(loc).Hour()
		if h >= 20 || h < 6 {
			targetSubtype = SleepSubtypeNight
		}
	}

	if targetSubtype == SleepSubtypeNap && len(windowNapDurs) >= predictMinHabitHits {
		med := medianRounded(windowNapDurs, 5, 15, 240)
		defaults.SuggestedDurationMin = intPtrVal(med)
		defaults.SuggestedDurationReason = fmt.Sprintf("参考近期此时段小睡中位数 %s", formatCnDurationMin(med))
	} else if targetSubtype == SleepSubtypeNight && len(windowNightDurs) >= predictMinHabitHits {
		med := medianRounded(windowNightDurs, 15, 120, 720)
		defaults.SuggestedDurationMin = intPtrVal(med)
		defaults.SuggestedDurationReason = fmt.Sprintf("参考近期此时段夜觉中位数 %s", formatCnDurationMin(med))
	}

	defaults.NapDurationPresets = buildHabitDurationPresets(allNapFreq, defaultNapPresetMins, 6)
	defaults.NightDurationPresets = buildHabitDurationPresets(allNightFreq, defaultNightPresetMins, 5)
}

func buildHabitDurationPresets(freq map[int]int, fallbacks []int, maxCount int) []int {
	type durStat struct {
		mins  int
		count int
	}
	stats := make([]durStat, 0, len(freq))
	for m, c := range freq {
		if c >= 2 {
			stats = append(stats, durStat{mins: m, count: c})
		}
	}
	sort.Slice(stats, func(i, j int) bool {
		if stats[i].count != stats[j].count {
			return stats[i].count > stats[j].count
		}
		return stats[i].mins < stats[j].mins
	})

	seen := make(map[int]struct{}, maxCount)
	out := make([]int, 0, maxCount)
	// 先纳入最多 2 个高频宝宝个人习惯档位，再用标准预设补齐，确保常用 45 分钟等基础档位稳定存在。
	for _, st := range stats {
		if len(out) >= 2 || len(out) >= maxCount {
			break
		}
		seen[st.mins] = struct{}{}
		out = append(out, st.mins)
	}
	for _, fb := range fallbacks {
		if len(out) >= maxCount {
			break
		}
		if _, ok := seen[fb]; !ok {
			seen[fb] = struct{}{}
			out = append(out, fb)
		}
	}
	sort.Ints(out)
	return out
}

func formatCnDurationMin(mins int) string {
	h := mins / 60
	m := mins % 60
	if h == 0 {
		return fmt.Sprintf("%d 分钟", m)
	}
	if m == 0 {
		return fmt.Sprintf("%d 小时", h)
	}
	return fmt.Sprintf("%d 小时 %d 分钟", h, m)
}

// applyCarePredictions 基于 30 天护理历史推断洗澡时段、自定义护理时段/周期与时间胶囊（严禁预填大便性状或颜色）。
func applyCarePredictions(defaults *CareDefaults, diapers30d, baths30d, others30d []CareRecord, now time.Time, loc *time.Location) {
	todayKey := timeutil.LocalDateKey(now, loc)
	nowMin := localMinuteOfDay(now, loc)

	// 1. 尿布与洗澡时间胶囊 + 洗澡习惯时段判定。
	diaperTimes := make([]time.Time, 0, len(diapers30d))
	for _, c := range diapers30d {
		if ts, err := timeutil.ParseTimestamp(c.RecordedAt); err == nil {
			diaperTimes = append(diaperTimes, ts)
		}
	}

	bathTimes := make([]time.Time, 0, len(baths30d))
	bathWindowDays := make(map[string]struct{})
	bathedToday := false
	for _, c := range baths30d {
		ts, err := timeutil.ParseTimestamp(c.RecordedAt)
		if err != nil {
			continue
		}
		bathTimes = append(bathTimes, ts)
		dayKey := timeutil.LocalDateKey(ts, loc)
		if dayKey == todayKey {
			bathedToday = true
		}
		if circularMinuteDiff(localMinuteOfDay(ts, loc), nowMin) <= predictWindowHalfMin {
			bathWindowDays[dayKey] = struct{}{}
		}
	}
	if !bathedToday && len(bathWindowDays) >= predictMinHabitHits {
		defaults.SuggestedSubtype = strPtr(CareSubtypeBath)
	}

	// 2. 自定义护理（other）：结合 ±2h 时段习惯与多日周期（2–14 天）进行排序与高置信预填。
	type otherMeta struct {
		title       string
		firstIndex  int
		windowHits  int
		takenToday  bool
		dayTimes    map[string]time.Time
		cadenceDue  bool
		cadenceDays int
	}
	otherMetas := make(map[string]*otherMeta)
	otherOrder := make([]string, 0, 8)
	otherTimes := make([]time.Time, 0, len(others30d))
	totalOtherWindowHits := 0

	for idx, c := range others30d {
		ts, err := timeutil.ParseTimestamp(c.RecordedAt)
		if err != nil {
			continue
		}
		otherTimes = append(otherTimes, ts)
		if c.CareTitle == nil {
			continue
		}
		title := strings.TrimSpace(*c.CareTitle)
		key := normalizeTextKey(title)
		if key == "" {
			continue
		}
		dayKey := timeutil.LocalDateKey(ts, loc)
		m, ok := otherMetas[key]
		if !ok {
			m = &otherMeta{
				title:      title,
				firstIndex: idx,
				dayTimes:   make(map[string]time.Time),
			}
			otherMetas[key] = m
			otherOrder = append(otherOrder, key)
		}
		if cur, exists := m.dayTimes[dayKey]; !exists || ts.After(cur) {
			m.dayTimes[dayKey] = ts
		}
		if dayKey == todayKey {
			m.takenToday = true
		}
		if circularMinuteDiff(localMinuteOfDay(ts, loc), nowMin) <= predictWindowHalfMin {
			m.windowHits++
			totalOtherWindowHits++
		}
	}

	// 检测多日周期性自定义护理（例如每 5 天剪指甲：至少 3 天记录、中位间隔 2–14 天、波动 ≤ 40%、距上次 ≥ 85%）。
	for _, k := range otherOrder {
		m := otherMetas[k]
		if m.takenToday || len(m.dayTimes) < predictMinHabitHits {
			continue
		}
		timesAsc := make([]time.Time, 0, len(m.dayTimes))
		for _, ts := range m.dayTimes {
			timesAsc = append(timesAsc, ts)
		}
		sort.Slice(timesAsc, func(i, j int) bool { return timesAsc[i].Before(timesAsc[j]) })
		gaps := make([]time.Duration, 0, len(timesAsc)-1)
		for i := 1; i < len(timesAsc); i++ {
			gaps = append(gaps, timesAsc[i].Sub(timesAsc[i-1]))
		}
		if len(gaps) < 2 {
			continue
		}
		medGap := medianOrdered(gaps)
		if medGap < 36*time.Hour || medGap > 14*24*time.Hour {
			continue
		}
		if !isStableIntervalSeries(gaps, medGap) {
			continue
		}
		elapsed := now.Sub(timesAsc[len(timesAsc)-1])
		if elapsed*100 >= medGap*85 && elapsed <= medGap*2 {
			m.cadenceDue = true
			m.cadenceDays = max(2, int(math.Round(medGap.Hours()/24)))
		}
	}

	// 选出高置信自定义护理预填（优先 ±2h 每日时段常做，其次到期的多日周期项）。
	var predOther *CareTitlePrediction
	var predOtherKey string
	if totalOtherWindowHits >= predictMinHabitHits {
		for _, k := range otherOrder {
			m := otherMetas[k]
			if m.takenToday || m.windowHits < predictMinHabitHits {
				continue
			}
			if m.windowHits*predictMinWindowShareD >= totalOtherWindowHits*predictMinWindowShareN {
				predOtherKey = k
				predOther = &CareTitlePrediction{
					Title:      m.title,
					Confidence: ConfidenceHigh,
					Reason:     "此时段常做护理",
				}
				break
			}
		}
	}
	if predOther == nil {
		for _, k := range otherOrder {
			m := otherMetas[k]
			if m.cadenceDue {
				predOtherKey = k
				predOther = &CareTitlePrediction{
					Title:      m.title,
					Confidence: ConfidenceHigh,
					Reason:     fmt.Sprintf("约每 %d 天一次 · 近期到期", m.cadenceDays),
				}
				break
			}
		}
	}
	defaults.PredictedOther = predOther

	if defaults.SuggestedSubtype == nil && predOther != nil {
		defaults.SuggestedSubtype = strPtr(CareSubtypeOther)
	}

	if len(otherOrder) > 0 {
		rankedKeys := append([]string(nil), otherOrder...)
		sort.SliceStable(rankedKeys, func(i, j int) bool {
			a, b := otherMetas[rankedKeys[i]], otherMetas[rankedKeys[j]]
			aPred := predOtherKey != "" && rankedKeys[i] == predOtherKey
			bPred := predOtherKey != "" && rankedKeys[j] == predOtherKey
			if aPred != bPred {
				return aPred
			}
			if a.cadenceDue != b.cadenceDue {
				return a.cadenceDue
			}
			if a.windowHits != b.windowHits {
				return a.windowHits > b.windowHits
			}
			return a.firstIndex < b.firstIndex
		})
		ranked := make([]string, 0, min(maxRankedItems, len(rankedKeys)))
		for _, k := range rankedKeys {
			if len(ranked) >= maxRankedItems {
				break
			}
			ranked = append(ranked, otherMetas[k].title)
		}
		defaults.RankedOtherTitles = ranked
	}

	timeMap := make(map[string][]TimeSuggestion)
	if list := buildTimeSuggestions(diaperTimes, now, loc, "常换", 7*24*time.Hour, false); len(list) > 0 {
		timeMap[CareSubtypeDiaper] = list
	}
	if list := buildTimeSuggestions(bathTimes, now, loc, "常洗", 7*24*time.Hour, false); len(list) > 0 {
		timeMap[CareSubtypeBath] = list
	}
	if list := buildTimeSuggestions(otherTimes, now, loc, "常记", 7*24*time.Hour, false); len(list) > 0 {
		timeMap[CareSubtypeOther] = list
	}
	if len(timeMap) > 0 {
		defaults.TimeSuggestions = timeMap
	}
}
