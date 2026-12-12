package records

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

// predictTemperature 区分近 24h 发烧观测态与日常常态，计算体温预填基准与 5 档升序动态快捷胶囊；
// 发烧态额外附带近期正常体温中位数（NormalBaselineC），供往日补录隔离今日发烧数值。
func predictTemperature(temps []HealthRecord, now time.Time) TemperaturePrediction {
	var (
		latestTemp  *float64
		hasFever24h bool
		normalVals  = make([]float64, 0, 15)
		normalFreq  = make(map[float64]int)
		normalFirst = make(map[float64]int)
	)
	cutoff24h := now.Add(-feverMonitorWindow)

	for idx, h := range temps {
		if h.TemperatureC == nil {
			continue
		}
		val := round1Decimal(*h.TemperatureC)
		if latestTemp == nil {
			latestTemp = floatPtrVal(val)
		}
		ts, err := timeutil.ParseTimestamp(h.RecordedAt)
		if err == nil && !ts.Before(cutoff24h) && !ts.After(now.Add(timeutil.MaxFutureSkew)) && val >= feverThresholdC {
			hasFever24h = true
		}
		if val < feverThresholdC {
			if len(normalVals) < 15 {
				normalVals = append(normalVals, val)
			}
			normalFreq[val]++
			if _, ok := normalFirst[val]; !ok {
				normalFirst[val] = idx
			}
		}
	}

	if latestTemp == nil {
		return TemperaturePrediction{
			ValueC:  DefaultStarterTemp,
			Mode:    TempPredictionModeStarter,
			Presets: append([]float64(nil), starterTempPresets...),
		}
	}

	if hasFever24h {
		var normalBaseline *float64
		if len(normalVals) > 0 {
			normalBaseline = floatPtrVal(round1Decimal(medianOrdered(normalVals)))
		}
		return TemperaturePrediction{
			ValueC:          *latestTemp,
			Mode:            TempPredictionModeFever,
			Reason:          "发烧观测中 · 参考上次体温",
			Presets:         buildFeverTempPresets(*latestTemp),
			NormalBaselineC: normalBaseline,
		}
	}

	if len(normalVals) == 0 {
		return TemperaturePrediction{
			ValueC:  DefaultStarterTemp,
			Mode:    TempPredictionModeStarter,
			Presets: append([]float64(nil), starterTempPresets...),
		}
	}

	baseline := round1Decimal(medianOrdered(normalVals))
	reason := ""
	if len(normalVals) >= predictMinHabitHits {
		reason = "参考近期正常体温"
	}
	return TemperaturePrediction{
		ValueC:  baseline,
		Mode:    TempPredictionModeNormal,
		Reason:  reason,
		Presets: buildNormalTempPresets(baseline, normalFreq, normalFirst),
	}
}

