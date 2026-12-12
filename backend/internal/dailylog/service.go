package dailylog

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/timeutil"
	"github.com/nt1r/babylog/backend/internal/vaccines"
)

// Service 编排日常记录存储与疫苗存储的只读查询，按本地时区构建每日日志与日历活跃标记。
type Service struct {
	recordStore  *records.Store
	vaccineStore *vaccines.Store
	now          func() time.Time
}

// NewService 创建每日日志只读聚合服务实例。
func NewService(recordStore *records.Store, vaccineStore *vaccines.Store) *Service {
	return &Service{
		recordStore:  recordStore,
		vaccineStore: vaccineStore,
		now:          time.Now,
	}
}

// WithClock 替换内部时钟函数（用于确定性测试），并返回自身以便链式装配。
func (s *Service) WithClock(fn func() time.Time) *Service {
	if fn != nil {
		s.now = fn
	}
	return s
}

const (
	// 全天事项固定展示顺序：生长测量 -> 长牙 -> 已接种疫苗 -> 未设时刻的已预约疫苗。
	allDaySortGrowth           = 0
	allDaySortTeeth            = 1
	allDaySortVaccineCompleted = 2
	allDaySortVaccineScheduled = 3

	// 时间轴同分钟/同时间戳决胜顺序：跨夜延续睡眠置顶 -> 睡眠 -> 喂养 -> 护理 -> 健康 -> 预约疫苗。
	timelineSortSleepContinuation = 0
	timelineSortSleep             = 1
	timelineSortFeeding           = 2
	timelineSortCare              = 3
	timelineSortHealth            = 4
	timelineSortVaccine           = 5
)

type resolvedDateRange struct {
	startDay  time.Time
	windowEnd time.Time
	startKey  string
	endKey    string
	totalDays int
}

// resolveDateRange 校验并解析本地闭区间 [start, end]：
// requireBounds=false 时，起止同时留空回退到本地今天；requireBounds=true 时强制要求同时传入起止日期。
func resolveDateRange(startRaw, endRaw string, requireBounds bool, now time.Time, loc *time.Location) (resolvedDateRange, error) {
	loc = timeutil.OrDefaultLocation(loc)
	startTrim := strings.TrimSpace(startRaw)
	endTrim := strings.TrimSpace(endRaw)

	var startDay, endDay time.Time
	if startTrim == "" && endTrim == "" {
		if requireBounds {
			return resolvedDateRange{}, &ValidationError{Message: "请同时提供开始日期和结束日期"}
		}
		todayStart, _ := timeutil.LocalDayBounds(now, loc)
		startDay = todayStart
		endDay = todayStart
	} else {
		if startTrim == "" || endTrim == "" {
			return resolvedDateRange{}, &ValidationError{Message: "请同时提供开始日期和结束日期"}
		}
		st, err1 := parseStrictLocalDate(startTrim, loc)
		et, err2 := parseStrictLocalDate(endTrim, loc)
		if err1 != nil || err2 != nil {
			return resolvedDateRange{}, &ValidationError{Message: "日期格式无效，请使用 YYYY-MM-DD"}
		}
		if et.Before(st) {
			return resolvedDateRange{}, &ValidationError{Message: "结束日期不能早于开始日期"}
		}
		// 按日历步进判断 90 天上限（含起止两日），避免夏令时 23h/25h 日长误差。
		if !et.Before(st.AddDate(0, 0, MaxRangeDays)) {
			return resolvedDateRange{}, &ValidationError{
				Message: fmt.Sprintf("单次查询时间范围不能超过 %d 天", MaxRangeDays),
			}
		}
		startDay = st
		endDay = et
	}

	totalDays := 0
	for cur := startDay; !cur.After(endDay); cur = cur.AddDate(0, 0, 1) {
		totalDays++
	}

	return resolvedDateRange{
		startDay:  startDay,
		windowEnd: endDay.AddDate(0, 0, 1),
		startKey:  startDay.Format(timeutil.DateLayout),
		endKey:    endDay.Format(timeutil.DateLayout),
		totalDays: totalDays,
	}, nil
}

func parseStrictLocalDate(raw string, loc *time.Location) (time.Time, error) {
	parsed, err := time.ParseInLocation(timeutil.DateLayout, raw, loc)
	if err != nil {
		return time.Time{}, err
	}
	if parsed.Year() < 1900 || parsed.Year() > 2200 || parsed.Format(timeutil.DateLayout) != raw {
		return time.Time{}, fmt.Errorf("invalid date: %s", raw)
	}
	return parsed, nil
}

