package integration_test

import (
	"encoding/json"
	"fmt"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/reminders"
	"path/filepath"
	"testing"
)

type handoffResponse struct {
	Records records.HandoffRecords `json:"records"`
	Sleep   *records.SleepSession  `json:"sleep"`
	Pending []reminders.Occurrence `json:"pending"`
}

func readHandoff(t *testing.T, client backupHTTPClient, path string) handoffResponse {
	t.Helper()
	r := client.require(t, "GET", path, nil, 200)
	var result handoffResponse
	if json.Unmarshal(r.Body.Bytes(), &result) != nil {
		t.Fatal("交接摘要无法解码")
	}
	return result
}

/*
 * Spec: care-handoff / Windowed care handoff / Aggregate the exact window
 * 测试场景：跨午夜12/24小时和自选开始只返回边界内正式记录。
 * 业务背景：交接不能遗漏起点或混入未来及其他宝宝数据。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：真实登录测试管理员。
 * - 宝宝档案：两个合成宝宝经API创建。
 * - 前置业务记录：边界喂养、用药、体温、尿布与洗澡。
 * 测试目标：
 * 1. 验证边界、类别、宝宝和空窗筛选，以及非法时间拒绝不改数据。
 */
func TestCareHandoffWindow(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	babyID, otherID := saveBaby(t, client), saveBaby(t, client)
	base := fmt.Sprintf("/api/babies/%d", babyID)
	// 1. 十二小时起点为前一天14:00 UTC，包含起止边界且不包含未来。
	for _, at := range []string{"2026-11-22T13:59:59Z", "2026-11-22T14:00:00Z", "2026-11-23T02:00:00Z", "2026-11-23T02:01:00Z"} {
		client.require(t, "POST", base+"/records/feeding?force=true", map[string]any{"subtype": "formula", "amount_ml": 100, "recorded_at": at}, 201)
	}
	for _, in := range []map[string]any{{"subtype": "medicine", "medicine_name": "合成药品", "medicine_dosage": "合成剂量", "recorded_at": "2026-11-22T16:00:00Z"}, {"subtype": "temperature", "temperature_c": 36.7, "recorded_at": "2026-11-22T16:00:00Z"}} {
		client.require(t, "POST", base+"/records/health", in, 201)
	}
	for _, in := range []map[string]any{{"subtype": "diaper", "diaper_kind": "pee", "recorded_at": "2026-11-22T16:00:00Z"}, {"subtype": "bath", "recorded_at": "2026-11-22T16:00:00Z"}} {
		client.require(t, "POST", base+"/records/care", in, 201)
	}
	twelve := readHandoff(t, client, base+"/handoff?hours=12")
	if len(twelve.Records.Feedings) != 2 || len(twelve.Records.Medicines) != 1 || len(twelve.Records.Diapers) != 1 || twelve.Records.StartedAt != "2026-11-22T14:00:00Z" || twelve.Records.UpdatedAt != "2026-11-23T02:00:00Z" {
		t.Fatal("窗口边界或类别错误")
	}
	if twelve.Records.Feedings[0].ID == twelve.Records.Feedings[1].ID || twelve.Records.Feedings[0].CreatedBy == nil {
		t.Fatal("事件重复或来源丢失")
	}
	if len(readHandoff(t, client, base+"/handoff?hours=24").Records.Feedings) != 3 {
		t.Fatal("24小时窗口错误")
	}
	custom := readHandoff(t, client, base+"/handoff?start=2026-11-23T01:00:00Z")
	if len(custom.Records.Feedings) != 1 || len(custom.Records.Medicines) != 0 || len(custom.Records.Diapers) != 0 {
		t.Fatal("指定起点错误")
	}
	empty := readHandoff(t, client, fmt.Sprintf("/api/babies/%d/handoff", otherID))
	if len(empty.Records.Feedings)+len(empty.Records.Medicines)+len(empty.Records.Diapers) != 0 || empty.Sleep != nil {
		t.Fatal("空宝宝摘要串数据")
	}
	for _, q := range []string{"hours=13", "hours=", "start=", "start=bad", "start=2026-11-23T02:00:00Z", "start=2026-11-15T00:00:00Z", "hours=12&start=2026-11-22T14:00:00Z"} {
		client.require(t, "GET", base+"/handoff?"+q, nil, 400)
	}
	var count int64
	if err := db.Gorm().Table("feeding_records").Count(&count).Error; err != nil || count != 4 {
		t.Fatal("只读摘要改变了正式记录")
	}
}

/*
 * Spec: care-handoff / Windowed care handoff / Reflect corrections and access changes
 * 测试场景：修正原记录、结束睡眠、完成提醒和撤回权限后交接结果立即变化。
 * 业务背景：接手者需要区分进行中和已完成状态，并遵守最新权限。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：管理员及已接受查看权限的账号。
 * - 宝宝档案：API创建一个宝宝。
 * - 前置业务记录：喂养、进行中睡眠、一次性待办。
 * 测试目标：
 * 1. 验证当前状态与事件分离，修正后回读最新值。
 * 2. 验证睡眠/提醒完成后的状态和权限撤回拒绝。
 */
