package records

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

const (
	// 预测引擎统一回溯 30 天，时段相关性采用当前时刻前后 2 小时环形滚动窗口。
	predictLookbackDays     = 30
	predictWindowHalfMin    = 120
	predictMinHabitHits     = 3
	predictMinWindowShareN  = 3 // 60% 分子
	predictMinWindowShareD  = 5 // 60% 分母
	feverThresholdC         = 37.3
	feverMonitorWindow      = 24 * time.Hour
	crossDayActiveHorizon   = 14 * 24 * time.Hour
	minTimeSuggestionGapNow = 10 * time.Minute
	maxTimeSuggestions      = 2
	maxRankedItems          = 5
)

var (
	starterTempPresets       = []float64{36.5, 36.8, 37.3, 38.0, 38.5}
	coreFeverTempPresets     = []float64{37.3, 38.0, 38.5}
	defaultNapPresetMins     = []int{30, 45, 60, 90, 120}
	defaultNightPresetMins   = []int{360, 420, 480, 540, 600}
	defaultMilkFallbackSizes = []int{60, 90, 120}
)

// milkVolumeStat 记录单个奶量档位的出现次数与倒序最先出现的下标（越小越近期，用于同频次破平局）。
type milkVolumeStat struct {
	ml         int
	count      int
	firstIndex int
}

// rankTopMilkVolumes 按出现频次降序、最近优先返回完整排序统计以及补齐后的前 3 档升序奶量胶囊。
func rankTopMilkVolumes(counts map[int]*milkVolumeStat, fallbackSlices ...[]int) ([]*milkVolumeStat, []int) {
	stats := make([]*milkVolumeStat, 0, len(counts))
	for _, st := range counts {
		stats = append(stats, st)
	}
	sort.Slice(stats, func(i, j int) bool {
		if stats[i].count != stats[j].count {
			return stats[i].count > stats[j].count
		}
		return stats[i].firstIndex < stats[j].firstIndex
	})

	top := make([]int, 0, 3)
	topSeen := make(map[int]struct{}, 3)
	for _, st := range stats {
		if len(top) >= 3 {
			break
		}
		top = append(top, st.ml)
		topSeen[st.ml] = struct{}{}
	}
	for _, fallbacks := range fallbackSlices {
		for _, fb := range fallbacks {
			if len(top) >= 3 {
				break
			}
			if _, ok := topSeen[fb]; !ok {
				top = append(top, fb)
				topSeen[fb] = struct{}{}
			}
		}
	}
	// 高频前 3 档按升序展示给前端胶囊，符合家长从少到多的视觉直觉。
	sort.Ints(top)
	return stats, top
}

// isStableIntervalSeries 判断一组相邻时间间隔是否足够规律（至少 75% 落在中位间隔 ±40% 区间内）。
func isStableIntervalSeries(gaps []time.Duration, medGap time.Duration) bool {
	if len(gaps) == 0 || medGap <= 0 {
		return false
	}
	stable := 0
	for _, g := range gaps {
		if g*10 >= medGap*6 && g*10 <= medGap*14 {
			stable++
		}
	}
	return stable*4 >= len(gaps)*3
}

// circularMinuteDiff 计算一天 1440 分钟圆环上两个本地时刻的最小间隔分钟数，避免午夜边界跳变。
func circularMinuteDiff(a, b int) int {
	diff := a - b
	if diff < 0 {
		diff = -diff
	}
	if diff > 1440-diff {
		return 1440 - diff
	}
	return diff
}

func localMinuteOfDay(t time.Time, loc *time.Location) int {
	lt := t.In(loc)
	return lt.Hour()*60 + lt.Minute()
}

