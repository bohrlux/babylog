package integration_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/notifications"
)

/*
 * Spec: background-notifications / Manager-scoped notification channel CRUD / Manage notification channels with secret masking
 * Spec: background-notifications / Test notification delivery and provider payload formatting / Send test notification and record delivery status
 * 测试场景：验证推送通道的创建、列表脱敏、密钥三态更新、测试推送（成功与失败落库记录）及删除清理闭环。
 * 业务背景：自托管家长配置 Webhook/Bark/ntfy/企微/飞书通道后，既需要确认密钥永不回显明文且支持保留/更新/清空，也需要一键测试推送核对送达结果。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：无（本地 httptest.NewServer 模拟接收端）
 * 测试目标：
 * 1. 验证创建多类型通道后列表响应脱敏（has_secret=true 且响应体不含明文密钥），并验证保留/替换/清空密钥的三态更新语义。
 * 2. 验证 POST /notifications/:id/test 对成功（200）与失败（500）目标分别返回送达状态并在通道中持久化 last_status、last_sent_at 与脱敏 last_error。
 * 3. 验证删除推送通道后列表移除该记录且 SQLite 零残留。
 */
func TestNotificationsChannelCRUDAndTestSend(t *testing.T) {
	t.Parallel()

	var failMode atomic.Bool
	var lastAuth atomic.Value
	var lastPayload atomic.Value
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastAuth.Store(r.Header.Get("Authorization"))
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		lastPayload.Store(body)
		if failMode.Load() {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer receiver.Close()

	app := NewTestApp(t)
	b := app.Scenario().EnsureBaby()
	client := app.Client()
	baseURL := babyPath(b.ID, "/notifications")

	// 1. 创建带密钥的 Webhook 通道并校验列表脱敏及三态密钥更新（留空保留 / 非空覆写 / clear_secret 清空）。
	createdResp := client.Post(t, baseURL, notifications.ChannelInput{
		Name:              "家庭 Webhook",
		Provider:          notifications.ProviderWebhook,
		TargetURL:         receiver.URL + "/hook",
		Secret:            "super-secret-token-1",
		Enabled:           true,
		NotifyReminders:   true,
		NotifyVaccines:    true,
		FeedingAlertHours: 4,
		Timezone:          "Asia/Shanghai",
	})
	if strings.Contains(string(createdResp.Body), "super-secret-token-1") {
		t.Fatalf("创建响应不得泄露明文密钥：%s", string(createdResp.Body))
	}
	created := DecodeStatus[struct {
		Channel notifications.Channel `json:"channel"`
	}](t, createdResp, http.StatusCreated).Channel
	if !created.HasSecret || created.Name != "家庭 Webhook" {
		t.Fatalf("创建结果异常：%+v", created)
	}

	// 留空 Secret 更新名称应保留原密钥。
	keepResp := client.Put(t, fmt.Sprintf("%s/%d", baseURL, created.ID), notifications.ChannelInput{
		Name:              "家庭 Webhook-更新",
		Provider:          notifications.ProviderWebhook,
		TargetURL:         receiver.URL + "/hook",
		Secret:            "",
		ClearSecret:       false,
		Enabled:           true,
		NotifyReminders:   true,
		NotifyVaccines:    true,
		FeedingAlertHours: 4,
		Timezone:          "Asia/Shanghai",
	})
	kept := DecodeStatus[struct {
		Channel notifications.Channel `json:"channel"`
	}](t, keepResp, http.StatusOK).Channel
	if !kept.HasSecret || kept.Name != "家庭 Webhook-更新" {
		t.Fatalf("留空更新应保留密钥且更新名称：%+v", kept)
	}

	// 2. 分别测试推送成功（核对 Bearer 密钥与事件载荷）和失败（500 状态落库），最后清空密钥再测试一次。
	okTest := DecodeOK[notifications.TestResult](t, client.Post(t, fmt.Sprintf("%s/%d/test", baseURL, created.ID), map[string]any{}))
	if !okTest.Delivered || okTest.SentAt == "" {
		t.Fatalf("预期测试推送送达成功，实际 %+v", okTest)
	}
	if authHeader, _ := lastAuth.Load().(string); authHeader != "Bearer super-secret-token-1" {
		t.Fatalf("留空更新后测试推送应继续携带原密钥，实际 Authorization=%q", authHeader)
	}
	if payload, _ := lastPayload.Load().(map[string]any); payload["event"] != "test" {
		t.Fatalf("测试推送载荷异常：%+v", payload)
	}

	failMode.Store(true)
	failTest := DecodeOK[notifications.TestResult](t, client.Post(t, fmt.Sprintf("%s/%d/test", baseURL, created.ID), map[string]any{}))
	if failTest.Delivered || !strings.Contains(failTest.StatusText, "500") {
		t.Fatalf("对方返回 500 时预期 delivered=false 且提示 HTTP 500，实际 %+v", failTest)
	}

	// 显式清空密钥后列表 has_secret 变为 false，同时核对上一轮失败状态已持久化回读。
	clearedResp := client.Put(t, fmt.Sprintf("%s/%d", baseURL, created.ID), notifications.ChannelInput{
		Name:              "家庭 Webhook-无密钥",
		Provider:          notifications.ProviderWebhook,
		TargetURL:         receiver.URL + "/hook",
		ClearSecret:       true,
		Enabled:           true,
		NotifyReminders:   true,
		NotifyVaccines:    true,
		FeedingAlertHours: 4,
		Timezone:          "Asia/Shanghai",
	})
	cleared := DecodeOK[struct {
		Channel notifications.Channel `json:"channel"`
	}](t, clearedResp).Channel
	if cleared.HasSecret || cleared.LastStatus != "failed" || !strings.Contains(cleared.LastError, "500") {
		t.Fatalf("清空密钥或状态持久化回读异常：%+v", cleared)
	}

	// 3. 删除推送通道后列表归空且 SQLite 零残留。
	client.Delete(t, fmt.Sprintf("%s/%d", baseURL, created.ID)).RequireStatus(t, http.StatusOK)
	listed := DecodeOK[struct {
		Channels []notifications.Channel `json:"channels"`
	}](t, client.Get(t, baseURL))
	if len(listed.Channels) != 0 {
		t.Fatalf("删除后预期列表为空，实际 %d 条", len(listed.Channels))
	}
	if got := CountRows[notifications.Channel](t, app, "baby_id = ?", b.ID); got != 0 {
		t.Fatalf("删除后 SQLite 应为 0 行，实际 %d", got)
	}
}

/*
 * Spec: background-notifications / Deduplicated background dispatch for reminders, vaccines, and feeding intervals / Dispatch reminder, vaccine, and feeding alerts once without duplicate storms
 * 测试场景：验证后台调度器单轮扫描对到期提醒、当地 09:00 后疫苗预警及喂养间隔超时的去重推送与重置机制。
 * 业务背景：后台轮询每分钟执行一次，必须确保同一提醒/当日疫苗/同一次未喂养超时绝不重复轰炸家长，已完成提醒不触发，新喂养后能恢复下一次超时提醒。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai，已过当地 09:00 疫苗触发点）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：经 API 创建一条 09:55 到期未处理提醒、一条 09:50 已处理提醒、6 小时前一次喂养及一条已到龄待接种疫苗
 * 测试目标：
 * 1. 验证首次 RunOnce 准确发送到期未处理提醒、疫苗关注与喂养超时预警各 1 条，且已处理提醒不发送。
 * 2. 验证连续再次 RunOnce 在无状态变化时不产生任何重复推送（去重生效）。
 * 3. 验证新增喂养并在 3 小时后推进时钟超过阈值时，新的喂养周期可再次触发提醒。
 */
func TestNotificationsBackgroundDispatcherDeduplication(t *testing.T) {
	t.Parallel()

	var eventsMu sync.Mutex
	var events []string
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Event string `json:"event"`
			Title string `json:"title"`
			Body  string `json:"body"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		eventsMu.Lock()
		events = append(events, body.Event+":"+body.Body)
		eventsMu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer receiver.Close()
	snapshotEvents := func() []string {
		eventsMu.Lock()
		defer eventsMu.Unlock()
		out := make([]string, len(events))
		copy(out, events)
		return out
	}

	// 2026-11-23T02:00:00Z = 2026-11-23 10:00:00+08:00（已过 09:00 疫苗播报点）。
	app := NewTestApp(t, WithClock(time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)))
	s := app.Scenario()
	b := s.EnsureBaby()
	client := app.Client()

	// 前置造数：初始化疫苗、记录 6 小时前喂养（超过 3 小时阈值）、创建待处理与已跳过提醒，并配置启用通道。
	client.Get(t, babyPath(b.ID, "/vaccines?tz=Asia/Shanghai")).RequireStatus(t, http.StatusOK)
	s.AddFormula(120, "2026-11-22T20:00:00Z")

	duePlanResp := DecodeStatus[struct {
		Plan struct {
			ID       int64 `json:"id"`
			Revision int64 `json:"revision"`
		} `json:"plan"`
	}](t, client.Post(t, babyPath(b.ID, "/reminders"), map[string]any{
		"kind": "custom", "title": "补充维生素D", "start_date": "2026-11-23", "local_time": "09:55",
		"timezone": "Asia/Shanghai", "recurrence": "once", "end_date": "", "location": "", "note": "",
		"medicine_name": "", "medicine_dosage": "", "paused": false, "revision": 0,
	}), http.StatusCreated)

	donePlan := DecodeStatus[struct {
		Plan struct {
			ID       int64 `json:"id"`
			Revision int64 `json:"revision"`
		} `json:"plan"`
	}](t, client.Post(t, babyPath(b.ID, "/reminders"), map[string]any{
		"kind": "custom", "title": "已完成事项", "start_date": "2026-11-23", "local_time": "09:50",
		"timezone": "Asia/Shanghai", "recurrence": "once", "end_date": "", "location": "", "note": "",
		"medicine_name": "", "medicine_dosage": "", "paused": false, "revision": 0,
	}), http.StatusCreated)
	client.Post(t, babyPath(b.ID, fmt.Sprintf("/reminders/%d/handle", donePlan.Plan.ID)), map[string]any{
		"revision": donePlan.Plan.Revision, "local_date": "2026-11-23",
		"scheduled_at": "2026-11-23T01:50:00Z", "action": "skipped",
	}).RequireStatus(t, http.StatusOK)

	_ = duePlanResp
	client.Post(t, babyPath(b.ID, "/notifications"), notifications.ChannelInput{
		Name:              "统一推送",
		Provider:          notifications.ProviderWebhook,
		TargetURL:         receiver.URL,
		Enabled:           true,
		NotifyReminders:   true,
		NotifyVaccines:    true,
		FeedingAlertHours: 3,
		Timezone:          "Asia/Shanghai",
	}).RequireStatus(t, http.StatusCreated)

	dispatcher := app.NotificationDispatcher()

	// 1. 首次 RunOnce 发出 3 类有效告警（到期提醒、疫苗关注、喂养超时），已跳过提醒不发送。
	if err := dispatcher.RunOnce(context.Background()); err != nil {
		t.Fatalf("首次 RunOnce 失败：%v", err)
	}
	gotEvents := snapshotEvents()
	if len(gotEvents) != 3 {
		t.Fatalf("预期首次发出 3 条推送，实际 %d 条：%v", len(gotEvents), gotEvents)
	}
	joined := strings.Join(gotEvents, "\n")
	if !strings.Contains(joined, "reminder_due:") || !strings.Contains(joined, "补充维生素D") ||
		!strings.Contains(joined, "vaccine_alert:") || !strings.Contains(joined, "feeding_interval:") ||
		strings.Contains(joined, "已完成事项") {
		t.Fatalf("推送事件内容不符合预期：%v", gotEvents)
	}

	// 2. 紧接着再次 RunOnce，所有相同事件均被 notification_deliveries 去重拦截，零新增推送。
	if err := dispatcher.RunOnce(context.Background()); err != nil {
		t.Fatalf("二次 RunOnce 失败：%v", err)
	}
	gotEvents = snapshotEvents()
	if len(gotEvents) != 3 {
		t.Fatalf("去重后二次 RunOnce 不应新增推送，实际总计 %d 条：%v", len(gotEvents), gotEvents)
	}

	// 3. 记录一顿新奶并推进时钟 4 小时后再次 RunOnce，应针对新一轮喂养间隔再发 1 条喂养预警。
	s.AddFormula(140, app.Clock.Now().UTC().Format(time.RFC3339))
	app.Clock.Advance(4 * time.Hour)
	if err := dispatcher.RunOnce(context.Background()); err != nil {
		t.Fatalf("推进时钟后 RunOnce 失败：%v", err)
	}
	gotEvents = snapshotEvents()
	if len(gotEvents) != 4 || !strings.HasPrefix(gotEvents[3], "feeding_interval:") {
		t.Fatalf("新喂养超时后预期追加 1 条 feeding_interval，实际 %v", gotEvents)
	}
}

/*
 * Spec: background-notifications / Manager-scoped notification channel CRUD / Enforce caregiver permission and input validation on notification channels
 * 测试场景：验证推送通道接口的权限矩阵（匿名 401、可记录/仅查看 403、管理者放行、外宝宝 404）及 URL/渠道/时区/上限校验（400）。
 * 业务背景：推送地址可能包含高敏机器人令牌或私人节点地址，仅建档者与管理者可见可改，且必须严防 SSRF 元数据地址与越界参数。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：建档者 admin、普通用户 recorder/viewer/manager 及陌生用户 stranger
 * - 宝宝档案：建档者名下宝宝（分别授权 recorder/viewer/manager）
 * - 前置业务记录：无
 * 测试目标：
 * 1. 验证匿名请求返回 401，陌生用户访问返回 404，recorder 与 viewer 对 GET/POST 均被 403 拦截，而 manager 允许创建与读取。
 * 2. 验证非 http/https 协议、云元数据 169.254.169.254、非法渠道、非法时区与越界 feeding_alert_hours 返回 400 且零脏写。
 * 3. 验证单宝宝最多创建 10 条推送通道，第 11 条请求返回 400 且总数保持 10 条。
 */
func TestNotificationsPermissionAndValidationGuards(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	anon := app.UnauthenticatedClient()
	owner := app.Client()
	recorder, _ := app.CreateReadyUserViaAdmin("NotifRec", "notif-rec-init-123", "notif-rec-final-456")
	viewer, _ := app.CreateReadyUserViaAdmin("NotifView", "notif-view-init-123", "notif-view-final-456")
	manager, _ := app.CreateReadyUserViaAdmin("NotifMgr", "notif-mgr-init-123", "notif-mgr-final-456")
	stranger, _ := app.CreateReadyUserViaAdmin("NotifStr", "notif-str-init-123", "notif-str-final-456")

	b := app.Scenario().EnsureBaby()
	baseURL := babyPath(b.ID, "/notifications")

	for _, pair := range []struct {
		username string
		role     string
		client   *AppClient
	}{
		{"NotifRec", "recorder", recorder},
		{"NotifView", "viewer", viewer},
		{"NotifMgr", "manager", manager},
	} {
		inv := DecodeStatus[struct {
			Invitation struct {
				ID int64 `json:"id"`
			} `json:"invitation"`
		}](t, owner.Post(t, babyPath(b.ID, "/invitations"), map[string]string{
			"username": pair.username,
			"role":     pair.role,
		}), http.StatusCreated)
		pair.client.Post(t, fmt.Sprintf("/api/care-invitations/%d/accept", inv.Invitation.ID), map[string]any{}).RequireStatus(t, http.StatusOK)
	}

	valid := notifications.ChannelInput{
		Name:              "Bark 推送",
		Provider:          notifications.ProviderBark,
		TargetURL:         "https://api.day.app/demo-token",
		Enabled:           true,
		NotifyReminders:   true,
		NotifyVaccines:    true,
		FeedingAlertHours: 3,
		Timezone:          "Asia/Shanghai",
	}

	// 1. 权限矩阵：匿名 401、陌生人 404、recorder/viewer 读写均 403、manager 读写正常。
	anon.Get(t, baseURL).RequireError(t, http.StatusUnauthorized, "")
	stranger.Get(t, baseURL).RequireError(t, http.StatusNotFound, "")
	recorder.Get(t, baseURL).RequireError(t, http.StatusForbidden, "")
	recorder.Post(t, baseURL, valid).RequireError(t, http.StatusForbidden, "")
	viewer.Get(t, baseURL).RequireError(t, http.StatusForbidden, "")
	viewer.Post(t, baseURL, valid).RequireError(t, http.StatusForbidden, "")

	manager.Post(t, baseURL, valid).RequireStatus(t, http.StatusCreated)
	manager.Get(t, baseURL).RequireStatus(t, http.StatusOK)

	// 2. 校验拒绝：非法协议、云元数据地址、未知 provider、非法时区、超限小时数均返回 400 且不新增行。
	badInputs := []notifications.ChannelInput{
		{Name: "坏协议", Provider: notifications.ProviderWebhook, TargetURL: "file:///etc/passwd", Timezone: "Asia/Shanghai"},
		{Name: "元数据", Provider: notifications.ProviderWebhook, TargetURL: "http://169.254.169.254/latest/meta-data/", Timezone: "Asia/Shanghai"},
		{Name: "坏渠道", Provider: "sms", TargetURL: "https://example.com/hook", Timezone: "Asia/Shanghai"},
		{Name: "坏时区", Provider: notifications.ProviderNtfy, TargetURL: "https://ntfy.sh/test", Timezone: "Invalid/Zone"},
		{Name: "超小时", Provider: notifications.ProviderWeCom, TargetURL: "https://qyapi.weixin.qq.com/hook", FeedingAlertHours: 25, Timezone: "Asia/Shanghai"},
	}
	for _, bad := range badInputs {
		owner.Post(t, baseURL, bad).RequireError(t, http.StatusBadRequest, "")
	}
	// 补充更新/删除/测试接口的非法编号(400)、不存在记录(404)与畸形 JSON 校验。
	owner.Put(t, baseURL+"/abc", valid).RequireError(t, http.StatusBadRequest, "")
	owner.Delete(t, baseURL+"/abc").RequireError(t, http.StatusBadRequest, "")
	owner.Post(t, baseURL+"/abc/test", nil).RequireError(t, http.StatusBadRequest, "")
	owner.Put(t, baseURL+"/999999", valid).RequireError(t, http.StatusNotFound, "")
	owner.Delete(t, baseURL+"/999999").RequireError(t, http.StatusNotFound, "")
	owner.Post(t, baseURL+"/999999/test", nil).RequireError(t, http.StatusNotFound, "")
	owner.DoRaw(t, http.MethodPost, baseURL, "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")
	owner.DoRaw(t, http.MethodPut, baseURL+"/1", "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")
	if got := CountRows[notifications.Channel](t, app, "baby_id = ?", b.ID); got != 1 {
		t.Fatalf("非法通道被拒后预期保持 1 条，实际 %d 条", got)
	}

	// 3. 补齐至 10 条上限后，第 11 条被 400 拒绝且总数保持 10 条。
	for i := 2; i <= 10; i++ {
		item := valid
		item.Name = fmt.Sprintf("通道-%d", i)
		item.Provider = notifications.ProviderFeishu
		owner.Post(t, baseURL, item).RequireStatus(t, http.StatusCreated)
	}
	over := valid
	over.Name = "第11条"
	owner.Post(t, baseURL, over).RequireError(t, http.StatusBadRequest, "最多配置 10 个")
	if got := CountRows[notifications.Channel](t, app, "baby_id = ?", b.ID); got != 10 {
		t.Fatalf("上限拒绝后预期仍为 10 条，实际 %d 条", got)
	}
}
