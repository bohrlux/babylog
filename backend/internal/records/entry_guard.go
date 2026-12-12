package records

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

const (
	// EntryGuardCode 为 Entry Guard 命中软确认拦截时的稳定机器错误码，供前端按 409 + code 精准分流。
	EntryGuardCode = "ENTRY_GUARD_WARNING"

	// Entry Guard 告警类型常量。
	EntryGuardKindNearDuplicate  = "near_duplicate"
	EntryGuardKindSleepOverlap   = "sleep_overlap"
	EntryGuardKindNumericOutlier = "numeric_outlier"

	// Entry Guard 数值离群指标、方向与单位常量。
	EntryGuardMetricAmountML          = "amount_ml"
	EntryGuardMetricBreastDurationMin = "breast_duration_min"
	EntryGuardMetricSleepDurationMin  = "sleep_duration_min"
	EntryGuardMetricTemperatureC      = "temperature_c"

	EntryGuardDirectionLow  = "low"
	EntryGuardDirectionHigh = "high"

	EntryGuardUnitML      = "ml"
	EntryGuardUnitMin     = "min"
	EntryGuardUnitCelsius = "c"

	// Entry Guard 内置时间窗、匹配截断与离群统计基线参数。
	entryGuardDuplicateWindow   = 15 * time.Minute
	entryGuardMaxMatches        = 3
	entryGuardHistoryLimit      = 30
	entryGuardMinHistorySamples = 5

	milkOutlierMinML          = 10
	milkOutlierColdStartMaxML = 300
	milkOutlierAbsMaxML       = 350.0
	milkOutlierMedianFactor   = 2.0
	milkOutlierMedianOffsetML = 80.0

	breastOutlierMinMaxMin    = 60.0
	breastOutlierMedianFactor = 2.5

	napOutlierMinMin   = 5
	napOutlierMaxMin   = 240
	nightOutlierMinMin = 30
	nightOutlierMaxMin = 900

	tempOutlierMinC = 35.5
	tempOutlierMaxC = 40.5

	defaultEntryGuardMessage = "检测到疑似重复或数值异常，请确认是否仍要保存"
)

// WriteOptions 控制日常记录单条与批量写入的可选守卫行为（默认启用 Entry Guard）。
type WriteOptions struct {
	Force bool
}

// EntryGuardError 表示记录已通过硬校验但命中 Entry Guard 软确认提醒，映射为 HTTP 409。
type EntryGuardError struct {
	Warnings []EntryGuardWarning
}

// Error 实现内置 error 接口，返回面向前端与接口调用方的中文摘要文案。
func (e *EntryGuardError) Error() string {
	return defaultEntryGuardMessage
}

// EntryGuardMatch 描述命中的单条已有记录或同批次内重复条目摘要。
// 时间字段统一输出 UTC RFC3339，由前端按浏览器时区格式化，避免服务端写死本地时钟文案。
type EntryGuardMatch struct {
	ID         int64  `json:"id,omitempty"`
	IntraBatch bool   `json:"intra_batch,omitempty"`
	RecordedAt string `json:"recorded_at,omitempty"`
	DeltaMin   *int   `json:"delta_min,omitempty"`
	StartedAt  string `json:"started_at,omitempty"`
	EndedAt    string `json:"ended_at,omitempty"`
	OverlapMin *int   `json:"overlap_min,omitempty"`
	Summary    string `json:"summary"`
}

// EntryGuardWarning 描述单条 Entry Guard 软确认告警（近时疑似重复、睡眠区间重叠或数值离群）。
type EntryGuardWarning struct {
	Kind           string            `json:"kind"`
	Category       string            `json:"category"`
	ItemLabel      string            `json:"item_label"`
	ItemIndex      *int              `json:"item_index,omitempty"`
	Matches        []EntryGuardMatch `json:"matches,omitempty"`
	TotalMatches   int               `json:"total_matches,omitempty"`
	Metric         string            `json:"metric,omitempty"`
	Direction      string            `json:"direction,omitempty"`
	Value          *float64          `json:"value,omitempty"`
	Unit           string            `json:"unit,omitempty"`
	BaselineMedian *float64          `json:"baseline_median,omitempty"`
	SampleCount    int               `json:"sample_count,omitempty"`
	Threshold      *float64          `json:"threshold,omitempty"`
}

func normalizeGuardText(p *string) string {
	return normalizeTextKey(derefStr(p))
}

func equalIntPtr(a, b *int) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func equalFloatPtr(a, b *float64) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// --- 领域中文摘要构建（不含时区相关钟点） ---

func breastSideLabelCN(side *string) string {
	switch derefStr(side) {
	case BreastSideLeft:
		return "左侧"
	case BreastSideRight:
		return "右侧"
	case BreastSideBoth:
		return "双侧"
	default:
		return ""
	}
}

