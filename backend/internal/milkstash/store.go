package milkstash

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"

	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/timeutil"
)

// Store 封装母乳库存的校验、FIFO 查询、更新、删除及消耗联动瓶喂的持久化事务。
type Store struct {
	db  *gorm.DB
	now func() time.Time
}

// NewStore 创建母乳库存存储实例。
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

// Overview 查询指定宝宝的母乳库存概况（statusFilter 支持 active/consumed/all，默认 active）；
// 在库与解冻中按吸奶时间 FIFO 升序，已消耗按消耗时间倒序，并计算分存奶量与临期统计。
func (s *Store) Overview(ctx context.Context, babyID int64, statusFilter string) (*Overview, error) {
	filter := strings.TrimSpace(statusFilter)
	if filter == "" {
		filter = "active"
	}
	if filter != "active" && filter != "consumed" && filter != "all" {
		return nil, &ValidationError{Message: "库存状态筛选参数无效"}
	}

	var allBags []Bag
	if err := s.db.WithContext(ctx).
		Where("baby_id = ?", babyID).
		Order("pumped_at ASC, id ASC").
		Find(&allBags).Error; err != nil {
		return nil, err
	}

	now := s.now()
	overview := &Overview{
		Bags: make([]Bag, 0, len(allBags)),
	}
	var activeBags []Bag
	var consumedBags []Bag

	for i := range allBags {
		populateExpiryFlags(&allBags[i], now)
		b := allBags[i]
		if b.Status == StatusConsumed {
			consumedBags = append(consumedBags, b)
			continue
		}
		overview.InStockCount++
		if b.Storage == StorageFridge {
			overview.FridgeTotalML += b.AmountML
		} else {
			overview.FreezerTotalML += b.AmountML
		}
		if b.ExpiringSoon {
			overview.ExpiringSoonCount++
		}
		activeBags = append(activeBags, b)
	}

	// 已消耗记录按消耗时间倒序展示（后进先出查看消耗历史）。
	sort.SliceStable(consumedBags, func(i, j int) bool {
		ci := ""
		if consumedBags[i].ConsumedAt != nil {
			ci = *consumedBags[i].ConsumedAt
		}
		cj := ""
		if consumedBags[j].ConsumedAt != nil {
			cj = *consumedBags[j].ConsumedAt
		}
		if ci != cj {
			return ci > cj
		}
		return consumedBags[i].ID > consumedBags[j].ID
	})

	switch filter {
	case "active":
		overview.Bags = append(overview.Bags, activeBags...)
	case "consumed":
		overview.Bags = append(overview.Bags, consumedBags...)
	case "all":
		overview.Bags = append(overview.Bags, activeBags...)
		overview.Bags = append(overview.Bags, consumedBags...)
	}

	return overview, nil
}

// Create 校验并新增一袋吸奶库存记录，初始状态固定为 in_stock。
func (s *Store) Create(ctx context.Context, babyID int64, in CreateInput) (*Bag, error) {
	now := s.now()
	clean, err := validateBagCore(in.PumpedAt, in.LeftML, in.RightML, in.AmountML, in.Storage, in.ExpiresAt, in.Note, now)
	if err != nil {
		return nil, err
	}
	ts := timeutil.FormatUTC(now)
	bag := Bag{
		BabyID:    babyID,
		PumpedAt:  clean.pumpedAt,
		LeftML:    clean.leftML,
		RightML:   clean.rightML,
		AmountML:  clean.amountML,
		Storage:   clean.storage,
		ExpiresAt: clean.expiresAt,
		Status:    StatusInStock,
		Note:      clean.note,
		CreatedAt: ts,
		UpdatedAt: ts,
	}
	if err := s.db.WithContext(ctx).Create(&bag).Error; err != nil {
		return nil, err
	}
	populateExpiryFlags(&bag, now)
	return &bag, nil
}

