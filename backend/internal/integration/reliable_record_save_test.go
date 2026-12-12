package integration_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/httpapi"
	"github.com/nt1r/babylog/backend/internal/records"
	"gorm.io/gorm"
)

// saveBaby 经真实 API 建档，复用不执行物理删除的临时数据库及客户端底座。
func saveBaby(t *testing.T, client backupHTTPClient) int64 {
	t.Helper()
	response := client.require(t, "POST", "/api/babies", map[string]any{"nickname": "保存测试", "birth_date": "2026-07-15", "gender": "unknown"}, 201)
	var result struct {
		Baby struct {
			ID int64 `json:"id"`
		} `json:"baby"`
	}
	if json.Unmarshal(response.Body.Bytes(), &result) != nil || result.Baby.ID <= 0 {
		t.Fatal("建档结果无效")
	}
	return result.Baby.ID
}

func savePath(babyID int64, ordinal int) string {
	return fmt.Sprintf("/api/babies/%d/records/operations/%d-00000000-0000-4000-8000-%012d", babyID, defaultFixedNow.UnixMilli(), ordinal)
}

func saveInput() map[string]any {
	return map[string]any{"category": "feeding", "payload": map[string]any{"subtype": "formula", "amount_ml": 120, "recorded_at": "2026-11-23T01:00:00Z", "note": "合成保存测试"}}
}

func requireSaveCounts(t *testing.T, db *database.DB, feedings, cares, operations int64) {
	t.Helper()
	for table, want := range map[string]int64{"feeding_records": feedings, "care_records": cares, "record_save_operations": operations} {
		var count int64
		if err := db.Gorm().Table(table).Count(&count).Error; err != nil || count != want {
			t.Fatalf("%s 终态计数错误：%d，预期 %d", table, count, want)
		}
	}
}

/*
 * Spec: reliable-record-save / Durable record save operations / Reconcile a committed creation
 * 测试场景：提交响应丢失后并发重试并重开数据库核对同一回执。
 * 业务背景：家长在网络中断后重试不能重复累计喂养与批量护理。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：测试管理员经真实登录建立会话。
 * - 宝宝档案：经 API 创建合成档案。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证并发重试只保存一条，回执与列表回读内容一致。
 * 2. 验证批量去重及重开后的持久化回执。
 */