// GetDailyLog 按指定本地时区与闭区间 [startRaw, endRaw] 返回宝宝活跃日期的完整每日日志与时段概览。
func (s *Service) GetDailyLog(
	ctx context.Context,
	babyID int64,
	startRaw, endRaw string,
	loc *time.Location,
) (*Response, error) {
	loc = timeutil.OrDefaultLocation(loc)
	now := s.now()
	dr, err := resolveDateRange(startRaw, endRaw, false, now, loc)
	if err != nil {
		return nil, err
	}

	todayKey := timeutil.LocalDateKey(now, loc)

	snap, err := s.recordStore.ReadWindow(ctx, babyID, records.WindowQuery{
		Start: dr.startDay,
		End:   dr.windowEnd,
	})
	if err != nil {
		return nil, err
	}

	doses, err := s.vaccineStore.ListCompletedAndScheduledInRange(ctx, babyID, dr.startKey, dr.endKey, todayKey)
	if err != nil {
		return nil, err
	}

	return buildDailyLogResponse(dr, todayKey, loc, snap, doses), nil
}

// GetCalendarMarkers 按指定本地时区与闭区间 [startRaw, endRaw] 返回周历/月历所需的轻量有记录与预约疫苗日期标记。
func (s *Service) GetCalendarMarkers(
	ctx context.Context,
	babyID int64,
	startRaw, endRaw string,
	loc *time.Location,
) (*CalendarResponse, error) {
	loc = timeutil.OrDefaultLocation(loc)
	now := s.now()
	dr, err := resolveDateRange(startRaw, endRaw, true, now, loc)
	if err != nil {
		return nil, err
	}

	todayKey := timeutil.LocalDateKey(now, loc)

	activity, err := s.recordStore.ReadActivityTimestamps(ctx, babyID, dr.startDay, dr.windowEnd)
	if err != nil {
		return nil, err
	}

	doses, err := s.vaccineStore.ListCompletedAndScheduledInRange(ctx, babyID, dr.startKey, dr.endKey, todayKey)
	if err != nil {
		return nil, err
	}

	return buildCalendarResponse(dr, loc, activity, doses), nil
}

type dayBucket struct {
	allDayItems  []AllDayItem
	timeline     []TimelineItem
	growthCount  int
	vaccineCount int
}

func getOrCreateBucket(buckets map[string]*dayBucket, dateKey string) *dayBucket {
	b, ok := buckets[dateKey]
	if !ok {
		b = &dayBucket{}
		buckets[dateKey] = b
	}
	return b
}

func inDateRange(dateKey, startKey, endKey string) bool {
	return dateKey >= startKey && dateKey <= endKey
}

func toVaccineEvent(rd vaccines.RangeDose) *VaccineEvent {
	var scheduledTime *string
	if rd.Dose.ScheduledTime != nil && strings.TrimSpace(*rd.Dose.ScheduledTime) != "" {
		v := strings.TrimSpace(*rd.Dose.ScheduledTime)
		scheduledTime = &v
	}
	return &VaccineEvent{
		ID:            rd.Dose.ID,
		VaccineName:   rd.Dose.VaccineName,
		DoseNumber:    rd.Dose.DoseNumber,
		TotalDoses:    rd.Dose.TotalDoses,
		Category:      rd.Dose.Category,
		Status:        rd.Dose.Status,
		AlertState:    rd.AlertState,
		ScheduledTime: scheduledTime,
		ClinicName:    rd.Dose.ClinicName,
		Site:          rd.Dose.Site,
		Reaction:      rd.Dose.Reaction,
		Note:          rd.Dose.Note,
	}
}

