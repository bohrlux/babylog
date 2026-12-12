package integration_test

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/baby"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/httpapi"
	"github.com/nt1r/babylog/backend/internal/records"
)

func careUser(t *testing.T, admin backupHTTPClient, name string) (backupHTTPClient, int64) {
	t.Helper()
	initial, changed := strings.Repeat("a", 16), strings.Repeat("b", 16)
	admin.require(t, "POST", "/api/admin/users", map[string]string{"username": name, "password": initial}, 201)
	client := backupHTTPClient{handler: admin.handler}
	setCookie := func(r *httptest.ResponseRecorder) {
		for _, cookie := range r.Result().Cookies() {
			if cookie.Name == auth.SessionCookieName {
				client.cookie = cookie
			}
		}
	}
	setCookie(client.require(t, "POST", "/api/auth/login", map[string]string{"username": name, "password": initial}, 200))
	response := client.require(t, "POST", "/api/auth/change-password", map[string]string{"current_password": initial, "new_password": changed}, 200)
	setCookie(response)
	var result struct {
		User struct {
			ID int64 `json:"id"`
		} `json:"user"`
	}
	if json.Unmarshal(response.Body.Bytes(), &result) != nil || result.User.ID <= 0 {
		t.Fatal("账号初始化返回无效")
	}
	return client, result.User.ID
}

func careInvite(t *testing.T, owner backupHTTPClient, babyID int64, name, role string) int64 {
	t.Helper()
	r := owner.require(t, "POST", fmt.Sprintf("/api/babies/%d/invitations", babyID), map[string]string{"username": name, "role": role}, 201)
	var result struct {
		Invitation baby.CareInvitation `json:"invitation"`
	}
	if json.Unmarshal(r.Body.Bytes(), &result) != nil || result.Invitation.ID <= 0 {
		t.Fatal("邀请返回无效")
	}
	return result.Invitation.ID
}
func careAccept(t *testing.T, client backupHTTPClient, id int64, state string) {
	t.Helper()
	r := client.require(t, "POST", fmt.Sprintf("/api/care-invitations/%d/accept", id), map[string]any{}, 200)
	var result struct {
		State string `json:"state"`
	}
	if json.Unmarshal(r.Body.Bytes(), &result) != nil || result.State != state {
		t.Fatal("接受邀请状态错误")
	}
}

/*
 * Spec: baby-caregivers / Per-baby invitations / Accept and revoke an invitation
 * Spec: baby-caregivers / Caregiver permissions / Enforce the permission matrix
 * 测试场景：定向分享单个宝宝并撤回，旧邀请与保存操作无法恢复权限。
 * 业务背景：多个宝宝可有不同照护者，管理员身份不能查看其他家庭资料。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：真实API创建并登录两个普通账号。
 * - 宝宝档案：原账号经API创建两个宝宝。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证仅目标账号接受且仅指定宝宝可见，保存回执含真实记录人。
 * 2. 验证撤回后查询及保存重试拒绝，旧邀请不重新授予权限，原记录保留。
 */
