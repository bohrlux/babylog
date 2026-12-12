package records

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

// Store 封装四大日常记录在 SQLite 中的持久化、分页筛选、每日小计、时间窗口读取与智能默认值聚合。
type Store struct {
	db  *gorm.DB
	now func() time.Time
}

// NewStore 创建日常记录存储实例。
func NewStore(db *gorm.DB) *Store {
	return &Store{
		db:  db,
		now: time.Now,
	}
}

// WithClock 替换内部时钟函数（用于确定性测试）。
func (s *Store) WithClock(fn func() time.Time) *Store {
	if fn != nil {
		s.now = fn
	}
	return s
}

var (
	feedingSubtypes = []string{FeedingSubtypeBreast, FeedingSubtypeFormula, FeedingSubtypeSolid}
	sleepSubtypes   = []string{SleepSubtypeNap, SleepSubtypeNight}
	careSubtypes    = []string{CareSubtypeDiaper, CareSubtypeBath, CareSubtypeOther}
	healthSubtypes  = []string{HealthSubtypeTemperature, HealthSubtypeMedicine, HealthSubtypeGrowth, HealthSubtypeTeeth}

	feedingSearchCols = []string{"note", "solid_food", "solid_amount"}
	sleepSearchCols   = []string{"note"}
	careSearchCols    = []string{"note", "care_title"}
	healthSearchCols  = []string{"note", "medicine_name", "medicine_dosage", "tooth_note"}
)

// resolvedListFilter 封装已通过校验与默认值补齐的列表查询上下文。
type resolvedListFilter struct {
	loc         *time.Location
	limit       int
	offset      int
	subtypes    []string
	startUTC    string
	endUTC      string
	hasRange    bool
	likePattern string
}

// normalizeSearchLikePattern 校验搜索关键词长度并转义 SQL LIKE 通配符，返回小写包裹通配符的匹配串。
func normalizeSearchLikePattern(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if utf8.RuneCountInString(trimmed) > maxSearchQueryLength {
		return "", &ValidationError{Message: fmt.Sprintf("搜索关键词不能超过 %d 个字符", maxSearchQueryLength)}
	}
	lowered := strings.ToLower(trimmed)
	var b strings.Builder
	b.Grow(len(lowered) + 4)
	b.WriteByte('%')
	for _, r := range lowered {
		if r == '\\' || r == '%' || r == '_' {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	b.WriteByte('%')
	return b.String(), nil
}

// resolveListBounds 解析预设 range 或自定义闭区间 start/end 为 UTC [startUTC, endUTC) 边界。
func (s *Store) resolveListBounds(rangeRaw, startRaw, endRaw string, loc *time.Location) (string, string, bool, error) {
	rangeKey := strings.TrimSpace(rangeRaw)
	startKey := strings.TrimSpace(startRaw)
	endKey := strings.TrimSpace(endRaw)

	if startKey != "" || endKey != "" {
		if rangeKey != "" {
			return "", "", false, &ValidationError{Message: "请勿同时传入预设时间范围与自定义起止日期"}
		}
		if startKey == "" || endKey == "" {
			return "", "", false, &ValidationError{Message: "请同时提供开始日期和结束日期"}
		}
		st, err1 := time.ParseInLocation(timeutil.DateLayout, startKey, loc)
		et, err2 := time.ParseInLocation(timeutil.DateLayout, endKey, loc)
		if err1 != nil || err2 != nil {
			return "", "", false, &ValidationError{Message: "日期格式无效，请使用 YYYY-MM-DD"}
		}
		if et.Before(st) {
			return "", "", false, &ValidationError{Message: "结束日期不能早于开始日期"}
		}
		if !et.Before(st.AddDate(0, 0, maxCustomRangeDays)) {
			return "", "", false, &ValidationError{Message: fmt.Sprintf("自定义筛选时间范围不能超过 %d 天", maxCustomRangeDays)}
		}
		windowEnd := et.AddDate(0, 0, 1)
		return timeutil.FormatUTC(st), timeutil.FormatUTC(windowEnd), true, nil
	}
	return s.rangeBoundsUTC(rangeKey, loc)
}

// applyKeywordFilter 对静态白名单文本列施加参数化大小写不敏感 LIKE 过滤，绝不拼接用户输入列名。
func (s *Store) applyKeywordFilter(q *gorm.DB, cols []string, likePattern string) *gorm.DB {
	if likePattern == "" || len(cols) == 0 {
		return q
	}
	group := s.db.Where(fmt.Sprintf("LOWER(COALESCE(%s, '')) LIKE ? ESCAPE '\\'", cols[0]), likePattern)
	for _, col := range cols[1:] {
		group = group.Or(fmt.Sprintf("LOWER(COALESCE(%s, '')) LIKE ? ESCAPE '\\'", col), likePattern)
	}
	return q.Where(group)
}

func parseListPagination(limitRaw, offsetRaw string) (int, int, error) {
	limit := defaultListLimit
	if raw := strings.TrimSpace(limitRaw); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 || parsed > maxListLimit {
			return 0, 0, &ValidationError{Message: fmt.Sprintf("分页大小应在 1 至 %d 之间", maxListLimit)}
		}
		limit = parsed
	}

	offset := 0
	if raw := strings.TrimSpace(offsetRaw); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 {
			return 0, 0, &ValidationError{Message: "分页偏移量不能为负数"}
		}
		offset = parsed
	}

	return limit, offset, nil
}

// parseSubtypeFilters 解析列表查询的子类型筛选参数。
// 空串或 "all" 返回 nil 表示不限制子类型；allowMulti=true 时支持逗号分隔的多子类型（自动去重），
// 任意空白项（如 "growth,"）或未知子类型均返回 [*ValidationError]。
func parseSubtypeFilters(raw string, allowed []string, allowMulti bool, invalidMsg string) ([]string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "all" {
		return nil, nil
	}
	if !allowMulti {
		if !slices.Contains(allowed, trimmed) {
			return nil, &ValidationError{Message: invalidMsg}
		}
		return []string{trimmed}, nil
	}
	parts := strings.Split(trimmed, ",")
	result := make([]string, 0, len(parts))
	for _, p := range parts {
		token := strings.TrimSpace(p)
		if token == "" || !slices.Contains(allowed, token) {
			return nil, &ValidationError{Message: invalidMsg}
		}
		if !slices.Contains(result, token) {
			result = append(result, token)
		}
	}
	return result, nil
}

func applySubtypeFilter(q *gorm.DB, subtypes []string) *gorm.DB {
	if len(subtypes) == 1 {
		return q.Where("subtype = ?", subtypes[0])
	}
	if len(subtypes) > 1 {
		return q.Where("subtype IN ?", subtypes)
	}
	return q
}

