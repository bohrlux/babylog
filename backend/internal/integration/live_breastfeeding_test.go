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

func decodeBreastfeedingResult(t *testing.T, raw []byte) *records.BreastfeedingSession {
	t.Helper()
	var result struct {
		Session *records.BreastfeedingSession `json:"session"`
	}
	if json.Unmarshal(raw, &result) != nil {
		t.Fatal("亲喂回执解码失败")
	}
	return result.Session
}

/*
 * Spec: live-breastfeeding / Persistent breastfeeding timer / Switch sides and resume after pauses
 * Spec: live-breastfeeding / Persistent breastfeeding timer / Reject conflicting and inaccessible changes
 * Spec: live-breastfeeding / Atomic breastfeeding completion / Finish once and preserve existing statistics
 * 测试场景：左右亲喂、暂停重开和继续后并发结束，只生成一条正式记录。
 * 业务背景：锁屏或换设备不能丢失时长，暂停不计入，左右分段不拆成两顿喂养。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：回收底座的真实登录会话。
 * - 宝宝档案：通过API创建两个合成宝宝。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证分段持久化、唯一活动计时、版本和跨宝宝保护。
 * 2. 验证并发结束只入账一次、总时长/侧别/默认值回读及移除后不重建。
 */
func TestLiveBreastfeedingLifecycle(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(backupTestDirectory(t), "source")
	db, err := database.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	babyID, otherID := saveBaby(t, client), saveBaby(t, client)
	base := fmt.Sprintf("/api/babies/%d/breastfeeding-session", babyID)
	input := records.BreastfeedingAction{Action: "start", Side: "left", At: "2026-11-23T01:00:00Z"}
	// 1. 相同宝宝只保留一个活动计时；换侧暂停后重开仍保留完整分段。
	session := decodeBreastfeedingResult(t, client.require(t, "POST", base, input, 200).Body.Bytes())
	if session == nil {
		t.Fatal("开始未返回计时")
	}
	client.require(t, "POST", base, input, 409)
	path := fmt.Sprintf("%s/%d", base, session.ID)
	client.require(t, "POST", fmt.Sprintf("/api/babies/%d/breastfeeding-session/%d", otherID, session.ID), records.BreastfeedingAction{Action: "cancel", Revision: 1}, 404)
	input = records.BreastfeedingAction{Action: "switch", Side: "right", At: "2026-11-23T01:10:00Z", Revision: 1}
	session = decodeBreastfeedingResult(t, client.require(t, "POST", path, input, 200).Body.Bytes())
	client.require(t, "POST", path, input, 409)
	for _, at := range []string{"2026-11-23T01:09:00Z", "2026-11-23T02:06:00Z"} {
		client.require(t, "POST", path, records.BreastfeedingAction{Action: "pause", At: at, Revision: session.Revision}, 400)
	}
	session = decodeBreastfeedingResult(t, client.require(t, "POST", path, records.BreastfeedingAction{Action: "pause", At: "2026-11-23T01:15:00Z", Revision: session.Revision}, 200).Body.Bytes())
	if session.Status != "paused" || len(session.Segments) != 2 {
		t.Fatal("暂停未保存两侧分段")
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = database.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	client = newBackupHTTPClient(t, db, false)
	restored := decodeBreastfeedingResult(t, client.require(t, "GET", base, nil, 200).Body.Bytes())
	if restored == nil || restored.ID != session.ID || restored.Status != "paused" || len(restored.Segments) != 2 {
		t.Fatal("重开丢失分段")
	}
	session = decodeBreastfeedingResult(t, client.require(t, "POST", path, records.BreastfeedingAction{Action: "resume", Side: "left", At: "2026-11-23T01:25:00Z", Revision: restored.Revision}, 200).Body.Bytes())
	// 2. 确认左15右5分钟，并发结束只有一顿亲喂；暂停10分钟不入账。
	finish := records.BreastfeedingAction{Action: "finish", At: "2026-11-23T01:30:00Z", Revision: session.Revision, LeftMin: 15, RightMin: 5}
	var wg sync.WaitGroup
	results := make(chan int, 2)
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, e := client.request("POST", path, finish)
			if e != nil {
				results <- 0
			} else {
				results <- r.Code
			}
		}()
	}
	wg.Wait()
	close(results)
	for code := range results {
		if code != 200 {
			t.Fatalf("并发结束失败：%d", code)
		}
	}
	if decodeBreastfeedingResult(t, client.require(t, "GET", base, nil, 200).Body.Bytes()) != nil {
		t.Fatal("结束后仍显示进行中")
	}
	result := decodeBreastfeedingResult(t, client.require(t, "POST", path, finish, 200).Body.Bytes())
	if result == nil || result.RecordID == nil || len(result.Segments) != 3 || result.LeftMin != 15 || result.RightMin != 5 {
		t.Fatal("结束回执不正确")
	}
	var rows []records.FeedingRecord
	if err := db.Gorm().Where("baby_id = ?", babyID).Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].DurationMin == nil || *rows[0].DurationMin != 20 || rows[0].BreastSide == nil || *rows[0].BreastSide != "both" {
		t.Fatal("亲喂落库次数或时长不正确")
	}
	defaults := client.require(t, "GET", fmt.Sprintf("/api/babies/%d/records/defaults", babyID), nil, 200)
	var d records.SmartDefaults
	if json.Unmarshal(defaults.Body.Bytes(), &d) != nil || d.Feeding.SuggestedBreastSide != "left" || d.Feeding.LastBreastDurationMin != 20 {
		t.Fatal("亲喂默认值未同步")
	}
	trends := client.require(t, "GET", fmt.Sprintf("/api/babies/%d/dashboard/trends?days=7&tz=Asia/Shanghai", babyID), nil, 200)
	var stats struct {
		PeriodSummary struct {
			BreastSide struct {
				BothCount int `json:"both_count"`
			} `json:"breast_side"`
		} `json:"period_summary"`
	}
	if json.Unmarshal(trends.Body.Bytes(), &stats) != nil || stats.PeriodSummary.BreastSide.BothCount != 1 {
		t.Fatal("双侧频次统计应为一次")
	}
	client.require(t, "DELETE", fmt.Sprintf("/api/babies/%d/records/feeding/%d", babyID, *result.RecordID), nil, 200)
	result = decodeBreastfeedingResult(t, client.require(t, "POST", path, finish, 200).Body.Bytes())
	if result.RecordID != nil {
		t.Fatal("移除后重试仍返回记录")
	}
	var count int64
	if err := db.Gorm().Model(&records.FeedingRecord{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("重试重建了记录")
	}
}

