package integration_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/httpapi"
	"github.com/nt1r/babylog/backend/internal/reminders"
)

/*
 * Spec: care-reminders / Baby-scoped reminder plans / Manage and isolate plans
 * Spec: care-reminders / Atomic occurrence handling / Complete medicine once across devices
 * Spec: care-reminders / Atomic occurrence handling / Reject invalid completion atomically
 * 测试场景：用药提醒计划经真实接口创建、修订和并发完成，历史与健康记录保持一致。
 * 业务背景：两名家长同时操作或重试不应重复记药，错误输入不可留下半条历史。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai 固定时钟。
 * - 管理员与会话：独立测试账号经真实 HTTP 登录。
 * - 宝宝档案：通过 API 创建两个合成宝宝。
 * - 前置业务记录：无，提醒与健康记录均由 API 产生。
 * 测试目标：
 * 1. 验证创建、修订、暂停恢复与跨宝宝/未登录拒绝。
 * 2. 验证无效完成回滚、并发只记一次、冲突与历史保留。
 */
func TestCareRemindersMedicineJourney(t *testing.T) {
	t.Parallel()
	root := backupTestDirectory(t)
	db, err := database.Open(filepath.Join(root, "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	makeBaby := func(name string) int64 {
		response := client.require(t, "POST", "/api/babies", map[string]any{"nickname": name, "birth_date": "2026-07-15", "gender": "unknown"}, 201)
		var data struct {
			Baby struct {
				ID int64 `json:"id"`
			} `json:"baby"`
		}
		if json.Unmarshal(response.Body.Bytes(), &data) != nil || data.Baby.ID <= 0 {
			t.Fatal("创建测试宝宝失败")
		}
		return data.Baby.ID
	}
	babyID, otherID := makeBaby("提醒测试"), makeBaby("另一个宝宝")
	base := fmt.Sprintf("/api/babies/%d/reminders", babyID)
	in := reminders.Input{Kind: "medicine", Title: "每日用药", StartDate: "2026-11-23", LocalTime: "09:00", Timezone: "Asia/Shanghai", Recurrence: "daily", MedicineName: "测试药品", MedicineDosage: "测试剂量"}
	// 1. 真实创建和修订计划，验证版本冲突、暂停与作用域门禁。
	response := client.require(t, "POST", base, in, 201)
	var created struct {
		Plan reminders.Plan `json:"plan"`
	}
	if json.Unmarshal(response.Body.Bytes(), &created) != nil {
		t.Fatal("解码计划失败")
	}
	id := created.Plan.ID
	path := fmt.Sprintf("%s/%d", base, id)
	client.require(t, "PUT", path, in, 409)
	in.Revision = created.Plan.Revision
	in.Paused = true
	response = client.require(t, "PUT", path, in, 200)
	_ = json.Unmarshal(response.Body.Bytes(), &created)
	overview := func() reminders.Overview {
		r := client.require(t, "GET", base, nil, 200)
		var o reminders.Overview
		if json.Unmarshal(r.Body.Bytes(), &o) != nil {
			t.Fatal("解码提醒失败")
		}
		return o
	}
	if len(overview().Pending) != 0 {
		t.Fatal("暂停仍显示待办")
	}
	in.Revision = created.Plan.Revision
	in.Paused = false
	response = client.require(t, "PUT", path, in, 200)
	_ = json.Unmarshal(response.Body.Bytes(), &created)
	client.require(t, "PUT", fmt.Sprintf("/api/babies/%d/reminders/%d", otherID, id), in, 404)
	unauth := client
	unauth.cookie = nil
	unauth.require(t, "GET", base, nil, 401)
	invalid := in
	invalid.Timezone = "Invalid/Zone"
	client.require(t, "POST", base, invalid, 400)
	o := overview()
	if len(o.Pending) != 8 {
		t.Fatal("恢复后的日程范围错误")
	}
	occ := o.Pending[0]
	// 2. 用药校验失败回滚，再并发完成；移除关联记录后的重试不得重建。
	handle := reminders.HandleInput{Revision: created.Plan.Revision, LocalDate: occ.LocalDate, ScheduledAt: occ.ScheduledAt, Action: "completed", ActualAt: "2026-11-23T01:30:00Z", MedicineName: "", MedicineDosage: "确认剂量"}
	client.require(t, "POST", path+"/handle", handle, 400)
	var outcomes, health int64
	db.Gorm().Model(&reminders.Outcome{}).Count(&outcomes)
	db.Gorm().Table("health_records").Where("baby_id = ?", babyID).Count(&health)
	if outcomes != 0 || health != 0 {
		t.Fatal("失败操作出现脏写")
	}
	handle.MedicineName = "确认药品"
	var wg sync.WaitGroup
	statuses := make(chan int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, err := client.request("POST", path+"/handle", handle)
			if err != nil {
				statuses <- 0
			} else {
				statuses <- r.Code
			}
		}()
	}
	wg.Wait()
	close(statuses)
	for status := range statuses {
		if status != http.StatusOK {
			t.Fatalf("并发完成失败：%d", status)
		}
	}
	o = overview()
	if len(o.History) != 1 || o.History[0].HealthRecordID == nil {
		t.Fatal("结果未唯一关联用药")
	}
	db.Gorm().Table("health_records").Where("baby_id = ?", babyID).Count(&health)
	if health != 1 {
		t.Fatal("并发生成重复用药")
	}
	var medicine struct{ MedicineName, MedicineDosage, RecordedAt string }
	if err := db.Gorm().Table("health_records").Where("id = ?", *o.History[0].HealthRecordID).Take(&medicine).Error; err != nil || medicine.MedicineName != "确认药品" || medicine.MedicineDosage != "确认剂量" || medicine.RecordedAt != handle.ActualAt {
		t.Fatal("实际用药字段未保存")
	}
	skipped := handle
	skipped.Action = "skipped"
	client.require(t, "POST", path+"/handle", skipped, 409)
	in.Revision = created.Plan.Revision
	in.Title = "修订后标题"
	client.require(t, "PUT", path, in, 200)
	client.require(t, "DELETE", fmt.Sprintf("/api/babies/%d/records/health/%d", babyID, *o.History[0].HealthRecordID), nil, 200)
	client.require(t, "POST", path+"/handle", handle, 200)
	o = overview()
	if len(o.History) != 1 || o.History[0].Title != "每日用药" || o.History[0].HealthRecordID != nil {
		t.Fatal("历史被改写或删除关联未清空")
	}
	if err := db.Gorm().WithContext(context.Background()).Table("health_records").Where("baby_id = ?", babyID).Count(&health).Error; err != nil || health != 0 {
		t.Fatal("重试重建了已删除记录")
	}
}