// rangeBoundsUTC 根据 range 参数计算本地自然日范围对应的 UTC 起止边界 [startUTC, endUTC)。
// 7d / 30d 均包含“今天”在内（分别回溯 6 天与 29 天）；range 为空或 "all" 时返回 hasRange=false 表示不限时间。
func (s *Store) rangeBoundsUTC(rangeKey string, loc *time.Location) (startUTC, endUTC string, hasRange bool, err error) {
	todayStart, todayEnd := timeutil.LocalDayBounds(s.now(), loc)
	switch rangeKey {
	case "", "all":
		return "", "", false, nil
	case "today":
		return timeutil.FormatUTC(todayStart), timeutil.FormatUTC(todayEnd), true, nil
	case "7d":
		return timeutil.FormatUTC(todayStart.AddDate(0, 0, -6)), timeutil.FormatUTC(todayEnd), true, nil
	case "30d":
		return timeutil.FormatUTC(todayStart.AddDate(0, 0, -29)), timeutil.FormatUTC(todayEnd), true, nil
	default:
		return "", "", false, &ValidationError{Message: "时间范围参数无效"}
	}
}

type utcRange struct {
	end      time.Time
	startUTC string
	endUTC   string
}

// mergedDateRangesUTC 将当前页命中的本地自然日键（map[string]struct{} 是 Go 中零额外内存占用的 Set 惯用法）
// 按升序合并为连续的 UTC 时间区间列表：
// 既避免稀疏分页（如 range=all 跨越数月）全扫中间无关日期，也对连续多日合并为单区间减少 SQL OR 分支。
func mergedDateRangesUTC(keys map[string]struct{}, loc *time.Location) []utcRange {
	if len(keys) == 0 {
		return nil
	}
	sorted := make([]string, 0, len(keys))
	for k := range keys {
		sorted = append(sorted, k)
	}
	sort.Strings(sorted)

	ranges := make([]utcRange, 0, len(sorted))
	for _, k := range sorted {
		dayStart, err := time.ParseInLocation(timeutil.DateLayout, k, loc)
		if err != nil {
			continue
		}
		dayEnd := dayStart.AddDate(0, 0, 1)
		// 若当前日零点紧接上一区间的右边界，直接向右延伸合并，无需新建区间。
		if n := len(ranges); n > 0 && dayStart.Equal(ranges[n-1].end) {
			ranges[n-1].end = dayEnd
			ranges[n-1].endUTC = timeutil.FormatUTC(dayEnd)
			continue
		}
		ranges = append(ranges, utcRange{
			end:      dayEnd,
			startUTC: timeutil.FormatUTC(dayStart),
			endUTC:   timeutil.FormatUTC(dayEnd),
		})
	}
	return ranges
}

// applyTimeRanges 将一个或多个参数化时间区间附加到查询上。
// overlap=false 用于时刻型记录（recorded_at 落入 [start, end)）；
// overlap=true 用于睡眠区间交集查询（ended_at > start AND started_at < end），确保跨夜睡眠两端自然日都能命中。
func (s *Store) applyTimeRanges(q *gorm.DB, ranges []utcRange, overlap bool) *gorm.DB {
	if len(ranges) == 0 {
		return q
	}
	cond := "recorded_at >= ? AND recorded_at < ?"
	if overlap {
		cond = "ended_at > ? AND started_at < ?"
	}
	if len(ranges) == 1 {
		return q.Where(cond, ranges[0].startUTC, ranges[0].endUTC)
	}
	// 多区间通过独立子查询 group 串联 OR 再整体作为 q.Where(group) 传入，
	// 让 GORM 生成带括号的 `AND ((...) OR (...))`，防止 OR 优先级破坏外层的 baby_id / subtype 条件。
	group := s.db.Where(cond, ranges[0].startUTC, ranges[0].endUTC)
	for _, r := range ranges[1:] {
		group = group.Or(cond, r.startUTC, r.endUTC)
	}
	return q.Where(group)
}

// --- 共用持久化辅助方法 ---

// deleteRecord 是四类记录共用的泛型删除辅助函数（类型参数 T 决定目标表模型）；
// 按 id + baby_id 双条件限定归属，未命中任何行时返回 [ErrNotFound]。
func deleteRecord[T any](s *Store, ctx context.Context, babyID, id int64) error {
	var model T
	res := s.db.WithContext(ctx).Where("id = ? AND baby_id = ?", id, babyID).Delete(&model)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// resolveWriteOptions 汇总可选写入选项（省略时默认开启 Entry Guard）。
func resolveWriteOptions(opts []WriteOptions) WriteOptions {
	var out WriteOptions
	for _, o := range opts {
		if o.Force {
			out.Force = true
		}
	}
	return out
}

// createRecord 是四类记录共用的泛型创建模板（类型参数 T 为具体记录结构体）：
// 在单个事务内顺序执行可选 Entry Guard 校验与落库，命中守卫时返回 [*EntryGuardError] 并回滚事务。
func createRecord[T any](
	s *Store,
	ctx context.Context,
	rec *T,
	force bool,
	guard func(tx *gorm.DB) ([]EntryGuardWarning, error),
) (*T, error) {
	if txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if !force && guard != nil {
			warnings, guardErr := guard(tx)
			if guardErr != nil {
				return guardErr
			}
			if len(warnings) > 0 {
				return &EntryGuardError{Warnings: warnings}
			}
		}
		return tx.Create(rec).Error
	}); txErr != nil {
		return nil, txErr
	}
	return rec, nil
}

// updateRecord 是四类记录共用的泛型更新模板（类型参数 T 为具体记录结构体）：
// 在单个事务内完成「按 babyID+id 读取 → 可选 Entry Guard 校验 → apply 回调写入新字段 → 显式 Select(cols) 落库」。
// GORM 默认的 Updates(&struct) 会跳过 nil 指针字段，因此必须传入全量可编辑列清单 cols，
// 保证跨子类型切换时（如母乳改配方奶）废弃可空列在 SQLite 中被显式置为 NULL。
func updateRecord[T any](
	s *Store,
	ctx context.Context,
	babyID, id int64,
	cols []string,
	guard func(tx *gorm.DB, existing *T) error,
	apply func(*T),
) (*T, error) {
	var rec T
	txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("id = ? AND baby_id = ?", id, babyID).First(&rec).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if guard != nil {
			if err := guard(tx, &rec); err != nil {
				return err
			}
		}
		apply(&rec)
		if attributed, ok := any(&rec).(interface{ MarkEditor(context.Context) }); ok {
			attributed.MarkEditor(ctx)
			cols = append(append([]string{}, cols...), "updated_by_id", "updated_by")
		}
		return tx.Model(&rec).Select(cols).Updates(&rec).Error
	})
	if txErr != nil {
		return nil, txErr
	}
	return &rec, nil
}