func TestReliableRecordSaveReconcile(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(backupTestDirectory(t), "source")
	db, err := database.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	babyID := saveBaby(t, client)
	path := savePath(babyID, 1)
	input := saveInput()
	// 1. 丢弃第一次响应内容后并发重试，最终只允许一笔喂养。
	client.require(t, "POST", path, input, 200)
	var wg sync.WaitGroup
	results := make(chan int, 4)
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r, e := client.request("POST", path, input)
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
			t.Fatalf("并发状态错误：%d", code)
		}
	}
	requireSaveCounts(t, db, 1, 0, 1)
	receipt := client.require(t, "GET", path, nil, 200).Body.String()
	var result struct {
		State  string `json:"state"`
		Result struct {
			Record records.FeedingRecord `json:"record"`
		} `json:"result"`
	}
	if json.Unmarshal([]byte(receipt), &result) != nil || result.State != "saved" || result.Result.Record.ID <= 0 {
		t.Fatal("成功回执无效")
	}
	var rows []records.FeedingRecord
	if err := db.Gorm().Where("baby_id = ?", babyID).Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].ID != result.Result.Record.ID || rows[0].AmountML == nil || *rows[0].AmountML != 120 {
		t.Fatal("保存结果与落库不一致")
	}
	// 2. 批量相同身份只创建一次，数据库重开后回执完全一致。
	batchFeed := map[string]any{"subtype": "formula", "amount_ml": 120, "recorded_at": "2026-11-23T00:30:00Z", "note": "合成批量喂养"}
	batch := map[string]any{"category": "batch", "payload": map[string]any{"feedings": []any{batchFeed}, "cares": []any{map[string]any{"subtype": "bath", "recorded_at": "2026-11-23T01:00:00Z", "note": "合成"}}}}
	batchPath := savePath(babyID, 2)
	first := client.require(t, "POST", batchPath, batch, 200).Body.String()
	if client.require(t, "POST", batchPath, batch, 200).Body.String() != first {
		t.Fatal("批量重试回执变化")
	}
	requireSaveCounts(t, db, 2, 1, 2)
	for _, item := range []struct {
		category string
		payload  map[string]any
		ordinal  int
	}{
		{"sleep", map[string]any{"subtype": "nap", "started_at": "2026-11-23T00:00:00Z", "ended_at": "2026-11-23T01:00:00Z", "note": "合成小睡"}, 3},
		{"health", map[string]any{"subtype": "temperature", "temperature_c": 36.7, "recorded_at": "2026-11-23T01:00:00Z", "note": "合成体温"}, 4},
	} {
		p := savePath(babyID, item.ordinal)
		in := map[string]any{"category": item.category, "payload": item.payload}
		first := client.require(t, "POST", p, in, 200).Body.String()
		if client.require(t, "POST", p, in, 200).Body.String() != first {
			t.Fatal("睡眠或健康重试回执变化")
		}
	}
	var sleepRows []records.SleepRecord
	var healthRows []records.HealthRecord
	if err := db.Gorm().Find(&sleepRows).Error; err != nil || len(sleepRows) != 1 || sleepRows[0].DurationMin != 60 {
		t.Fatal("小睡落库时长不正确")
	}
	if err := db.Gorm().Find(&healthRows).Error; err != nil || len(healthRows) != 1 || healthRows[0].TemperatureC == nil || *healthRows[0].TemperatureC != 36.7 {
		t.Fatal("体温落库不正确")
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = database.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	client = newBackupHTTPClient(t, db, false)
	if client.require(t, "GET", path, nil, 200).Body.String() != receipt || client.require(t, "GET", batchPath, nil, 200).Body.String() != first {
		t.Fatal("重开后回执丢失")
	}
	requireSaveCounts(t, db, 2, 1, 4)
}

/*
 * Spec: reliable-record-save / Durable record save operations / Reject conflicting or inaccessible operations
 * Spec: reliable-record-save / Durable record save operations / Prevent expired and removed replay
 * 测试场景：保存冲突、跨账号访问、撤销与过期重试均不能产生第二笔记录。
 * 业务背景：旧提交与新输入必须分开，撤销记录不能被网络恢复悄悄重建。
 * 前置数据：
 * - 时钟与时区：固定 2026-11-23，后推进30天。
 * - 管理员与会话：两个账号经真实创建、登录与改密。
 * - 宝宝档案：同账号两个合成宝宝。
 * - 前置业务记录：通过保存操作 API 创建喂养。
 * 测试目标：
 * 1. 验证同标识不同载荷及跨宝宝、跨账号请求拒绝，计数不变。
 * 2. 验证移除后的回执与超期请求不重建记录。
 */