/*
 * Spec: care-reminders / Baby-scoped reminder plans / Manage and isolate plans
 * Spec: care-reminders / Bounded timezone-aware occurrences / Resume without a backlog burst
 * Spec: care-reminders / Atomic occurrence handling / Reject invalid completion atomically
 * 测试场景：非用药事项、跨账号隔离及长期暂停后的有界恢复。
 * 业务背景：体检完成只保存实际完成历史，其他家庭不能访问或处理该日程。
 * 前置数据：
 * - 时钟与时区：从 2026-11-23 固定时钟推进 60 天。
 * - 管理员与会话：两个账号通过真实创建、登录、强制改密流程建立。
 * - 宝宝档案：通过 API 创建管理员家庭的宝宝。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证非用药完成与未来时间/错误日程拒绝，无额外健康记录。
 * 2. 验证跨账号隔离与长期暂停后恢复的有界事项。
 */
func TestCareRemindersIsolationAndResume(t *testing.T) {
	t.Parallel()
	root := backupTestDirectory(t)
	db, err := database.Open(filepath.Join(root, "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	now := defaultFixedNow
	client.handler = httpapi.NewRouter(httpapi.Options{DB: db, Clock: func() time.Time { return now }})
	baby := client.require(t, "POST", "/api/babies", map[string]any{"nickname": "体检测试", "birth_date": "2026-07-15", "gender": "unknown"}, 201)
	var profile struct {
		Baby struct {
			ID int64 `json:"id"`
		} `json:"baby"`
	}
	if json.Unmarshal(baby.Body.Bytes(), &profile) != nil {
		t.Fatal("解码宝宝失败")
	}
	base := fmt.Sprintf("/api/babies/%d/reminders", profile.Baby.ID)
	in := reminders.Input{Kind: "checkup", Title: "儿保预约", StartDate: "2026-11-23", LocalTime: "09:00", Timezone: "Asia/Shanghai", Recurrence: "once"}
	response := client.require(t, "POST", base, in, 201)
	var saved struct {
		Plan reminders.Plan `json:"plan"`
	}
	_ = json.Unmarshal(response.Body.Bytes(), &saved)
	path := fmt.Sprintf("%s/%d", base, saved.Plan.ID)
	// 1. 拒绝错误完成后，实际完成只写历史而不生成用药记录。
	handle := reminders.HandleInput{Revision: saved.Plan.Revision, LocalDate: "2026-11-23", ScheduledAt: "2026-11-23T01:00:00Z", Action: "completed", ActualAt: "2026-11-24T01:00:00Z"}
	client.require(t, "POST", path+"/handle", handle, 400)
	handle.ActualAt = "2026-11-23T01:40:00Z"
	handle.ScheduledAt = "2026-11-23T02:00:00Z"
	client.require(t, "POST", path+"/handle", handle, 400)
	handle.ScheduledAt = "2026-11-23T01:00:00Z"
	response = client.require(t, "POST", path+"/handle", handle, 200)
	var result struct {
		Outcome reminders.Outcome `json:"outcome"`
	}
	_ = json.Unmarshal(response.Body.Bytes(), &result)
	if result.Outcome.ActualAt != handle.ActualAt || result.Outcome.HealthRecordID != nil {
		t.Fatal("非用药实际完成未正确保存")
	}
	var count int64
	if err := db.Gorm().Table("health_records").Count(&count).Error; err != nil || count != 0 {
		t.Fatal("非用药生成了健康记录")
	}
	// 2. 其他账号完成改密后仍无法访问；暂停 60 天后只恢复有限窗口。
	initial := strings.Repeat("a", 16)
	changed := strings.Repeat("b", 16)
	client.require(t, "POST", "/api/admin/users", map[string]string{"username": "reminder-other", "password": initial}, 201)
	other := backupHTTPClient{handler: client.handler}
	setCookie := func(response *httptest.ResponseRecorder) {
		for _, cookie := range response.Result().Cookies() {
			if cookie.Name == auth.SessionCookieName {
				other.cookie = cookie
			}
		}
	}
	setCookie(other.require(t, "POST", "/api/auth/login", map[string]string{"username": "reminder-other", "password": initial}, 200))
	other.require(t, "GET", base, nil, 403)
	setCookie(other.require(t, "POST", "/api/auth/change-password", map[string]string{"current_password": initial, "new_password": changed}, 200))
	other.require(t, "GET", base, nil, 404)
	other.require(t, "POST", base, in, 404)
	other.require(t, "PUT", path, in, 404)
	other.require(t, "POST", path+"/handle", handle, 404)
	in.Kind = "custom"
	in.Title = "每天事项"
	in.Recurrence = "daily"
	in.Paused = true
	response = client.require(t, "POST", base, in, 201)
	_ = json.Unmarshal(response.Body.Bytes(), &saved)
	now = now.AddDate(0, 0, 60)
	login := client.require(t, "POST", "/api/auth/login", map[string]string{"username": "backup-test", "password": strings.Join([]string{"backup", "fixture", "only", "2026"}, "-")}, 200)
	for _, cookie := range login.Result().Cookies() {
		if cookie.Name == auth.SessionCookieName {
			client.cookie = cookie
		}
	}
	r := client.require(t, "GET", base, nil, 200)
	var overview reminders.Overview
	_ = json.Unmarshal(r.Body.Bytes(), &overview)
	if len(overview.Pending) != 0 {
		t.Fatal("暂停期间仍展开事项")
	}
	in.Revision = saved.Plan.Revision
	in.Paused = false
	client.require(t, "PUT", fmt.Sprintf("%s/%d", base, saved.Plan.ID), in, 200)
	r = client.require(t, "GET", base, nil, 200)
	_ = json.Unmarshal(r.Body.Bytes(), &overview)
	if len(overview.Pending) != 9 {
		t.Fatal("长期恢复未限制日期窗口")
	}
}
