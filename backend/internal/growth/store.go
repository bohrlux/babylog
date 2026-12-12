package growth

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

// Store 封装宝宝发育里程碑与儿保体检档案的 SQLite CRUD 存储操作。
type Store struct {
	db  *gorm.DB
	now func() time.Time
}

// NewStore 创建成长里程碑与儿保档案存储实例。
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

// ListMilestones 按达成日期倒序（同日按 ID 倒序）返回指定宝宝的发育里程碑列表。
func (s *Store) ListMilestones(ctx context.Context, babyID int64) ([]Milestone, error) {
	items := make([]Milestone, 0)
	if err := s.db.WithContext(ctx).
		Where("baby_id = ?", babyID).
		Order("achieved_date DESC, id DESC").
		Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// CreateMilestone 校验并创建一条发育里程碑。
func (s *Store) CreateMilestone(ctx context.Context, babyID int64, in MilestoneInput, loc *time.Location) (*Milestone, error) {
	now := s.now()
	clean, err := validateMilestone(in, now, loc)
	if err != nil {
		return nil, err
	}
	ts := timeutil.FormatUTC(now)
	item := Milestone{
		BabyID:       babyID,
		Category:     clean.Category,
		Title:        clean.Title,
		AchievedDate: clean.AchievedDate,
		Note:         clean.Note,
		CreatedAt:    ts,
		UpdatedAt:    ts,
	}
	if err := s.db.WithContext(ctx).Create(&item).Error; err != nil {
		return nil, err
	}
	return &item, nil
}

// UpdateMilestone 校验并更新指定发育里程碑（校验 babyID 归属，未命中返回 [ErrNotFound]）。
func (s *Store) UpdateMilestone(ctx context.Context, babyID, id int64, in MilestoneInput, loc *time.Location) (*Milestone, error) {
	now := s.now()
	clean, err := validateMilestone(in, now, loc)
	if err != nil {
		return nil, err
	}
	var item Milestone
	txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("id = ? AND baby_id = ?", id, babyID).First(&item).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		item.Category = clean.Category
		item.Title = clean.Title
		item.AchievedDate = clean.AchievedDate
		item.Note = clean.Note
		item.UpdatedAt = timeutil.FormatUTC(now)
		item.MarkEditor(ctx)
		return tx.Model(&item).Select(
			"category", "title", "achieved_date", "note", "updated_at", "updated_by_id", "updated_by",
		).Updates(&item).Error
	})
	if txErr != nil {
		return nil, txErr
	}
	return &item, nil
}

// DeleteMilestone 删除指定发育里程碑，未命中返回 [ErrNotFound]。
func (s *Store) DeleteMilestone(ctx context.Context, babyID, id int64) error {
	res := s.db.WithContext(ctx).Where("id = ? AND baby_id = ?", id, babyID).Delete(&Milestone{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// ListCheckups 按体检日期倒序（同日按 ID 倒序）返回指定宝宝的儿保体检档案列表。
func (s *Store) ListCheckups(ctx context.Context, babyID int64) ([]Checkup, error) {
	items := make([]Checkup, 0)
	if err := s.db.WithContext(ctx).
		Where("baby_id = ?", babyID).
		Order("checkup_date DESC, id DESC").
		Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// CreateCheckup 校验并创建一条儿保体检档案。
func (s *Store) CreateCheckup(ctx context.Context, babyID int64, in CheckupInput, loc *time.Location) (*Checkup, error) {
	now := s.now()
	clean, err := validateCheckup(in, now, loc)
	if err != nil {
		return nil, err
	}
	ts := timeutil.FormatUTC(now)
	item := Checkup{
		BabyID:          babyID,
		CheckupDate:     clean.CheckupDate,
		ClinicName:      clean.ClinicName,
		DoctorName:      clean.DoctorName,
		Hemoglobin:      clean.Hemoglobin,
		VitaminDNote:    clean.VitaminDNote,
		Summary:         clean.Summary,
		NextCheckupDate: clean.NextCheckupDate,
		CreatedAt:       ts,
		UpdatedAt:       ts,
	}
	if err := s.db.WithContext(ctx).Create(&item).Error; err != nil {
		return nil, err
	}
	return &item, nil
}

// UpdateCheckup 校验并更新指定儿保体检档案（显式列更新，清空已去掉的可空列 next_checkup_date）。
func (s *Store) UpdateCheckup(ctx context.Context, babyID, id int64, in CheckupInput, loc *time.Location) (*Checkup, error) {
	now := s.now()
	clean, err := validateCheckup(in, now, loc)
	if err != nil {
		return nil, err
	}
	var item Checkup
	txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("id = ? AND baby_id = ?", id, babyID).First(&item).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		item.CheckupDate = clean.CheckupDate
		item.ClinicName = clean.ClinicName
		item.DoctorName = clean.DoctorName
		item.Hemoglobin = clean.Hemoglobin
		item.VitaminDNote = clean.VitaminDNote
		item.Summary = clean.Summary
		item.NextCheckupDate = clean.NextCheckupDate
		item.UpdatedAt = timeutil.FormatUTC(now)
		item.MarkEditor(ctx)
		return tx.Model(&item).Select(
			"checkup_date", "clinic_name", "doctor_name", "hemoglobin", "vitamin_d_note",
			"summary", "next_checkup_date", "updated_at", "updated_by_id", "updated_by",
		).Updates(&item).Error
	})
	if txErr != nil {
		return nil, txErr
	}
	return &item, nil
}

// DeleteCheckup 删除指定儿保体检档案，未命中返回 [ErrNotFound]。
func (s *Store) DeleteCheckup(ctx context.Context, babyID, id int64) error {
	res := s.db.WithContext(ctx).Where("id = ? AND baby_id = ?", id, babyID).Delete(&Checkup{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}