func formatFeedingSummary(in FeedingInput) string {
	switch in.Subtype {
	case FeedingSubtypeFormula:
		if in.AmountML != nil {
			return fmt.Sprintf("配方奶 %d ml", *in.AmountML)
		}
		return "配方奶"
	case FeedingSubtypeBreast:
		switch derefStr(in.FeedingMode) {
		case FeedingModeBottle:
			if in.AmountML != nil {
				return fmt.Sprintf("瓶喂母乳 %d ml", *in.AmountML)
			}
			return "瓶喂母乳"
		case FeedingModeDirect:
			side := breastSideLabelCN(in.BreastSide)
			if in.DurationMin != nil {
				return fmt.Sprintf("亲喂%s %d 分钟", side, *in.DurationMin)
			}
			return "亲喂" + side
		}
		return "母乳"
	case FeedingSubtypeSolid:
		if food := strings.TrimSpace(derefStr(in.SolidFood)); food != "" {
			return "辅食 " + food
		}
		return "辅食"
	default:
		return "喂养"
	}
}

func feedingRecordToInput(r FeedingRecord) FeedingInput {
	return FeedingInput{
		Subtype:     r.Subtype,
		FeedingMode: r.FeedingMode,
		BreastSide:  r.BreastSide,
		AmountML:    r.AmountML,
		DurationMin: r.DurationMin,
		SolidFood:   r.SolidFood,
		SolidAmount: r.SolidAmount,
		Acceptance:  r.Acceptance,
		RecordedAt:  r.RecordedAt,
		Note:        r.Note,
	}
}

func formatSleepSummary(subtype string) string {
	switch subtype {
	case SleepSubtypeNight:
		return "夜间整觉"
	default:
		return "白天小睡"
	}
}

func formatCareSummary(in CareInput) string {
	switch in.Subtype {
	case CareSubtypeDiaper:
		switch derefStr(in.DiaperKind) {
		case DiaperKindPee:
			return "嘘嘘"
		case DiaperKindPoop:
			return "便便"
		case DiaperKindBoth:
			return "嘘嘘 + 便便"
		default:
			return "换尿布"
		}
	case CareSubtypeBath:
		return "洗澡"
	case CareSubtypeOther:
		if title := strings.TrimSpace(derefStr(in.CareTitle)); title != "" {
			return title
		}
		return "其他护理"
	default:
		return "护理"
	}
}

func careRecordToInput(r CareRecord) CareInput {
	return CareInput{
		Subtype:          r.Subtype,
		DiaperKind:       r.DiaperKind,
		StoolConsistency: r.StoolConsistency,
		StoolColor:       r.StoolColor,
		CareTitle:        r.CareTitle,
		RecordedAt:       r.RecordedAt,
		Note:             r.Note,
	}
}

func formatHealthSummary(in HealthInput) string {
	switch in.Subtype {
	case HealthSubtypeTemperature:
		if in.TemperatureC != nil {
			return fmt.Sprintf("体温 %.1f ℃", *in.TemperatureC)
		}
		return "体温"
	case HealthSubtypeMedicine:
		if name := strings.TrimSpace(derefStr(in.MedicineName)); name != "" {
			return name
		}
		return "用药"
	default:
		return "健康记录"
	}
}

func healthRecordToInput(r HealthRecord) HealthInput {
	return HealthInput{
		Subtype:        r.Subtype,
		TemperatureC:   r.TemperatureC,
		MedicineName:   r.MedicineName,
		MedicineDosage: r.MedicineDosage,
		WeightKg:       r.WeightKg,
		HeightCm:       r.HeightCm,
		HeadCm:         r.HeadCm,
		ToothNote:      r.ToothNote,
		RecordedAt:     r.RecordedAt,
		Note:           r.Note,
	}
}

// --- 纯函数相似与例外判定矩阵 ---

// isFeedingDuplicateClass 判断两条喂养记录是否属于同一疑似重复类别：
// 跨形态组合（亲喂↔配方奶、亲喂↔瓶喂母乳、瓶喂母乳↔配方奶、辅食↔奶类）与异名辅食均放行；
// 亲喂左右换侧仍归为同类，以防止首页自适应换侧一键直记被误连点穿透。
func isFeedingDuplicateClass(a, b FeedingInput) bool {
	if a.Subtype != b.Subtype {
		return false
	}
	switch a.Subtype {
	case FeedingSubtypeFormula:
		return true
	case FeedingSubtypeBreast:
		modeA := derefStr(a.FeedingMode)
		return modeA != "" && modeA == derefStr(b.FeedingMode)
	case FeedingSubtypeSolid:
		foodA := normalizeGuardText(a.SolidFood)
		return foodA != "" && foodA == normalizeGuardText(b.SolidFood)
	default:
		return false
	}
}

// isCareDuplicateClass 判断两条护理记录是否构成疑似重复：
// 尿布按排泄类型交集判定（纯嘘嘘与纯便便互为例外，`both` 与任意尿布均冲突）；
// 洗澡同窗冲突；自定义护理仅同名标题（去空白、忽略大小写）冲突。
func isCareDuplicateClass(a, b CareInput) bool {
	if a.Subtype != b.Subtype {
		return false
	}
	switch a.Subtype {
	case CareSubtypeDiaper:
		kindA := derefStr(a.DiaperKind)
		kindB := derefStr(b.DiaperKind)
		aPee := kindA == DiaperKindPee || kindA == DiaperKindBoth
		aPoop := kindA == DiaperKindPoop || kindA == DiaperKindBoth
		bPee := kindB == DiaperKindPee || kindB == DiaperKindBoth
		bPoop := kindB == DiaperKindPoop || kindB == DiaperKindBoth
		return (aPee && bPee) || (aPoop && bPoop)
	case CareSubtypeBath:
		return true
	case CareSubtypeOther:
		titleA := normalizeGuardText(a.CareTitle)
		return titleA != "" && titleA == normalizeGuardText(b.CareTitle)
	default:
		return false
	}
}