// prepareListFilter 统一校验分页参数、子类型筛选与时间范围对应的 UTC 边界，返回归一化后的查询上下文。
func (s *Store) prepareListFilter(f ListFilter, allowedSubtypes []string, allowMulti bool, invalidMsg string) (resolvedListFilter, error) {
	loc := timeutil.OrDefaultLocation(f.Loc)
	limit, offset, err := parseListPagination(f.LimitRaw, f.OffsetRaw)
	if err != nil {
		return resolvedListFilter{}, err
	}
	subtypes, err := parseSubtypeFilters(f.Subtype, allowedSubtypes, allowMulti, invalidMsg)
	if err != nil {
		return resolvedListFilter{}, err
	}
	startUTC, endUTC, hasRange, err := s.resolveListBounds(f.Range, f.StartRaw, f.EndRaw, loc)
	if err != nil {
		return resolvedListFilter{}, err
	}
	likePattern, err := normalizeSearchLikePattern(f.Query)
	if err != nil {
		return resolvedListFilter{}, err
	}
	return resolvedListFilter{
		loc:         loc,
		limit:       limit,
		offset:      offset,
		subtypes:    subtypes,
		startUTC:    startUTC,
		endUTC:      endUTC,
		hasRange:    hasRange,
		likePattern: likePattern,
	}, nil
}

