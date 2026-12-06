package integration_test

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"sync"
	"testing"

	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/records"
)

/*
 * Spec: live-sleep / Durable active sleep / Start and recover a session
 * Spec: live-sleep / Durable active sleep / Correct or cancel active sleep
 * Spec: live-sleep / Atomic sleep completion / Two devices finish once
 * Spec: live-sleep / Atomic sleep completion / Reject invalid finish while retaining session
 * 测试场景：睡眠开始后重开恢复、修正并跨设备并发结束，错误结束保留原状态。
 * 业务背景：家长在锁屏和换设备后仍需接续记录，正式统计只计算成功结束的睡眠。
 * 前置数据：
 * - 时钟与时区：固定 2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：独立临时库，经真实登录接口建立会话。
 * - 宝宝档案：经 API 创建两个合成宝宝。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证唯一进行中、跨宝宝与重开恢复、修正版本和无效结束零脏写。
 * 2. 验证并发结束一次、跨午夜统计、删除后重试不重建及取消不生成记录。
 */
func TestLiveSleepLifecycle(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(backupTestDirectory(t), "source")
	db, err := database.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	client := newBackupHTTPClient(t, db, true)
	createBaby := func(name string) int64 {
		r := client.require(t, "POST", "/api/babies", map[string]any{"nickname": name, "birth_date": "2026-07-15", "gender": "unknown"}, 201)
		var result struct {
			Baby struct {
				ID int64 `json:"id"`
			} `json:"baby"`
		}
		if json.Unmarshal(r.Body.Bytes(), &result) != nil {
			t.Fatal("解码宝宝失败")
		}
		return result.Baby.ID
	}
	babyID, otherID := createBaby("睡眠测试"), createBaby("另一个宝宝")
	base := fmt.Sprintf("/api/babies/%d/sleep-session", babyID)
	input := records.SleepSessionInput{Subtype: "night", StartedAt: "2026-11-22T15:00:00Z", Note: "测试跨夜"}
	decode := func(data []byte) *records.SleepSession {
		var result struct {
			Session *records.SleepSession `json:"session"`
		}
		if json.Unmarshal(data, &result) != nil {
			t.Fatal("解码会话失败")
		}
		return result.Session
	}
	// 1. 保存并重开，原会话恢复；修正与错误结束均在当前宝宝版本边界内处理。
	session := decode(client.require(t, "POST", base, input, 201).Body.Bytes())
	if session == nil {
		t.Fatal("未返回会话")
	}
	client.require(t, "POST", base, input, 409)
	client.require(t, "POST", fmt.Sprintf("/api/babies/%d/sleep-session", otherID), input, 201)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = database.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client = newBackupHTTPClient(t, db, false)
	restored := decode(client.require(t, "GET", base, nil, 200).Body.Bytes())
	if restored == nil || restored.ID != session.ID || restored.StartedAt != input.StartedAt {
		t.Fatal("重开丢失进行中睡眠")
	}
	path := fmt.Sprintf("%s/%d", base, session.ID)
	client.require(t, "PUT", path, input, 409)
	input.Revision = session.Revision
	input.Note = "修正备注"
	session = decode(client.require(t, "PUT", path, input, 200).Body.Bytes())
	longSleep := input
	longSleep.Revision = session.Revision
	longSleep.StartedAt = "2026-11-22T00:00:00Z"
	session = decode(client.require(t, "PUT", path, longSleep, 200).Body.Bytes())
	client.require(t, "POST", path+"/finish", records.SleepSessionAction{Revision: session.Revision, EndedAt: "2026-11-23T02:00:00Z"}, 400)
	input.Revision = session.Revision
	session = decode(client.require(t, "PUT", path, input, 200).Body.Bytes())
	for _, end := range []string{input.StartedAt, "2026-11-24T16:00:00Z", "2026-11-23T03:00:00Z"} {
		client.require(t, "POST", path+"/finish", records.SleepSessionAction{Revision: session.Revision, EndedAt: end}, 400)
	}
	active := decode(client.require(t, "GET", base, nil, 200).Body.Bytes())
	if active == nil || active.Status != "active" {
		t.Fatal("无效结束改变了会话")
	}
	var count int64
	if err := db.Gorm().Model(&records.SleepRecord{}).Where("baby_id = ?", babyID).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("进行中或失败结束产生正式记录")
	}
	client.require(t, "POST", fmt.Sprintf("/api/babies/%d/sleep-session/%d/cancel", otherID, session.ID), records.SleepSessionAction{Revision: session.Revision}, 404)
	// 2. 双请求结束得到唯一正式记录，统计跨日拆分；撤销误触不入账。
	action := records.SleepSessionAction{Revision: session.Revision, EndedAt: "2026-11-22T17:00:00Z"}
	var wg sync.WaitGroup
	results := make(chan int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, err := client.request("POST", path+"/finish", action)
			if err != nil {
				results <- 0
			} else {
				results <- r.Code
			}
		}()
	}
	wg.Wait()
	close(results)
	for status := range results {
		if status != 200 {
			t.Fatalf("并发结束状态错误：%d", status)
		}
	}
	if decode(client.require(t, "GET", base, nil, 200).Body.Bytes()) != nil {
		t.Fatal("结束后仍显示进行中")
	}
	var rows []records.SleepRecord
	if err := db.Gorm().Where("baby_id = ?", babyID).Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].DurationMin != 120 || rows[0].Note != "修正备注" {
		t.Fatal("正式睡眠记录不唯一或内容不正确")
	}
	list := client.require(t, "GET", fmt.Sprintf("/api/babies/%d/records/sleep?range=all&tz=Asia/Shanghai", babyID), nil, 200)
	var summary struct {
		Daily map[string]records.SleepDailySummary `json:"daily_summaries"`
	}
	if json.Unmarshal(list.Body.Bytes(), &summary) != nil || summary.Daily["2026-11-22"].TotalMin != 60 || summary.Daily["2026-11-23"].TotalMin != 60 {
		t.Fatal("跨午夜小计不正确")
	}
	client.require(t, "DELETE", fmt.Sprintf("/api/babies/%d/records/sleep/%d", babyID, rows[0].ID), nil, 200)
	session = decode(client.require(t, "POST", path+"/finish", action, 200).Body.Bytes())
	if session.RecordID != nil {
		t.Fatal("已删除记录关联未清空")
	}
	if err := db.Gorm().Model(&records.SleepRecord{}).Where("baby_id = ?", babyID).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("结束重试重建了正式记录")
	}
	session = decode(client.require(t, "POST", base, input, 201).Body.Bytes())
	cancelPath := fmt.Sprintf("%s/%d/cancel", base, session.ID)
	client.require(t, "POST", cancelPath, records.SleepSessionAction{Revision: session.Revision}, 200)
	if decode(client.require(t, "GET", base, nil, 200).Body.Bytes()) != nil {
		t.Fatal("取消未清理进行中状态")
	}
	if err := db.Gorm().Model(&records.SleepRecord{}).Where("baby_id = ?", babyID).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("取消生成了记录")
	}
}
