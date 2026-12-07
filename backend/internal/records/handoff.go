package records

import (
	"context"
	"github.com/nt1r/babylog/backend/internal/timeutil"
	"gorm.io/gorm"
	"time"
)

// HandoffRecords 仅包含时间窗内正式喂养、用药及尿布记录，零记录仍返回数组。
type HandoffRecords struct {
	StartedAt string          `json:"started_at"`
	UpdatedAt string          `json:"updated_at"`
	Feedings  []FeedingRecord `json:"feedings"`
	Medicines []HealthRecord  `json:"medicines"`
	Diapers   []CareRecord    `json:"diapers"`
}

// Handoff 在一个读取事务内完整读取有界窗口，超限明确拒绝而不隐式遗漏事件。
func (s *Store) Handoff(ctx context.Context, babyID int64, hours, start string) (*HandoffRecords, error) {
	if babyID <= 0 {
		return nil, &ValidationError{Message: "宝宝编号无效"}
	}
	now := s.now()
	from := now.Add(-12 * time.Hour)
	if start != "" {
		if hours != "" {
			return nil, &ValidationError{Message: "时间窗与开始时间不能同时指定"}
		}
		parsed, err := time.Parse(time.RFC3339, start)
		if err != nil {
			return nil, &ValidationError{Message: "开始时间格式无效"}
		}
		from = parsed
	} else {
		switch hours {
		case "", "12":
		case "24":
			from = now.Add(-24 * time.Hour)
		default:
			return nil, &ValidationError{Message: "请选择12或24小时"}
		}
	}
	if !from.Before(now) || from.Before(now.Add(-7*24*time.Hour)) {
		return nil, &ValidationError{Message: "开始时间须在过去七天内且早于当前时间"}
	}
	result := &HandoffRecords{StartedAt: timeutil.FormatUTC(from), UpdatedAt: timeutil.FormatUTC(now), Feedings: []FeedingRecord{}, Medicines: []HealthRecord{}, Diapers: []CareRecord{}}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		query := func() *gorm.DB {
			return tx.Where("baby_id = ? AND recorded_at >= ? AND recorded_at <= ?", babyID, result.StartedAt, result.UpdatedAt).Order("recorded_at DESC, id DESC").Limit(2001)
		}
		if err := query().Find(&result.Feedings).Error; err != nil {
			return err
		}
		if err := query().Where("subtype = ?", HealthSubtypeMedicine).Find(&result.Medicines).Error; err != nil {
			return err
		}
		if err := query().Where("subtype = ?", CareSubtypeDiaper).Find(&result.Diapers).Error; err != nil {
			return err
		}
		if len(result.Feedings) > 2000 || len(result.Medicines) > 2000 || len(result.Diapers) > 2000 {
			return &ValidationError{Message: "此时间段记录过多，请缩短交接时间范围"}
		}
		return nil
	})
	return result, err
}