// queryPage 统一执行筛选计数与分页切片查询，返回当前页记录列表与满足条件的总条数。
func queryPage[T any](s *Store, ctx context.Context, babyID int64, rf resolvedListFilter, searchCols []string, overlap bool, orderBy string) ([]T, int64, error) {
	var model T
	base := s.db.WithContext(ctx).Model(&model).Where("baby_id = ?", babyID)
	base = applySubtypeFilter(base, rf.subtypes)
	base = s.applyKeywordFilter(base, searchCols, rf.likePattern)
	if rf.hasRange {
		if overlap {
			base = base.Where("ended_at > ? AND started_at < ?", rf.startUTC, rf.endUTC)
		} else {
			base = base.Where("recorded_at >= ? AND recorded_at < ?", rf.startUTC, rf.endUTC)
		}
	}

	var total int64
	if err := base.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	// 使用 make([]T, 0) 而非 nil 切片，确保空结果经 JSON 序列化后返回 `[]` 而非 `null`。
	items := make([]T, 0)
	if total == 0 || int64(rf.offset) >= total {
		return items, total, nil
	}
	if err := base.Order(orderBy).Limit(rf.limit).Offset(rf.offset).Find(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

// pointListSpec 描述单类时刻型记录（喂养/护理/健康）在通用分页小计流程中的差异化配置与累加回调。
type pointListSpec[T any, S any] struct {
	allowedSubtypes []string
	searchCols      []string
	allowMulti      bool
	invalidMsg      string
	summaryOrderBy  string
	recordedAt      func(T) string
	accumulate      func(*S, T)
}

// listPointRecords 统一处理喂养、护理、健康三类时刻型记录的分页查询与按日完整小计聚合：
// 先查当前分页，再按涉及的本地自然日合并区间反查全天记录聚合小计，
// 保证每日小计不受分页边界截断影响，同时避免稀疏跨月场景全表扫描。
func listPointRecords[T any, S any](s *Store, ctx context.Context, babyID int64, f ListFilter, spec pointListSpec[T, S]) (*ListResult[T, S], error) {
	rf, err := s.prepareListFilter(f, spec.allowedSubtypes, spec.allowMulti, spec.invalidMsg)
	if err != nil {
		return nil, err
	}

	// 1. 拉取当前分页记录。
	items, total, err := queryPage[T](s, ctx, babyID, rf, spec.searchCols, false, "recorded_at DESC, id DESC")
	if err != nil {
		return nil, err
	}

	// 2. 提取当前页命中的所有本地自然日（YYYY-MM-DD）。
	dateKeys := make(map[string]struct{})
	for _, it := range items {
		if ts, parseErr := timeutil.ParseTimestamp(spec.recordedAt(it)); parseErr == nil {
			dateKeys[timeutil.LocalDateKey(ts, rf.loc)] = struct{}{}
		}
	}

	// 3. 反查这些自然日的全部同条件记录并逐条累加生成完整每日小计。
	summaries := make(map[string]S, len(dateKeys))
	if ranges := mergedDateRangesUTC(dateKeys, rf.loc); len(ranges) > 0 {
		var model T
		q := s.db.WithContext(ctx).Model(&model).Where("baby_id = ?", babyID)
		q = s.applyTimeRanges(q, ranges, false)
		if spec.summaryOrderBy != "" {
			q = q.Order(spec.summaryOrderBy)
		}
		q = applySubtypeFilter(q, rf.subtypes)
		q = s.applyKeywordFilter(q, spec.searchCols, rf.likePattern)
		var allForDays []T
		if err := q.Find(&allForDays).Error; err != nil {
			return nil, err
		}
		for _, r := range allForDays {
			ts, parseErr := timeutil.ParseTimestamp(spec.recordedAt(r))
			if parseErr != nil {
				continue
			}
			key := timeutil.LocalDateKey(ts, rf.loc)
			if _, wanted := dateKeys[key]; !wanted {
				continue
			}
			// Go 的 map 值不可直接取地址修改（&summaries[key] 非法），需拷贝出值类型累加后再写回。
			sum := summaries[key]
			spec.accumulate(&sum, r)
			summaries[key] = sum
		}
	}

	return &ListResult[T, S]{
		Items:          items,
		Total:          total,
		HasMore:        int64(rf.offset+len(items)) < total,
		DailySummaries: summaries,
	}, nil
}

// --- 喂养记录 ---

var feedingUpdateCols = []string{
	"subtype", "feeding_mode", "breast_side", "amount_ml", "duration_min",
	"solid_food", "solid_amount", "acceptance", "first_try", "reaction", "recorded_at", "note", "updated_at",
}

// buildFeedingRecord 根据已通过校验的喂养输入构造待插入模型，供单条创建与批量写入共享。
func buildFeedingRecord(babyID int64, clean FeedingInput, ts string) FeedingRecord {
	return FeedingRecord{
		BabyID:      babyID,
		Subtype:     clean.Subtype,
		FeedingMode: clean.FeedingMode,
		BreastSide:  clean.BreastSide,
		AmountML:    clean.AmountML,
		DurationMin: clean.DurationMin,
		SolidFood:   clean.SolidFood,
		SolidAmount: clean.SolidAmount,
		Acceptance:  clean.Acceptance,
		FirstTry:    clean.FirstTry,
		Reaction:    clean.Reaction,
		RecordedAt:  clean.RecordedAt,
		Note:        clean.Note,
		CreatedAt:   ts,
		UpdatedAt:   ts,
	}
}

// CreateFeeding 校验并持久化一条喂养记录；校验不通过返回 [*ValidationError]，命中 Entry Guard 返回 [*EntryGuardError]。
func (s *Store) CreateFeeding(ctx context.Context, babyID int64, in FeedingInput, opts ...WriteOptions) (*FeedingRecord, error) {
	now := s.now()
	clean, err := validateFeeding(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)
	rec := buildFeedingRecord(babyID, clean, timeutil.FormatUTC(now))
	return createRecord(s, ctx, &rec, wo.Force, func(tx *gorm.DB) ([]EntryGuardWarning, error) {
		return checkFeedingGuardTx(tx, feedingGuardCheck{
			babyID:       babyID,
			input:        clean,
			checkDup:     true,
			checkOutlier: true,
		})
	})
}

// CreateBottleBreastTx 在调用方既有事务内原子写入一笔瓶喂母乳记录，供母乳库存消耗等跨领域流程复用。
func CreateBottleBreastTx(
	ctx context.Context,
	tx *gorm.DB,
	babyID int64,
	amountML int,
	recordedAt string,
	note string,
	now time.Time,
) (*FeedingRecord, error) {
	clean, err := validateFeeding(FeedingInput{
		Subtype:     FeedingSubtypeBreast,
		FeedingMode: strPtr(FeedingModeBottle),
		AmountML:    &amountML,
		RecordedAt:  recordedAt,
		Note:        note,
	}, now)
	if err != nil {
		return nil, err
	}
	rec := buildFeedingRecord(babyID, clean, timeutil.FormatUTC(now))
	if err := tx.WithContext(ctx).Create(&rec).Error; err != nil {
		return nil, err
	}
	return &rec, nil
}

// UpdateFeeding 校验并在事务内更新指定喂养记录（跨子类型切换时清空废弃可空列，并按脏字段作用域执行 Entry Guard），
// 校验失败返回 [*ValidationError]，命中 Entry Guard 返回 [*EntryGuardError]，记录不存在或不属于当前宝宝返回 [ErrNotFound]。
func (s *Store) UpdateFeeding(ctx context.Context, babyID, id int64, in FeedingInput, opts ...WriteOptions) (*FeedingRecord, error) {
	now := s.now()
	clean, err := validateFeeding(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)
	var guard func(tx *gorm.DB, existing *FeedingRecord) error
	if !wo.Force {
		guard = func(tx *gorm.DB, existing *FeedingRecord) error {
			checkDup, checkOutlier := feedingEditGuardScope(*existing, clean)
			if !checkDup && !checkOutlier {
				return nil
			}
			warnings, guardErr := checkFeedingGuardTx(tx, feedingGuardCheck{
				babyID:       babyID,
				excludeID:    existing.ID,
				input:        clean,
				checkDup:     checkDup,
				checkOutlier: checkOutlier,
			})
			if guardErr != nil {
				return guardErr
			}
			if len(warnings) > 0 {
				return &EntryGuardError{Warnings: warnings}
			}
			return nil
		}
	}
	return updateRecord(s, ctx, babyID, id, feedingUpdateCols, guard, func(rec *FeedingRecord) {
		rec.Subtype = clean.Subtype
		rec.FeedingMode = clean.FeedingMode
		rec.BreastSide = clean.BreastSide
		rec.AmountML = clean.AmountML
		rec.DurationMin = clean.DurationMin
		rec.SolidFood = clean.SolidFood
		rec.SolidAmount = clean.SolidAmount
		rec.Acceptance = clean.Acceptance
		rec.FirstTry = clean.FirstTry
		rec.Reaction = clean.Reaction
		rec.RecordedAt = clean.RecordedAt
		rec.Note = clean.Note
		rec.UpdatedAt = timeutil.FormatUTC(now)
	})
}

// DeleteFeeding 删除指定宝宝的喂养记录，未命中时返回 [ErrNotFound]。
func (s *Store) DeleteFeeding(ctx context.Context, babyID, id int64) error {
	return deleteRecord[FeedingRecord](s, ctx, babyID, id)
}

// ListFeeding 按子类型、本地自然日范围与分页参数返回喂养记录及当前页涉及日期的完整每日小计。
func (s *Store) ListFeeding(ctx context.Context, babyID int64, f ListFilter) (*ListResult[FeedingRecord, FeedingDailySummary], error) {
	return listPointRecords(s, ctx, babyID, f, pointListSpec[FeedingRecord, FeedingDailySummary]{
		allowedSubtypes: feedingSubtypes,
		searchCols:      feedingSearchCols,
		invalidMsg:      "喂养子类型筛选参数无效",
		recordedAt:      func(r FeedingRecord) string { return r.RecordedAt },
		accumulate:      accumulateFeedingSummary,
	})
}

// --- 睡眠记录 ---

var sleepUpdateCols = []string{
	"subtype", "started_at", "ended_at", "duration_min", "note", "updated_at",
}

// CreateSleep 校验并持久化一条睡眠记录（自动计算时长），校验不通过返回 [*ValidationError]，命中 Entry Guard 返回 [*EntryGuardError]。
func (s *Store) CreateSleep(ctx context.Context, babyID int64, in SleepInput, opts ...WriteOptions) (*SleepRecord, error) {
	now := s.now()
	clean, durationMin, err := validateSleep(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)
	ts := timeutil.FormatUTC(now)
	rec := SleepRecord{
		BabyID:      babyID,
		Subtype:     clean.Subtype,
		StartedAt:   clean.StartedAt,
		EndedAt:     clean.EndedAt,
		DurationMin: durationMin,
		Note:        clean.Note,
		CreatedAt:   ts,
		UpdatedAt:   ts,
	}
	return createRecord(s, ctx, &rec, wo.Force, func(tx *gorm.DB) ([]EntryGuardWarning, error) {
		return checkSleepGuardTx(tx, babyID, 0, clean, durationMin, true, true)
	})
}

// UpdateSleep 校验并在事务内更新指定睡眠记录与时长（按脏字段作用域执行 Entry Guard），
// 校验失败返回 [*ValidationError]，命中 Entry Guard 返回 [*EntryGuardError]，未命中时返回 [ErrNotFound]。
func (s *Store) UpdateSleep(ctx context.Context, babyID, id int64, in SleepInput, opts ...WriteOptions) (*SleepRecord, error) {
	now := s.now()
	clean, durationMin, err := validateSleep(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)
	var guard func(tx *gorm.DB, existing *SleepRecord) error
	if !wo.Force {
		guard = func(tx *gorm.DB, existing *SleepRecord) error {
			checkOverlap, checkOutlier := sleepEditGuardScope(*existing, clean, durationMin)
			if !checkOverlap && !checkOutlier {
				return nil
			}
			warnings, guardErr := checkSleepGuardTx(tx, babyID, existing.ID, clean, durationMin, checkOverlap, checkOutlier)
			if guardErr != nil {
				return guardErr
			}
			if len(warnings) > 0 {
				return &EntryGuardError{Warnings: warnings}
			}
			return nil
		}
	}
	return updateRecord(s, ctx, babyID, id, sleepUpdateCols, guard, func(rec *SleepRecord) {
		rec.Subtype = clean.Subtype
		rec.StartedAt = clean.StartedAt
		rec.EndedAt = clean.EndedAt
		rec.DurationMin = durationMin
		rec.Note = clean.Note
		rec.UpdatedAt = timeutil.FormatUTC(now)
	})
}

// DeleteSleep 删除指定宝宝的睡眠记录，未命中时返回 [ErrNotFound]。
func (s *Store) DeleteSleep(ctx context.Context, babyID, id int64) error {
	return deleteRecord[SleepRecord](s, ctx, babyID, id)
}

// ListSleep 返回与目标本地日期范围有交集的睡眠记录，并按自然日边界切分每日小计。
// 跨夜睡眠会将覆盖到的所有本地自然日均纳入小计键，保证入睡日分组与醒来日统计均准确无漏。
func (s *Store) ListSleep(ctx context.Context, babyID int64, f ListFilter) (*ListResult[SleepRecord, SleepDailySummary], error) {
	rf, err := s.prepareListFilter(f, sleepSubtypes, false, "睡眠子类型筛选参数无效")
	if err != nil {
		return nil, err
	}

	items, total, err := queryPage[SleepRecord](s, ctx, babyID, rf, sleepSearchCols, true, "started_at DESC, id DESC")
	if err != nil {
		return nil, err
	}

	dateKeys := make(map[string]struct{})
	for _, it := range items {
		st, err1 := timeutil.ParseTimestamp(it.StartedAt)
		if err1 != nil {
			continue
		}
		// 始终保留入睡日键：即便跨夜睡眠在零点前不足 30 秒（四舍五入为 0 分钟），
		// 前端仍按 started_at 归组查询入睡日小计，不可遗漏该日其余睡眠记录的统计。
		dateKeys[timeutil.LocalDateKey(st, rf.loc)] = struct{}{}
		if et, err2 := timeutil.ParseTimestamp(it.EndedAt); err2 == nil {
			for key := range timeutil.SplitIntervalMinutesByLocalDay(st, et, rf.loc) {
				dateKeys[key] = struct{}{}
			}
		}
	}

	var summaries map[string]SleepDailySummary
	if ranges := mergedDateRangesUTC(dateKeys, rf.loc); len(ranges) > 0 {
		q := s.db.WithContext(ctx).Model(&SleepRecord{}).Where("baby_id = ?", babyID)
		q = s.applyTimeRanges(q, ranges, true)
		q = applySubtypeFilter(q, rf.subtypes)
		q = s.applyKeywordFilter(q, sleepSearchCols, rf.likePattern)
		var allForDays []SleepRecord
		if err := q.Find(&allForDays).Error; err != nil {
			return nil, err
		}
		// 跨夜睡眠按自然日边界切分分钟数，与首页看板共享单一汇总口径。
		summaries = accumulateSleepByLocalDay(allForDays, rf.loc, dateKeys)
	} else {
		// 空结果仍返回非 nil 空 map，保证 JSON 序列化为 `{}` 而非 `null`。
		summaries = make(map[string]SleepDailySummary)
	}

	return &ListResult[SleepRecord, SleepDailySummary]{
		Items:          items,
		Total:          total,
		HasMore:        int64(rf.offset+len(items)) < total,
		DailySummaries: summaries,
	}, nil
}

// --- 日常护理记录 ---

var careUpdateCols = []string{
	"subtype", "diaper_kind", "stool_consistency", "stool_color", "care_title",
	"recorded_at", "note", "updated_at",
}

// buildCareRecord 根据已通过校验的护理输入构造待插入模型，供单条创建与批量写入共享。
func buildCareRecord(babyID int64, clean CareInput, ts string) CareRecord {
	return CareRecord{
		BabyID:           babyID,
		Subtype:          clean.Subtype,
		DiaperKind:       clean.DiaperKind,
		StoolConsistency: clean.StoolConsistency,
		StoolColor:       clean.StoolColor,
		CareTitle:        clean.CareTitle,
		RecordedAt:       clean.RecordedAt,
		Note:             clean.Note,
		CreatedAt:        ts,
		UpdatedAt:        ts,
	}
}

// CreateCare 校验并持久化一条日常护理记录，校验不通过返回 [*ValidationError]，命中 Entry Guard 返回 [*EntryGuardError]。
func (s *Store) CreateCare(ctx context.Context, babyID int64, in CareInput, opts ...WriteOptions) (*CareRecord, error) {
	now := s.now()
	clean, err := validateCare(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)
	rec := buildCareRecord(babyID, clean, timeutil.FormatUTC(now))
	return createRecord(s, ctx, &rec, wo.Force, func(tx *gorm.DB) ([]EntryGuardWarning, error) {
		return checkCareGuardTx(tx, babyID, 0, clean, true, nil, nil)
	})
}

// BatchCreate 校验并在单个 SQLite 事务内原子持久化多条喂养与护理记录；
// 未开启 Force 时在事务内统一执行库内与批内 Entry Guard 检查，任一条校验失败、命中守卫或写入异常均完整回滚。
func (s *Store) BatchCreate(ctx context.Context, babyID int64, in BatchCreateInput, opts ...WriteOptions) (*BatchCreateResult, error) {
	if babyID <= 0 {
		return nil, &ValidationError{Message: "无效的宝宝编号"}
	}
	now := s.now()
	clean, err := validateBatchCreate(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)

	ts := timeutil.FormatUTC(now)
	feedings := make([]FeedingRecord, 0, len(clean.Feedings))
	cares := make([]CareRecord, 0, len(clean.Cares))

	if txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if !wo.Force {
			warnings, guardErr := checkBatchGuardTx(tx, babyID, clean)
			if guardErr != nil {
				return guardErr
			}
			if len(warnings) > 0 {
				return &EntryGuardError{Warnings: warnings}
			}
		}
		for _, item := range clean.Feedings {
			rec := buildFeedingRecord(babyID, item, ts)
			if err := tx.Create(&rec).Error; err != nil {
				return err
			}
			feedings = append(feedings, rec)
		}
		for _, item := range clean.Cares {
			rec := buildCareRecord(babyID, item, ts)
			if err := tx.Create(&rec).Error; err != nil {
				return err
			}
			cares = append(cares, rec)
		}
		return nil
	}); txErr != nil {
		return nil, txErr
	}

	return &BatchCreateResult{
		Feedings: feedings,
		Cares:    cares,
	}, nil
}

