package integration_test

import (
	"encoding/json"
	"fmt"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/records"
	"path/filepath"
	"testing"
)

/*
 * Spec: baby-caregivers / Record attribution / Attribute creation and editing
 * 测试场景：四类日常记录与计时生成记录均保存实际确认人的来源。
 * 业务背景：共同照护后不能把另一人的记录误显示为当前登录人创建。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：管理员与已接受可记录权限的普通账号。
 * - 宝宝档案：通过API创建。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证四类创建/更新来源回读以及确认睡眠的创建人。
 */
func TestCaregiverRecordAttribution(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	admin := newBackupHTTPClient(t, db, true)
	member, _ := careUser(t, admin, "attribution-member")
	babyID := saveBaby(t, admin)
	careAccept(t, member, careInvite(t, admin, babyID, "attribution-member", "recorder"), "accepted")
	base := fmt.Sprintf("/api/babies/%d", babyID)
	// 1. 不同领域通过同一认证上下文写入来源，修改不覆盖原创建人。
	inputs := map[string]any{"feeding": saveInput()["payload"], "sleep": map[string]any{"subtype": "nap", "started_at": "2026-11-23T00:00:00Z", "ended_at": "2026-11-23T00:30:00Z"}, "care": map[string]any{"subtype": "bath", "recorded_at": "2026-11-23T01:00:00Z"}, "health": map[string]any{"subtype": "temperature", "temperature_c": 36.7, "recorded_at": "2026-11-23T01:00:00Z"}}
	for category, input := range inputs {
		r := member.require(t, "POST", base+"/records/"+category, input, 201)
		var created struct {
			Record struct {
				ID        int64   `json:"id"`
				CreatedBy *string `json:"created_by"`
			} `json:"record"`
		}
		if json.Unmarshal(r.Body.Bytes(), &created) != nil || created.Record.CreatedBy == nil || *created.Record.CreatedBy != "attribution-member" {
			t.Fatal("创建来源缺失")
		}
		admin.require(t, "PUT", fmt.Sprintf("%s/records/%s/%d", base, category, created.Record.ID), input, 200)
		var row struct{ CreatedBy, UpdatedBy *string }
		if err := db.Gorm().Table(map[string]string{"feeding": "feeding_records", "sleep": "sleep_records", "care": "care_records", "health": "health_records"}[category]).Where("id = ?", created.Record.ID).Take(&row).Error; err != nil || row.CreatedBy == nil || *row.CreatedBy != "attribution-member" || row.UpdatedBy == nil || *row.UpdatedBy != "backup-test" {
			t.Fatal("落库来源不正确")
		}
	}
	r := admin.require(t, "POST", base+"/sleep-session", records.SleepSessionInput{Subtype: "nap", StartedAt: "2026-11-23T01:00:00Z"}, 201)
	var sleep struct {
		Session records.SleepSession `json:"session"`
	}
	if json.Unmarshal(r.Body.Bytes(), &sleep) != nil {
		t.Fatal("计时回执错误")
	}
	r = member.require(t, "POST", fmt.Sprintf("%s/sleep-session/%d/finish", base, sleep.Session.ID), records.SleepSessionAction{Revision: 1, EndedAt: "2026-11-23T01:30:00Z"}, 200)
	if json.Unmarshal(r.Body.Bytes(), &sleep) != nil || sleep.Session.RecordID == nil {
		t.Fatal("结束未生成记录")
	}
	var record records.SleepRecord
	if err := db.Gorm().First(&record, *sleep.Session.RecordID).Error; err != nil || record.CreatedBy == nil || *record.CreatedBy != "attribution-member" {
		t.Fatal("计时未记录实际确认人")
	}
}