func TestReliableRecordSaveGuards(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	clock := NewFakeClock(defaultFixedNow)
	client.handler = httpapi.NewRouter(httpapi.Options{DB: db, Clock: clock.Now})
	babyID := saveBaby(t, client)
	otherBaby := saveBaby(t, client)
	path := savePath(babyID, 1)
	input := saveInput()
	client.require(t, "POST", path, input, 200)
	// 1. 修改载荷不能复用原身份，其他账号和宝宝无法读取回执。
	changed := saveInput()
	changed["payload"].(map[string]any)["amount_ml"] = 150
	client.require(t, "POST", path, changed, 409)
	client.require(t, "GET", path+"?expected_user_id=999999", nil, 409)
	client.require(t, "POST", savePath(babyID, 5)+"?expected_user_id=999999", input, 409)
	client.require(t, "POST", savePath(babyID, 5)+"?expected_user_id=invalid", input, 400)
	client.require(t, "GET", savePath(otherBaby, 1), nil, 404)
	initial, updated := strings.Repeat("x", 16), strings.Repeat("y", 16)
	client.require(t, "POST", "/api/admin/users", map[string]string{"username": "save-other", "password": initial}, 201)
	other := backupHTTPClient{handler: client.handler}
	cookie := func(r *httptest.ResponseRecorder) {
		for _, c := range r.Result().Cookies() {
			if c.Name == auth.SessionCookieName {
				other.cookie = c
			}
		}
	}
	cookie(other.require(t, "POST", "/api/auth/login", map[string]string{"username": "save-other", "password": initial}, 200))
	other.require(t, "GET", path, nil, 403)
	cookie(other.require(t, "POST", "/api/auth/change-password", map[string]string{"current_password": initial, "new_password": updated}, 200))
	other.require(t, "GET", path, nil, 404)
	other.require(t, "POST", path, input, 404)
	requireSaveCounts(t, db, 1, 0, 1)
	// 2. 移除后回执保留但不再带业务结果；过期及未来身份拒绝。
	var rows []records.FeedingRecord
	if err := db.Gorm().Find(&rows).Error; err != nil || len(rows) != 1 {
		t.Fatal("读取原记录失败")
	}
	client.require(t, "DELETE", fmt.Sprintf("/api/babies/%d/records/feeding/%d", babyID, rows[0].ID), nil, 200)
	for _, method := range []string{"GET", "POST"} {
		r := client.require(t, method, path, input, 200)
		var receipt records.SaveOperationResult
		if json.Unmarshal(r.Body.Bytes(), &receipt) != nil || receipt.State != "removed" || len(receipt.Result) != 0 {
			t.Fatal("移除回执不正确")
		}
	}
	future := strings.Replace(savePath(babyID, 3), fmt.Sprint(defaultFixedNow.UnixMilli()), fmt.Sprint(defaultFixedNow.Add(6*time.Minute).UnixMilli()), 1)
	client.require(t, "POST", future, input, 400)
	clock.Advance(30 * 24 * time.Hour)
	client.require(t, "GET", path, nil, 401)
	login := client.require(t, "POST", "/api/auth/login", map[string]string{"username": "backup-test", "password": strings.Join([]string{"backup", "fixture", "only", "2026"}, "-")}, 200)
	for _, c := range login.Result().Cookies() {
		if c.Name == auth.SessionCookieName {
			client.cookie = c
		}
	}
	client.require(t, "GET", path, nil, 410)
	client.require(t, "POST", path, input, 410)
	client.require(t, "POST", savePath(babyID, 9), input, 410)
	requireSaveCounts(t, db, 0, 0, 1)
}

/*
 * Spec: reliable-record-save / Durable record save operations / Roll back a failed batch
 * 测试场景：非法批次及写回执故障都不留下半笔业务。
 * 业务背景：只有业务记录和去重回执共同提交，后续恢复才可靠。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：已登录的测试管理员。
 * - 宝宝档案：通过 API 创建合成宝宝。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证非法批次、未知字段及空载荷拒绝，业务与回执均为零。
 * 2. 验证回执持久化失败导致已执行的业务写入回滚。
 */
func TestReliableRecordSaveRollback(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	babyID := saveBaby(t, client)
	path := savePath(babyID, 1)
	// 1. 合法与非法项混合不落库，严格解码不允许未知字段。
	batch := map[string]any{"category": "batch", "payload": map[string]any{"feedings": []any{saveInput()["payload"]}, "cares": []any{map[string]any{"subtype": "invalid"}}}}
	client.require(t, "POST", path, batch, 400)
	invalid := saveInput()
	invalid["payload"].(map[string]any)["unexpected"] = true
	client.require(t, "POST", path, invalid, 400)
	client.require(t, "POST", path, map[string]any{"category": "feeding", "payload": nil}, 400)
	client.require(t, "GET", path, nil, 404)
	requireSaveCounts(t, db, 0, 0, 0)
	// 2. 在回执写入前注入数据库错误，真实 HTTP 调用仍需回滚业务事务。
	if err := db.Gorm().Callback().Create().Before("gorm:create").Register("test:reject-receipt", func(tx *gorm.DB) {
		if tx.Statement.Table == "record_save_operations" {
			_ = tx.AddError(errors.New("合成回执写入故障"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	client.require(t, "POST", path, saveInput(), 500)
	client.require(t, "GET", path, nil, 404)
	requireSaveCounts(t, db, 0, 0, 0)
}