// normalizeMedicineKey 去除全部空白字符并转小写，确保 "维生素 AD" 与 "维生素AD" 归入同一药品，不做激进别名猜测。
func normalizeMedicineKey(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if unicode.IsSpace(r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

func round1Decimal(v float64) float64 {
	return math.Round(v*10) / 10
}

func roundClamp(val, step, minVal, maxVal int) int {
	rounded := ((val + step/2) / step) * step
	if rounded < minVal {
		return minVal
	}
	if rounded > maxVal {
		return maxVal
	}
	return rounded
}

// medianOrdered 计算数值或时长切片的中位数（拷贝排序，不修改调用方切片）。
func medianOrdered[T ~int | ~int64 | ~float64](vals []T) T {
	sorted := append([]T(nil), vals...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	mid := len(sorted) / 2
	if len(sorted)%2 == 0 {
		return (sorted[mid-1] + sorted[mid]) / 2
	}
	return sorted[mid]
}

// circularMedianMinute 计算一组分钟时刻 [0, 1440) 在时钟圆环上的稳健中位数，避免 23:55 与 00:05 跨午夜平均到中午。
func circularMedianMinute(mins []int) int {
	if len(mins) == 0 {
		return 0
	}
	anchor := mins[0]
	unwrapped := make([]int, len(mins))
	for i, m := range mins {
		d := m - anchor
		if d > 720 {
			d -= 1440
		} else if d < -720 {
			d += 1440
		}
		unwrapped[i] = anchor + d
	}
	med := medianOrdered(unwrapped)
	return ((med % 1440) + 1440) % 1440
}

// buildTimeSuggestions 基于习惯固定钟点聚类（15 分钟归整）与稳定间隔推算（5 分钟归整）生成最多 2 个已过时刻建议。
// 严格过滤晚于 now-10m 的未来或近现在冗余时刻，以及同槽 ±30m 内已记录过的习惯槽；
// 当两类建议相差 ≤20 分钟时，preferInterval 为 true（发烧观测态）优先保留 interval，否则优先保留 habit_clock。
func buildTimeSuggestions(
	timestamps []time.Time,
	now time.Time,
	loc *time.Location,
	habitLabel string,
	intervalLookback time.Duration,
	preferInterval bool,
) []TimeSuggestion {
	if len(timestamps) < predictMinHabitHits {
		return nil
	}
	latestAllowed := now.Add(-minTimeSuggestionGapNow)
	localNow := now.In(loc)
	const habitCrossMidnightWindow = 3 * time.Hour

	type candidate struct {
		ts     time.Time
		label  string
		source string
	}
	var cands []candidate

	// 1. 信号一：习惯钟点聚类（跨至少 3 个不同自然日落入 ±30 分钟内）。
	type dayMinute struct {
		day string
		min int
	}
	points := make([]dayMinute, 0, len(timestamps))
	for _, ts := range timestamps {
		d := timeutil.LocalDateKey(ts, loc)
		m := localMinuteOfDay(ts, loc)
		points = append(points, dayMinute{day: d, min: m})
	}

	remaining := append([]dayMinute(nil), points...)
	for len(remaining) >= predictMinHabitHits {
		bestCenter := -1
		bestDayCount := 0
		for _, p := range remaining {
			days := make(map[string]struct{})
			for _, q := range remaining {
				if circularMinuteDiff(p.min, q.min) <= 30 {
					days[q.day] = struct{}{}
				}
			}
			if len(days) > bestDayCount {
				bestDayCount = len(days)
				bestCenter = p.min
			}
		}
		if bestDayCount < predictMinHabitHits {
			break
		}
		clusterMins := make([]int, 0, len(remaining))
		nextRemaining := make([]dayMinute, 0, len(remaining))
		// 双半径聚类：仅收集紧邻中心 ±30m 内的核心样本计算中位数以避免边缘点拉偏，同时清除 ±45m 内的外围点防止同一习惯裂变成两个相邻胶囊。
		for _, p := range remaining {
			if circularMinuteDiff(p.min, bestCenter) <= 45 {
				if circularMinuteDiff(p.min, bestCenter) <= 30 {
					clusterMins = append(clusterMins, p.min)
				}
				continue
			}
			nextRemaining = append(nextRemaining, p)
		}
		remaining = nextRemaining

		medMin := circularMedianMinute(clusterMins)
		roundedMin := ((medMin + 7) / 15 * 15) % 1440

		candTime := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), roundedMin/60, roundedMin%60, 0, 0, loc)
		if candTime.After(latestAllowed) {
			// 午夜刚过时允许回看昨夜 3 小时内的临近习惯钟点（如 00:15 补录昨夜 23:45 睡前习惯）。
			prevCand := candTime.AddDate(0, 0, -1)
			if prevCand.After(latestAllowed) || now.Sub(prevCand) > habitCrossMidnightWindow {
				continue
			}
			candTime = prevCand
		}

		// 以绝对时间差 ±30m 判断该习惯槽是否已记录，兼容跨午夜邻近记录去重。
		alreadyLoggedSlot := false
		for _, ts := range timestamps {
			diff := ts.Sub(candTime)
			if diff < 0 {
				diff = -diff
			}
			if diff <= 30*time.Minute {
				alreadyLoggedSlot = true
				break
			}
		}
		if alreadyLoggedSlot {
			continue
		}

		cands = append(cands, candidate{
			ts:     candTime.UTC(),
			label:  habitLabel,
			source: TimeSuggestionSourceHabitClock,
		})
	}

	// 2. 信号二：稳定间隔推算（优先取最新连续周期内未跨 >12h 断层的 1h–12h 间隔，不足 3 段再回退全窗口）。
	intervalCutoff := now.Add(-intervalLookback)
	recent := make([]time.Time, 0, 10)
	for _, ts := range timestamps {
		if ts.Before(intervalCutoff) || ts.After(now.Add(timeutil.MaxFutureSkew)) {
			continue
		}
		recent = append(recent, ts)
		if len(recent) >= 10 {
			break
		}
	}
	if len(recent) >= 4 {
		sort.Slice(recent, func(i, j int) bool { return recent[i].Before(recent[j]) })
		trailingGaps := make([]time.Duration, 0, len(recent)-1)
		for i := len(recent) - 1; i >= 1; i-- {
			g := recent[i].Sub(recent[i-1])
			if g > 12*time.Hour {
				break
			}
			if g >= time.Hour {
				trailingGaps = append(trailingGaps, g)
			}
		}
		gaps := trailingGaps
		if len(gaps) < 3 {
			gaps = make([]time.Duration, 0, len(recent)-1)
			for i := 1; i < len(recent); i++ {
				g := recent[i].Sub(recent[i-1])
				if g >= time.Hour && g <= 12*time.Hour {
					gaps = append(gaps, g)
				}
			}
		}
		if len(gaps) >= 3 {
			medGap := medianOrdered(gaps)
			if isStableIntervalSeries(gaps, medGap) {
				rawCand := recent[len(recent)-1].Add(medGap)
				candTime := roundTimeTo5Min(rawCand)
				if !candTime.After(latestAllowed) && !candTime.Before(now.Add(-12*time.Hour)) {
					cands = append(cands, candidate{
						ts:     candTime.UTC(),
						label:  formatIntervalLabel(medGap),
						source: TimeSuggestionSourceInterval,
					})
				}
			}
		}
	}

	if len(cands) == 0 {
		return nil
	}

	preferredSource := TimeSuggestionSourceHabitClock
	if preferInterval {
		preferredSource = TimeSuggestionSourceInterval
	}

	// 按距当前时刻由近及远排序（同时刻按当前状态偏好 source 破平局），20 分钟内相近建议按偏好 source 替换去重后最多保留 2 条。
	sort.SliceStable(cands, func(i, j int) bool {
		if !cands[i].ts.Equal(cands[j].ts) {
			return cands[i].ts.After(cands[j].ts)
		}
		return cands[i].source == preferredSource && cands[j].source != preferredSource
	})

	kept := make([]candidate, 0, maxTimeSuggestions)
	for _, c := range cands {
		merged := false
		for idx, prev := range kept {
			d := prev.ts.Sub(c.ts)
			if d < 0 {
				d = -d
			}
			if d <= 20*time.Minute {
				if c.source == preferredSource && prev.source != preferredSource {
					kept[idx] = c
				}
				merged = true
				break
			}
		}
		if merged || len(kept) >= maxTimeSuggestions {
			continue
		}
		kept = append(kept, c)
	}

	sort.SliceStable(kept, func(i, j int) bool {
		if !kept[i].ts.Equal(kept[j].ts) {
			return kept[i].ts.After(kept[j].ts)
		}
		return kept[i].source == preferredSource && kept[j].source != preferredSource
	})

	out := make([]TimeSuggestion, 0, len(kept))
	for _, c := range kept {
		out = append(out, TimeSuggestion{
			RecordedAt: timeutil.FormatUTC(c.ts),
			Label:      c.label,
			Source:     c.source,
		})
	}
	return out
}

func roundTimeTo5Min(t time.Time) time.Time {
	secs := t.Unix()
	const step = 300
	rounded := ((secs + step/2) / step) * step
	return time.Unix(rounded, 0).UTC()
}

func formatIntervalLabel(d time.Duration) string {
	totalMin := int(math.Round(d.Minutes()))
	nearestHour := (totalMin + 30) / 60
	if nearestHour >= 1 && absInt(totalMin-nearestHour*60) <= 10 {
		return fmt.Sprintf("按 %dh 间隔", nearestHour)
	}
	if totalMin >= 60 {
		halfHours := int(math.Round(float64(totalMin) / 30.0))
		if halfHours%2 == 1 {
			return fmt.Sprintf("按 %.1fh 间隔", float64(halfHours)/2.0)
		}
		return fmt.Sprintf("按 %dh 间隔", halfHours/2)
	}
	return fmt.Sprintf("按 %d 分间隔", totalMin)
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
