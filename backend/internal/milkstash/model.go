// Package milkstash 管理宝宝吸奶记录、冷藏/冷冻母乳库存、效期预警与消耗关联瓶喂记录。
package milkstash

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/timeutil"
)

const (
	// StorageFridge 与 StorageFreezer 定义母乳存放方式。
	StorageFridge  = "fridge"
	StorageFreezer = "freezer"

	// StatusInStock 等常量定义母乳库存状态生命周期。
	StatusInStock  = "in_stock"
	StatusThawed   = "thawed"
	StatusConsumed = "consumed"

	minAmountML = 1
	maxAmountML = 1000
	maxSideML   = 500
	maxNoteLen  = records.MaxNoteLength

	fridgeDefaultHours       = 96
	freezerDefaultHours      = 180 * 24
	maxExpiryHours           = 366 * 24
	fridgeExpiringSoonWindow = 24 * time.Hour
	freezerExpiringSoonWin   = 14 * 24 * time.Hour
)

// ValidationError 表示吸奶或库存输入不符合业务规则，映射为 HTTP 400。
type ValidationError struct {
	Message string
}

// Error 实现内置 error 接口，返回中文校验错误提示。
func (e *ValidationError) Error() string { return e.Message }

// ErrNotFound 表示目标母乳库存袋不存在或不属于当前宝宝，映射为 HTTP 404。
var ErrNotFound = errors.New("母乳库存记录不存在或已被删除")

// ErrConflict 表示对已消耗库存执行非法编辑或重复消耗，映射为 HTTP 409。
var ErrConflict = errors.New("该袋母乳已消耗，无法重复操作")

