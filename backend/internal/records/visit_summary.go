package records

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

const feverThresholdC = 37.3

// VisitTemperatureItem 表示就医速览窗口内的单次体温测量记录。
type VisitTemperatureItem struct {
	ID           int64   `json:"id"`
	TemperatureC float64 `json:"temperature_c"`
	RecordedAt   string  `json:"recorded_at"`
	Note         string  `json:"note"`
}

// VisitMedicineItem 表示就医速览窗口内的单次用药记录。
type VisitMedicineItem struct {
	ID             int64   `json:"id"`
	MedicineName   string  `json:"medicine_name"`
	MedicineDosage *string `json:"medicine_dosage"`
	RecordedAt     string  `json:"recorded_at"`
	Note           string  `json:"note"`
}

// VisitMedicineLatest 表示每种药品在观察窗口内的最近一次给药汇总（仅供距上次时间参考）。
type VisitMedicineLatest struct {
	MedicineName string  `json:"medicine_name"`
	LastDosage   *string `json:"last_dosage"`
	LastTakenAt  string  `json:"last_taken_at"`
	ElapsedMin   int     `json:"elapsed_min"`
	DoseCount    int     `json:"dose_count"`
}

// VisitDailyIntake 表示近 3 个本地自然日内单日的摄入与排泄汇总。
type VisitDailyIntake struct {
	Date               string `json:"date"`
	TotalML            int    `json:"total_ml"`
	DirectBreastCount  int    `json:"direct_breast_count"`
	SolidCount         int    `json:"solid_count"`
	PeeCount           int    `json:"pee_count"`
	PoopCount          int    `json:"poop_count"`
	WateryPoopCount    int    `json:"watery_poop_count"`
	AbnormalStoolCount int    `json:"abnormal_stool_count"`
}

// VisitSummary 表示单宝宝的生病与就医速览汇总响应。
type VisitSummary struct {
	WindowHours    int                    `json:"window_hours"`
	GeneratedAt    string                 `json:"generated_at"`
	LatestWeightKg *float64               `json:"latest_weight_kg"`
	LatestWeightAt *string                `json:"latest_weight_at"`
	PeakTempC      *float64               `json:"peak_temp_c"`
	PeakTempAt     *string                `json:"peak_temp_at"`
	FeverCount     int                    `json:"fever_count"`
	Temperatures   []VisitTemperatureItem `json:"temperatures"`
	Medicines      []VisitMedicineItem    `json:"medicines"`
	MedicineLatest []VisitMedicineLatest  `json:"medicine_latest"`
	DailyIntake    []VisitDailyIntake     `json:"daily_intake"`
}

func parseVisitSummaryHours(raw string) (int, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 72, nil
	}
	hours, err := strconv.Atoi(trimmed)
	if err != nil {
		return 0, &ValidationError{Message: "查看窗口仅支持 24、48、72 或 168 小时"}
	}
	switch hours {
	case 24, 48, 72, 168:
		return hours, nil
	default:
		return 0, &ValidationError{Message: "查看窗口仅支持 24、48、72 或 168 小时"}
	}
}

