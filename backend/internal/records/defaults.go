package records

import (
	"context"
	"time"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

// GetSmartDefaults 根据指定本地时区与最近历史记录汇总智能默认值及预测建议，为空历史提供开箱即用的冷启动兜底。
//
// 各品类按独立 30 天有界窗口查询（体温与用药拆分独立上限，避免发烧连续测温挤出日常用药历史），
// 同时保留全部既有兜底与近期字段的向后兼容语义。
func (s *Store) GetSmartDefaults(ctx context.Context, babyID int64, loc *time.Location) (*SmartDefaults, error) {
	resolvedLoc := timeutil.OrDefaultLocation(loc)
	now := s.now().UTC()
	cutoff30d := timeutil.FormatUTC(now.AddDate(0, 0, -predictLookbackDays))

	// 1. 初始化冷启动兜底默认值。
	defaults := &SmartDefaults{
		Feeding: FeedingDefaults{
			LastMilkML:                 DefaultStarterMilk,
			FrequentMilkML:             append([]int(nil), defaultMilkFallbackSizes...),
			LastFeedingSubtype:         FeedingSubtypeFormula,
			LastMilkSubtype:            FeedingSubtypeFormula,
			LastBreastMode:             FeedingModeDirect,
			LastBreastDurationMin:      DefaultStarterBreastMin,
			SuggestedBreastDurationMin: DefaultStarterBreastMin,
			SuggestedBreastSide:        BreastSideLeft,
			RecentSolids:               []SolidFoodPreset{},
		},
		Sleep: SleepDefaults{
			SuggestedNapMin:      DefaultStarterNapMin,
			SuggestedNightMin:    DefaultStarterNightMin,
			NapDurationPresets:   append([]int(nil), defaultNapPresetMins...),
			NightDurationPresets: append([]int(nil), defaultNightPresetMins...),
		},
		Health: HealthDefaults{
			LastTemperatureC: DefaultStarterTemp,
			RecentMedicines:  []MedicinePreset{},
			RankedMedicines:  []MedicinePreset{},
			Temperature: TemperaturePrediction{
				ValueC:  DefaultStarterTemp,
				Mode:    TempPredictionModeStarter,
				Presets: append([]float64(nil), starterTempPresets...),
			},
		},
		Care: CareDefaults{
			RecentOtherTitles: []string{},
		},
	}

	// 2. 喂养记录：优先读取近 30 天最多 120 条用于时段预测，近 30 天为空时回退最近 60 条维持既有习惯字段。
	var feedings30d []FeedingRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ? AND recorded_at >= ?", babyID, cutoff30d).
		Order("recorded_at DESC, id DESC").
		Limit(120).
		Find(&feedings30d).Error; err != nil {
		return nil, err
	}
	legacyFeedings := feedings30d
	if len(legacyFeedings) == 0 {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ?", babyID).
			Order("recorded_at DESC, id DESC").
			Limit(60).
			Find(&legacyFeedings).Error; err != nil {
			return nil, err
		}
	} else if len(legacyFeedings) > 60 {
		legacyFeedings = legacyFeedings[:60]
	}

	populateLegacyFeedingDefaults(&defaults.Feeding, legacyFeedings)
	applyFeedingPredictions(&defaults.Feeding, feedings30d, now, resolvedLoc)

	// 3. 睡眠记录：读取近 30 天最多 60 条用于时段学习与动态时长胶囊，近 30 天为空时回退最近 20 条维持既有中位数。
	var sleeps30d []SleepRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ? AND ended_at >= ?", babyID, cutoff30d).
		Order("ended_at DESC, id DESC").
		Limit(60).
		Find(&sleeps30d).Error; err != nil {
		return nil, err
	}
	legacySleeps := sleeps30d
	if len(legacySleeps) == 0 {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ?", babyID).
			Order("ended_at DESC, id DESC").
			Limit(20).
			Find(&legacySleeps).Error; err != nil {
			return nil, err
		}
	} else if len(legacySleeps) > 20 {
		legacySleeps = legacySleeps[:20]
	}

	populateLegacySleepDefaults(&defaults.Sleep, legacySleeps)
	applySleepPredictions(&defaults.Sleep, sleeps30d, now, resolvedLoc)

	// 4. 健康记录：体温与用药按子类型独立查询近 30 天各最多 60 条，避免发烧高频测温挤出日常交替用药历史。
	var temps30d []HealthRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ? AND subtype = ? AND recorded_at >= ?", babyID, HealthSubtypeTemperature, cutoff30d).
		Order("recorded_at DESC, id DESC").
		Limit(60).
		Find(&temps30d).Error; err != nil {
		return nil, err
	}
	var legacyTemp []HealthRecord
	if len(temps30d) > 0 {
		legacyTemp = temps30d[:1]
	} else {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND subtype = ?", babyID, HealthSubtypeTemperature).
			Order("recorded_at DESC, id DESC").
			Limit(1).
			Find(&legacyTemp).Error; err != nil {
			return nil, err
		}
	}
	if len(legacyTemp) > 0 && legacyTemp[0].TemperatureC != nil {
		defaults.Health.LastTemperatureC = *legacyTemp[0].TemperatureC
	}

	var meds30d []HealthRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ? AND subtype = ? AND recorded_at >= ?", babyID, HealthSubtypeMedicine, cutoff30d).
		Order("recorded_at DESC, id DESC").
		Limit(60).
		Find(&meds30d).Error; err != nil {
		return nil, err
	}
	legacyMeds := meds30d
	if len(legacyMeds) == 0 {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND subtype = ?", babyID, HealthSubtypeMedicine).
			Order("recorded_at DESC, id DESC").
			Limit(40).
			Find(&legacyMeds).Error; err != nil {
			return nil, err
		}
	}
	medSeen := make(map[string]struct{})
	for _, h := range legacyMeds {
		if h.MedicineName != nil && len(defaults.Health.RecentMedicines) < 5 {
			name := *h.MedicineName
			if _, exists := medSeen[name]; !exists {
				medSeen[name] = struct{}{}
				dosage := ""
				if h.MedicineDosage != nil {
					dosage = *h.MedicineDosage
				}
				defaults.Health.RecentMedicines = append(defaults.Health.RecentMedicines, MedicinePreset{
					Name:   name,
					Dosage: dosage,
				})
			}
		}
	}

	defaults.Health.Temperature = predictTemperature(temps30d, now)
	defaults.Health.PredictedMedicine, defaults.Health.RankedMedicines = predictMedicine(meds30d, defaults.Health.RecentMedicines, now, resolvedLoc)
	defaults.Health.SuggestedSubtype = predictHealthSubtype(
		defaults.Health.Temperature,
		defaults.Health.PredictedMedicine,
		temps30d,
		meds30d,
		now,
		resolvedLoc,
	)

	healthTimeMap := make(map[string][]TimeSuggestion)
	isFeverMode := defaults.Health.Temperature.Mode == TempPredictionModeFever
	tempIntervalLookback := 7 * 24 * time.Hour
	if isFeverMode {
		tempIntervalLookback = 48 * time.Hour
	}
	tempTimes := extractHealthTimestamps(temps30d)
	if list := buildTimeSuggestions(tempTimes, now, resolvedLoc, "常测", tempIntervalLookback, isFeverMode); len(list) > 0 {
		healthTimeMap[HealthSubtypeTemperature] = list
	}
	medTimes := extractHealthTimestamps(meds30d)
	if list := buildTimeSuggestions(medTimes, now, resolvedLoc, "常服", 7*24*time.Hour, false); len(list) > 0 {
		healthTimeMap[HealthSubtypeMedicine] = list
	}
	if len(healthTimeMap) > 0 {
		defaults.Health.TimeSuggestions = healthTimeMap
	}

	// 5. 护理记录：按子类型独立读取近 30 天记录（尿布仅用于时间胶囊，严禁预填大便性状/颜色）。
	var others30d []CareRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ? AND subtype = ? AND recorded_at >= ?", babyID, CareSubtypeOther, cutoff30d).
		Order("recorded_at DESC, id DESC").
		Limit(60).
		Find(&others30d).Error; err != nil {
		return nil, err
	}
	legacyOthers := others30d
	if len(legacyOthers) == 0 {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND subtype = ?", babyID, CareSubtypeOther).
			Order("recorded_at DESC, id DESC").
			Limit(30).
			Find(&legacyOthers).Error; err != nil {
			return nil, err
		}
	}
	careSeen := make(map[string]struct{})
	for _, c := range legacyOthers {
		if c.CareTitle != nil && len(defaults.Care.RecentOtherTitles) < 5 {
			title := *c.CareTitle
			if _, exists := careSeen[title]; !exists {
				careSeen[title] = struct{}{}
				defaults.Care.RecentOtherTitles = append(defaults.Care.RecentOtherTitles, title)
			}
		}
	}

	var baths30d []CareRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ? AND subtype = ? AND recorded_at >= ?", babyID, CareSubtypeBath, cutoff30d).
		Order("recorded_at DESC, id DESC").
		Limit(40).
		Find(&baths30d).Error; err != nil {
		return nil, err
	}

	var diapers30d []CareRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ? AND subtype = ? AND recorded_at >= ?", babyID, CareSubtypeDiaper, cutoff30d).
		Order("recorded_at DESC, id DESC").
		Limit(120).
		Find(&diapers30d).Error; err != nil {
		return nil, err
	}

	applyCarePredictions(&defaults.Care, diapers30d, baths30d, others30d, now, resolvedLoc)

	return defaults, nil
}

func extractHealthTimestamps(items []HealthRecord) []time.Time {
	out := make([]time.Time, 0, len(items))
	for _, h := range items {
		if ts, err := timeutil.ParseTimestamp(h.RecordedAt); err == nil {
			out = append(out, ts)
		}
	}
	return out
}

func populateLegacyFeedingDefaults(target *FeedingDefaults, feedings []FeedingRecord) {
	if len(feedings) > 0 {
		target.LastFeedingSubtype = feedings[0].Subtype
	}

	mlCounts := make(map[int]*milkVolumeStat)
	hasLastMilk := false
	hasLastMilkSubtype := false
	hasLastBreastMode := false
	hasLastBreast := false
	hasLastBreastDur := false
	solidSeen := make(map[string]struct{})

	for idx, f := range feedings {
		// 记录最近一次奶类喂养类型（忽略辅食），避免纯亲喂/瓶喂母乳宝宝记一顿辅食后首页直记卡回退为配方奶。
		if !hasLastMilkSubtype && (f.Subtype == FeedingSubtypeFormula || f.Subtype == FeedingSubtypeBreast) {
			target.LastMilkSubtype = f.Subtype
			hasLastMilkSubtype = true
		}
		if f.AmountML != nil && *f.AmountML > 0 {
			ml := *f.AmountML
			if !hasLastMilk {
				target.LastMilkML = ml
				hasLastMilk = true
			}
			if st, ok := mlCounts[ml]; ok {
				st.count++
			} else {
				mlCounts[ml] = &milkVolumeStat{ml: ml, count: 1, firstIndex: idx}
			}
		}
		if !hasLastBreastMode && f.Subtype == FeedingSubtypeBreast && f.FeedingMode != nil &&
			(*f.FeedingMode == FeedingModeDirect || *f.FeedingMode == FeedingModeBottle) {
			target.LastBreastMode = *f.FeedingMode
			hasLastBreastMode = true
		}
		// 亲喂侧别推荐：命中最近一次亲喂后，自动建议交替使用另一侧（上次左侧→建议右侧，其余→建议左侧）。
		if !hasLastBreast && f.Subtype == FeedingSubtypeBreast && f.FeedingMode != nil && *f.FeedingMode == FeedingModeDirect && f.BreastSide != nil {
			side := *f.BreastSide
			target.LastBreastSide = &side
			switch side {
			case BreastSideLeft:
				target.SuggestedBreastSide = BreastSideRight
			default:
				target.SuggestedBreastSide = BreastSideLeft
			}
			hasLastBreast = true
		}
		if !hasLastBreastDur && f.Subtype == FeedingSubtypeBreast && f.FeedingMode != nil && *f.FeedingMode == FeedingModeDirect &&
			f.DurationMin != nil && *f.DurationMin > 0 {
			target.LastBreastDurationMin = *f.DurationMin
			hasLastBreastDur = true
		}
		// 倒序遍历下首次命中同名辅食即锁定该辅食最近一次份量，去重保留前 5 项。
		if f.Subtype == FeedingSubtypeSolid && f.SolidFood != nil && len(target.RecentSolids) < 5 {
			food := *f.SolidFood
			if _, exists := solidSeen[food]; !exists {
				solidSeen[food] = struct{}{}
				amount := ""
				if f.SolidAmount != nil {
					amount = *f.SolidAmount
				}
				target.RecentSolids = append(target.RecentSolids, SolidFoodPreset{
					Food:   food,
					Amount: amount,
				})
			}
		}
	}

	// 选出前 3 个最高频奶量（同频次按最近优先），不足 3 档时用默认档位去重补齐。
	if len(mlCounts) > 0 {
		_, target.FrequentMilkML = rankTopMilkVolumes(mlCounts, defaultMilkFallbackSizes)
	}
}

func populateLegacySleepDefaults(target *SleepDefaults, sleeps []SleepRecord) {
	napDurs := make([]int, 0, 5)
	nightDurs := make([]int, 0, 5)
	for _, sl := range sleeps {
		if sl.DurationMin <= 0 {
			continue
		}
		switch sl.Subtype {
		case SleepSubtypeNap:
			if len(napDurs) < 5 {
				napDurs = append(napDurs, sl.DurationMin)
			}
		case SleepSubtypeNight:
			if len(nightDurs) < 5 {
				nightDurs = append(nightDurs, sl.DurationMin)
			}
		}
	}
	if len(napDurs) > 0 {
		target.SuggestedNapMin = medianRounded(napDurs, 5, 15, 240)
	}
	if len(nightDurs) > 0 {
		target.SuggestedNightMin = medianRounded(nightDurs, 15, 120, 720)
	}
}

// medianRounded 计算时长样本的中位数并四舍五入到指定分钟步长，再钳位到 [minVal, maxVal]，
// 用中位数而非单次最近值可避免偶发短睡或长睡导致下一次默认倒推时长失真。
func medianRounded(durations []int, step, minVal, maxVal int) int {
	return roundClamp(medianOrdered(durations), step, minVal, maxVal)
}
