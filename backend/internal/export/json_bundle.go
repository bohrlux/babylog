package export

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/timeutil"
)

// BabyJSONBundle 表示单宝宝可移植的完整 JSON 数据包，便于迁移与增量恢复。
type BabyJSONBundle struct {
	FormatVersion int                    `json:"format_version"`
	ExportedAt    string                 `json:"exported_at"`
	BabyNickname  string                 `json:"baby_nickname"`
	Feedings      []records.FeedingInput `json:"feedings"`
	Sleeps        []records.SleepInput   `json:"sleeps"`
	Cares         []records.CareInput    `json:"cares"`
	Healths       []records.HealthInput  `json:"healths"`
}

// ImportBabyJSONRequest 表示上传导入的 JSON 数据包结构（由 DisallowUnknownFields 严格解码）。
type ImportBabyJSONRequest struct {
	FormatVersion int                    `json:"format_version"`
	ExportedAt    string                 `json:"exported_at"`
	BabyNickname  string                 `json:"baby_nickname"`
	Feedings      []records.FeedingInput `json:"feedings"`
	Sleeps        []records.SleepInput   `json:"sleeps"`
	Cares         []records.CareInput    `json:"cares"`
	Healths       []records.HealthInput  `json:"healths"`
}

// BuildJSONBundle 导出目标宝宝的全部四类照护记录并生成带安全文件名的格式化 JSON 附件。
func (s *Service) BuildJSONBundle(ctx context.Context, babyID int64, nickname string) (*Result, error) {
	if babyID <= 0 {
		return nil, &ValidationError{Message: "无效的宝宝编号"}
	}
	feedings, sleeps, cares, healths, err := s.store.ExportAllForJSON(ctx, babyID)
	if err != nil {
		return nil, err
	}

	now := s.now().UTC()
	safeNick := sanitizeFilenameSegment(nickname)
	if safeNick == "" {
		safeNick = "宝宝"
	}

	bundle := BabyJSONBundle{
		FormatVersion: 1,
		ExportedAt:    timeutil.FormatUTC(now),
		BabyNickname:  nickname,
		Feedings:      feedings,
		Sleeps:        sleeps,
		Cares:         cares,
		Healths:       healths,
	}
	content, err := json.MarshalIndent(bundle, "", "  ")
	if err != nil {
		return nil, err
	}

	dateCompact := now.Format("20060102")
	return &Result{
		FilenameASCII: fmt.Sprintf("babylog-bundle-%s.json", dateCompact),
		FilenameUTF8:  fmt.Sprintf("%s-完整数据-%s.json", safeNick, now.Format(timeutil.DateLayout)),
		Content:       content,
	}, nil
}

// ImportJSONBundle 校验数据包版本并委托记录存储层在单事务内原子导入去重落库。
func (s *Service) ImportJSONBundle(ctx context.Context, babyID int64, req ImportBabyJSONRequest) (*records.ImportBundleResult, error) {
	if babyID <= 0 {
		return nil, &ValidationError{Message: "无效的宝宝编号"}
	}
	if req.FormatVersion != 0 && req.FormatVersion != 1 {
		return nil, &ValidationError{Message: "不支持的备份文件格式版本"}
	}
	return s.store.ImportBundle(ctx, babyID, records.ImportBundleInput{
		Feedings: req.Feedings,
		Sleeps:   req.Sleeps,
		Cares:    req.Cares,
		Healths:  req.Healths,
	})
}
