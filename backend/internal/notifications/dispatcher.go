package notifications

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/nt1r/babylog/backend/internal/baby"
	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/reminders"
	"github.com/nt1r/babylog/backend/internal/timeutil"
	"github.com/nt1r/babylog/backend/internal/vaccines"
)

// Dispatcher 定期扫描启用中的推送通道，向家长推送到期提醒、疫苗关注与喂养超时预警，
// 并在发送前后通过 notification_deliveries 去重防止多轮轮询重复打扰。
type Dispatcher struct {
	db       *gorm.DB
	remStore *reminders.Store
	vacStore *vaccines.Store
	recStore *records.Store
	client   *http.Client
	now      func() time.Time
	logger   *slog.Logger
}

// NewDispatcher 创建后台推送调度器；依赖由服务装配层显式注入。
func NewDispatcher(
	db *gorm.DB,
	remStore *reminders.Store,
	vacStore *vaccines.Store,
	recStore *records.Store,
	client *http.Client,
	logger *slog.Logger,
) *Dispatcher {
	if client == nil {
		client = defaultOutboundClient()
	}
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	return &Dispatcher{
		db:       db,
		remStore: remStore,
		vacStore: vacStore,
		recStore: recStore,
		client:   client,
		now:      time.Now,
		logger:   logger,
	}
}

// WithClock 替换内部时钟函数并同步作用于依赖存储，用于确定性测试。
func (d *Dispatcher) WithClock(fn func() time.Time) *Dispatcher {
	if fn != nil {
		d.now = fn
		if d.remStore != nil {
			d.remStore.WithClock(fn)
		}
		if d.vacStore != nil {
			d.vacStore.WithClock(fn)
		}
		if d.recStore != nil {
			d.recStore.WithClock(fn)
		}
	}
	return d
}

// Start 在后台协程中按指定周期运行 [Dispatcher.RunOnce]，并在 ctx 取消时优雅退出。
func (d *Dispatcher) Start(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = time.Minute
	}
	ticker := time.NewTicker(interval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
				if err := d.RunOnce(runCtx); err != nil && ctx.Err() == nil {
					d.logger.Warn("notifications dispatch round failed", "error", err)
				}
				cancel()
			}
		}
	}()
}

// RunOnce 执行单轮扫描与去重推送（适合定时轮询与测试确定性触发）。
func (d *Dispatcher) RunOnce(ctx context.Context) error {
	var channels []Channel
	if err := d.db.WithContext(ctx).Where("enabled = ?", true).Find(&channels).Error; err != nil {
		return err
	}
	if len(channels) == 0 {
		return nil
	}

	now := d.now()
	cutoff := timeutil.FormatUTC(now.AddDate(0, 0, -90))
	_ = d.db.WithContext(ctx).Where("delivered_at < ?", cutoff).Delete(&deliveryRecord{}).Error

	babyCache := make(map[int64]*baby.Profile)
	remCache := make(map[int64]*reminders.Overview)
	vacCache := make(map[string]*vaccines.OverviewResponse)
	hlCache := make(map[int64]*records.LatestHighlights)

	for _, ch := range channels {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		profile, ok := babyCache[ch.BabyID]
		if !ok {
			var p baby.Profile
			if err := d.db.WithContext(ctx).Table("baby_profiles").Where("id = ?", ch.BabyID).Limit(1).Find(&p).Error; err != nil { // cross-table: 调度器按 baby_id 只读查询宝宝昵称与出生日期用于构建提醒内容。
				continue
			}
			if p.ID == 0 {
				continue
			}
			profile = &p
			babyCache[ch.BabyID] = profile
		}

		loc := timeutil.OrDefaultLocation(nil)
		if loaded, err := timeutil.LoadLocation(ch.Timezone); err == nil {
			loc = loaded
		}

		if ch.NotifyReminders && d.remStore != nil {
			d.dispatchReminders(ctx, ch, profile, now, remCache)
		}
		if ch.NotifyVaccines && d.vacStore != nil {
			d.dispatchVaccines(ctx, ch, profile, loc, now, vacCache)
		}
		if ch.FeedingAlertHours > 0 && d.recStore != nil {
			d.dispatchFeedingAlert(ctx, ch, profile, now, hlCache)
		}
	}
	return nil
}

func (d *Dispatcher) dispatchReminders(
	ctx context.Context,
	ch Channel,
	profile *baby.Profile,
	now time.Time,
	cache map[int64]*reminders.Overview,
) {
	overview, ok := cache[ch.BabyID]
	if !ok {
		res, err := d.remStore.Overview(ctx, ch.BabyID)
		if err != nil {
			return
		}
		overview = res
		cache[ch.BabyID] = overview
	}
	windowStart := now.Add(-15 * time.Minute)
	windowEnd := now.Add(time.Minute)
	for _, occ := range overview.Pending {
		scheduled, err := time.Parse(time.RFC3339, occ.ScheduledAt)
		if err != nil {
			continue
		}
		if scheduled.Before(windowStart) || scheduled.After(windowEnd) {
			continue
		}
		dedupeKey := fmt.Sprintf("reminder:%d:%s:%s", occ.PlanID, occ.LocalDate, occ.ScheduledAt)
		d.sendDeduplicated(ctx, ch, dedupeKey, messagePayload{
			Event:    "reminder_due",
			Title:    fmt.Sprintf("BabyLog 照护提醒 · %s", profile.Nickname),
			Body:     fmt.Sprintf("该处理「%s」了（计划时间 %s）。", occ.Title, occ.ScheduledAt),
			BabyName: profile.Nickname,
			SentAt:   timeutil.FormatUTC(now),
		}, now)
	}
}

