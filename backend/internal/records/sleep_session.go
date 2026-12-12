package records

import (
	"context"
	"errors"
	"strings"

	"github.com/nt1r/babylog/backend/internal/timeutil"
	"gorm.io/gorm"
)

// ErrSleepSessionConflict 表示已有进行中睡眠、旧版本操作或终态冲突。
var ErrSleepSessionConflict = errors.New("睡眠状态已变化，请刷新后重试")

// SleepSession 保存开始时间与终态，进行中数据不参与已完成记录统计。
type SleepSession struct {
	ID        int64  `json:"id" gorm:"primaryKey"`
	BabyID    int64  `json:"-"`
	Subtype   string `json:"subtype"`
	StartedAt string `json:"started_at"`
	Note      string `json:"note"`
	Status    string `json:"status"`
	Revision  int64  `json:"revision"`
	RecordID  *int64 `json:"record_id"`
}

// SleepSessionInput 提供创建或修正中的显式字段。
type SleepSessionInput struct {
	Subtype   string `json:"subtype"`
	StartedAt string `json:"started_at"`
	Note      string `json:"note"`
	Revision  int64  `json:"revision"`
}

// SleepSessionAction 包含终态动作所需的旧版本与实际结束时间。
type SleepSessionAction struct {
	Revision int64  `json:"revision"`
	EndedAt  string `json:"ended_at"`
}

// ActiveSleep 返回指定宝宝的当前睡眠，无进行中时返回 nil。
func (s *Store) ActiveSleep(ctx context.Context, babyID int64) (*SleepSession, error) {
	if babyID <= 0 {
		return nil, &ValidationError{Message: "宝宝编号无效"}
	}
	var session SleepSession
	err := s.db.WithContext(ctx).Where("baby_id = ? AND status = ?", babyID, "active").First(&session).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return &session, err
}

// SaveActiveSleep 创建或修正睡眠开始信息，并在事务内检查单宝宝唯一性。
func (s *Store) SaveActiveSleep(ctx context.Context, babyID, id int64, in SleepSessionInput) (*SleepSession, error) {
	if babyID <= 0 || id < 0 {
		return nil, &ValidationError{Message: "宝宝或睡眠编号无效"}
	}
	subtype := strings.TrimSpace(in.Subtype)
	if subtype != SleepSubtypeNap && subtype != SleepSubtypeNight {
		return nil, &ValidationError{Message: "请选择睡眠类型"}
	}
	start, err := validateTimestamp(in.StartedAt, s.now())
	if err != nil {
		return nil, err
	}
	note, err := validateNote(in.Note)
	if err != nil {
		return nil, err
	}
	session := SleepSession{BabyID: babyID, Subtype: subtype, StartedAt: timeutil.FormatUTC(start), Note: note, Status: "active", Revision: 1}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if id == 0 {
			var count int64
			if err := tx.Model(&SleepSession{}).Where("baby_id = ? AND status = ?", babyID, "active").Count(&count).Error; err != nil {
				return err
			}
			if count != 0 {
				return ErrSleepSessionConflict
			}
			return tx.Create(&session).Error
		}
		var previous SleepSession
		if err := tx.Where("baby_id = ? AND id = ?", babyID, id).First(&previous).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if previous.Status != "active" || previous.Revision != in.Revision {
			return ErrSleepSessionConflict
		}
		session.ID = id
		session.Revision = previous.Revision + 1
		return tx.Model(&SleepSession{}).Where("id = ?", id).Select("subtype", "started_at", "note", "revision").Updates(&session).Error
	})
	return &session, err
}

// HandleActiveSleep 结束或取消一条会话，已完成重试返回原结果且不重建已删除记录。
func (s *Store) HandleActiveSleep(ctx context.Context, babyID, id int64, in SleepSessionAction, finish bool) (*SleepSession, error) {
	if babyID <= 0 || id <= 0 {
		return nil, &ValidationError{Message: "宝宝或睡眠编号无效"}
	}
	var session SleepSession
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("baby_id = ? AND id = ?", babyID, id).First(&session).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		target := "cancelled"
		if finish {
			target = "completed"
		}
		if session.Status == target {
			return nil
		}
		if session.Status != "active" || session.Revision != in.Revision {
			return ErrSleepSessionConflict
		}
		if finish {
			rec, err := NewStore(tx).WithClock(s.now).CreateSleep(ctx, babyID, SleepInput{Subtype: session.Subtype, StartedAt: session.StartedAt, EndedAt: in.EndedAt, Note: session.Note}, WriteOptions{Force: true})
			if err != nil {
				return err
			}
			session.RecordID = &rec.ID
		}
		session.Status = target
		session.Revision++
		return tx.Model(&SleepSession{}).Where("id = ?", id).Select("status", "record_id", "revision").Updates(&session).Error
	})
	return &session, err
}