// UpdateCare 校验并在事务内更新指定护理记录（跨子类型切换时清空废弃可空列，并按脏字段作用域执行 Entry Guard），
// 校验失败返回 [*ValidationError]，命中 Entry Guard 返回 [*EntryGuardError]，未命中时返回 [ErrNotFound]。
func (s *Store) UpdateCare(ctx context.Context, babyID, id int64, in CareInput, opts ...WriteOptions) (*CareRecord, error) {
	now := s.now()
	clean, err := validateCare(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)
	var guard func(tx *gorm.DB, existing *CareRecord) error
	if !wo.Force {
		guard = func(tx *gorm.DB, existing *CareRecord) error {
			if !careEditGuardScope(*existing, clean) {
				return nil
			}
			warnings, guardErr := checkCareGuardTx(tx, babyID, existing.ID, clean, true, nil, nil)
			if guardErr != nil {
				return guardErr
			}
			if len(warnings) > 0 {
				return &EntryGuardError{Warnings: warnings}
			}
			return nil
		}
	}
	return updateRecord(s, ctx, babyID, id, careUpdateCols, guard, func(rec *CareRecord) {
		rec.Subtype = clean.Subtype
		rec.DiaperKind = clean.DiaperKind
		rec.StoolConsistency = clean.StoolConsistency
		rec.StoolColor = clean.StoolColor
		rec.CareTitle = clean.CareTitle
		rec.RecordedAt = clean.RecordedAt
		rec.Note = clean.Note
		rec.UpdatedAt = timeutil.FormatUTC(now)
	})
}