// Bag 对应 SQLite 中的 milk_stash_bags 表并附带实时推导的效期状态标志。
type Bag struct {
	records.Attribution
	ID              int64   `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	BabyID          int64   `gorm:"column:baby_id;not null" json:"-"`
	PumpedAt        string  `gorm:"column:pumped_at;not null" json:"pumped_at"`
	LeftML          int     `gorm:"column:left_ml;not null;default:0" json:"left_ml"`
	RightML         int     `gorm:"column:right_ml;not null;default:0" json:"right_ml"`
	AmountML        int     `gorm:"column:amount_ml;not null" json:"amount_ml"`
	Storage         string  `gorm:"column:storage;not null" json:"storage"`
	ExpiresAt       string  `gorm:"column:expires_at;not null" json:"expires_at"`
	Status          string  `gorm:"column:status;not null;default:'in_stock'" json:"status"`
	ConsumedAt      *string `gorm:"column:consumed_at" json:"consumed_at"`
	FeedingRecordID *int64  `gorm:"column:feeding_record_id" json:"feeding_record_id"`
	Note            string  `gorm:"column:note;not null;default:''" json:"note"`
	ExpiringSoon    bool    `gorm:"->;-:migration" json:"expiring_soon"`
	Expired         bool    `gorm:"->;-:migration" json:"expired"`
	CreatedAt       string  `gorm:"column:created_at;not null" json:"created_at"`
	UpdatedAt       string  `gorm:"column:updated_at;not null" json:"updated_at"`
}

// TableName 指定 GORM 映射的底层表名为 milk_stash_bags。
func (Bag) TableName() string { return "milk_stash_bags" }

// CreateInput 表示新增吸奶与入库记录请求载荷。
type CreateInput struct {
	PumpedAt  string  `json:"pumped_at"`
	LeftML    int     `json:"left_ml"`
	RightML   int     `json:"right_ml"`
	AmountML  int     `json:"amount_ml"`
	Storage   string  `json:"storage"`
	ExpiresAt *string `json:"expires_at"`
	Note      string  `json:"note"`
}

// UpdateInput 表示更新在库/解冻中母乳袋状态或基础信息的请求载荷。
type UpdateInput struct {
	PumpedAt  string  `json:"pumped_at"`
	LeftML    int     `json:"left_ml"`
	RightML   int     `json:"right_ml"`
	AmountML  int     `json:"amount_ml"`
	Storage   string  `json:"storage"`
	ExpiresAt *string `json:"expires_at"`
	Status    string  `json:"status"`
	Note      string  `json:"note"`
}

// ConsumeInput 表示消耗母乳袋（可选同步写入一笔瓶喂母乳记录）的请求载荷。
type ConsumeInput struct {
	LogFeeding bool    `json:"log_feeding"`
	ConsumedAt *string `json:"consumed_at"`
	Note       string  `json:"note"`
}

// Overview 表示单宝宝母乳库存汇总及按状态排序后的明细列表。
type Overview struct {
	Bags              []Bag `json:"bags"`
	FridgeTotalML     int   `json:"fridge_total_ml"`
	FreezerTotalML    int   `json:"freezer_total_ml"`
	InStockCount      int   `json:"in_stock_count"`
	ExpiringSoonCount int   `json:"expiring_soon_count"`
}

// ConsumeResult 表示消耗库存袋后的结果与关联生成的瓶喂记录（若开启同步记录）。
type ConsumeResult struct {
	Bag           Bag                    `json:"bag"`
	FeedingRecord *records.FeedingRecord `json:"feeding_record"`
}

type validatedBag struct {
	pumpedAt  string
	leftML    int
	rightML   int
	amountML  int
	storage   string
	expiresAt string
	note      string
}

func validateBagCore(pumpedRaw string, leftML, rightML, amountML int, storageRaw string, expiresRaw *string, noteRaw string, now time.Time) (validatedBag, error) {
	pumpedAt, err := timeutil.ParseTimestamp(pumpedRaw)
	if err != nil {
		return validatedBag{}, &ValidationError{Message: err.Error()}
	}
	if timeutil.IsBeyondFutureSkew(pumpedAt, now) {
		return validatedBag{}, &ValidationError{Message: "吸奶时间不能晚于当前时间"}
	}
	if leftML < 0 || leftML > maxSideML || rightML < 0 || rightML > maxSideML {
		return validatedBag{}, &ValidationError{Message: "单侧吸奶量应在 0 至 500 ml 之间"}
	}
	sideSum := leftML + rightML
	resolvedAmount := amountML
	if resolvedAmount == 0 && sideSum > 0 {
		resolvedAmount = sideSum
	} else if sideSum > 0 && resolvedAmount != sideSum {
		return validatedBag{}, &ValidationError{Message: "总奶量需等于左右两侧吸奶量之和"}
	}
	if resolvedAmount < minAmountML || resolvedAmount > maxAmountML {
		return validatedBag{}, &ValidationError{Message: "吸奶总奶量应在 1 至 1000 ml 之间"}
	}

	storage := strings.TrimSpace(storageRaw)
	if storage != StorageFridge && storage != StorageFreezer {
		return validatedBag{}, &ValidationError{Message: "请选择有效的保存方式（冷藏或冷冻）"}
	}

	var expiresAt time.Time
	if expiresRaw != nil && strings.TrimSpace(*expiresRaw) != "" {
		parsedExp, expErr := timeutil.ParseTimestamp(*expiresRaw)
		if expErr != nil {
			return validatedBag{}, &ValidationError{Message: "有效期时间格式无效"}
		}
		if !parsedExp.After(pumpedAt) {
			return validatedBag{}, &ValidationError{Message: "有效期必须晚于吸奶时间"}
		}
		if parsedExp.Sub(pumpedAt) > maxExpiryHours*time.Hour {
			return validatedBag{}, &ValidationError{Message: "有效期跨度不能超过 366 天"}
		}
		expiresAt = parsedExp
	} else if storage == StorageFridge {
		expiresAt = pumpedAt.Add(fridgeDefaultHours * time.Hour)
	} else {
		expiresAt = pumpedAt.Add(freezerDefaultHours * time.Hour)
	}

	note := strings.TrimSpace(noteRaw)
	if utf8.RuneCountInString(note) > maxNoteLen {
		return validatedBag{}, &ValidationError{Message: "备注最多 500 个字"}
	}

	return validatedBag{
		pumpedAt:  timeutil.FormatUTC(pumpedAt),
		leftML:    leftML,
		rightML:   rightML,
		amountML:  resolvedAmount,
		storage:   storage,
		expiresAt: timeutil.FormatUTC(expiresAt),
		note:      note,
	}, nil
}

func populateExpiryFlags(bag *Bag, now time.Time) {
	if bag.Status == StatusConsumed {
		bag.Expired = false
		bag.ExpiringSoon = false
		return
	}
	expAt, err := timeutil.ParseTimestamp(bag.ExpiresAt)
	if err != nil {
		return
	}
	if !expAt.After(now) {
		bag.Expired = true
		bag.ExpiringSoon = true
		return
	}
	win := freezerExpiringSoonWin
	if bag.Storage == StorageFridge {
		win = fridgeExpiringSoonWindow
	}
	if expAt.Sub(now) <= win {
		bag.ExpiringSoon = true
	}
}