// isHealthDuplicateClass 判断两条健康记录是否构成疑似重复；
// 生长发育（growth / teeth）不在 Entry Guard 范围内，始终返回 false。
func isHealthDuplicateClass(a, b HealthInput) bool {
	if a.Subtype != b.Subtype {
		return false
	}
	switch a.Subtype {
	case HealthSubtypeTemperature:
		return true
	case HealthSubtypeMedicine:
		nameA := normalizeGuardText(a.MedicineName)
		return nameA != "" && nameA == normalizeGuardText(b.MedicineName)
	default:
		return false
	}
}

// pointCandidate 表示参与近时重复距离排序的候选条目（统一承接库内记录与同批次条目）。
type pointCandidate struct {
	id         int64
	intraBatch bool
	recordedAt string
	ts         time.Time
	summary    string
}

type scoredPointMatch struct {
	match   EntryGuardMatch
	absDiff time.Duration
}

// buildNearDuplicateWarning 在候选列表中筛选落入 ±15 分钟（含边界）的近时重复项，
// 按时间差由近到远排序并截断至前 3 条，同时保留完整命中总数与带符号分钟差（existing - incoming）。
func buildNearDuplicateWarning(
	category, itemLabel string,
	itemIndex *int,
	incomingTime time.Time,
	candidates []pointCandidate,
) *EntryGuardWarning {
	scored := make([]scoredPointMatch, 0, len(candidates))
	for _, cand := range candidates {
		diff := cand.ts.Sub(incomingTime)
		absDiff := diff
		if absDiff < 0 {
			absDiff = -absDiff
		}
		if absDiff > entryGuardDuplicateWindow {
			continue
		}
		deltaMin := int(math.Round(diff.Minutes()))
		scored = append(scored, scoredPointMatch{
			absDiff: absDiff,
			match: EntryGuardMatch{
				ID:         cand.id,
				IntraBatch: cand.intraBatch,
				RecordedAt: cand.recordedAt,
				DeltaMin:   intPtrVal(deltaMin),
				Summary:    cand.summary,
			},
		})
	}
	if len(scored) == 0 {
		return nil
	}

	sort.Slice(scored, func(i, j int) bool {
		if scored[i].absDiff != scored[j].absDiff {
			return scored[i].absDiff < scored[j].absDiff
		}
		if scored[i].match.IntraBatch != scored[j].match.IntraBatch {
			return !scored[i].match.IntraBatch
		}
		return scored[i].match.ID > scored[j].match.ID
	})

	total := len(scored)
	limit := min(total, entryGuardMaxMatches)
	matches := make([]EntryGuardMatch, 0, limit)
	for i := range limit {
		matches = append(matches, scored[i].match)
	}
	return &EntryGuardWarning{
		Kind:         EntryGuardKindNearDuplicate,
		Category:     category,
		ItemLabel:    itemLabel,
		ItemIndex:    itemIndex,
		Matches:      matches,
		TotalMatches: total,
	}
}

// computeSleepOverlapMin 判断两个睡眠区间是否严格重叠（端点正好相接不算重叠），并返回四舍五入后至少 1 分钟的重叠时长。
func computeSleepOverlapMin(aStart, aEnd, bStart, bEnd time.Time) (int, time.Duration, bool) {
	if !aStart.Before(bEnd) || !aEnd.After(bStart) {
		return 0, 0, false
	}
	ovStart := aStart
	if bStart.After(ovStart) {
		ovStart = bStart
	}
	ovEnd := aEnd
	if bEnd.Before(ovEnd) {
		ovEnd = bEnd
	}
	ovDur := ovEnd.Sub(ovStart)
	ovMin := max(int(math.Round(ovDur.Minutes())), 1)
	return ovMin, ovDur, true
}

type scoredSleepMatch struct {
	match EntryGuardMatch
	ovDur time.Duration
}

// buildSleepOverlapWarning 在候选睡眠记录中找出与待写入区间严格重叠的记录，按重叠时长降序截断前 3 条。
func buildSleepOverlapWarning(in SleepInput, incomingStart, incomingEnd time.Time, existing []SleepRecord) *EntryGuardWarning {
	scored := make([]scoredSleepMatch, 0, len(existing))
	for _, rec := range existing {
		st, err1 := timeutil.ParseTimestamp(rec.StartedAt)
		et, err2 := timeutil.ParseTimestamp(rec.EndedAt)
		if err1 != nil || err2 != nil {
			continue
		}
		ovMin, ovDur, ok := computeSleepOverlapMin(incomingStart, incomingEnd, st, et)
		if !ok {
			continue
		}
		scored = append(scored, scoredSleepMatch{
			ovDur: ovDur,
			match: EntryGuardMatch{
				ID:         rec.ID,
				StartedAt:  rec.StartedAt,
				EndedAt:    rec.EndedAt,
				OverlapMin: intPtrVal(ovMin),
				Summary:    formatSleepSummary(rec.Subtype),
			},
		})
	}
	if len(scored) == 0 {
		return nil
	}

	sort.Slice(scored, func(i, j int) bool {
		if scored[i].ovDur != scored[j].ovDur {
			return scored[i].ovDur > scored[j].ovDur
		}
		return scored[i].match.ID > scored[j].match.ID
	})

	total := len(scored)
	limit := min(total, entryGuardMaxMatches)
	matches := make([]EntryGuardMatch, 0, limit)
	for i := range limit {
		matches = append(matches, scored[i].match)
	}
	return &EntryGuardWarning{
		Kind:         EntryGuardKindSleepOverlap,
		Category:     string(WindowCategorySleep),
		ItemLabel:    formatSleepSummary(in.Subtype),
		Matches:      matches,
		TotalMatches: total,
	}
}