// DeleteCare 删除指定宝宝的护理记录，未命中时返回 [ErrNotFound]。
func (s *Store) DeleteCare(ctx context.Context, babyID, id int64) error {
	return deleteRecord[CareRecord](s, ctx, babyID, id)
}

// ListCare 返回筛选分页后的护理记录及当前页涉及本地日期的完整每日小计。
func (s *Store) ListCare(ctx context.Context, babyID int64, f ListFilter) (*ListResult[CareRecord, CareDailySummary], error) {
	return listPointRecords(s, ctx, babyID, f, pointListSpec[CareRecord, CareDailySummary]{
		allowedSubtypes: careSubtypes,
		searchCols:      careSearchCols,
		invalidMsg:      "护理子类型筛选参数无效",
		recordedAt:      func(r CareRecord) string { return r.RecordedAt },
		accumulate:      accumulateCareSummary,
	})
}

// --- 健康与生长记录 ---

var healthUpdateCols = []string{
	"subtype", "temperature_c", "medicine_name", "medicine_dosage",
	"weight_kg", "height_cm", "head_cm", "tooth_note",
	"recorded_at", "note", "updated_at",
}

// CreateHealth 校验并持久化一条健康或生长记录；仅对体温与用药执行 Entry Guard，生长与长牙直接跳过。
func (s *Store) CreateHealth(ctx context.Context, babyID int64, in HealthInput, opts ...WriteOptions) (*HealthRecord, error) {
	now := s.now()
	clean, err := validateHealth(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)
	ts := timeutil.FormatUTC(now)
	rec := HealthRecord{
		BabyID:         babyID,
		Subtype:        clean.Subtype,
		TemperatureC:   clean.TemperatureC,
		MedicineName:   clean.MedicineName,
		MedicineDosage: clean.MedicineDosage,
		WeightKg:       clean.WeightKg,
		HeightCm:       clean.HeightCm,
		HeadCm:         clean.HeadCm,
		ToothNote:      clean.ToothNote,
		RecordedAt:     clean.RecordedAt,
		Note:           clean.Note,
		CreatedAt:      ts,
		UpdatedAt:      ts,
	}
	return createRecord(s, ctx, &rec, wo.Force, func(tx *gorm.DB) ([]EntryGuardWarning, error) {
		return checkHealthGuardTx(tx, babyID, 0, clean, true, true)
	})
}

// UpdateHealth 校验并在事务内更新指定健康或生长记录（跨子类型切换时清空废弃可空列，仅对体温与用药按脏字段执行 Entry Guard），
// 校验失败返回 [*ValidationError]，命中 Entry Guard 返回 [*EntryGuardError]，未命中时返回 [ErrNotFound]。
func (s *Store) UpdateHealth(ctx context.Context, babyID, id int64, in HealthInput, opts ...WriteOptions) (*HealthRecord, error) {
	now := s.now()
	clean, err := validateHealth(in, now)
	if err != nil {
		return nil, err
	}
	wo := resolveWriteOptions(opts)
	var guard func(tx *gorm.DB, existing *HealthRecord) error
	if !wo.Force {
		guard = func(tx *gorm.DB, existing *HealthRecord) error {
			checkDup, checkOutlier := healthEditGuardScope(*existing, clean)
			if !checkDup && !checkOutlier {
				return nil
			}
			warnings, guardErr := checkHealthGuardTx(tx, babyID, existing.ID, clean, checkDup, checkOutlier)
			if guardErr != nil {
				return guardErr
			}
			if len(warnings) > 0 {
				return &EntryGuardError{Warnings: warnings}
			}
			return nil
		}
	}
	return updateRecord(s, ctx, babyID, id, healthUpdateCols, guard, func(rec *HealthRecord) {
		rec.Subtype = clean.Subtype
		rec.TemperatureC = clean.TemperatureC
		rec.MedicineName = clean.MedicineName
		rec.MedicineDosage = clean.MedicineDosage
		rec.WeightKg = clean.WeightKg
		rec.HeightCm = clean.HeightCm
		rec.HeadCm = clean.HeadCm
		rec.ToothNote = clean.ToothNote
		rec.RecordedAt = clean.RecordedAt
		rec.Note = clean.Note
		rec.UpdatedAt = timeutil.FormatUTC(now)
	})
}