func TestBabyCaregiversInviteAndRevoke(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	admin := newBackupHTTPClient(t, db, true)
	owner, ownerID := careUser(t, admin, "care-owner")
	caregiver, caregiverID := careUser(t, admin, "care-member")
	babyID, otherID := saveBaby(t, owner), saveBaby(t, owner)
	base := fmt.Sprintf("/api/babies/%d", babyID)
	// 1. 管理员与未被邀请者均不能读取；接受后只获得指定宝宝。
	admin.require(t, "GET", base+"/records/defaults", nil, 404)
	caregiver.require(t, "GET", base+"/records/defaults", nil, 404)
	invitation := careInvite(t, owner, babyID, "care-member", "recorder")
	// 验证建档者发出邀请列表与受邀人收件箱均包含该待处理邀请。
	ownerInvsResp := owner.require(t, "GET", base+"/invitations", nil, 200)
	var ownerInvs struct {
		Invitations []baby.CareInvitation `json:"invitations"`
	}
	if json.Unmarshal(ownerInvsResp.Body.Bytes(), &ownerInvs) != nil || len(ownerInvs.Invitations) != 1 || ownerInvs.Invitations[0].ID != invitation || ownerInvs.Invitations[0].TargetName != "care-member" {
		t.Fatal("宝宝发出邀请列表返回异常")
	}
	inboxResp := caregiver.require(t, "GET", "/api/care-invitations", nil, 200)
	var inbox struct {
		Invitations []baby.CareInvitation `json:"invitations"`
	}
	if json.Unmarshal(inboxResp.Body.Bytes(), &inbox) != nil || len(inbox.Invitations) != 1 || inbox.Invitations[0].ID != invitation || inbox.Invitations[0].BabyName == "" {
		t.Fatal("受邀人收件箱返回异常")
	}
	admin.require(t, "POST", fmt.Sprintf("/api/care-invitations/%d/accept", invitation), map[string]any{}, 404)
	careAccept(t, caregiver, invitation, "accepted")
	careAccept(t, caregiver, invitation, "accepted")
	// 接受后建档者与照护者均可查看成员列表，仅记录角色无权查看邀请管理且不可重复邀请既有成员。
	for _, viewerOrOwner := range []backupHTTPClient{owner, caregiver} {
		membersResp := viewerOrOwner.require(t, "GET", base+"/caregivers", nil, 200)
		var members struct {
			Caregivers []baby.Caregiver `json:"caregivers"`
		}
		if json.Unmarshal(membersResp.Body.Bytes(), &members) != nil || len(members.Caregivers) != 2 {
			t.Fatal("宝宝照护者列表成员数量异常")
		}
	}
	deniedInvs := caregiver.require(t, "GET", base+"/invitations", nil, 403)
	var deniedInvsBody struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(deniedInvs.Body.Bytes(), &deniedInvsBody) != nil || deniedInvsBody.Code != "BABY_READ_ONLY" {
		t.Fatal("非管理角色查询宝宝邀请未返回只读权限码")
	}
	owner.require(t, "POST", base+"/invitations", map[string]string{"username": "care-member", "role": "viewer"}, 409)
	r := caregiver.require(t, "GET", "/api/babies", nil, 200)
	var listed struct {
		Babies []baby.Profile `json:"babies"`
	}
	if json.Unmarshal(r.Body.Bytes(), &listed) != nil || len(listed.Babies) != 1 || listed.Babies[0].ID != babyID || listed.Babies[0].AccessRole != "recorder" {
		t.Fatal("单宝宝授权范围错误")
	}
	caregiver.require(t, "GET", fmt.Sprintf("/api/babies/%d/records/defaults", otherID), nil, 404)
	path := savePath(babyID, 21)
	caregiver.require(t, "POST", path, saveInput(), 200)
	var rows []records.FeedingRecord
	if err := db.Gorm().Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].CreatedBy == nil || *rows[0].CreatedBy != "care-member" {
		t.Fatal("新记录来源未持久化")
	}
	// 2. 撤回返回后拒绝后续访问；重复接受只报告已撤回，不能重新插入授权。
	// 验证不可移除建档者、不可取消已接受邀请，且非法路径编号与邀请参数返回对应 400。
	removeSelf := owner.require(t, "DELETE", fmt.Sprintf("%s/caregivers/%d", base, ownerID), nil, 403)
	var removeSelfBody struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(removeSelf.Body.Bytes(), &removeSelfBody) != nil || removeSelfBody.Code != "BABY_READ_ONLY" {
		t.Fatal("尝试移除建档者未返回只读拒绝")
	}
	owner.require(t, "POST", fmt.Sprintf("%s/invitations/%d/cancel", base, invitation), map[string]any{}, 409)
	caregiver.require(t, "POST", "/api/care-invitations/abc/accept", map[string]any{}, 400)
	owner.require(t, "POST", base+"/invitations/abc/cancel", map[string]any{}, 400)
	owner.require(t, "DELETE", base+"/caregivers/abc", nil, 400)
	owner.require(t, "POST", base+"/invitations", map[string]string{"username": "", "role": "viewer"}, 400)
	owner.require(t, "POST", base+"/invitations", map[string]string{"username": "care-member", "role": "invalid"}, 400)
	owner.require(t, "DELETE", fmt.Sprintf("%s/caregivers/%d", base, caregiverID), nil, 200)
	for _, method := range []string{"GET", "POST"} {
		response := caregiver.require(t, method, path, saveInput(), 404)
		var denied struct {
			Code string `json:"code"`
		}
		if json.Unmarshal(response.Body.Bytes(), &denied) != nil || denied.Code != "BABY_ACCESS_LOST" {
			t.Fatal("撤回未返回明确权限丢失代码")
		}
	}
	careAccept(t, caregiver, invitation, "revoked")
	var grants, count int64
	db.Gorm().Table("baby_caregivers").Where("user_id = ?", caregiverID).Count(&grants)
	db.Gorm().Table("feeding_records").Count(&count)
	if grants != 0 || count != 1 {
		t.Fatal("撤回后授权恢复或记录丢失")
	}
}

/*
 * Spec: baby-caregivers / Caregiver permissions / Enforce the permission matrix
 * Spec: baby-caregivers / Record attribution / Attribute creation and editing
 * 测试场景：三种角色调用真实照护入口，跨账号编辑保留创建人并更新修改人。
 * 业务背景：只读者不能通过隐藏按钮绕过权限，可记录者可以完成日常照护但不能管理成员。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00 Asia/Shanghai。
 * - 管理员与会话：三个普通账号分别接受三种权限。
 * - 宝宝档案：管理员API创建一个宝宝。
 * - 前置业务记录：管理员经API创建喂养。
 * 测试目标：
 * 1. 验证三角色读写/档案/成员/计时/提醒权限矩阵及拒绝零脏写。
 * 2. 验证原创建人与最后修改人不同且更新时间/名称可回读。
 */