// --- 纯函数数值离群引擎 ---

// computeFloatMedian 计算整型样本的精确中位数（偶数个样本取中间两数均值），拷贝切片以避免原地修改调用方输入。
func computeFloatMedian(values []int) float64 {
	sorted := append([]int(nil), values...)
	sort.Ints(sorted)
	mid := len(sorted) / 2
	if len(sorted)%2 == 0 {
		return float64(sorted[mid-1]+sorted[mid]) / 2.0
	}
	return float64(sorted[mid])
}

// evaluateMilkOutlier 结合宝宝近期奶量中位数基线与绝对兜底边界判定单次瓶喂奶量是否离群。
// 对偏低值保持克制（仅 `< 10 ml` 拦截漏打一位数字），避免混合喂养 20–30 ml 补喂误报。
func evaluateMilkOutlier(itemLabel string, itemIndex *int, amountML int, historyML []int) *EntryGuardWarning {
	val := float64(amountML)
	if amountML < milkOutlierMinML {
		return &EntryGuardWarning{
			Kind:      EntryGuardKindNumericOutlier,
			Category:  string(WindowCategoryFeeding),
			ItemLabel: itemLabel,
			ItemIndex: itemIndex,
			Metric:    EntryGuardMetricAmountML,
			Direction: EntryGuardDirectionLow,
			Value:     floatPtrVal(val),
			Unit:      EntryGuardUnitML,
			Threshold: floatPtrVal(milkOutlierMinML),
		}
	}

	if len(historyML) >= entryGuardMinHistorySamples {
		med := computeFloatMedian(historyML)
		limit := math.Min(milkOutlierAbsMaxML, math.Max(milkOutlierMedianFactor*med, med+milkOutlierMedianOffsetML))
		if val > limit {
			return &EntryGuardWarning{
				Kind:           EntryGuardKindNumericOutlier,
				Category:       string(WindowCategoryFeeding),
				ItemLabel:      itemLabel,
				ItemIndex:      itemIndex,
				Metric:         EntryGuardMetricAmountML,
				Direction:      EntryGuardDirectionHigh,
				Value:          floatPtrVal(val),
				Unit:           EntryGuardUnitML,
				BaselineMedian: floatPtrVal(med),
				SampleCount:    len(historyML),
				Threshold:      floatPtrVal(limit),
			}
		}
		return nil
	}

	if amountML > milkOutlierColdStartMaxML {
		return &EntryGuardWarning{
			Kind:      EntryGuardKindNumericOutlier,
			Category:  string(WindowCategoryFeeding),
			ItemLabel: itemLabel,
			ItemIndex: itemIndex,
			Metric:    EntryGuardMetricAmountML,
			Direction: EntryGuardDirectionHigh,
			Value:     floatPtrVal(val),
			Unit:      EntryGuardUnitML,
			Threshold: floatPtrVal(milkOutlierColdStartMaxML),
		}
	}
	return nil
}

// evaluateDirectBreastOutlier 判定亲喂时长是否异常偏长（允许短时安抚奶，不设下界告警）。
func evaluateDirectBreastOutlier(itemLabel string, itemIndex *int, durationMin int, historyMin []int) *EntryGuardWarning {
	val := float64(durationMin)
	if len(historyMin) >= entryGuardMinHistorySamples {
		med := computeFloatMedian(historyMin)
		limit := math.Max(breastOutlierMedianFactor*med, breastOutlierMinMaxMin)
		if val > limit {
			return &EntryGuardWarning{
				Kind:           EntryGuardKindNumericOutlier,
				Category:       string(WindowCategoryFeeding),
				ItemLabel:      itemLabel,
				ItemIndex:      itemIndex,
				Metric:         EntryGuardMetricBreastDurationMin,
				Direction:      EntryGuardDirectionHigh,
				Value:          floatPtrVal(val),
				Unit:           EntryGuardUnitMin,
				BaselineMedian: floatPtrVal(med),
				SampleCount:    len(historyMin),
				Threshold:      floatPtrVal(limit),
			}
		}
		return nil
	}

	if val > breastOutlierMinMaxMin {
		return &EntryGuardWarning{
			Kind:      EntryGuardKindNumericOutlier,
			Category:  string(WindowCategoryFeeding),
			ItemLabel: itemLabel,
			ItemIndex: itemIndex,
			Metric:    EntryGuardMetricBreastDurationMin,
			Direction: EntryGuardDirectionHigh,
			Value:     floatPtrVal(val),
			Unit:      EntryGuardUnitMin,
			Threshold: floatPtrVal(breastOutlierMinMaxMin),
		}
	}
	return nil
}