// Update 编辑在库/解冻中母乳袋的基础字段或切换 in_stock <-> thawed；已消耗记录拒绝修改（409）。
func (s *Store) Update(ctx context.Context, babyID, id int64, in UpdateInput) (*Bag, error) {
	now := s.now()
	clean, err := validateBagCore(in.PumpedAt, in.LeftML, in.RightML, in.AmountML, in.Storage, in.ExpiresAt, in.Note, now)
	if err != nil {
		return nil, err
	}
	status := strings.TrimSpace(in.Status)
	if status == "" {
		status = StatusInStock
	}
	if status != StatusInStock && status != StatusThawed {
		return nil, &ValidationError{Message: "编辑仅支持在库（in_stock）或解冻中（thawed）状态"}
	}

	var bag Bag
	txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("id = ? AND baby_id = ?", id, babyID).First(&bag).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if bag.Status == StatusConsumed {
			return ErrConflict
		}
		bag.PumpedAt = clean.pumpedAt
		bag.LeftML = clean.leftML
		bag.RightML = clean.rightML
		bag.AmountML = clean.amountML
		bag.Storage = clean.storage
		bag.ExpiresAt = clean.expiresAt
		bag.Status = status
		bag.Note = clean.note
		bag.UpdatedAt = timeutil.FormatUTC(now)
		bag.MarkEditor(ctx)
		return tx.Model(&bag).Select(
			"pumped_at", "left_ml", "right_ml", "amount_ml", "storage", "expires_at", "status", "note", "updated_at", "updated_by_id", "updated_by",
		).Updates(&bag).Error
	})
	if txErr != nil {
		return nil, txErr
	}
	populateExpiryFlags(&bag, now)
	return &bag, nil
}

// Consume 在单事务内将一袋在库/解冻中母乳标记为已消耗，并按需原子生成一笔瓶喂母乳记录。
func (s *Store) Consume(ctx context.Context, babyID, id int64, in ConsumeInput) (*ConsumeResult, error) {
	now := s.now()
	consumedAt := now
	if in.ConsumedAt != nil && strings.TrimSpace(*in.ConsumedAt) != "" {
		parsed, err := timeutil.ParseTimestamp(*in.ConsumedAt)
		if err != nil {
			return nil, &ValidationError{Message: err.Error()}
		}
		if timeutil.IsBeyondFutureSkew(parsed, now) {
			return nil, &ValidationError{Message: "消耗时间不能晚于当前时间"}
		}
		consumedAt = parsed
	}
	note := strings.TrimSpace(in.Note)
	if utf8.RuneCountInString(note) > maxNoteLen {
		return nil, &ValidationError{Message: "备注最多 500 个字"}
	}

	consumedUTC := timeutil.FormatUTC(consumedAt)
	var result ConsumeResult
	txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var bag Bag
		if err := tx.Where("id = ? AND baby_id = ?", id, babyID).First(&bag).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if bag.Status == StatusConsumed {
			return ErrConflict
		}

		var feedingRec *records.FeedingRecord
		if in.LogFeeding {
			recNote := note
			if recNote == "" {
				recNote = bag.Note
			}
			createdRec, err := records.CreateBottleBreastTx(ctx, tx, babyID, bag.AmountML, consumedUTC, recNote, now)
			if err != nil {
				return err
			}
			feedingRec = createdRec
			bag.FeedingRecordID = &createdRec.ID
		}

		bag.Status = StatusConsumed
		bag.ConsumedAt = &consumedUTC
		bag.UpdatedAt = timeutil.FormatUTC(now)
		bag.MarkEditor(ctx)
		if err := tx.Model(&bag).Select(
			"status", "consumed_at", "feeding_record_id", "updated_at", "updated_by_id", "updated_by",
		).Updates(&bag).Error; err != nil {
			return err
		}
		populateExpiryFlags(&bag, now)
		result = ConsumeResult{
			Bag:           bag,
			FeedingRecord: feedingRec,
		}
		return nil
	})
	if txErr != nil {
		return nil, txErr
	}
	return &result, nil
}

// Delete 删除指定宝宝名下的母乳库存记录，未命中返回 [ErrNotFound]。
func (s *Store) Delete(ctx context.Context, babyID, id int64) error {
	res := s.db.WithContext(ctx).Where("id = ? AND baby_id = ?", id, babyID).Delete(&Bag{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}