func TestBabyCaregiversPermissionMatrix(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	admin := newBackupHTTPClient(t, db, true)
	babyID := saveBaby(t, admin)
	base := fmt.Sprintf("/api/babies/%d", babyID)
	// 1. 每种权限调用相同接口，由服务器判定；拒绝场景保留记录计数。
	for _, role := range []string{"viewer", "recorder", "manager"} {
		name := "matrix-" + role
		client, _ := careUser(t, admin, name)
		careAccept(t, client, careInvite(t, admin, babyID, name, role), "accepted")
		client.require(t, "GET", base+"/records/defaults", nil, 200)
		client.require(t, "GET", base+"/export/xlsx?tz=Asia/Shanghai", nil, 200)
		client.require(t, "GET", base+"/sleep-session", nil, 200)
		client.require(t, "GET", base+"/breastfeeding-session", nil, 200)
		client.require(t, "GET", base+"/reminders?tz=Asia/Shanghai", nil, 200)
		writeStatus := 201
		timerStatus := 200
		if role == "viewer" {
			writeStatus = 403
			timerStatus = 403
		}
		var before, after int64
		db.Gorm().Table("feeding_records").Count(&before)
		client.require(t, "POST", base+"/records/feeding?force=true", saveInput()["payload"], writeStatus)
		db.Gorm().Table("feeding_records").Count(&after)
		if (role == "viewer" && after != before) || (role != "viewer" && after != before+1) {
			t.Fatal("角色创建计数错误")
		}
		client.require(t, "POST", base+"/breastfeeding-session", records.BreastfeedingAction{Action: "start", Side: "left", At: "2026-11-23T01:00:00Z"}, timerStatus)
		if role != "viewer" {
			var sessions []records.BreastfeedingSession
			db.Gorm().Where("status = ?", "active").Find(&sessions)
			if len(sessions) != 1 {
				t.Fatal("计时未创建")
			}
			client.require(t, "POST", fmt.Sprintf("%s/breastfeeding-session/%d", base, sessions[0].ID), records.BreastfeedingAction{Action: "cancel", Revision: 1}, 200)
		}
		client.require(t, "POST", base+"/reminders", map[string]any{"kind": "custom", "title": "合成提醒", "start_date": "2026-11-23", "local_time": "09:00", "timezone": "Asia/Shanghai", "recurrence": "once"}, writeStatus)
		manageStatus := 403
		if role == "manager" {
			manageStatus = 200
		}
		client.require(t, "PUT", base, map[string]any{"nickname": "共享宝宝", "birth_date": "2026-07-15", "gender": "unknown"}, manageStatus)
		client.require(t, "POST", base+"/invitations", map[string]string{"username": "missing", "role": "viewer"}, map[bool]int{true: 400, false: 403}[role == "manager"])
		client.require(t, "DELETE", base, nil, 403)
		if role == "viewer" {
			client.require(t, "POST", savePath(babyID, 50), saveInput(), 403)
			client.require(t, "POST", base+"/sleep-session", map[string]any{}, 403)
			client.require(t, "PUT", base+"/vaccines/default-clinic", map[string]any{}, 403)
			client.require(t, "DELETE", base+"/records/feeding/1", nil, 403)
			client.require(t, "PUT", base+"/records/feeding/1", saveInput()["payload"], 403)
		}
	}
	// 2. 管理者修改另一照护者的记录，创建来源仍保持原值。
	var rows []records.FeedingRecord
	db.Gorm().Order("id ASC").Find(&rows)
	if len(rows) != 2 {
		t.Fatal("预期两条有效照护记录")
	}
	admin.require(t, "PUT", fmt.Sprintf("%s/records/feeding/%d", base, rows[0].ID), saveInput()["payload"], 200)
	var changed records.FeedingRecord
	if err := db.Gorm().First(&changed, rows[0].ID).Error; err != nil || changed.CreatedBy == nil || *changed.CreatedBy != "matrix-recorder" || changed.UpdatedBy == nil || *changed.UpdatedBy != "backup-test" {
		t.Fatal("创建和修改来源不正确")
	}
	r := admin.require(t, "GET", base+"/records/feeding?range=all", nil, 200)
	var list struct {
		Items []records.FeedingRecord `json:"items"`
	}
	if json.Unmarshal(r.Body.Bytes(), &list) != nil || len(list.Items) != 2 || list.Items[0].CreatedBy == nil {
		t.Fatal("API未回读记录来源")
	}
}