func buildVisitSummaryFromData(
	now time.Time,
	windowHours int,
	loc *time.Location,
	windowHealths []HealthRecord,
	feedings []FeedingRecord,
	cares []CareRecord,
	latestWeightKg *float64,
	latestWeightAt *string,
) *VisitSummary {
	loc = timeutil.OrDefaultLocation(loc)
	windowStart := now.Add(-time.Duration(windowHours) * time.Hour)

	temperatures := make([]VisitTemperatureItem, 0)
	medicines := make([]VisitMedicineItem, 0)
	var peakTempC *float64
	var peakTempAt *string
	feverCount := 0

	for _, rec := range windowHealths {
		ts, err := timeutil.ParseTimestamp(rec.RecordedAt)
		if err != nil || ts.Before(windowStart) {
			continue
		}
		switch rec.Subtype {
		case HealthSubtypeTemperature:
			if rec.TemperatureC == nil {
				continue
			}
			temp := *rec.TemperatureC
			temperatures = append(temperatures, VisitTemperatureItem{
				ID:           rec.ID,
				TemperatureC: temp,
				RecordedAt:   rec.RecordedAt,
				Note:         rec.Note,
			})
			if temp >= feverThresholdC {
				feverCount++
			}
			// 相同最高体温时保留最近一次测量时刻（无论输入切片顺序如何）。
			if peakTempC == nil || temp > *peakTempC || (temp == *peakTempC && (peakTempAt == nil || rec.RecordedAt >= *peakTempAt)) {
				v := temp
				t := rec.RecordedAt
				peakTempC = &v
				peakTempAt = &t
			}
		case HealthSubtypeMedicine:
			if rec.MedicineName == nil {
				continue
			}
			medicines = append(medicines, VisitMedicineItem{
				ID:             rec.ID,
				MedicineName:   *rec.MedicineName,
				MedicineDosage: rec.MedicineDosage,
				RecordedAt:     rec.RecordedAt,
				Note:           rec.Note,
			})
		}
	}

	// medicines 显式按时间倒序排列（同时间戳按 ID 倒序），确保分组始终命中最新一次给药。
	sort.SliceStable(medicines, func(i, j int) bool {
		if medicines[i].RecordedAt == medicines[j].RecordedAt {
			return medicines[i].ID > medicines[j].ID
		}
		return medicines[i].RecordedAt > medicines[j].RecordedAt
	})

	latestOrder := make([]string, 0)
	latestByKey := make(map[string]*VisitMedicineLatest)
	for _, med := range medicines {
		key := strings.ToLower(strings.TrimSpace(med.MedicineName))
		if key == "" {
			continue
		}
		if existing, ok := latestByKey[key]; ok {
			existing.DoseCount++
			continue
		}
		elapsedMin := 0
		if takenAt, err := timeutil.ParseTimestamp(med.RecordedAt); err == nil {
			elapsedMin = max(0, int(now.Sub(takenAt).Minutes()))
		}
		latestOrder = append(latestOrder, key)
		latestByKey[key] = &VisitMedicineLatest{
			MedicineName: med.MedicineName,
			LastDosage:   med.MedicineDosage,
			LastTakenAt:  med.RecordedAt,
			ElapsedMin:   elapsedMin,
			DoseCount:    1,
		}
	}
	medicineLatest := make([]VisitMedicineLatest, 0, len(latestOrder))
	for _, key := range latestOrder {
		medicineLatest = append(medicineLatest, *latestByKey[key])
	}

	// 近 3 个本地自然日（今天、昨天、前天倒序）摄入与排泄汇总。
	localNow := now.In(loc)
	todayKey := localNow.Format(timeutil.DateLayout)
	yesterdayKey := localNow.AddDate(0, 0, -1).Format(timeutil.DateLayout)
	twoDaysAgoKey := localNow.AddDate(0, 0, -2).Format(timeutil.DateLayout)
	dayKeys := []string{todayKey, yesterdayKey, twoDaysAgoKey}

	feedingSums := make(map[string]FeedingDailySummary, 3)
	for _, f := range feedings {
		ts, err := timeutil.ParseTimestamp(f.RecordedAt)
		if err != nil {
			continue
		}
		key := timeutil.LocalDateKey(ts, loc)
		sum := feedingSums[key]
		accumulateFeedingSummary(&sum, f)
		feedingSums[key] = sum
	}

	careSums := make(map[string]CareDailySummary, 3)
	wateryCounts := make(map[string]int, 3)
	abnormalCounts := make(map[string]int, 3)
	for _, c := range cares {
		ts, err := timeutil.ParseTimestamp(c.RecordedAt)
		if err != nil {
			continue
		}
		key := timeutil.LocalDateKey(ts, loc)
		sum := careSums[key]
		accumulateCareSummary(&sum, c)
		careSums[key] = sum
		if c.Subtype == CareSubtypeDiaper && c.DiaperKind != nil && (*c.DiaperKind == DiaperKindPoop || *c.DiaperKind == DiaperKindBoth) {
			if c.StoolConsistency != nil && *c.StoolConsistency == StoolConsistencyWatery {
				wateryCounts[key]++
			}
			if c.StoolColor != nil && *c.StoolColor == StoolColorAbnormal {
				abnormalCounts[key]++
			}
		}
	}

	dailyIntake := make([]VisitDailyIntake, 0, 3)
	for _, key := range dayKeys {
		fSum := feedingSums[key]
		cSum := careSums[key]
		dailyIntake = append(dailyIntake, VisitDailyIntake{
			Date:               key,
			TotalML:            fSum.TotalML,
			DirectBreastCount:  fSum.DirectBreastCount,
			SolidCount:         fSum.SolidCount,
			PeeCount:           cSum.PeeCount,
			PoopCount:          cSum.PoopCount,
			WateryPoopCount:    wateryCounts[key],
			AbnormalStoolCount: abnormalCounts[key],
		})
	}

	// 确保体温严格按时间升序（同一时间戳按 ID 升序）。
	sort.SliceStable(temperatures, func(i, j int) bool {
		if temperatures[i].RecordedAt == temperatures[j].RecordedAt {
			return temperatures[i].ID < temperatures[j].ID
		}
		return temperatures[i].RecordedAt < temperatures[j].RecordedAt
	})

	return &VisitSummary{
		WindowHours:    windowHours,
		GeneratedAt:    timeutil.FormatUTC(now),
		LatestWeightKg: latestWeightKg,
		LatestWeightAt: latestWeightAt,
		PeakTempC:      peakTempC,
		PeakTempAt:     peakTempAt,
		FeverCount:     feverCount,
		Temperatures:   temperatures,
		Medicines:      medicines,
		MedicineLatest: medicineLatest,
		DailyIntake:    dailyIntake,
	}
}