// evaluateSleepOutlier 针对白天小睡（5–240 分钟）与夜间整觉（30–900 分钟）识别跨天或 AM/PM 误选导致的异常时长。
func evaluateSleepOutlier(subtype string, durationMin int) *EntryGuardWarning {
	var minBound, maxBound int
	switch subtype {
	case SleepSubtypeNap:
		minBound, maxBound = napOutlierMinMin, napOutlierMaxMin
	case SleepSubtypeNight:
		minBound, maxBound = nightOutlierMinMin, nightOutlierMaxMin
	default:
		return nil
	}

	val := float64(durationMin)
	if durationMin < minBound {
		return &EntryGuardWarning{
			Kind:      EntryGuardKindNumericOutlier,
			Category:  string(WindowCategorySleep),
			ItemLabel: formatSleepSummary(subtype),
			Metric:    EntryGuardMetricSleepDurationMin,
			Direction: EntryGuardDirectionLow,
			Value:     floatPtrVal(val),
			Unit:      EntryGuardUnitMin,
			Threshold: floatPtrVal(float64(minBound)),
		}
	}
	if durationMin > maxBound {
		return &EntryGuardWarning{
			Kind:      EntryGuardKindNumericOutlier,
			Category:  string(WindowCategorySleep),
			ItemLabel: formatSleepSummary(subtype),
			Metric:    EntryGuardMetricSleepDurationMin,
			Direction: EntryGuardDirectionHigh,
			Value:     floatPtrVal(val),
			Unit:      EntryGuardUnitMin,
			Threshold: floatPtrVal(float64(maxBound)),
		}
	}
	return nil
}

// evaluateTemperatureOutlier 仅对极端生理边界（< 35.5 ℃ 或 >= 40.5 ℃）提醒核对，避免把正常发烧误报为手滑。
func evaluateTemperatureOutlier(itemLabel string, tempC float64) *EntryGuardWarning {
	if tempC < tempOutlierMinC {
		return &EntryGuardWarning{
			Kind:      EntryGuardKindNumericOutlier,
			Category:  string(WindowCategoryHealth),
			ItemLabel: itemLabel,
			Metric:    EntryGuardMetricTemperatureC,
			Direction: EntryGuardDirectionLow,
			Value:     floatPtrVal(tempC),
			Unit:      EntryGuardUnitCelsius,
			Threshold: floatPtrVal(tempOutlierMinC),
		}
	}
	if tempC >= tempOutlierMaxC {
		return &EntryGuardWarning{
			Kind:      EntryGuardKindNumericOutlier,
			Category:  string(WindowCategoryHealth),
			ItemLabel: itemLabel,
			Metric:    EntryGuardMetricTemperatureC,
			Direction: EntryGuardDirectionHigh,
			Value:     floatPtrVal(tempC),
			Unit:      EntryGuardUnitCelsius,
			Threshold: floatPtrVal(tempOutlierMaxC),
		}
	}
	return nil
}

// --- 编辑（PUT）脏字段作用域判定 ---
// 编辑既有记录时仅在对应检测维度的关键字段实际变更时重跑守卫，避免家长仅为已确认放行的记录
// 补充备注、便便性状/颜色、辅食份量/接受度或药品剂量时被反复弹窗打扰。

// feedingEditGuardScope 判定喂养编辑需触发的守卫维度：
// 亲喂侧别（breast_side）虽与左右跨侧同属疑似重复类，但改侧常用于纠错，仍将其纳入 checkDup 变更集合，
// 以便家长修正侧别时能重新核对邻近亲喂；note / solid_amount / acceptance 变更不触发任一维度。
func feedingEditGuardScope(old FeedingRecord, clean FeedingInput) (checkDup, checkOutlier bool) {
	checkDup = old.RecordedAt != clean.RecordedAt ||
		old.Subtype != clean.Subtype ||
		derefStr(old.FeedingMode) != derefStr(clean.FeedingMode) ||
		derefStr(old.BreastSide) != derefStr(clean.BreastSide) ||
		normalizeGuardText(old.SolidFood) != normalizeGuardText(clean.SolidFood)
	checkOutlier = old.Subtype != clean.Subtype ||
		derefStr(old.FeedingMode) != derefStr(clean.FeedingMode) ||
		!equalIntPtr(old.AmountML, clean.AmountML) ||
		!equalIntPtr(old.DurationMin, clean.DurationMin)
	return checkDup, checkOutlier
}

// sleepEditGuardScope 判定睡眠编辑需触发的守卫维度：仅改备注跳过，改子类型（nap/night）因上下限不同需重跑时长离群。
func sleepEditGuardScope(old SleepRecord, clean SleepInput, newDurationMin int) (checkOverlap, checkOutlier bool) {
	checkOverlap = old.StartedAt != clean.StartedAt || old.EndedAt != clean.EndedAt
	checkOutlier = old.Subtype != clean.Subtype || old.DurationMin != newDurationMin || checkOverlap
	return checkOverlap, checkOutlier
}

// careEditGuardScope 判定护理编辑是否需要重跑近时重复守卫（便便性状、颜色与备注变更跳过）。
func careEditGuardScope(old CareRecord, clean CareInput) bool {
	return old.RecordedAt != clean.RecordedAt ||
		old.Subtype != clean.Subtype ||
		derefStr(old.DiaperKind) != derefStr(clean.DiaperKind) ||
		normalizeGuardText(old.CareTitle) != normalizeGuardText(clean.CareTitle)
}

