package records

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/nt1r/babylog/backend/internal/timeutil"
	"gorm.io/gorm"
)

// ErrBreastfeedingConflict 表示计时状态已被其他操作改变，客户端应重新读取。
var ErrBreastfeedingConflict = errors.New("亲喂计时已变化，请刷新状态后重试")

// BreastfeedingSegment 保存有效亲喂区间，暂停时间不会进入分段数组。
type BreastfeedingSegment struct {
	Side  string `json:"side"`
	Start string `json:"start"`
	End   string `json:"end"`
}

// BreastfeedingSession 将活动段和历史段分开，刷新与锁屏后的时长均可按时间戳恢复。
type BreastfeedingSession struct {
	ID           int64                  `json:"id" gorm:"primaryKey;autoIncrement"`
	BabyID       int64                  `json:"-"`
	Status       string                 `json:"status"`
	Side         string                 `json:"side"`
	StartedAt    string                 `json:"started_at"`
	ChangedAt    string                 `json:"changed_at"`
	SegmentsJSON string                 `json:"-"`
	Segments     []BreastfeedingSegment `json:"segments" gorm:"-"`
	Revision     int64                  `json:"revision"`
	LeftMin      int                    `json:"left_min"`
	RightMin     int                    `json:"right_min"`
	RecordID     *int64                 `json:"record_id"`
}

// BreastfeedingAction 携带目标版本、实际动作时间及结束确认的左右分钟。
type BreastfeedingAction struct {
	Action   string `json:"action"`
	Side     string `json:"side"`
	At       string `json:"at"`
	Revision int64  `json:"revision"`
	LeftMin  int    `json:"left_min"`
	RightMin int    `json:"right_min"`
	Note     string `json:"note"`
}

func decodeBreastfeeding(session *BreastfeedingSession) error {
	return json.Unmarshal([]byte(session.SegmentsJSON), &session.Segments)
}

// ActiveBreastfeeding 返回唯一活动或暂停会话，已结束状态只通过动作回执返回。
func (s *Store) ActiveBreastfeeding(ctx context.Context, babyID int64) (*BreastfeedingSession, error) {
	if babyID <= 0 {
		return nil, &ValidationError{Message: "宝宝编号无效"}
	}
	var session BreastfeedingSession
	err := s.db.WithContext(ctx).Where("baby_id = ? AND status IN ?", babyID, []string{"active", "paused"}).First(&session).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &session, decodeBreastfeeding(&session)
}

// HandleBreastfeeding 在同一事务中保护活动唯一性、版本与结束入账，重复完成不重复写入。
func (s *Store) HandleBreastfeeding(ctx context.Context, babyID, id int64, in BreastfeedingAction) (*BreastfeedingSession, error) {
	if babyID <= 0 || id < 0 {
		return nil, &ValidationError{Message: "宝宝或计时编号无效"}
	}
	var session BreastfeedingSession
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if id == 0 {
			if in.Action != "start" || (in.Side != BreastSideLeft && in.Side != BreastSideRight) {
				return &ValidationError{Message: "请选择开始亲喂的侧别"}
			}
			start, err := validateTimestamp(in.At, s.now())
			if err != nil {
				return err
			}
			var count int64
			if err := tx.Model(&BreastfeedingSession{}).Where("baby_id = ? AND status IN ?", babyID, []string{"active", "paused"}).Count(&count).Error; err != nil {
				return err
			}
			if count != 0 {
				return ErrBreastfeedingConflict
			}
			stamp := timeutil.FormatUTC(start)
			session = BreastfeedingSession{BabyID: babyID, Status: "active", Side: in.Side, StartedAt: stamp, ChangedAt: stamp, SegmentsJSON: "[]", Segments: []BreastfeedingSegment{}, Revision: 1}
			return tx.Create(&session).Error
		}
		if err := tx.Where("baby_id = ? AND id = ?", babyID, id).First(&session).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if err := decodeBreastfeeding(&session); err != nil {
			return err
		}
		if (session.Status == "completed" && in.Action == "finish") || (session.Status == "cancelled" && in.Action == "cancel") {
			return nil
		}
		if (session.Status != "active" && session.Status != "paused") || session.Revision != in.Revision {
			return ErrBreastfeedingConflict
		}
		if in.Action == "cancel" {
			session.Status = "cancelled"
		} else {
			at, err := validateTimestamp(in.At, s.now())
			if err != nil {
				return err
			}
			changed, err := time.Parse(time.RFC3339, session.ChangedAt)
			if err != nil {
				return err
			}
			if at.Before(changed) {
				return &ValidationError{Message: "动作时间不能早于上次换侧或暂停"}
			}
			if session.Status == "active" {
				if len(session.Segments) >= 500 {
					return &ValidationError{Message: "计时分段过多，请取消后补录"}
				}
				session.Segments = append(session.Segments, BreastfeedingSegment{Side: session.Side, Start: session.ChangedAt, End: timeutil.FormatUTC(at)})
			}
			switch in.Action {
			case "pause":
				if session.Status != "active" {
					return ErrBreastfeedingConflict
				}
				session.Status = "paused"
			case "resume", "switch":
				if (in.Action == "resume" && session.Status != "paused") || (in.Action == "switch" && session.Status != "active") {
					return ErrBreastfeedingConflict
				}
				if in.Side != BreastSideLeft && in.Side != BreastSideRight {
					return &ValidationError{Message: "请选择有效侧别"}
				}
				session.Side = in.Side
				session.Status = "active"
			case "finish":
				if in.LeftMin < 0 || in.RightMin < 0 || in.LeftMin > 180 || in.RightMin > 180 || in.LeftMin+in.RightMin < 1 || in.LeftMin+in.RightMin > 180 {
					return &ValidationError{Message: "左右时长合计须在1至180分钟之间"}
				}
				side := BreastSideBoth
				if in.LeftMin == 0 {
					side = BreastSideRight
				} else if in.RightMin == 0 {
					side = BreastSideLeft
				}
				mode := FeedingModeDirect
				duration := in.LeftMin + in.RightMin
				note := fmt.Sprintf("计时结束确认：左%d分钟，右%d分钟。", in.LeftMin, in.RightMin) + in.Note
				record, err := NewStore(tx).WithClock(s.now).CreateFeeding(ctx, babyID, FeedingInput{Subtype: FeedingSubtypeBreast, FeedingMode: &mode, BreastSide: &side, DurationMin: &duration, RecordedAt: session.StartedAt, Note: note}, WriteOptions{Force: true})
				if err != nil {
					return err
				}
				session.RecordID = &record.ID
				session.LeftMin = in.LeftMin
				session.RightMin = in.RightMin
				session.Status = "completed"
			default:
				return &ValidationError{Message: "计时动作无效"}
			}
			session.ChangedAt = timeutil.FormatUTC(at)
		}
		encoded, err := json.Marshal(session.Segments)
		if err != nil {
			return err
		}
		session.SegmentsJSON = string(encoded)
		session.Revision++
		return tx.Model(&BreastfeedingSession{}).Where("id = ? AND baby_id = ?", id, babyID).Select("status", "side", "changed_at", "segments_json", "revision", "left_min", "right_min", "record_id").Updates(&session).Error
	})
	return &session, err
}