// DeleteHealth 删除指定宝宝的健康或生长记录，未命中时返回 [ErrNotFound]。
func (s *Store) DeleteHealth(ctx context.Context, babyID, id int64) error {
	return deleteRecord[HealthRecord](s, ctx, babyID, id)
}

// ListHealth 返回筛选分页后的健康与生长记录及当前页涉及本地日期的完整每日小计。
// 支持逗号分隔多子类型筛选（如 "temperature,medicine"、"growth,teeth"），同时向后兼容单子类型与 "all"。
func (s *Store) ListHealth(ctx context.Context, babyID int64, f ListFilter) (*ListResult[HealthRecord, HealthDailySummary], error) {
	return listPointRecords(s, ctx, babyID, f, pointListSpec[HealthRecord, HealthDailySummary]{
		allowedSubtypes: healthSubtypes,
		searchCols:      healthSearchCols,
		allowMulti:      true,
		invalidMsg:      "健康子类型筛选参数无效",
		summaryOrderBy:  "recorded_at DESC, id DESC",
		recordedAt:      func(r HealthRecord) string { return r.RecordedAt },
		accumulate:      accumulateHealthSummary,
	})
}

// --- 时间窗口快照与最近标记读取 ---

// ReadWindow 读取指定宝宝在 [q.Start, q.End) 时间窗口内所选分类的有序日常记录快照（按时间升序、同时间戳按 ID 升序），
// 供首页看板与数据导出等聚合模块使用，对外隐藏表结构、SQL 谓词与 health_records 单表双工作区拆分细节。
func (s *Store) ReadWindow(ctx context.Context, babyID int64, q WindowQuery) (*WindowSnapshot, error) {
	snap := &WindowSnapshot{}
	if !q.End.After(q.Start) {
		return snap, nil
	}

	wantFeeding, wantSleep, wantCare, wantHealth, wantGrowth, err := resolveWindowCategories(q.Categories)
	if err != nil {
		return nil, err
	}
	startUTC := timeutil.FormatUTC(q.Start)
	endUTC := timeutil.FormatUTC(q.End)

	if wantFeeding {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND recorded_at >= ? AND recorded_at < ?", babyID, startUTC, endUTC).
			Order("recorded_at ASC, id ASC").
			Find(&snap.Feedings).Error; err != nil {
			return nil, err
		}
	}
	if wantSleep {
		// 刻意省略 SQL ORDER BY started_at：在同时含 ended_at > ? 与 started_at < ? 谓词时，
		// 显式按 started_at 排序会诱导 SQLite 选用 idx_sleep_baby_started 扫描出生以来的全部历史睡眠；
		// 改走 idx_sleep_baby_ended 精确命中窗口内少量记录后在 Go 侧按 (started_at ASC, id ASC) 排序。
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND ended_at > ? AND started_at < ?", babyID, startUTC, endUTC).
			Find(&snap.Sleeps).Error; err != nil {
			return nil, err
		}
		sort.Slice(snap.Sleeps, func(i, j int) bool {
			if snap.Sleeps[i].StartedAt != snap.Sleeps[j].StartedAt {
				return snap.Sleeps[i].StartedAt < snap.Sleeps[j].StartedAt
			}
			return snap.Sleeps[i].ID < snap.Sleeps[j].ID
		})
	}
	if wantCare {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND recorded_at >= ? AND recorded_at < ?", babyID, startUTC, endUTC).
			Order("recorded_at ASC, id ASC").
			Find(&snap.Cares).Error; err != nil {
			return nil, err
		}
	}
	if wantHealth && wantGrowth {
		var allHealth []HealthRecord
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND recorded_at >= ? AND recorded_at < ?", babyID, startUTC, endUTC).
			Order("recorded_at ASC, id ASC").
			Find(&allHealth).Error; err != nil {
			return nil, err
		}
		for _, r := range allHealth {
			switch r.Subtype {
			case HealthSubtypeTemperature, HealthSubtypeMedicine:
				snap.Healths = append(snap.Healths, r)
			case HealthSubtypeGrowth, HealthSubtypeTeeth:
				snap.Growths = append(snap.Growths, r)
			}
		}
	} else if wantHealth {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND subtype IN ? AND recorded_at >= ? AND recorded_at < ?",
				babyID, []string{HealthSubtypeTemperature, HealthSubtypeMedicine}, startUTC, endUTC).
			Order("recorded_at ASC, id ASC").
			Find(&snap.Healths).Error; err != nil {
			return nil, err
		}
	} else if wantGrowth {
		if err := s.db.WithContext(ctx).
			Where("baby_id = ? AND subtype IN ? AND recorded_at >= ? AND recorded_at < ?",
				babyID, []string{HealthSubtypeGrowth, HealthSubtypeTeeth}, startUTC, endUTC).
			Order("recorded_at ASC, id ASC").
			Find(&snap.Growths).Error; err != nil {
			return nil, err
		}
	}

	return snap, nil
}

// ReadActivityTimestamps 读取指定宝宝在 [start, end) 窗口内全部日常与生长记录的轻量时间戳投影（含跨午夜重叠睡眠区间），
// 供每日日志日历圆点接口快速判定有记录日期，避免读取备注与数值明细列。
func (s *Store) ReadActivityTimestamps(ctx context.Context, babyID int64, start, end time.Time) (*ActivityTimestamps, error) {
	out := &ActivityTimestamps{}
	if babyID <= 0 || !end.After(start) {
		return out, nil
	}

	startUTC := timeutil.FormatUTC(start)
	endUTC := timeutil.FormatUTC(end)

	appendRecordedAt := func(model any) error {
		var ts []string
		if err := s.db.WithContext(ctx).
			Model(model).
			Where("baby_id = ? AND recorded_at >= ? AND recorded_at < ?", babyID, startUTC, endUTC).
			Pluck("recorded_at", &ts).Error; err != nil {
			return err
		}
		out.RecordedAt = append(out.RecordedAt, ts...)
		return nil
	}

	if err := appendRecordedAt(&FeedingRecord{}); err != nil {
		return nil, err
	}
	if err := appendRecordedAt(&CareRecord{}); err != nil {
		return nil, err
	}
	if err := appendRecordedAt(&HealthRecord{}); err != nil {
		return nil, err
	}

	// 沿用 idx_sleep_baby_ended 窗口重叠查询语义，避免诱导扫描全部历史睡眠。
	if err := s.db.WithContext(ctx).
		Model(&SleepRecord{}).
		Select("started_at, ended_at").
		Where("baby_id = ? AND ended_at > ? AND started_at < ?", babyID, startUTC, endUTC).
		Find(&out.Sleeps).Error; err != nil {
		return nil, err
	}

	return out, nil
}