/*
 * Spec: baby-caregivers / Per-baby invitations / Reject invalid invitation use
 * 测试场景：已取消、已到期或邀请者被撤回后，待处理邀请不能授权。
 * 业务背景：旧邀请不能绕过家长当前的共享决定。
 * 前置数据：
 * - 时钟与时区：固定2026-11-23，推进至七天边界。
 * - 管理员与会话：两个真实普通账号，推进时钟后重新登录。
 * - 宝宝档案：管理员API建档。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证取消与失去邀请资格后拒绝，授权表无残留。
 * 2. 验证七天期限边界拒绝且无新增授权。
 */
func TestBabyCaregiversInvitationGuards(t *testing.T) {
	t.Parallel()
	db, err := database.Open(filepath.Join(backupTestDirectory(t), "source"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	admin := newBackupHTTPClient(t, db, true)
	clock := NewFakeClock(defaultFixedNow)
	admin.handler = httpapi.NewRouter(httpapi.Options{DB: db, Clock: clock.Now})
	manager, managerID := careUser(t, admin, "invite-manager")
	target, _ := careUser(t, admin, "invite-target")
	babyID := saveBaby(t, admin)
	base := fmt.Sprintf("/api/babies/%d", babyID)
	// 1. 取消邀请以及移除发起者后，旧邀请失去授予权限资格。
	cancelled := careInvite(t, admin, babyID, "invite-target", "viewer")
	admin.require(t, "POST", base+"/invitations", map[string]string{"username": "invite-target", "role": "recorder"}, 409)
	admin.require(t, "POST", fmt.Sprintf("%s/invitations/999999/cancel", base), map[string]any{}, 404)
	admin.require(t, "POST", fmt.Sprintf("%s/invitations/%d/cancel", base, cancelled), map[string]any{}, 200)
	inboxEmptyResp := target.require(t, "GET", "/api/care-invitations", nil, 200)
	var inboxEmpty struct {
		Invitations []baby.CareInvitation `json:"invitations"`
	}
	if json.Unmarshal(inboxEmptyResp.Body.Bytes(), &inboxEmpty) != nil || len(inboxEmpty.Invitations) != 0 {
		t.Fatal("取消邀请后受邀人收件箱应为空")
	}
	target.require(t, "POST", fmt.Sprintf("/api/care-invitations/%d/accept", cancelled), map[string]any{}, 409)
	careAccept(t, manager, careInvite(t, admin, babyID, "invite-manager", "manager"), "accepted")
	pending := careInvite(t, manager, babyID, "invite-target", "recorder")
	admin.require(t, "DELETE", fmt.Sprintf("%s/caregivers/%d", base, managerID), nil, 200)
	target.require(t, "POST", fmt.Sprintf("/api/care-invitations/%d/accept", pending), map[string]any{}, 409)
	// 验证邀请者账号被管理员停用后，其此前发出的待处理邀请不可再被接受。
	disabledMgr, disabledMgrID := careUser(t, admin, "invite-disabled-mgr")
	careAccept(t, disabledMgr, careInvite(t, admin, babyID, "invite-disabled-mgr", "manager"), "accepted")
	disabledPending := careInvite(t, disabledMgr, babyID, "invite-target", "viewer")
	admin.require(t, "PATCH", fmt.Sprintf("/api/admin/users/%d", disabledMgrID), map[string]any{"disabled": true}, 200)
	target.require(t, "POST", fmt.Sprintf("/api/care-invitations/%d/accept", disabledPending), map[string]any{}, 409)
	var count int64
	db.Gorm().Table("baby_caregivers").Count(&count)
	if count != 1 {
		t.Fatal("停用邀请者的待处理邀请不应为受邀人新增授权")
	}
	admin.require(t, "DELETE", fmt.Sprintf("%s/caregivers/%d", base, disabledMgrID), nil, 200)
	db.Gorm().Table("baby_caregivers").Count(&count)
	if count != 0 {
		t.Fatal("取消或撤回后仍有授权")
	}
	// 2. 精确七天时邀请过期，重新认证也不能接受。
	expired := careInvite(t, admin, babyID, "invite-target", "viewer")
	clock.Advance(7 * 24 * time.Hour)
	response := target.require(t, "POST", "/api/auth/login", map[string]string{"username": "invite-target", "password": strings.Repeat("b", 16)}, 200)
	for _, cookie := range response.Result().Cookies() {
		if cookie.Name == auth.SessionCookieName {
			target.cookie = cookie
		}
	}
	target.require(t, "POST", fmt.Sprintf("/api/care-invitations/%d/accept", expired), map[string]any{}, 409)
	db.Gorm().Table("baby_caregivers").Count(&count)
	if count != 0 {
		t.Fatal("到期邀请产生授权")
	}
}
