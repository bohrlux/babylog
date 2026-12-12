// Package notifications 管理宝宝级后台推送通道配置（Webhook / Bark / ntfy / 企微 / 飞书）、
// 安全出站发送器及基于去重表的后台提醒/疫苗/喂养间隔定时调度器。
package notifications

import "errors"

const (
	maxChannelsPerBaby  = 10
	maxNameLength       = 60
	maxURLLength        = 512
	maxSecretLength     = 256
	maxFeedingAlertHour = 24
	maxLastErrorLength  = 200
)

const (
	// ProviderWebhook 表示通用 JSON Webhook 推送渠道。
	ProviderWebhook = "webhook"
	// ProviderBark 表示 Bark（iOS APNs）推送渠道。
	ProviderBark = "bark"
	// ProviderNtfy 表示 ntfy 推送渠道。
	ProviderNtfy = "ntfy"
	// ProviderWeCom 表示企业微信群机器人推送渠道。
	ProviderWeCom = "wecom"
	// ProviderFeishu 表示飞书群机器人推送渠道。
	ProviderFeishu = "feishu"
)

// ValidationError 表示推送通道配置不符合业务或安全校验规则，映射为 HTTP 400 中文错误。
type ValidationError struct {
	Message string
}

// Error 实现标准 error 接口，返回可直接展示给家长的中文校验消息。
func (e *ValidationError) Error() string { return e.Message }

// ErrNotFound 表示目标推送通道不存在或不属于当前宝宝，映射为 HTTP 404。
var ErrNotFound = errors.New("推送通道不存在或已被删除")

// Channel 对应 SQLite 中的 notification_channels 表；
// 明文密钥 Secret 绝不序列化到 JSON 响应，仅通过 HasSecret 告知前端是否已配置密钥。
type Channel struct {
	ID                int64  `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	BabyID            int64  `gorm:"column:baby_id;not null" json:"-"`
	Name              string `gorm:"column:name;not null" json:"name"`
	Provider          string `gorm:"column:provider;not null" json:"provider"`
	TargetURL         string `gorm:"column:target_url;not null" json:"target_url"`
	Secret            string `gorm:"column:secret;not null;default:''" json:"-"`
	HasSecret         bool   `gorm:"-" json:"has_secret"`
	Enabled           bool   `gorm:"column:enabled;not null" json:"enabled"`
	NotifyReminders   bool   `gorm:"column:notify_reminders;not null" json:"notify_reminders"`
	NotifyVaccines    bool   `gorm:"column:notify_vaccines;not null" json:"notify_vaccines"`
	FeedingAlertHours int    `gorm:"column:feeding_alert_hours;not null" json:"feeding_alert_hours"`
	Timezone          string `gorm:"column:timezone;not null" json:"timezone"`
	LastStatus        string `gorm:"column:last_status;not null;default:''" json:"last_status"`
	LastError         string `gorm:"column:last_error;not null;default:''" json:"last_error"`
	LastSentAt        string `gorm:"column:last_sent_at;not null;default:''" json:"last_sent_at"`
	CreatedAt         string `gorm:"column:created_at;not null" json:"created_at"`
	UpdatedAt         string `gorm:"column:updated_at;not null" json:"updated_at"`
}

// TableName 绑定 notification_channels 表。
func (Channel) TableName() string { return "notification_channels" }

// ChannelInput 表示创建或更新推送通道的输入载荷；
// Secret 为空且 ClearSecret 为 false 时更新保留原密钥，ClearSecret 为 true 时显式清空。
type ChannelInput struct {
	Name              string `json:"name"`
	Provider          string `json:"provider"`
	TargetURL         string `json:"target_url"`
	Secret            string `json:"secret"`
	ClearSecret       bool   `json:"clear_secret"`
	Enabled           bool   `json:"enabled"`
	NotifyReminders   bool   `json:"notify_reminders"`
	NotifyVaccines    bool   `json:"notify_vaccines"`
	FeedingAlertHours int    `json:"feeding_alert_hours"`
	Timezone          string `json:"timezone"`
}

// TestResult 表示一次测试推送的执行结果。
type TestResult struct {
	Delivered  bool   `json:"delivered"`
	StatusText string `json:"status_text"`
	SentAt     string `json:"sent_at"`
}

type deliveryRecord struct {
	ChannelID   int64  `gorm:"column:channel_id;primaryKey"`
	DedupeKey   string `gorm:"column:dedupe_key;primaryKey"`
	DeliveredAt string `gorm:"column:delivered_at;not null"`
}

func (deliveryRecord) TableName() string { return "notification_deliveries" }