// BuildVisitSummary 汇总指定宝宝近期体温、用药间隔、近 3 日奶量与排泄及最新体重，供就诊前快速出示与打印。
func (s *Store) BuildVisitSummary(
	ctx context.Context,
	babyID int64,
	hoursRaw string,
	loc *time.Location,
	birthWeightKg *float64,
) (*VisitSummary, error) {
	hours, err := parseVisitSummaryHours(hoursRaw)
	if err != nil {
		return nil, err
	}
	loc = timeutil.OrDefaultLocation(loc)
	now := s.now()

	windowStart := now.Add(-time.Duration(hours) * time.Hour)
	localNow := now.In(loc)
	todayStart, _ := time.ParseInLocation(timeutil.DateLayout, localNow.Format(timeutil.DateLayout), loc)
	day3Start := todayStart.AddDate(0, 0, -2)
	todayEnd := todayStart.AddDate(0, 0, 1)
	if now.Add(timeutil.MaxFutureSkew + time.Second).After(todayEnd) {
		todayEnd = now.Add(timeutil.MaxFutureSkew + time.Second)
	}

	healthSnap, err := s.ReadWindow(ctx, babyID, WindowQuery{
		Start:      windowStart,
		End:        todayEnd,
		Categories: []WindowCategory{WindowCategoryHealth},
	})
	if err != nil {
		return nil, err
	}

	careSnap, err := s.ReadWindow(ctx, babyID, WindowQuery{
		Start:      day3Start,
		End:        todayEnd,
		Categories: []WindowCategory{WindowCategoryFeeding, WindowCategoryCare},
	})
	if err != nil {
		return nil, err
	}

	var latestWeightKg *float64
	var latestWeightAt *string
	if weightRec, err := s.latestGrowthMetric(ctx, babyID, growthMetricWeight); err != nil {
		return nil, err
	} else if weightRec != nil && weightRec.WeightKg != nil {
		v := *weightRec.WeightKg
		ts := weightRec.RecordedAt
		latestWeightKg = &v
		latestWeightAt = &ts
	} else if birthWeightKg != nil {
		v := *birthWeightKg
		latestWeightKg = &v
	}

	return buildVisitSummaryFromData(
		now,
		hours,
		loc,
		healthSnap.Healths,
		careSnap.Feedings,
		careSnap.Cares,
		latestWeightKg,
		latestWeightAt,
	), nil
}