func buildDailyLogResponse(
	dr resolvedDateRange,
	todayKey string,
	loc *time.Location,
	snap *records.WindowSnapshot,
	doses []vaccines.RangeDose,
) *Response {
	buckets := make(map[string]*dayBucket)
	var windowSummaries map[string]records.DailyWindowSummary
	if snap != nil {
		windowSummaries = snap.SummarizeByLocalDay(loc)
	}

	if snap != nil {
		for i := range snap.Feedings {
			rec := snap.Feedings[i]
			ts, err := timeutil.ParseTimestamp(rec.RecordedAt)
			if err != nil {
				continue
			}
			key := timeutil.LocalDateKey(ts, loc)
			if !inDateRange(key, dr.startKey, dr.endKey) {
				continue
			}
			b := getOrCreateBucket(buckets, key)
			recCopy := rec
			b.timeline = append(b.timeline, TimelineItem{
				Kind:     KindFeeding,
				TimeHHMM: ts.In(loc).Format("15:04"),
				Feeding:  &recCopy,
				sortTS:   rec.RecordedAt,
				sortRank: timelineSortFeeding,
				sortID:   rec.ID,
			})
		}

		for i := range snap.Sleeps {
			rec := snap.Sleeps[i]
			st, err1 := timeutil.ParseTimestamp(rec.StartedAt)
			et, err2 := timeutil.ParseTimestamp(rec.EndedAt)
			if err1 != nil || err2 != nil {
				continue
			}
			parts := timeutil.SplitIntervalMinutesByLocalDay(st, et, loc)
			if len(parts) == 0 {
				continue
			}
			minKey, maxKey := minMaxPartKeys(parts)
			for key, mins := range parts {
				if mins <= 0 || !inDateRange(key, dr.startKey, dr.endKey) {
					continue
				}
				startsPrev := key != minKey
				endsNext := key != maxKey
				timeHHMM := st.In(loc).Format("15:04")
				sortTS := rec.StartedAt
				sortRank := timelineSortSleep
				if startsPrev {
					// 跨夜延续自前日的睡眠固定置顶于当日 00:00，并优先于同分钟新发起的事件。
					timeHHMM = "00:00"
					sortTS = ""
					sortRank = timelineSortSleepContinuation
				}
				b := getOrCreateBucket(buckets, key)
				b.timeline = append(b.timeline, TimelineItem{
					Kind:     KindSleep,
					TimeHHMM: timeHHMM,
					Sleep: &SleepSpan{
						Record:     rec,
						DayMinutes: mins,
						StartsPrev: startsPrev,
						EndsNext:   endsNext,
					},
					sortTS:   sortTS,
					sortRank: sortRank,
					sortID:   rec.ID,
				})
			}
		}

		for i := range snap.Cares {
			rec := snap.Cares[i]
			ts, err := timeutil.ParseTimestamp(rec.RecordedAt)
			if err != nil {
				continue
			}
			key := timeutil.LocalDateKey(ts, loc)
			if !inDateRange(key, dr.startKey, dr.endKey) {
				continue
			}
			b := getOrCreateBucket(buckets, key)
			recCopy := rec
			b.timeline = append(b.timeline, TimelineItem{
				Kind:     KindCare,
				TimeHHMM: ts.In(loc).Format("15:04"),
				Care:     &recCopy,
				sortTS:   rec.RecordedAt,
				sortRank: timelineSortCare,
				sortID:   rec.ID,
			})
		}

		for i := range snap.Healths {
			rec := snap.Healths[i]
			ts, err := timeutil.ParseTimestamp(rec.RecordedAt)
			if err != nil {
				continue
			}
			key := timeutil.LocalDateKey(ts, loc)
			if !inDateRange(key, dr.startKey, dr.endKey) {
				continue
			}
			b := getOrCreateBucket(buckets, key)
			recCopy := rec
			b.timeline = append(b.timeline, TimelineItem{
				Kind:     KindHealth,
				TimeHHMM: ts.In(loc).Format("15:04"),
				Health:   &recCopy,
				sortTS:   rec.RecordedAt,
				sortRank: timelineSortHealth,
				sortID:   rec.ID,
			})
		}

		for i := range snap.Growths {
			rec := snap.Growths[i]
			ts, err := timeutil.ParseTimestamp(rec.RecordedAt)
			if err != nil {
				continue
			}
			key := timeutil.LocalDateKey(ts, loc)
			if !inDateRange(key, dr.startKey, dr.endKey) {
				continue
			}
			b := getOrCreateBucket(buckets, key)
			recCopy := rec
			kind := KindGrowth
			rank := allDaySortGrowth
			if rec.Subtype == records.HealthSubtypeTeeth {
				kind = KindTeeth
				rank = allDaySortTeeth
			}
			b.allDayItems = append(b.allDayItems, AllDayItem{
				Kind:     kind,
				Health:   &recCopy,
				sortRank: rank,
				sortID:   rec.ID,
			})
			b.growthCount++
		}
	}

	for _, rd := range doses {
		ev := toVaccineEvent(rd)
		switch rd.Dose.Status {
		case vaccines.StatusCompleted:
			if rd.Dose.VaccinatedAt == nil || !inDateRange(*rd.Dose.VaccinatedAt, dr.startKey, dr.endKey) {
				continue
			}
			b := getOrCreateBucket(buckets, *rd.Dose.VaccinatedAt)
			b.allDayItems = append(b.allDayItems, AllDayItem{
				Kind:     KindVaccine,
				Vaccine:  ev,
				sortRank: allDaySortVaccineCompleted,
				sortID:   rd.Dose.ID,
			})
			b.vaccineCount++
		case vaccines.StatusScheduled:
			if rd.Dose.ScheduledDate == nil || !inDateRange(*rd.Dose.ScheduledDate, dr.startKey, dr.endKey) {
				continue
			}
			dateKey := *rd.Dose.ScheduledDate
			b := getOrCreateBucket(buckets, dateKey)
			b.vaccineCount++
			if ev.ScheduledTime != nil {
				b.timeline = append(b.timeline, TimelineItem{
					Kind:     KindVaccine,
					TimeHHMM: *ev.ScheduledTime,
					Vaccine:  ev,
					sortTS:   localClockToUTC(dateKey, *ev.ScheduledTime, loc),
					sortRank: timelineSortVaccine,
					sortID:   rd.Dose.ID,
				})
			} else {
				b.allDayItems = append(b.allDayItems, AllDayItem{
					Kind:     KindVaccine,
					Vaccine:  ev,
					sortRank: allDaySortVaccineScheduled,
					sortID:   rd.Dose.ID,
				})
			}
		}
	}

	activeKeys := make([]string, 0, len(buckets))
	for key, b := range buckets {
		if len(b.allDayItems) == 0 && len(b.timeline) == 0 {
			continue
		}
		activeKeys = append(activeKeys, key)
	}
	// 多日列表按最近日期在前（降序）排列；单日查询最多含 1 天。
	sort.Slice(activeKeys, func(i, j int) bool {
		return activeKeys[i] > activeKeys[j]
	})

	days := make([]DayLog, 0, len(activeKeys))
	var (
		rangeSum         RangeSummary
		sumMilkML        int
		milkDays         int
		sumDirectMin     int
		directBreastDays int
		sumSleepMin      int
		sleepDays        int
	)

	for _, key := range activeKeys {
		b := buckets[key]
		sortAllDayItems(b.allDayItems)
		sortTimelineItems(b.timeline)

		allDay := b.allDayItems
		if allDay == nil {
			allDay = []AllDayItem{}
		}
		timeline := b.timeline
		if timeline == nil {
			timeline = []TimelineItem{}
		}

		ws := windowSummaries[key]
		var dayMaxTemp *float64
		if ws.Health.MaxTempC != nil {
			v := *ws.Health.MaxTempC
			dayMaxTemp = &v
		}

		daySummary := DaySummary{
			Feeding:       ws.Feeding,
			Sleep:         ws.Sleep,
			Care:          ws.Care,
			MaxTempC:      dayMaxTemp,
			TempCount:     ws.Health.TempCount,
			MedicineCount: ws.Health.MedicineCount,
			GrowthCount:   b.growthCount,
			VaccineCount:  b.vaccineCount,
		}

		days = append(days, DayLog{
			Date:        key,
			Summary:     daySummary,
			AllDayItems: allDay,
			Timeline:    timeline,
		})

		sumMilkML += daySummary.Feeding.TotalML
		if daySummary.Feeding.TotalML > 0 {
			milkDays++
		}
		sumDirectMin += daySummary.Feeding.DirectBreastMin
		if daySummary.Feeding.DirectBreastMin > 0 || daySummary.Feeding.DirectBreastCount > 0 {
			directBreastDays++
		}
		rangeSum.TotalSolidCount += daySummary.Feeding.SolidCount

		sumSleepMin += daySummary.Sleep.TotalMin
		if daySummary.Sleep.TotalMin > 0 {
			sleepDays++
		}

		rangeSum.TotalPeeCount += daySummary.Care.PeeCount
		rangeSum.TotalPoopCount += daySummary.Care.PoopCount
		rangeSum.TotalBathCount += daySummary.Care.BathCount

		if daySummary.MaxTempC != nil && (rangeSum.MaxTempC == nil || *daySummary.MaxTempC > *rangeSum.MaxTempC) {
			v := *daySummary.MaxTempC
			rangeSum.MaxTempC = &v
		}
		rangeSum.TotalMedicineCount += daySummary.MedicineCount
		rangeSum.GrowthCount += daySummary.GrowthCount
		rangeSum.VaccineCount += daySummary.VaccineCount
	}

	if milkDays > 0 {
		rangeSum.AvgMilkML = int(math.Round(float64(sumMilkML) / float64(milkDays)))
	}
	if directBreastDays > 0 {
		rangeSum.AvgDirectBreastMin = int(math.Round(float64(sumDirectMin) / float64(directBreastDays)))
	}
	if sleepDays > 0 {
		rangeSum.AvgSleepHours = math.Round((float64(sumSleepMin)/60.0/float64(sleepDays))*10) / 10
	}

	return &Response{
		StartDate:    dr.startKey,
		EndDate:      dr.endKey,
		Today:        todayKey,
		TotalDays:    dr.totalDays,
		ActiveDays:   len(days),
		RangeSummary: rangeSum,
		Days:         days,
	}
}