func resolveWindowCategories(cats []WindowCategory) (feeding, sleep, care, health, growth bool, err error) {
	if len(cats) == 0 {
		return true, true, true, true, true, nil
	}
	for _, c := range cats {
		switch c {
		case WindowCategoryFeeding:
			feeding = true
		case WindowCategorySleep:
			sleep = true
		case WindowCategoryCare:
			care = true
		case WindowCategoryHealth:
			health = true
		case WindowCategoryGrowth:
			growth = true
		default:
			return false, false, false, false, false, &ValidationError{Message: "未知的时间窗口分类"}
		}
	}
	return feeding, sleep, care, health, growth, nil
}

// readLatestGrowthMetrics 经单次倒序游标扫描生长测量记录，按体重/身高/头围各自取最近一条非空值，
// 三项全部命中即提前终止扫描以减少读行开销。
func (s *Store) readLatestGrowthMetrics(ctx context.Context, babyID int64, dst *GrowthHighlights) error {
	rows, err := s.db.WithContext(ctx).
		Model(&HealthRecord{}).
		Select("recorded_at, weight_kg, height_cm, head_cm").
		Where("baby_id = ? AND subtype = ?", babyID, HealthSubtypeGrowth).
		Order("recorded_at DESC, id DESC").
		Rows()
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()

	for rows.Next() {
		var (
			recordedAt string
			weightKg   *float64
			heightCm   *float64
			headCm     *float64
		)
		if scanErr := rows.Scan(&recordedAt, &weightKg, &heightCm, &headCm); scanErr != nil {
			return scanErr
		}
		if dst.LatestWeightKg == nil && weightKg != nil {
			v, ts := *weightKg, recordedAt
			dst.LatestWeightKg = &v
			dst.WeightRecordedAt = &ts
		}
		if dst.LatestHeightCm == nil && heightCm != nil {
			v, ts := *heightCm, recordedAt
			dst.LatestHeightCm = &v
			dst.HeightRecordedAt = &ts
		}
		if dst.LatestHeadCm == nil && headCm != nil {
			v, ts := *headCm, recordedAt
			dst.LatestHeadCm = &v
			dst.HeadRecordedAt = &ts
		}
		if dst.LatestWeightKg != nil && dst.LatestHeightCm != nil && dst.LatestHeadCm != nil {
			break
		}
	}
	return rows.Err()
}

// ReadLatestHighlights 读取指定宝宝跨时间窗口的最近照护标记（上次喂养、上次换尿布、最近体温）
// 以及独立解析的生长发育最新体格测量值与累计出牙统计。
// 此处使用 Limit(1).Find(&rec) 并通过 rec.ID > 0 判断是否命中（而非 First），
// 因为 GORM 的 Find 在无记录时返回 nil error 而非 ErrRecordNotFound，更适合多个可选高亮字段依次读取。
func (s *Store) ReadLatestHighlights(ctx context.Context, babyID int64) (*LatestHighlights, error) {
	hl := &LatestHighlights{}

	var latestFeeding FeedingRecord
	if err := s.db.WithContext(ctx).
		Select("id, recorded_at").
		Where("baby_id = ?", babyID).
		Order("recorded_at DESC, id DESC").
		Limit(1).
		Find(&latestFeeding).Error; err != nil {
		return nil, err
	}
	if latestFeeding.ID > 0 {
		ts := latestFeeding.RecordedAt
		hl.LastFeedingAt = &ts
	}

	var latestSleep SleepRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ?", babyID).
		Order("ended_at DESC, id DESC").
		Limit(1).
		Find(&latestSleep).Error; err != nil {
		return nil, err
	}
	if latestSleep.ID > 0 {
		ts := latestSleep.EndedAt
		hl.LastSleepEndedAt = &ts
	}

	var latestTemp HealthRecord
	if err := s.db.WithContext(ctx).
		Select("id, recorded_at, temperature_c").
		Where("baby_id = ? AND subtype = ?", babyID, HealthSubtypeTemperature).
		Order("recorded_at DESC, id DESC").
		Limit(1).
		Find(&latestTemp).Error; err != nil {
		return nil, err
	}
	if latestTemp.ID > 0 && latestTemp.TemperatureC != nil {
		v := *latestTemp.TemperatureC
		ts := latestTemp.RecordedAt
		hl.LatestTempC = &v
		hl.LatestTempAt = &ts
	}

	var latestDiaper CareRecord
	if err := s.db.WithContext(ctx).
		Select("id, recorded_at").
		Where("baby_id = ? AND subtype = ?", babyID, CareSubtypeDiaper).
		Order("recorded_at DESC, id DESC").
		Limit(1).
		Find(&latestDiaper).Error; err != nil {
		return nil, err
	}
	if latestDiaper.ID > 0 {
		ts := latestDiaper.RecordedAt
		hl.LastDiaperAt = &ts
	}

	// 体重/身高/头围通过单次倒序游标各自独立取最近一次非空记录，避免单次部分测量将其他维度覆盖为空。
	if err := s.readLatestGrowthMetrics(ctx, babyID, &hl.Growth); err != nil {
		return nil, err
	}

	// 使用窗口函数 COUNT(*) OVER () 在单次查询中同步取得累计出牙条数与最近一次出牙记录。
	var teethRow struct {
		RecordedAt string  `gorm:"column:recorded_at"`
		ToothNote  *string `gorm:"column:tooth_note"`
		TotalCount int64   `gorm:"column:total_count"`
	}
	if err := s.db.WithContext(ctx).
		Model(&HealthRecord{}).
		Select("recorded_at, tooth_note, COUNT(*) OVER () AS total_count").
		Where("baby_id = ? AND subtype = ?", babyID, HealthSubtypeTeeth).
		Order("recorded_at DESC, id DESC").
		Limit(1).
		Find(&teethRow).Error; err != nil {
		return nil, err
	}
	if teethRow.TotalCount > 0 {
		hl.Growth.TeethCount = int(teethRow.TotalCount)
		ts := teethRow.RecordedAt
		hl.Growth.LatestToothAt = &ts
		if teethRow.ToothNote != nil {
			note := *teethRow.ToothNote
			hl.Growth.LatestToothNote = &note
		}
	}

	return hl, nil
}