// healthEditGuardScope 判定健康编辑需触发的守卫维度（药品剂量与备注变更跳过，growth / teeth 全量跳过）。
func healthEditGuardScope(old HealthRecord, clean HealthInput) (checkDup, checkOutlier bool) {
	if clean.Subtype != HealthSubtypeTemperature && clean.Subtype != HealthSubtypeMedicine {
		return false, false
	}
	checkDup = old.RecordedAt != clean.RecordedAt ||
		old.Subtype != clean.Subtype ||
		normalizeGuardText(old.MedicineName) != normalizeGuardText(clean.MedicineName)
	checkOutlier = clean.Subtype == HealthSubtypeTemperature &&
		(old.Subtype != clean.Subtype || !equalFloatPtr(old.TemperatureC, clean.TemperatureC))
	return checkDup, checkOutlier
}

// --- 事务内持久化查询适配器（严格限定 baby_id 且编辑时排除自身） ---

func queryRecentMilkHistoryTx(tx *gorm.DB, babyID, excludeID int64) ([]int, error) {
	var rows []FeedingRecord
	q := tx.Select("amount_ml").
		Where("baby_id = ? AND amount_ml IS NOT NULL AND amount_ml > 0", babyID)
	if excludeID > 0 {
		q = q.Where("id <> ?", excludeID)
	}
	if err := q.Order("recorded_at DESC, id DESC").Limit(entryGuardHistoryLimit).Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]int, 0, len(rows))
	for _, r := range rows {
		if r.AmountML != nil && *r.AmountML > 0 {
			out = append(out, *r.AmountML)
		}
	}
	return out, nil
}

func queryRecentDirectBreastHistoryTx(tx *gorm.DB, babyID, excludeID int64) ([]int, error) {
	var rows []FeedingRecord
	q := tx.Select("duration_min").
		Where("baby_id = ? AND subtype = ? AND feeding_mode = ? AND duration_min IS NOT NULL AND duration_min > 0",
			babyID, FeedingSubtypeBreast, FeedingModeDirect)
	if excludeID > 0 {
		q = q.Where("id <> ?", excludeID)
	}
	if err := q.Order("recorded_at DESC, id DESC").Limit(entryGuardHistoryLimit).Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]int, 0, len(rows))
	for _, r := range rows {
		if r.DurationMin != nil && *r.DurationMin > 0 {
			out = append(out, *r.DurationMin)
		}
	}
	return out, nil
}