func (d *Dispatcher) dispatchVaccines(
	ctx context.Context,
	ch Channel,
	profile *baby.Profile,
	loc *time.Location,
	now time.Time,
	cache map[string]*vaccines.OverviewResponse,
) {
	// 每日当地 09:00 后再触发疫苗关注推送，避免凌晨打扰家长。
	if now.In(loc).Hour() < 9 {
		return
	}
	cacheKey := fmt.Sprintf("%d:%s", ch.BabyID, loc.String())
	overview, ok := cache[cacheKey]
	if !ok {
		res, err := d.vacStore.GetOverview(ctx, profile, loc)
		if err != nil {
			return
		}
		overview = res
		cache[cacheKey] = overview
	}
	focus := overview.Summary.NextFocus
	if focus == nil {
		return
	}
	if focus.Kind != vaccines.AlertScheduledOverdue &&
		focus.Kind != vaccines.AlertScheduledSoon &&
		focus.Kind != vaccines.AlertOverdue &&
		focus.Kind != vaccines.AlertDueSoon {
		return
	}
	todayKey := timeutil.LocalDateKey(now, loc)
	dedupeKey := fmt.Sprintf("vaccine:%s:%s:%s", todayKey, focus.Kind, focus.TargetDate)
	d.sendDeduplicated(ctx, ch, dedupeKey, messagePayload{
		Event:    "vaccine_alert",
		Title:    fmt.Sprintf("BabyLog 疫苗提醒 · %s", profile.Nickname),
		Body:     fmt.Sprintf("%s（%s，日期 %s），请留意及时安排接种。", focus.AgeLabel, focus.Kind, focus.TargetDate),
		BabyName: profile.Nickname,
		SentAt:   timeutil.FormatUTC(now),
	}, now)
}

func (d *Dispatcher) dispatchFeedingAlert(
	ctx context.Context,
	ch Channel,
	profile *baby.Profile,
	now time.Time,
	cache map[int64]*records.LatestHighlights,
) {
	hl, ok := cache[ch.BabyID]
	if !ok {
		res, err := d.recStore.ReadLatestHighlights(ctx, ch.BabyID)
		if err != nil {
			return
		}
		hl = res
		cache[ch.BabyID] = hl
	}
	if hl.LastFeedingAt == nil {
		return
	}
	lastFeed, err := timeutil.ParseTimestamp(*hl.LastFeedingAt)
	if err != nil {
		return
	}
	elapsed := now.Sub(lastFeed)
	threshold := time.Duration(ch.FeedingAlertHours) * time.Hour
	if elapsed < threshold || elapsed > 24*time.Hour {
		return
	}
	dedupeKey := fmt.Sprintf("feeding_overdue:%s:%d", *hl.LastFeedingAt, ch.FeedingAlertHours)
	hours := int(elapsed.Hours())
	mins := int(elapsed.Minutes()) % 60
	d.sendDeduplicated(ctx, ch, dedupeKey, messagePayload{
		Event:    "feeding_interval",
		Title:    fmt.Sprintf("BabyLog 喂养间隔提醒 · %s", profile.Nickname),
		Body:     fmt.Sprintf("距离上次喂养已过去 %d 小时 %d 分钟，超过设定的 %d 小时提醒阈值。", hours, mins, ch.FeedingAlertHours),
		BabyName: profile.Nickname,
		SentAt:   timeutil.FormatUTC(now),
	}, now)
}

func (d *Dispatcher) sendDeduplicated(ctx context.Context, ch Channel, dedupeKey string, msg messagePayload, now time.Time) {
	var existing int64
	if err := d.db.WithContext(ctx).Model(&deliveryRecord{}).
		Where("channel_id = ? AND dedupe_key = ?", ch.ID, dedupeKey).
		Count(&existing).Error; err != nil || existing > 0 {
		return
	}

	sentAt := timeutil.FormatUTC(now)
	sendErr := sendToChannel(ctx, d.client, ch, msg, now)
	if sendErr != nil {
		errText := truncateRunes(sendErr.Error(), maxLastErrorLength)
		_ = d.db.WithContext(ctx).Model(&Channel{}).
			Where("id = ?", ch.ID).
			Select("last_status", "last_error", "last_sent_at", "updated_at").
			Updates(&Channel{
				LastStatus: "failed",
				LastError:  errText,
				LastSentAt: sentAt,
				UpdatedAt:  sentAt,
			}).Error
		return
	}

	_ = d.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&deliveryRecord{
		ChannelID:   ch.ID,
		DedupeKey:   dedupeKey,
		DeliveredAt: sentAt,
	}).Error
	_ = d.db.WithContext(ctx).Model(&Channel{}).
		Where("id = ?", ch.ID).
		Select("last_status", "last_error", "last_sent_at", "updated_at").
		Updates(&Channel{
			LastStatus: "success",
			LastError:  "",
			LastSentAt: sentAt,
			UpdatedAt:  sentAt,
		}).Error
}
