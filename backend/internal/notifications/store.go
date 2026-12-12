package notifications

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

// Store 封装推送通道在 SQLite 中的持久化、密钥脱敏、校验与手动测试推送。
type Store struct {
	db     *gorm.DB
	client *http.Client
	now    func() time.Time
}

// NewStore 创建推送通道存储实例；client 为 nil 时使用内置安全默认客户端。
func NewStore(db *gorm.DB, client *http.Client) *Store {
	if client == nil {
		client = defaultOutboundClient()
	}
	return &Store{
		db:     db,
		client: client,
		now:    time.Now,
	}
}

// WithClock 替换内部时钟函数（用于确定性测试）。
func (s *Store) WithClock(fn func() time.Time) *Store {
	if fn != nil {
		s.now = fn
	}
	return s
}

func validateChannelInput(in ChannelInput) (ChannelInput, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" || utf8.RuneCountInString(name) > maxNameLength {
		return ChannelInput{}, &ValidationError{Message: fmt.Sprintf("通道名称须为 1 至 %d 个字符", maxNameLength)}
	}
	switch in.Provider {
	case ProviderWebhook, ProviderBark, ProviderNtfy, ProviderWeCom, ProviderFeishu:
	default:
		return ChannelInput{}, &ValidationError{Message: "请选择有效的推送渠道类型"}
	}
	targetURL, err := validateTargetURL(in.TargetURL)
	if err != nil {
		return ChannelInput{}, err
	}
	if utf8.RuneCountInString(in.Secret) > maxSecretLength {
		return ChannelInput{}, &ValidationError{Message: fmt.Sprintf("密钥或签名长度不能超过 %d 个字符", maxSecretLength)}
	}
	if in.FeedingAlertHours < 0 || in.FeedingAlertHours > maxFeedingAlertHour {
		return ChannelInput{}, &ValidationError{Message: fmt.Sprintf("喂养超时提醒小时数应在 0 至 %d 之间", maxFeedingAlertHour)}
	}
	tz := strings.TrimSpace(in.Timezone)
	if tz == "" || strings.EqualFold(tz, "Local") {
		return ChannelInput{}, &ValidationError{Message: "请选择明确的 IANA 时区"}
	}
	if _, err := timeutil.LoadLocation(tz); err != nil {
		return ChannelInput{}, &ValidationError{Message: err.Error()}
	}
	return ChannelInput{
		Name:              name,
		Provider:          in.Provider,
		TargetURL:         targetURL,
		Secret:            strings.TrimSpace(in.Secret),
		ClearSecret:       in.ClearSecret,
		Enabled:           in.Enabled,
		NotifyReminders:   in.NotifyReminders,
		NotifyVaccines:    in.NotifyVaccines,
		FeedingAlertHours: in.FeedingAlertHours,
		Timezone:          tz,
	}, nil
}

func maskChannel(ch Channel) Channel {
	ch.HasSecret = ch.Secret != ""
	ch.Secret = ""
	return ch
}

// List 返回指定宝宝下的全部推送通道（按创建时间倒序，明文密钥已脱敏为 HasSecret）。
func (s *Store) List(ctx context.Context, babyID int64) ([]Channel, error) {
	var rows []Channel
	if err := s.db.WithContext(ctx).Where("baby_id = ?", babyID).Order("id DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]Channel, 0, len(rows))
	for _, r := range rows {
		out = append(out, maskChannel(r))
	}
	return out, nil
}

// Create 校验并新建指定宝宝的推送通道（每宝宝上限 10 条）。
func (s *Store) Create(ctx context.Context, babyID int64, in ChannelInput) (*Channel, error) {
	if babyID <= 0 {
		return nil, &ValidationError{Message: "无效的宝宝编号"}
	}
	clean, err := validateChannelInput(in)
	if err != nil {
		return nil, err
	}
	nowStr := timeutil.FormatUTC(s.now())
	var created Channel
	txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&Channel{}).Where("baby_id = ?", babyID).Count(&count).Error; err != nil {
			return err
		}
		if count >= maxChannelsPerBaby {
			return &ValidationError{Message: fmt.Sprintf("每个宝宝最多配置 %d 个推送通道", maxChannelsPerBaby)}
		}
		created = Channel{
			BabyID:            babyID,
			Name:              clean.Name,
			Provider:          clean.Provider,
			TargetURL:         clean.TargetURL,
			Secret:            clean.Secret,
			Enabled:           clean.Enabled,
			NotifyReminders:   clean.NotifyReminders,
			NotifyVaccines:    clean.NotifyVaccines,
			FeedingAlertHours: clean.FeedingAlertHours,
			Timezone:          clean.Timezone,
			CreatedAt:         nowStr,
			UpdatedAt:         nowStr,
		}
		return tx.Create(&created).Error
	})
	if txErr != nil {
		return nil, txErr
	}
	masked := maskChannel(created)
	return &masked, nil
}

