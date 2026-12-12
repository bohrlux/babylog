package records

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strconv"
	"time"

	"gorm.io/gorm"
)

// 保存操作保留原始回执；时间编码的标识让过期重试即使缺少回执也不能创建新记录。
var (
	ErrSaveConflict  = errors.New("这次保存的内容与原提交不同，请先核对原保存结果")
	ErrSaveExpired   = errors.New("已超过30天核对期限，请先人工检查记录，勿直接重复保存")
	operationPattern = regexp.MustCompile(`^[0-9]{13}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
)

// SaveOperationInput 以分类选择严格解码的既有创建载荷，不允许编辑或删除混入创建事务。
type SaveOperationInput struct {
	Category string          `json:"category"`
	Payload  json.RawMessage `json:"payload"`
}

// SaveOperationResult 区分可回读的成功与已撤销结果，避免把历史回执当作当前仍存在的记录。
type SaveOperationResult struct {
	State  string          `json:"state"`
	Result json.RawMessage `json:"result,omitempty"`
}

type recordSaveOperation struct {
	UserID      int64  `gorm:"primaryKey"`
	BabyID      int64  `gorm:"primaryKey"`
	OperationID string `gorm:"primaryKey"`
	InputHash   string
	Result      string
	Refs        string
}

type operationRef struct {
	Category string `json:"category"`
	ID       int64  `json:"id"`
}

func (s *Store) validateOperation(userID, babyID int64, id string) error {
	if userID <= 0 || babyID <= 0 || !operationPattern.MatchString(id) {
		return &ValidationError{Message: "保存标识无效"}
	}
	ms, err := strconv.ParseInt(id[:13], 10, 64)
	if err != nil {
		return &ValidationError{Message: "保存时间无效"}
	}
	issued := time.UnixMilli(ms)
	if issued.After(s.now().Add(5 * time.Minute)) {
		return &ValidationError{Message: "设备时间超前，请校准后重试"}
	}
	if !issued.After(s.now().Add(-30 * 24 * time.Hour)) {
		return ErrSaveExpired
	}
	return nil
}

// decodeOperationPayload 同时拒绝未知字段、空载荷与尾随 JSON，防止新入口放宽既有 CRUD 契约。
func decodeOperationPayload(raw json.RawMessage, dst any) error {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return &ValidationError{Message: "保存内容不能为空"}
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return &ValidationError{Message: "保存内容格式不正确"}
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		return &ValidationError{Message: "保存内容格式不正确"}
	}
	return nil
}

// operationPayload 仅选择既有 DTO，摘要使用类型化 JSON，忽略对象键顺序但保留数组顺序及字段值。
func operationPayload(in SaveOperationInput) (any, error) {
	var payload any
	switch in.Category {
	case "feeding":
		payload = &FeedingInput{}
	case "sleep":
		payload = &SleepInput{}
	case "care":
		payload = &CareInput{}
	case "health":
		payload = &HealthInput{}
	case "batch":
		payload = &BatchCreateInput{}
	default:
		return nil, &ValidationError{Message: "保存分类无效"}
	}
	return payload, decodeOperationPayload(in.Payload, payload)
}

// SaveOperation 把创建与回执包在同一事务内；已有标识先检查摘要，再读取回执，不再次执行创建。
func (s *Store) SaveOperation(ctx context.Context, userID, babyID int64, id string, in SaveOperationInput, opts ...WriteOptions) (*SaveOperationResult, error) {
	if err := s.validateOperation(userID, babyID, id); err != nil {
		return nil, err
	}
	payload, err := operationPayload(in)
	if err != nil {
		return nil, err
	}
	canonical, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(append([]byte(in.Category+":"), canonical...))
	hash := hex.EncodeToString(digest[:])
	var out *SaveOperationResult
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var prior recordSaveOperation
		err := tx.Where("user_id = ? AND baby_id = ? AND operation_id = ?", userID, babyID, id).First(&prior).Error
		if err == nil {
			if prior.InputHash != hash {
				return ErrSaveConflict
			}
			out, err = readOperationResult(tx, prior)
			return err
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		target := &Store{db: tx, now: s.now}
		result, refs, err := target.createOperationRecords(ctx, babyID, payload, opts...)
		if err != nil {
			return err
		}
		encoded, err := json.Marshal(result)
		if err != nil {
			return err
		}
		encodedRefs, err := json.Marshal(refs)
		if err != nil {
			return err
		}
		row := recordSaveOperation{UserID: userID, BabyID: babyID, OperationID: id, InputHash: hash, Result: string(encoded), Refs: string(encodedRefs)}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		out = &SaveOperationResult{State: "saved", Result: encoded}
		return nil
	})
	return out, err
}

func (s *Store) createOperationRecords(ctx context.Context, babyID int64, payload any, opts ...WriteOptions) (any, []operationRef, error) {
	var result any
	var refs []operationRef
	switch in := payload.(type) {
	case *FeedingInput:
		r, err := s.CreateFeeding(ctx, babyID, *in, opts...)
		if err != nil {
			return nil, nil, err
		}
		result = map[string]any{"record": r}
		refs = append(refs, operationRef{"feeding", r.ID})
	case *SleepInput:
		r, err := s.CreateSleep(ctx, babyID, *in, opts...)
		if err != nil {
			return nil, nil, err
		}
		result = map[string]any{"record": r}
		refs = append(refs, operationRef{"sleep", r.ID})
	case *CareInput:
		r, err := s.CreateCare(ctx, babyID, *in, opts...)
		if err != nil {
			return nil, nil, err
		}
		result = map[string]any{"record": r}
		refs = append(refs, operationRef{"care", r.ID})
	case *HealthInput:
		r, err := s.CreateHealth(ctx, babyID, *in, opts...)
		if err != nil {
			return nil, nil, err
		}
		result = map[string]any{"record": r}
		refs = append(refs, operationRef{"health", r.ID})
	case *BatchCreateInput:
		r, err := s.BatchCreate(ctx, babyID, *in, opts...)
		if err != nil {
			return nil, nil, err
		}
		result = r
		for _, item := range r.Feedings {
			refs = append(refs, operationRef{"feeding", item.ID})
		}
		for _, item := range r.Cares {
			refs = append(refs, operationRef{"care", item.ID})
		}
	default:
		return nil, nil, &ValidationError{Message: "保存内容无效"}
	}
	return result, refs, nil
}

// GetSaveOperation 在一个读取事务内核对回执及关联记录，不修改任何业务行。
func (s *Store) GetSaveOperation(ctx context.Context, userID, babyID int64, id string) (*SaveOperationResult, error) {
	if err := s.validateOperation(userID, babyID, id); err != nil {
		return nil, err
	}
	var out *SaveOperationResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row recordSaveOperation
		if err := tx.Where("user_id = ? AND baby_id = ? AND operation_id = ?", userID, babyID, id).First(&row).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		var err error
		out, err = readOperationResult(tx, row)
		return err
	})
	return out, err
}

func readOperationResult(tx *gorm.DB, row recordSaveOperation) (*SaveOperationResult, error) {
	var refs []operationRef
	if err := json.Unmarshal([]byte(row.Refs), &refs); err != nil {
		return nil, err
	}
	for _, ref := range refs {
		var model any
		switch ref.Category {
		case "feeding":
			model = &FeedingRecord{}
		case "sleep":
			model = &SleepRecord{}
		case "care":
			model = &CareRecord{}
		case "health":
			model = &HealthRecord{}
		default:
			return nil, errors.New("保存回执分类无效")
		}
		var count int64
		if err := tx.Model(model).Where("baby_id = ? AND id = ?", row.BabyID, ref.ID).Count(&count).Error; err != nil {
			return nil, err
		}
		if count == 0 {
			return &SaveOperationResult{State: "removed"}, nil
		}
	}
	return &SaveOperationResult{State: "saved", Result: json.RawMessage(row.Result)}, nil
}