func queryFeedingWindowTx(tx *gorm.DB, babyID, excludeID int64, center time.Time) ([]FeedingRecord, error) {
	winStart := timeutil.FormatUTC(center.Add(-entryGuardDuplicateWindow))
	winEnd := timeutil.FormatUTC(center.Add(entryGuardDuplicateWindow))
	var rows []FeedingRecord
	q := tx.Where("baby_id = ? AND recorded_at >= ? AND recorded_at <= ?", babyID, winStart, winEnd)
	if excludeID > 0 {
		q = q.Where("id <> ?", excludeID)
	}
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func queryCareWindowTx(tx *gorm.DB, babyID, excludeID int64, center time.Time) ([]CareRecord, error) {
	winStart := timeutil.FormatUTC(center.Add(-entryGuardDuplicateWindow))
	winEnd := timeutil.FormatUTC(center.Add(entryGuardDuplicateWindow))
	var rows []CareRecord
	q := tx.Where("baby_id = ? AND recorded_at >= ? AND recorded_at <= ?", babyID, winStart, winEnd)
	if excludeID > 0 {
		q = q.Where("id <> ?", excludeID)
	}
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func queryHealthWindowTx(tx *gorm.DB, babyID, excludeID int64, subtype string, center time.Time) ([]HealthRecord, error) {
	winStart := timeutil.FormatUTC(center.Add(-entryGuardDuplicateWindow))
	winEnd := timeutil.FormatUTC(center.Add(entryGuardDuplicateWindow))
	var rows []HealthRecord
	q := tx.Where("baby_id = ? AND subtype = ? AND recorded_at >= ? AND recorded_at <= ?", babyID, subtype, winStart, winEnd)
	if excludeID > 0 {
		q = q.Where("id <> ?", excludeID)
	}
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func queryOverlappingSleepsTx(tx *gorm.DB, babyID, excludeID int64, startedAt, endedAt string) ([]SleepRecord, error) {
	var rows []SleepRecord
	q := tx.Where("baby_id = ? AND ended_at > ? AND started_at < ?", babyID, startedAt, endedAt)
	if excludeID > 0 {
		q = q.Where("id <> ?", excludeID)
	}
	if err := q.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// feedingGuardCheck 封装喂养记录 Entry Guard 事务内评估参数，避免长参数列表与批量/单条调用处的空指针噪声。
type feedingGuardCheck struct {
	babyID             int64
	excludeID          int64
	input              FeedingInput
	checkDup           bool
	checkOutlier       bool
	itemIndex          *int
	extraCandidates    []pointCandidate
	milkHistoryCache   *[]int
	breastHistoryCache *[]int
	// 批内同时间点喂养窗口缓存（仅以 RecordedAt 为键，依赖同批校验内 babyID 与 excludeID 恒定）。
	windowCache map[string][]FeedingRecord
}

// checkFeedingGuardTx 在写事务内评估单条喂养记录的近时重复与数值离群告警。
func checkFeedingGuardTx(tx *gorm.DB, req feedingGuardCheck) ([]EntryGuardWarning, error) {
	var warnings []EntryGuardWarning
	clean := req.input
	itemLabel := formatFeedingSummary(clean)

	if req.checkDup {
		ts, err := timeutil.ParseTimestamp(clean.RecordedAt)
		if err != nil {
			return nil, err
		}
		existing, ok := req.windowCache[clean.RecordedAt]
		if !ok {
			queried, queryErr := queryFeedingWindowTx(tx, req.babyID, req.excludeID, ts)
			if queryErr != nil {
				return nil, queryErr
			}
			existing = queried
			if req.windowCache != nil {
				req.windowCache[clean.RecordedAt] = queried
			}
		}
		candidates := make([]pointCandidate, 0, len(existing)+len(req.extraCandidates))
		for _, rec := range existing {
			recIn := feedingRecordToInput(rec)
			if !isFeedingDuplicateClass(clean, recIn) {
				continue
			}
			recTS, parseErr := timeutil.ParseTimestamp(rec.RecordedAt)
			if parseErr != nil {
				continue
			}
			candidates = append(candidates, pointCandidate{
				id:         rec.ID,
				recordedAt: rec.RecordedAt,
				ts:         recTS,
				summary:    formatFeedingSummary(recIn),
			})
		}
		candidates = append(candidates, req.extraCandidates...)
		if w := buildNearDuplicateWarning(string(WindowCategoryFeeding), itemLabel, req.itemIndex, ts, candidates); w != nil {
			warnings = append(warnings, *w)
		}
	}

	if req.checkOutlier {
		isBottleMilk := clean.Subtype == FeedingSubtypeFormula ||
			(clean.Subtype == FeedingSubtypeBreast && derefStr(clean.FeedingMode) == FeedingModeBottle)
		switch {
		case isBottleMilk && clean.AmountML != nil:
			history, err := loadOrFetchHistory(req.milkHistoryCache, func() ([]int, error) {
				return queryRecentMilkHistoryTx(tx, req.babyID, req.excludeID)
			})
			if err != nil {
				return nil, err
			}
			if w := evaluateMilkOutlier(itemLabel, req.itemIndex, *clean.AmountML, history); w != nil {
				warnings = append(warnings, *w)
			}
		case clean.Subtype == FeedingSubtypeBreast && derefStr(clean.FeedingMode) == FeedingModeDirect && clean.DurationMin != nil:
			history, err := loadOrFetchHistory(req.breastHistoryCache, func() ([]int, error) {
				return queryRecentDirectBreastHistoryTx(tx, req.babyID, req.excludeID)
			})
			if err != nil {
				return nil, err
			}
			if w := evaluateDirectBreastOutlier(itemLabel, req.itemIndex, *clean.DurationMin, history); w != nil {
				warnings = append(warnings, *w)
			}
		}
	}

	return warnings, nil
}

// loadOrFetchHistory 懒加载并缓存单次事务内共享的历史样本切片（用于批量写入避免重复查询同一历史基线）。
func loadOrFetchHistory(cache *[]int, fetcher func() ([]int, error)) ([]int, error) {
	if cache != nil && *cache != nil {
		return *cache, nil
	}
	values, err := fetcher()
	if err != nil {
		return nil, err
	}
	if cache != nil {
		// 使用非 nil 空切片标记“已查库且为空”，避免后续条目反复穿透查询。
		if values == nil {
			values = []int{}
		}
		*cache = values
	}
	return values, nil
}

func checkSleepGuardTx(
	tx *gorm.DB,
	babyID, excludeID int64,
	clean SleepInput,
	durationMin int,
	checkOverlap, checkOutlier bool,
) ([]EntryGuardWarning, error) {
	var warnings []EntryGuardWarning

	if checkOverlap {
		st, err := timeutil.ParseTimestamp(clean.StartedAt)
		if err != nil {
			return nil, err
		}
		et, err := timeutil.ParseTimestamp(clean.EndedAt)
		if err != nil {
			return nil, err
		}
		existing, err := queryOverlappingSleepsTx(tx, babyID, excludeID, clean.StartedAt, clean.EndedAt)
		if err != nil {
			return nil, err
		}
		if w := buildSleepOverlapWarning(clean, st, et, existing); w != nil {
			warnings = append(warnings, *w)
		}
	}

	if checkOutlier {
		if w := evaluateSleepOutlier(clean.Subtype, durationMin); w != nil {
			warnings = append(warnings, *w)
		}
	}

	return warnings, nil
}

func checkCareGuardTx(
	tx *gorm.DB,
	babyID, excludeID int64,
	clean CareInput,
	checkDup bool,
	itemIndex *int,
	extraCandidates []pointCandidate,
) ([]EntryGuardWarning, error) {
	if !checkDup {
		return nil, nil
	}
	ts, err := timeutil.ParseTimestamp(clean.RecordedAt)
	if err != nil {
		return nil, err
	}
	existing, err := queryCareWindowTx(tx, babyID, excludeID, ts)
	if err != nil {
		return nil, err
	}
	candidates := make([]pointCandidate, 0, len(existing)+len(extraCandidates))
	for _, rec := range existing {
		recIn := careRecordToInput(rec)
		if !isCareDuplicateClass(clean, recIn) {
			continue
		}
		recTS, parseErr := timeutil.ParseTimestamp(rec.RecordedAt)
		if parseErr != nil {
			continue
		}
		candidates = append(candidates, pointCandidate{
			id:         rec.ID,
			recordedAt: rec.RecordedAt,
			ts:         recTS,
			summary:    formatCareSummary(recIn),
		})
	}
	candidates = append(candidates, extraCandidates...)
	if w := buildNearDuplicateWarning(string(WindowCategoryCare), formatCareSummary(clean), itemIndex, ts, candidates); w != nil {
		return []EntryGuardWarning{*w}, nil
	}
	return nil, nil
}

func checkHealthGuardTx(
	tx *gorm.DB,
	babyID, excludeID int64,
	clean HealthInput,
	checkDup, checkOutlier bool,
) ([]EntryGuardWarning, error) {
	if clean.Subtype != HealthSubtypeTemperature && clean.Subtype != HealthSubtypeMedicine {
		return nil, nil
	}
	var warnings []EntryGuardWarning
	itemLabel := formatHealthSummary(clean)

	if checkDup {
		ts, err := timeutil.ParseTimestamp(clean.RecordedAt)
		if err != nil {
			return nil, err
		}
		existing, err := queryHealthWindowTx(tx, babyID, excludeID, clean.Subtype, ts)
		if err != nil {
			return nil, err
		}
		candidates := make([]pointCandidate, 0, len(existing))
		for _, rec := range existing {
			recIn := healthRecordToInput(rec)
			if !isHealthDuplicateClass(clean, recIn) {
				continue
			}
			recTS, parseErr := timeutil.ParseTimestamp(rec.RecordedAt)
			if parseErr != nil {
				continue
			}
			candidates = append(candidates, pointCandidate{
				id:         rec.ID,
				recordedAt: rec.RecordedAt,
				ts:         recTS,
				summary:    formatHealthSummary(recIn),
			})
		}
		if w := buildNearDuplicateWarning(string(WindowCategoryHealth), itemLabel, nil, ts, candidates); w != nil {
			warnings = append(warnings, *w)
		}
	}

	if checkOutlier && clean.Subtype == HealthSubtypeTemperature && clean.TemperatureC != nil {
		if w := evaluateTemperatureOutlier(itemLabel, *clean.TemperatureC); w != nil {
			warnings = append(warnings, *w)
		}
	}

	return warnings, nil
}

// checkBatchGuardTx 在批量写入事务内一次性评估所有喂养与护理条目的库内重复、批内互检与数值离群。
// 批内互检仅将先序条目（i < j）作为后序条目 j 的候选匹配，避免一对批内重复双向重复告警。
func checkBatchGuardTx(tx *gorm.DB, babyID int64, clean BatchCreateInput) ([]EntryGuardWarning, error) {
	var (
		warnings      []EntryGuardWarning
		milkHistory   []int
		breastHistory []int
	)
	// 批量补录单时间点通常共享同一 recorded_at（如亲喂 + 瓶喂母乳 + 配方奶），按时间戳缓存窗口查询减少重复读库。
	feedingWindowCache := make(map[string][]FeedingRecord, len(clean.Feedings))

	feedingTimes := make([]time.Time, len(clean.Feedings))
	for i, item := range clean.Feedings {
		ts, err := timeutil.ParseTimestamp(item.RecordedAt)
		if err != nil {
			return nil, err
		}
		feedingTimes[i] = ts

		var intraCandidates []pointCandidate
		for prevIdx := range i {
			prev := clean.Feedings[prevIdx]
			if !isFeedingDuplicateClass(item, prev) {
				continue
			}
			intraCandidates = append(intraCandidates, pointCandidate{
				intraBatch: true,
				recordedAt: prev.RecordedAt,
				ts:         feedingTimes[prevIdx],
				summary:    formatFeedingSummary(prev),
			})
		}

		ws, err := checkFeedingGuardTx(tx, feedingGuardCheck{
			babyID:             babyID,
			input:              item,
			checkDup:           true,
			checkOutlier:       true,
			itemIndex:          intPtrVal(i),
			extraCandidates:    intraCandidates,
			milkHistoryCache:   &milkHistory,
			breastHistoryCache: &breastHistory,
			windowCache:        feedingWindowCache,
		})
		if err != nil {
			return nil, err
		}
		warnings = append(warnings, ws...)
	}

	careTimes := make([]time.Time, len(clean.Cares))
	for i, item := range clean.Cares {
		ts, err := timeutil.ParseTimestamp(item.RecordedAt)
		if err != nil {
			return nil, err
		}
		careTimes[i] = ts

		var intraCandidates []pointCandidate
		for prevIdx := range i {
			prev := clean.Cares[prevIdx]
			if !isCareDuplicateClass(item, prev) {
				continue
			}
			intraCandidates = append(intraCandidates, pointCandidate{
				intraBatch: true,
				recordedAt: prev.RecordedAt,
				ts:         careTimes[prevIdx],
				summary:    formatCareSummary(prev),
			})
		}

		ws, err := checkCareGuardTx(
			tx, babyID, 0, item, true,
			intPtrVal(len(clean.Feedings)+i), intraCandidates,
		)
		if err != nil {
			return nil, err
		}
		warnings = append(warnings, ws...)
	}

	return warnings, nil
}