var channelUpdateCols = []string{
	"name", "provider", "target_url", "secret", "enabled",
	"notify_reminders", "notify_vaccines", "feeding_alert_hours", "timezone", "updated_at",
}

// Update 在事务内更新指定宝宝的推送通道；遵循密钥三态语义（ClearSecret 清空 / 非空覆盖 / 留空保留）。
func (s *Store) Update(ctx context.Context, babyID, id int64, in ChannelInput) (*Channel, error) {
	if babyID <= 0 || id <= 0 {
		return nil, &ValidationError{Message: "无效的通道编号"}
	}
	clean, err := validateChannelInput(in)
	if err != nil {
		return nil, err
	}
	nowStr := timeutil.FormatUTC(s.now())
	var ch Channel
	txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("id = ? AND baby_id = ?", id, babyID).First(&ch).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		ch.Name = clean.Name
		ch.Provider = clean.Provider
		ch.TargetURL = clean.TargetURL
		if clean.ClearSecret {
			ch.Secret = ""
		} else if clean.Secret != "" {
			ch.Secret = clean.Secret
		}
		ch.Enabled = clean.Enabled
		ch.NotifyReminders = clean.NotifyReminders
		ch.NotifyVaccines = clean.NotifyVaccines
		ch.FeedingAlertHours = clean.FeedingAlertHours
		ch.Timezone = clean.Timezone
		ch.UpdatedAt = nowStr
		return tx.Model(&ch).Select(channelUpdateCols).Updates(&ch).Error
	})
	if txErr != nil {
		return nil, txErr
	}
	masked := maskChannel(ch)
	return &masked, nil
}

// Delete 删除指定宝宝的推送通道（级联清理历史投递去重记录）。
func (s *Store) Delete(ctx context.Context, babyID, id int64) error {
	res := s.db.WithContext(ctx).Where("id = ? AND baby_id = ?", id, babyID).Delete(&Channel{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// TestSend 向指定宝宝的推送通道发送一条测试通知，并持久化记录最近投递状态（含脱敏错误）。
func (s *Store) TestSend(ctx context.Context, babyID, id int64, babyName string) (*TestResult, error) {
	var ch Channel
	if err := s.db.WithContext(ctx).Where("id = ? AND baby_id = ?", id, babyID).First(&ch).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	now := s.now()
	sentAt := timeutil.FormatUTC(now)
	displayName := strings.TrimSpace(babyName)
	if displayName == "" {
		displayName = "宝宝"
	}

	sendErr := sendToChannel(ctx, s.client, ch, messagePayload{
		Event:    "test",
		Title:    fmt.Sprintf("BabyLog 测试推送 · %s", displayName),
		Body:     fmt.Sprintf("这是一条来自 BabyLog 的测试通知，通道「%s」配置可用。", ch.Name),
		BabyName: displayName,
		SentAt:   sentAt,
	}, now)

	lastStatus := "success"
	lastErr := ""
	statusText := "测试推送已成功送达"
	delivered := true
	if sendErr != nil {
		delivered = false
		lastStatus = "failed"
		lastErr = truncateRunes(sendErr.Error(), maxLastErrorLength)
		statusText = lastErr
	}

	if err := s.db.WithContext(ctx).Model(&Channel{}).
		Where("id = ? AND baby_id = ?", id, babyID).
		Select("last_status", "last_error", "last_sent_at", "updated_at").
		Updates(&Channel{
			LastStatus: lastStatus,
			LastError:  lastErr,
			LastSentAt: sentAt,
			UpdatedAt:  sentAt,
		}).Error; err != nil {
		return nil, err
	}

	return &TestResult{
		Delivered:  delivered,
		StatusText: statusText,
		SentAt:     sentAt,
	}, nil
}

func truncateRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	runes := []rune(s)
	return string(runes[:max])
}