/*
 * Spec: live-breastfeeding / Persistent breastfeeding timer / Reject conflicting and inaccessible changes
 * Spec: live-breastfeeding / Atomic breastfeeding completion / Finish once and preserve existing statistics
 * 测试场景：错误结束保留计时，取消不生成正式记录。
 * 业务背景：家长可修正误填时长，取消误触不能增加喂养次数。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：已登录测试管理员。
 * - 宝宝档案：真实API创建合成档案。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证非法分钟拒绝后仍可恢复原计时，取消后业务计数为零。
 */
func TestLiveBreastfeedingCancellation(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	babyID := saveBaby(t, client)
	base := fmt.Sprintf("/api/babies/%d/breastfeeding-session", babyID)
	// 1. 无效结束不能关闭计时，取消只写终态。
	session := decodeBreastfeedingResult(t, client.require(t, "POST", base, records.BreastfeedingAction{Action: "start", Side: "right", At: "2026-11-23T01:00:00Z"}, 200).Body.Bytes())
	if session == nil {
		t.Fatal("缺少计时")
	}
	path := fmt.Sprintf("%s/%d", base, session.ID)
	for _, minutes := range []int{-1, 0, 181} {
		client.require(t, "POST", path, records.BreastfeedingAction{Action: "finish", At: "2026-11-23T01:10:00Z", Revision: session.Revision, RightMin: minutes}, 400)
	}
	active := decodeBreastfeedingResult(t, client.require(t, "GET", base, nil, 200).Body.Bytes())
	if active == nil || active.Revision != 1 || len(active.Segments) != 0 {
		t.Fatal("无效结束污染计时")
	}
	client.require(t, "POST", path, records.BreastfeedingAction{Action: "cancel", Revision: 1}, 200)
	client.require(t, "POST", path, records.BreastfeedingAction{Action: "cancel", Revision: 1}, 200)
	if decodeBreastfeedingResult(t, client.require(t, "GET", base, nil, 200).Body.Bytes()) != nil {
		t.Fatal("取消后计时仍活动")
	}
	var count int64
	if err := db.Gorm().Model(&records.FeedingRecord{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatal("无效结束或取消生成了记录")
	}
}