func TestCareHandoffUpdatesAndPermissions(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	admin := newBackupHTTPClient(t, db, true)
	viewer, viewerID := careUser(t, admin, "handoff-viewer")
	babyID := saveBaby(t, admin)
	base := fmt.Sprintf("/api/babies/%d", babyID)
	careAccept(t, viewer, careInvite(t, admin, babyID, "handoff-viewer", "viewer"), "accepted")
	// 1. 当前睡眠与待办不被当作已完成事件，原记录修改后摘要使用新值。
	admin.require(t, "POST", base+"/records/feeding", saveInput()["payload"], 201)
	admin.require(t, "POST", base+"/sleep-session", records.SleepSessionInput{Subtype: "nap", StartedAt: "2026-11-23T01:00:00Z"}, 201)
	admin.require(t, "POST", base+"/reminders", reminders.Input{Kind: "custom", Title: "合成交接待办", StartDate: "2026-11-23", LocalTime: "09:00", Timezone: "Asia/Shanghai", Recurrence: "once"}, 201)
	admin.require(t, "POST", base+"/reminders", reminders.Input{Kind: "checkup", Title: "窗口外未来事项", StartDate: "2026-11-25", LocalTime: "10:00", Timezone: "Asia/Shanghai", Recurrence: "once"}, 201)
	summary := readHandoff(t, viewer, base+"/handoff")
	if summary.Sleep == nil || len(summary.Pending) != 1 || len(summary.Records.Feedings) != 1 {
		t.Fatal("状态区块或事件不完整")
	}
	id := summary.Records.Feedings[0].ID
	input := map[string]any{"subtype": "formula", "amount_ml": 160, "recorded_at": "2026-11-23T01:00:00Z"}
	admin.require(t, "PUT", fmt.Sprintf("%s/records/feeding/%d", base, id), input, 200)
	summary = readHandoff(t, viewer, base+"/handoff")
	if summary.Records.Feedings[0].AmountML == nil || *summary.Records.Feedings[0].AmountML != 160 {
		t.Fatal("原记录修改未反映")
	}
	// 2. 完成动作刷新后不再显示为进行中，查看者只能读且撤回立即生效。
	admin.require(t, "POST", fmt.Sprintf("%s/sleep-session/%d/finish", base, summary.Sleep.ID), records.SleepSessionAction{Revision: summary.Sleep.Revision, EndedAt: "2026-11-23T01:30:00Z"}, 200)
	pending := summary.Pending[0]
	admin.require(t, "POST", fmt.Sprintf("%s/reminders/%d/handle", base, pending.PlanID), reminders.HandleInput{Revision: pending.Revision, LocalDate: pending.LocalDate, ScheduledAt: pending.ScheduledAt, Action: "completed", ActualAt: "2026-11-23T01:30:00Z"}, 200)
	summary = readHandoff(t, viewer, base+"/handoff")
	if summary.Sleep != nil || len(summary.Pending) != 0 || len(summary.Records.Medicines) != 0 {
		t.Fatal("已完成状态未刷新或待办误作用药")
	}
	admin.require(t, "POST", base+"/reminders", reminders.Input{Kind: "medicine", Title: "实际用药确认", StartDate: "2026-11-23", LocalTime: "09:30", Timezone: "Asia/Shanghai", Recurrence: "once", MedicineName: "合成药名", MedicineDosage: "合成剂量"}, 201)
	beforeMedicine := readHandoff(t, admin, base+"/handoff")
	if len(beforeMedicine.Pending) != 1 || len(beforeMedicine.Records.Medicines) != 0 {
		t.Fatal("用药计划不得提前成为已确认用药")
	}
	medicine := beforeMedicine.Pending[0]
	admin.require(t, "POST", fmt.Sprintf("%s/reminders/%d/handle", base, medicine.PlanID), reminders.HandleInput{Revision: medicine.Revision, LocalDate: medicine.LocalDate, ScheduledAt: medicine.ScheduledAt, Action: "completed", ActualAt: "2026-11-23T01:45:00Z", MedicineName: "实际合成药名", MedicineDosage: "实际合成剂量"}, 200)
	afterMedicine := readHandoff(t, viewer, base+"/handoff")
	if len(afterMedicine.Pending) != 0 || len(afterMedicine.Records.Medicines) != 1 || afterMedicine.Records.Medicines[0].MedicineName == nil || *afterMedicine.Records.Medicines[0].MedicineName != "实际合成药名" || afterMedicine.Records.Medicines[0].CreatedBy == nil || *afterMedicine.Records.Medicines[0].CreatedBy != "backup-test" {
		t.Fatal("实际用药未入交接或确认人来源缺失")
	}
	viewer.require(t, "PUT", fmt.Sprintf("%s/records/feeding/%d", base, id), input, 403)
	admin.require(t, "DELETE", fmt.Sprintf("%s/caregivers/%d", base, viewerID), nil, 200)
	viewer.require(t, "GET", base+"/handoff", nil, 404)
	admin.require(t, "DELETE", fmt.Sprintf("%s/records/feeding/%d", base, id), nil, 200)
	if len(readHandoff(t, admin, base+"/handoff").Records.Feedings) != 0 {
		t.Fatal("删除后仍出现原事件")
	}
}