func buildFeverTempPresets(latest float64) []float64 {
	clamp := func(v float64) float64 {
		v = round1Decimal(v)
		if v < 35.0 {
			return 35.0
		}
		if v > 41.5 {
			return 41.5
		}
		return v
	}
	candidates := make([]float64, 0, len(coreFeverTempPresets)+5)
	candidates = append(candidates, clamp(latest))
	candidates = append(candidates, coreFeverTempPresets...)
	candidates = append(candidates, clamp(latest+0.3), clamp(latest-0.3), clamp(latest+0.5), clamp(latest-0.5))

	seen := make(map[float64]struct{}, 5)
	out := make([]float64, 0, 5)
	for _, v := range candidates {
		if len(out) >= 5 {
			break
		}
		if _, ok := seen[v]; ok {
			continue
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}
	sort.Float64s(out)
	return out
}

func buildNormalTempPresets(baseline float64, freq map[float64]int, firstIdx map[float64]int) []float64 {
	type tempStat struct {
		val   float64
		count int
		first int
	}
	stats := make([]tempStat, 0, len(freq))
	for v, c := range freq {
		stats = append(stats, tempStat{val: v, count: c, first: firstIdx[v]})
	}
	sort.Slice(stats, func(i, j int) bool {
		if stats[i].count != stats[j].count {
			return stats[i].count > stats[j].count
		}
		return stats[i].first < stats[j].first
	})

	personal := make([]float64, 0, 2)
	personal = append(personal, baseline)
	for _, st := range stats {
		if len(personal) >= 2 {
			break
		}
		if math.Abs(st.val-baseline) >= 0.2 {
			personal = append(personal, st.val)
		}
	}
	for _, fb := range []float64{36.5, 36.8} {
		if len(personal) >= 2 {
			break
		}
		if math.Abs(fb-personal[0]) >= 0.2 {
			personal = append(personal, fb)
		}
	}

	seen := make(map[float64]struct{}, 5)
	out := make([]float64, 0, 5)
	for _, v := range append(personal, coreFeverTempPresets...) {
		v = round1Decimal(v)
		if _, ok := seen[v]; ok {
			continue
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}
	for _, fb := range starterTempPresets {
		if len(out) >= 5 {
			break
		}
		if _, ok := seen[fb]; !ok {
			seen[fb] = struct{}{}
			out = append(out, fb)
		}
	}
	sort.Float64s(out)
	return out
}

type medEvent struct {
	key        string
	recordedAt time.Time
	localDate  string
	localMin   int
}

type medKeyMeta struct {
	key            string
	displayName    string
	latestDosage   string
	latestIdx      int
	takenToday     bool
	groupDoneToday bool
	windowHits     int
	distinctDays   map[string]struct{}
	windowDays     map[string]struct{}
}

// predictMedicine 基于 30 天独立用药历史推断下一步用药建议（24h 短间隔退烧交替 > 跨日轮换 > ±2h 常服时段），
// 并产出用于抽屉胶囊与健康页一键条的排序清单（今日已服或同轮换组已完成项降权排后且保留可点击）。
func predictMedicine(meds []HealthRecord, fallbackRecent []MedicinePreset, now time.Time, loc *time.Location) (*MedicinePrediction, []MedicinePreset) {
	todayKey := timeutil.LocalDateKey(now, loc)
	nowMin := localMinuteOfDay(now, loc)

	events := make([]medEvent, 0, len(meds))
	metas := make(map[string]*medKeyMeta)
	keyOrder := make([]string, 0, 8)
	totalWindowHits := 0

	for idx, h := range meds {
		if h.MedicineName == nil {
			continue
		}
		trimmedName := strings.TrimSpace(*h.MedicineName)
		key := normalizeMedicineKey(trimmedName)
		if key == "" {
			continue
		}
		ts, err := timeutil.ParseTimestamp(h.RecordedAt)
		if err != nil {
			continue
		}
		dosage := ""
		if h.MedicineDosage != nil {
			dosage = strings.TrimSpace(*h.MedicineDosage)
		}
		dayKey := timeutil.LocalDateKey(ts, loc)
		lMin := localMinuteOfDay(ts, loc)

		events = append(events, medEvent{
			key:        key,
			recordedAt: ts,
			localDate:  dayKey,
			localMin:   lMin,
		})

		meta, exists := metas[key]
		if !exists {
			meta = &medKeyMeta{
				key:          key,
				displayName:  trimmedName,
				latestDosage: dosage,
				latestIdx:    idx,
				distinctDays: make(map[string]struct{}),
				windowDays:   make(map[string]struct{}),
			}
			metas[key] = meta
			keyOrder = append(keyOrder, key)
		} else if meta.latestDosage == "" && dosage != "" {
			meta.latestDosage = dosage
		}
		meta.distinctDays[dayKey] = struct{}{}
		if dayKey == todayKey {
			meta.takenToday = true
		}
		if circularMinuteDiff(lMin, nowMin) <= predictWindowHalfMin {
			meta.windowHits++
			meta.windowDays[dayKey] = struct{}{}
			totalWindowHits++
		}
	}

	if len(metas) == 0 {
		out := make([]MedicinePreset, 0, len(fallbackRecent))
		for _, m := range fallbackRecent {
			out = append(out, MedicinePreset{Name: m.Name, Dosage: m.Dosage})
		}
		return nil, out
	}

	// 1. 检测跨日轮换组并标记当日已完成轮换组（即使用户处于其他时段，同组防误吃标记仍须生效）。
	crossDayPred, completedGroups := detectCrossDayMedicineCycle(events, metas, keyOrder, now, loc)
	for _, groupKey := range completedGroups {
		if m, ok := metas[groupKey]; ok {
			m.groupDoneToday = true
		}
	}

	// 2. 优先级 1：近 24 小时同日短间隔交替用药（如发烧期布洛芬 ↔ 对乙酰氨基酚）。
	var pred *MedicinePrediction
	if intraday := detectIntradayMedicineAlternation(events, metas, now); intraday != nil {
		pred = intraday
	} else if crossDayPred != nil {
		// 3. 优先级 2：跨日轮换（如 AD / D3 隔日交替、3 药轮换或 A→A→B 周期）。
		pred = crossDayPred
	} else if slotPred := detectTimeSlotMedicine(metas, keyOrder, totalWindowHits); slotPred != nil {
		// 4. 优先级 3：当前 ±2h 滚动窗口内的日常单药/分时段常服药。
		pred = slotPred
	}

	// 5. 构建排序胶囊清单：高置信待服药置顶，其次按时段命中/近期度排其余未服药，今日已服或同组已完成项降权排后。
	predKey := ""
	if pred != nil {
		predKey = normalizeMedicineKey(pred.Name)
	}
	rankedKeys := append([]string(nil), keyOrder...)
	sort.SliceStable(rankedKeys, func(i, j int) bool {
		a, b := metas[rankedKeys[i]], metas[rankedKeys[j]]
		aIsPred := predKey != "" && a.key == predKey
		bIsPred := predKey != "" && b.key == predKey
		if aIsPred != bIsPred {
			return aIsPred
		}
		aDone := a.takenToday || a.groupDoneToday
		bDone := b.takenToday || b.groupDoneToday
		if aDone != bDone {
			return !aDone
		}
		if !aDone && a.windowHits != b.windowHits {
			return a.windowHits > b.windowHits
		}
		return a.latestIdx < b.latestIdx
	})

	ranked := make([]MedicinePreset, 0, min(maxRankedItems, len(rankedKeys)))
	for _, k := range rankedKeys {
		if len(ranked) >= maxRankedItems {
			break
		}
		m := metas[k]
		ranked = append(ranked, MedicinePreset{
			Name:           m.displayName,
			Dosage:         m.latestDosage,
			TakenToday:     m.takenToday,
			GroupDoneToday: m.groupDoneToday,
		})
	}
	return pred, ranked
}

// detectIntradayMedicineAlternation 识别近 24h 内 2 种药的短间隔严格交替序列（至少 3 条，间隔 1h–12h，距上次达 70% 中位间隔触发）。
func detectIntradayMedicineAlternation(events []medEvent, metas map[string]*medKeyMeta, now time.Time) *MedicinePrediction {
	cutoff := now.Add(-24 * time.Hour)
	recent := make([]medEvent, 0, 12)
	keys24h := make([]string, 0, 4)
	seen24h := make(map[string]struct{})

	for _, ev := range events {
		if ev.recordedAt.Before(cutoff) || ev.recordedAt.After(now.Add(timeutil.MaxFutureSkew)) {
			continue
		}
		recent = append(recent, ev)
		if _, ok := seen24h[ev.key]; !ok {
			seen24h[ev.key] = struct{}{}
			keys24h = append(keys24h, ev.key)
		}
	}
	if len(keys24h) < 2 || len(recent) < 3 {
		return nil
	}
	// 按时间正序遍历，确保严格检测交替尾序列。
	sort.Slice(recent, func(i, j int) bool { return recent[i].recordedAt.Before(recent[j].recordedAt) })

	var bestPred *MedicinePrediction
	var bestLastTime time.Time

	for i := 0; i < len(keys24h); i++ {
		for j := i + 1; j < len(keys24h); j++ {
			k1, k2 := keys24h[i], keys24h[j]
			pairSeq := make([]medEvent, 0, 8)
			for _, ev := range recent {
				if ev.key == k1 || ev.key == k2 {
					pairSeq = append(pairSeq, ev)
				}
			}
			if len(pairSeq) < 3 {
				continue
			}
			// 从尾部向前取最长严格交替且相邻间隔在 [1h, 12h] 内的连续子序列。
			start := len(pairSeq) - 1
			gaps := make([]time.Duration, 0, len(pairSeq)-1)
			for start > 0 {
				prev, cur := pairSeq[start-1], pairSeq[start]
				gap := cur.recordedAt.Sub(prev.recordedAt)
				if prev.key == cur.key || gap < time.Hour || gap > 12*time.Hour {
					break
				}
				gaps = append(gaps, gap)
				start--
			}
			tailLen := len(pairSeq) - start
			if tailLen < 3 || len(gaps) < 2 {
				continue
			}
			medGap := medianOrdered(gaps)
			lastEv := pairSeq[len(pairSeq)-1]
			elapsed := now.Sub(lastEv.recordedAt)
			if elapsed*10 < medGap*7 || elapsed > 18*time.Hour {
				continue
			}
			nextKey := k1
			if lastEv.key == k1 {
				nextKey = k2
			}
			nextMeta := metas[nextKey]
			lastMeta := metas[lastEv.key]
			if bestPred == nil || lastEv.recordedAt.After(bestLastTime) {
				bestLastTime = lastEv.recordedAt
				bestPred = &MedicinePrediction{
					Name:       nextMeta.displayName,
					Dosage:     nextMeta.latestDosage,
					Confidence: ConfidenceHigh,
					Reason:     fmt.Sprintf("近 24h 交替用药 · 上次用 %s", lastMeta.displayName),
					Pattern:    MedicinePatternIntradayAlternation,
				}
			}
		}
	}
	return bestPred
}

// detectCrossDayMedicineCycle 在 30 天按日用药记录中识别互斥轮换组（如 AD/D3 隔日交替、A→B→C 或 A→A→B）。
//
// 通过“自然日互斥图（双药同日共现占比 < 25%）”天然隔离每日伴随服用的独立常服药（如每晚益生菌）与单日偶发退烧药；
// 若轮换组内任意药品今日已记录，则记录到 completedGroups 并抑制今日重复预填。
func detectCrossDayMedicineCycle(
	events []medEvent,
	metas map[string]*medKeyMeta,
	keyOrder []string,
	now time.Time,
	loc *time.Location,
) (*MedicinePrediction, []string) {
	// 限制候选键数量（最近出现的最多 10 种药），保证互斥团枚举始终 O(1) 有界且保留 3 天 A→B→A 或 4 天 A→B→C→A 中仅出现 1 天的成员。
	candidateKeys := keyOrder
	if len(candidateKeys) > 10 {
		candidateKeys = candidateKeys[:10]
	}
	if len(candidateKeys) < 2 {
		return nil, nil
	}

	mutuallyExclusive := func(k1, k2 string) bool {
		d1, d2 := metas[k1].distinctDays, metas[k2].distinctDays
		shared := 0
		for day := range d1 {
			if _, ok := d2[day]; ok {
				shared++
			}
		}
		minDays := min(len(d1), len(d2))
		return shared*4 < minDays
	}

	// 枚举互斥的 2 药与 3 药候选组（周期 p ∈ {2, 3} 最多涉及 3 种药）。
	type candidateGroup struct {
		keys []string
	}
	candidates := make([]candidateGroup, 0, 16)
	for i := 0; i < len(candidateKeys); i++ {
		for j := i + 1; j < len(candidateKeys); j++ {
			if !mutuallyExclusive(candidateKeys[i], candidateKeys[j]) {
				continue
			}
			candidates = append(candidates, candidateGroup{keys: []string{candidateKeys[i], candidateKeys[j]}})
			for k := j + 1; k < len(candidateKeys); k++ {
				if mutuallyExclusive(candidateKeys[i], candidateKeys[k]) && mutuallyExclusive(candidateKeys[j], candidateKeys[k]) {
					candidates = append(candidates, candidateGroup{keys: []string{candidateKeys[i], candidateKeys[j], candidateKeys[k]}})
				}
			}
		}
	}
	if len(candidates) == 0 {
		return nil, nil
	}

	type cycleMatch struct {
		group           []string
		tailLen         int
		minMemberDays   int
		memberClockSpan int
		nextKey         string
		lastKey         string
		lastTime        time.Time
		doneToday       bool
		minDistNow      int
	}

	// 预先计算每个候选药品自身记录的时钟中位数，用于衡量轮换组成员间的服药时段一致性。
	memberClock := make(map[string]int, len(candidateKeys))
	for _, k := range candidateKeys {
		kMins := make([]int, 0, 8)
		for _, ev := range events {
			if ev.key == k {
				kMins = append(kMins, ev.localMin)
			}
		}
		memberClock[k] = circularMedianMinute(kMins)
	}

	nowMin := localMinuteOfDay(now, loc)
	todayKey := timeutil.LocalDateKey(now, loc)
	var matches []cycleMatch

	for _, cand := range candidates {
		groupSet := make(map[string]struct{}, len(cand.keys))
		minMemberDays := len(metas[cand.keys[0]].distinctDays)
		memberClockSpan := 0
		for i, k := range cand.keys {
			groupSet[k] = struct{}{}
			if d := len(metas[k].distinctDays); d < minMemberDays {
				minMemberDays = d
			}
			for j := i + 1; j < len(cand.keys); j++ {
				if span := circularMinuteDiff(memberClock[k], memberClock[cand.keys[j]]); span > memberClockSpan {
					memberClockSpan = span
				}
			}
		}
		// 过滤“仅出现 1 天且与常规成员服药钟点相差超过 4 小时”的偶发临时药，防止单次下午退烧药伪装成早晨补剂交替。
		if minMemberDays < 2 && memberClockSpan > 240 {
			continue
		}
		// 按本地自然日收拢每日本组主记录（同日多条取最新一条），再按自然日升序排列。
		dayLatest := make(map[string]medEvent)
		for _, ev := range events {
			if _, ok := groupSet[ev.key]; !ok {
				continue
			}
			if cur, exists := dayLatest[ev.localDate]; !exists || ev.recordedAt.After(cur.recordedAt) {
				dayLatest[ev.localDate] = ev
			}
		}
		days := make([]string, 0, len(dayLatest))
		for d := range dayLatest {
			days = append(days, d)
		}
		sort.Strings(days)
		if len(days) < 3 {
			continue
		}

		seq := make([]medEvent, len(days))
		for i, d := range days {
			seq[i] = dayLatest[d]
		}
		lastEv := seq[len(seq)-1]
		if now.Sub(lastEv.recordedAt) > crossDayActiveHorizon {
			continue
		}

		periodsToTry := []int{2, 3}
		if len(cand.keys) == 3 {
			periodsToTry = []int{3}
		}

		doneToday := false
		for _, k := range cand.keys {
			if metas[k].takenToday {
				doneToday = true
				break
			}
		}

		findBestCycle := func(evalSeq []medEvent) *cycleMatch {
			if len(evalSeq) < 3 {
				return nil
			}
			evalLast := evalSeq[len(evalSeq)-1]
			var best *cycleMatch
			for _, p := range periodsToTry {
				minLen := p + 1
				if len(evalSeq) < minLen {
					continue
				}
				// 校验周期末尾长度为 p 的一个完整窗口内是否覆盖组内全部药品，防止 3 药组误退化为 2 药组。
				seenInPeriod := make(map[string]struct{}, p)
				for idx := len(evalSeq) - p; idx < len(evalSeq); idx++ {
					seenInPeriod[evalSeq[idx].key] = struct{}{}
				}
				if len(seenInPeriod) != len(cand.keys) {
					continue
				}
				// 自尾部向前统计连续满足 evalSeq[idx] == evalSeq[idx-p] 的最长尾序列长度。
				tailLen := p
				for idx := len(evalSeq) - 1; idx >= p; idx-- {
					if evalSeq[idx].key != evalSeq[idx-p].key {
						break
					}
					tailLen++
				}
				if tailLen < minLen {
					continue
				}

				mins := make([]int, len(evalSeq))
				for idx, ev := range evalSeq {
					mins[idx] = ev.localMin
				}
				medClock := circularMedianMinute(mins)
				nextKey := evalSeq[len(evalSeq)-p].key

				cm := cycleMatch{
					group:           cand.keys,
					tailLen:         tailLen,
					minMemberDays:   minMemberDays,
					memberClockSpan: memberClockSpan,
					nextKey:         nextKey,
					lastKey:         evalLast.key,
					lastTime:        evalLast.recordedAt,
					doneToday:       doneToday,
					minDistNow:      circularMinuteDiff(medClock, nowMin),
				}
				// 同一组下优先选择匹配尾序列更长的周期（如 A→A→B→A 命中 p=3 长度为 4，优于 p=2 的 3）；同长时优先最小周期。
				if best == nil || cm.tailLen > best.tailLen {
					best = &cm
				}
			}
			return best
		}

		bestForGroup := findBestCycle(seq)
		// 若今日已服本组任一药但误与昨日重复导致末尾周期中断，仍按今日前的既有历史识别该轮换组，确保同组药品统一标为今日已完成。
		if bestForGroup == nil && doneToday {
			histSeq := make([]medEvent, 0, len(seq))
			for _, ev := range seq {
				if ev.localDate != todayKey {
					histSeq = append(histSeq, ev)
				}
			}
			if len(histSeq) >= 3 && now.Sub(histSeq[len(histSeq)-1].recordedAt) <= crossDayActiveHorizon {
				bestForGroup = findBestCycle(histSeq)
			}
		}
		if bestForGroup != nil {
			matches = append(matches, *bestForGroup)
		}
	}

	if len(matches) == 0 {
		return nil, nil
	}

	// 汇总所有今日已完成的轮换组成员，用于抑制重复预填与降权标记。
	completedSet := make(map[string]struct{})
	var activeMatches []cycleMatch
	for _, m := range matches {
		if m.doneToday {
			for _, k := range m.group {
				completedSet[k] = struct{}{}
			}
			continue
		}
		activeMatches = append(activeMatches, m)
	}
	completed := make([]string, 0, len(completedSet))
	for k := range completedSet {
		completed = append(completed, k)
	}
	sort.Strings(completed)

	if len(activeMatches) == 0 {
		return nil, completed
	}

	// 优先选成员均反复出现、匹配尾序列更长且成员间服药时段更一致的组，同级按组规模、当前时段距离与最近活跃度破平局。
	sort.Slice(activeMatches, func(i, j int) bool {
		a, b := activeMatches[i], activeMatches[j]
		aMulti := a.minMemberDays >= 2
		bMulti := b.minMemberDays >= 2
		if aMulti != bMulti {
			return aMulti
		}
		if a.tailLen != b.tailLen {
			return a.tailLen > b.tailLen
		}
		if a.memberClockSpan != b.memberClockSpan {
			return a.memberClockSpan < b.memberClockSpan
		}
		if len(a.group) != len(b.group) {
			return len(a.group) > len(b.group)
		}
		if a.minDistNow != b.minDistNow {
			return a.minDistNow < b.minDistNow
		}
		return a.lastTime.After(b.lastTime)
	})

	best := activeMatches[0]
	nextMeta := metas[best.nextKey]
	lastMeta := metas[best.lastKey]
	return &MedicinePrediction{
		Name:       nextMeta.displayName,
		Dosage:     nextMeta.latestDosage,
		Confidence: ConfidenceHigh,
		Reason:     fmt.Sprintf("上次用 %s · 今日轮到", lastMeta.displayName),
		Pattern:    MedicinePatternCrossDayCycle,
	}, completed
}

func detectTimeSlotMedicine(metas map[string]*medKeyMeta, keyOrder []string, totalWindowHits int) *MedicinePrediction {
	if totalWindowHits < predictMinHabitHits {
		return nil
	}
	var best *medKeyMeta
	for _, k := range keyOrder {
		m := metas[k]
		if m.takenToday || m.groupDoneToday {
			continue
		}
		if len(m.windowDays) < predictMinHabitHits {
			continue
		}
		if m.windowHits*predictMinWindowShareD < totalWindowHits*predictMinWindowShareN {
			continue
		}
		if best == nil || m.windowHits > best.windowHits || (m.windowHits == best.windowHits && m.latestIdx < best.latestIdx) {
			best = m
		}
	}
	if best == nil {
		return nil
	}
	return &MedicinePrediction{
		Name:       best.displayName,
		Dosage:     best.latestDosage,
		Confidence: ConfidenceHigh,
		Reason:     "此时段常服",
		Pattern:    MedicinePatternTimeSlot,
	}
}

// predictHealthSubtype 在未显式指定健康子类型时决定高置信默认页签：发烧优先测温，其次待服高置信药，再次常测温时段。
func predictHealthSubtype(
	tempPred TemperaturePrediction,
	medPred *MedicinePrediction,
	temps []HealthRecord,
	meds []HealthRecord,
	now time.Time,
	loc *time.Location,
) *string {
	if tempPred.Mode == TempPredictionModeFever {
		return strPtr(HealthSubtypeTemperature)
	}
	if medPred != nil {
		return strPtr(HealthSubtypeMedicine)
	}

	nowMin := localMinuteOfDay(now, loc)
	tempWindowHits := 0
	loggedTempRecently := false
	for _, h := range temps {
		ts, err := timeutil.ParseTimestamp(h.RecordedAt)
		if err != nil {
			continue
		}
		if diff := now.Sub(ts); diff >= -timeutil.MaxFutureSkew && diff <= 2*time.Hour {
			loggedTempRecently = true
		}
		if circularMinuteDiff(localMinuteOfDay(ts, loc), nowMin) <= predictWindowHalfMin {
			tempWindowHits++
		}
	}
	medWindowHits := 0
	for _, h := range meds {
		ts, err := timeutil.ParseTimestamp(h.RecordedAt)
		if err != nil {
			continue
		}
		if circularMinuteDiff(localMinuteOfDay(ts, loc), nowMin) <= predictWindowHalfMin {
			medWindowHits++
		}
	}
	total := tempWindowHits + medWindowHits
	if !loggedTempRecently && tempWindowHits >= predictMinHabitHits && total > 0 &&
		tempWindowHits*predictMinWindowShareD >= total*predictMinWindowShareN {
		return strPtr(HealthSubtypeTemperature)
	}
	return nil
}
