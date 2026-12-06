package reminders

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"gorm.io/gorm"
)

// Store 保存提醒领域事务与固定时钟，不依赖传输层或其他业务领域。
type Store struct {
	db  *gorm.DB
	now func() time.Time
}

// NewStore 创建提醒存储；调用方需提供已迁移数据库。
func NewStore(db *gorm.DB) *Store { return &Store{db: db, now: time.Now} }

// WithClock 注入测试或请求时钟。
func (s *Store) WithClock(now func() time.Time) *Store {
	if now != nil {
		s.now = now
	}
	return s
}

// Save 创建或以 revision 条件更新当前宝宝的计划。
func (s *Store) Save(ctx context.Context, babyID, id int64, in Input) (*Plan, error) {
	if babyID <= 0 || id < 0 {
		return nil, &ValidationError{"宝宝或计划编号无效"}
	}
	plan, err := validate(in)
	if err != nil {
		return nil, err
	}
	plan.BabyID = babyID
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if id == 0 {
			var count int64
			if err := tx.Model(&Plan{}).Where("baby_id = ?", babyID).Count(&count).Error; err != nil {
				return err
			}
			if count >= 100 {
				return &ValidationError{"每个宝宝最多保存 100 个提醒计划"}
			}
			plan.Revision = 1
			return tx.Create(&plan).Error
		}
		var existing Plan
		if err := tx.Where("id = ? AND baby_id = ?", id, babyID).First(&existing).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if in.Revision != existing.Revision {
			return ErrConflict
		}
		plan.ID = id
		plan.Revision = existing.Revision + 1
		result := tx.Model(&Plan{}).Where("id = ? AND baby_id = ? AND revision = ?", id, babyID, in.Revision).Select("kind", "title", "start_date", "local_time", "timezone", "recurrence", "end_date", "location", "note", "medicine_name", "medicine_dosage", "paused", "revision").Updates(&plan)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrConflict
		}
		return nil
	})
	return &plan, err
}

// Overview 查询当前宝宝的计划、推导待办及最近处理历史。
func (s *Store) Overview(ctx context.Context, babyID int64) (*Overview, error) {
	if babyID <= 0 {
		return nil, &ValidationError{"宝宝编号无效"}
	}
	result := &Overview{Plans: []Plan{}, Pending: []Occurrence{}, History: []Outcome{}}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("baby_id = ?", babyID).Order("id DESC").Find(&result.Plans).Error; err != nil {
			return err
		}
		ids := make([]int64, 0, len(result.Plans))
		onceIDs := []int64{}
		for _, p := range result.Plans {
			ids = append(ids, p.ID)
			if p.Recurrence == "once" {
				onceIDs = append(onceIDs, p.ID)
			}
		}
		if len(ids) == 0 {
			return nil
		}
		now := s.now()
		var handledRows []Outcome
		// 只需最近窗口及一次性计划结果来排除已处理日期；历史展示单独限 101 条。
		if err := tx.Select("plan_id", "local_date").Where("plan_id IN ? AND (local_date >= ? OR plan_id IN ?)", ids, now.AddDate(0, 0, -368).Format("2006-01-02"), onceIDs).Find(&handledRows).Error; err != nil {
			return err
		}
		handled := map[string]bool{}
		for _, row := range handledRows {
			handled[fmt.Sprintf("%d/%s", row.PlanID, row.LocalDate)] = true
		}
		for _, p := range result.Plans {
			result.Pending = append(result.Pending, pendingForPlan(p, now, handled)...)
		}
		if err := tx.Where("plan_id IN ?", ids).Order("id DESC").Limit(101).Find(&result.History).Error; err != nil {
			return err
		}
		result.HistoryTruncated = len(result.History) > 100
		if result.HistoryTruncated {
			result.History = result.History[:100]
		}
		return nil
	})
	sort.Slice(result.Pending, func(i, j int) bool {
		if result.Pending[i].ScheduledAt == result.Pending[j].ScheduledAt {
			return result.Pending[i].PlanID < result.Pending[j].PlanID
		}
		return result.Pending[i].ScheduledAt < result.Pending[j].ScheduledAt
	})
	return result, err
}

// MedicineWriter 由应用层注入同一事务内的健康记录创建操作，避免领域间横向引用。
type MedicineWriter func(context.Context, *gorm.DB, int64, HandleInput, time.Time) (int64, error)

// Handle 原子处理一次日程；已有结果先返回，重试不受后续计划编辑影响。
func (s *Store) Handle(ctx context.Context, babyID, planID int64, in HandleInput, writeMedicine MedicineWriter) (*Outcome, error) {
	if babyID <= 0 || planID <= 0 || (in.Action != "completed" && in.Action != "skipped") {
		return nil, &ValidationError{"提醒编号或处理动作无效"}
	}
	var outcome Outcome
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var plan Plan
		if err := tx.Where("id = ? AND baby_id = ?", planID, babyID).First(&plan).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		err := tx.Where("plan_id = ? AND local_date = ?", planID, in.LocalDate).First(&outcome).Error
		if err == nil {
			if outcome.Action != in.Action {
				return ErrConflict
			}
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if plan.Paused || plan.Revision != in.Revision {
			return ErrConflict
		}
		now := s.now()
		scheduled, ok := scheduledTime(plan, in.LocalDate)
		if !ok || scheduled.Format(time.RFC3339) != in.ScheduledAt {
			return &ValidationError{"提醒日期已变化，请刷新后处理"}
		}
		loc, _ := time.LoadLocation(plan.Timezone)
		today, _ := time.Parse("2006-01-02", now.In(loc).Format("2006-01-02"))
		allowed := in.LocalDate <= today.AddDate(0, 0, 7).Format("2006-01-02") && (plan.Recurrence == "once" || in.LocalDate >= today.AddDate(0, 0, -366).Format("2006-01-02"))
		if !allowed {
			return &ValidationError{"请选择当前显示的提醒日期"}
		}
		if in.Action == "completed" {
			actual, err := time.Parse(time.RFC3339, in.ActualAt)
			if err != nil || actual.After(now.Add(5*time.Minute)) || actual.Year() < 1900 {
				return &ValidationError{"实际完成时间无效或晚于当前时间"}
			}
		}
		outcome = Outcome{PlanID: planID, LocalDate: in.LocalDate, ScheduledAt: in.ScheduledAt, Action: in.Action, Title: plan.Title, Kind: plan.Kind, HandledAt: now.UTC().Format(time.RFC3339)}
		if in.Action == "completed" {
			actual, _ := time.Parse(time.RFC3339, in.ActualAt)
			outcome.ActualAt = actual.UTC().Format(time.RFC3339)
		}
		if in.Action == "completed" && plan.Kind == "medicine" {
			if writeMedicine == nil {
				return errors.New("用药记录事务未配置")
			}
			id, err := writeMedicine(ctx, tx, babyID, in, now)
			if err != nil {
				return err
			}
			outcome.HealthRecordID = &id
		}
		return tx.Create(&outcome).Error
	})
	return &outcome, err
}