func buildCalendarResponse(
	dr resolvedDateRange,
	loc *time.Location,
	activity *records.ActivityTimestamps,
	doses []vaccines.RangeDose,
) *CalendarResponse {
	markers := make(map[string]*CalendarDateMarker)
	markRecord := func(key string) {
		if !inDateRange(key, dr.startKey, dr.endKey) {
			return
		}
		m, ok := markers[key]
		if !ok {
			m = &CalendarDateMarker{Date: key}
			markers[key] = m
		}
		m.HasRecords = true
	}
	markScheduled := func(key string) {
		if !inDateRange(key, dr.startKey, dr.endKey) {
			return
		}
		m, ok := markers[key]
		if !ok {
			m = &CalendarDateMarker{Date: key}
			markers[key] = m
		}
		m.HasScheduledVaccine = true
	}

	if activity != nil {
		for _, raw := range activity.RecordedAt {
			ts, err := timeutil.ParseTimestamp(raw)
			if err != nil {
				continue
			}
			markRecord(timeutil.LocalDateKey(ts, loc))
		}
		for _, sp := range activity.Sleeps {
			st, err1 := timeutil.ParseTimestamp(sp.StartedAt)
			et, err2 := timeutil.ParseTimestamp(sp.EndedAt)
			if err1 != nil || err2 != nil {
				continue
			}
			for key, mins := range timeutil.SplitIntervalMinutesByLocalDay(st, et, loc) {
				if mins > 0 {
					markRecord(key)
				}
			}
		}
	}

	for _, rd := range doses {
		switch rd.Dose.Status {
		case vaccines.StatusCompleted:
			if rd.Dose.VaccinatedAt != nil {
				markRecord(*rd.Dose.VaccinatedAt)
			}
		case vaccines.StatusScheduled:
			if rd.Dose.ScheduledDate != nil {
				markScheduled(*rd.Dose.ScheduledDate)
			}
		}
	}

	keys := make([]string, 0, len(markers))
	for key := range markers {
		keys = append(keys, key)
	}
	sort.Strings(keys)

	dates := make([]CalendarDateMarker, 0, len(keys))
	for _, key := range keys {
		dates = append(dates, *markers[key])
	}

	return &CalendarResponse{
		Dates: dates,
	}
}

func minMaxPartKeys(parts map[string]int) (string, string) {
	var minKey, maxKey string
	for k, mins := range parts {
		if mins <= 0 {
			continue
		}
		if minKey == "" || k < minKey {
			minKey = k
		}
		if maxKey == "" || k > maxKey {
			maxKey = k
		}
	}
	return minKey, maxKey
}

func localClockToUTC(dateKey, hhmm string, loc *time.Location) string {
	parsed, err := time.ParseInLocation("2006-01-02 15:04", dateKey+" "+hhmm, loc)
	if err != nil {
		return ""
	}
	return timeutil.FormatUTC(parsed)
}

func sortAllDayItems(items []AllDayItem) {
	sort.Slice(items, func(i, j int) bool {
		if items[i].sortRank != items[j].sortRank {
			return items[i].sortRank < items[j].sortRank
		}
		return items[i].sortID < items[j].sortID
	})
}

func sortTimelineItems(items []TimelineItem) {
	sort.Slice(items, func(i, j int) bool {
		// 跨夜延续睡眠固定置顶于当日 00:00，优先于所有当日新发起的事件。
		if (items[i].sortRank == timelineSortSleepContinuation) != (items[j].sortRank == timelineSortSleepContinuation) {
			return items[i].sortRank == timelineSortSleepContinuation
		}
		// 优先按 UTC 时间戳排序以保证夏令时回拨日（如 01:45 EDT 先于 01:15 EST）的真实时间顺序。
		if items[i].sortTS != "" && items[j].sortTS != "" {
			if items[i].sortTS != items[j].sortTS {
				return items[i].sortTS < items[j].sortTS
			}
		} else if items[i].TimeHHMM != items[j].TimeHHMM {
			return items[i].TimeHHMM < items[j].TimeHHMM
		}
		if items[i].sortRank != items[j].sortRank {
			return items[i].sortRank < items[j].sortRank
		}
		return items[i].sortID < items[j].sortID
	})
}
