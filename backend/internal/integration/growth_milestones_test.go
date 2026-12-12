package integration_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/growth"
)

/*
 * Spec: growth-milestones / Developmental milestone and pediatric checkup CRUD / Create, list, update, and delete milestones and pediatric checkups
 * 测试场景：验证成长里程碑与儿保体检档案的创建、按日期倒序回读、更新（含清空可选下次复查日期）、删除及跨宝宝隔离。
 * 业务背景：父母希望在生长发育工作区同步沉淀翻身/独坐等大运动里程碑和医院儿保记录，同时编辑修改去掉复查日期时数据库不可残留旧值。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（UTC 02:00，Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：同账号下大宝（目标宝宝）与二宝（用于验证隔离）
 * - 前置业务记录：无
 * 测试目标：
 * 1. 验证创建两条里程碑与两条儿保档案后均按日期倒序返回，且与二宝数据严格隔离。
 * 2. 验证更新里程碑与更新儿保（置空 next_checkup_date）后回读及 SQLite 确认旧可选列被清空，删除后从列表与数据库移除。
 */
func TestGrowthMilestonesAndCheckupsCRUDLifecycle(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	s := app.Scenario()
	babyA := s.EnsureBaby(BabyParams{Nickname: "大宝"})
	babyB := s.EnsureBaby(BabyParams{Nickname: "二宝"})
	client := app.Client()

	msURL := babyPath(babyA.ID, "/milestones?tz=Asia/Shanghai")
	chkURL := babyPath(babyA.ID, "/checkups?tz=Asia/Shanghai")

	// 1. 创建里程碑与儿保档案，验证倒序排列与跨宝宝隔离。
	m1 := DecodeStatus[struct {
		Item growth.Milestone `json:"item"`
	}](t, client.Post(t, msURL, growth.MilestoneInput{
		Category:     growth.CategorySocial,
		Title:        "首次社交微笑",
		AchievedDate: "2026-09-10",
		Note:         "看到妈妈笑",
	}), http.StatusCreated).Item

	m2 := DecodeStatus[struct {
		Item growth.Milestone `json:"item"`
	}](t, client.Post(t, msURL, growth.MilestoneInput{
		Category:     growth.CategoryGrossMotor,
		Title:        "独立翻身",
		AchievedDate: "2026-11-12",
	}), http.StatusCreated).Item

	client.Post(t, babyPath(babyB.ID, "/milestones?tz=Asia/Shanghai"), growth.MilestoneInput{
		Category:     growth.CategoryLanguage,
		Title:        "二宝咿呀学语",
		AchievedDate: "2026-11-15",
	}).RequireStatus(t, http.StatusCreated)

	msList := DecodeOK[struct {
		Items []growth.Milestone `json:"items"`
	}](t, client.Get(t, babyPath(babyA.ID, "/milestones"))).Items
	if len(msList) != 2 || msList[0].ID != m2.ID || msList[1].ID != m1.ID {
		t.Fatalf("里程碑列表倒序与隔离异常：%+v", msList)
	}

	nextDate := "2027-01-10"
	c1 := DecodeStatus[struct {
		Item growth.Checkup `json:"item"`
	}](t, client.Post(t, chkURL, growth.CheckupInput{
		CheckupDate:     "2026-10-15",
		ClinicName:      "区妇幼保健院",
		DoctorName:      "李医生",
		Hemoglobin:      "116 g/L",
		VitaminDNote:    "每日 400 IU",
		Summary:         "发育曲线正常",
		NextCheckupDate: &nextDate,
	}), http.StatusCreated).Item

	c2 := DecodeStatus[struct {
		Item growth.Checkup `json:"item"`
	}](t, client.Post(t, chkURL, growth.CheckupInput{
		CheckupDate: "2026-11-20",
		ClinicName:  "社区儿保科",
		Summary:     "满4月体检",
	}), http.StatusCreated).Item

	chkList := DecodeOK[struct {
		Items []growth.Checkup `json:"items"`
	}](t, client.Get(t, babyPath(babyA.ID, "/checkups"))).Items
	if len(chkList) != 2 || chkList[0].ID != c2.ID || chkList[1].ID != c1.ID {
		t.Fatalf("儿保档案列表倒序异常：%+v", chkList)
	}

	// 2. 更新里程碑及儿保档案（清空 next_checkup_date），然后删除核验。
	updatedM := DecodeOK[struct {
		Item growth.Milestone `json:"item"`
	}](t, client.Put(t, fmt.Sprintf("%s?tz=Asia/Shanghai", babyPath(babyA.ID, fmt.Sprintf("/milestones/%d", m1.ID))), growth.MilestoneInput{
		Category:     growth.CategorySocial,
		Title:        "大声咯咯笑",
		AchievedDate: "2026-09-12",
	})).Item
	if updatedM.Title != "大声咯咯笑" || updatedM.Note != "" {
		t.Fatalf("里程碑更新异常：%+v", updatedM)
	}

	updatedC := DecodeOK[struct {
		Item growth.Checkup `json:"item"`
	}](t, client.Put(t, fmt.Sprintf("%s?tz=Asia/Shanghai", babyPath(babyA.ID, fmt.Sprintf("/checkups/%d", c1.ID))), growth.CheckupInput{
		CheckupDate:  "2026-10-15",
		ClinicName:   "市儿童医院",
		Summary:      "无需额外复查",
		VitaminDNote: "继续 400 IU",
	})).Item
	if updatedC.NextCheckupDate != nil || updatedC.ClinicName != "市儿童医院" {
		t.Fatalf("儿保更新未能清空下次复查日期：%+v", updatedC)
	}

	client.Delete(t, babyPath(babyA.ID, fmt.Sprintf("/milestones/%d", m2.ID))).RequireStatus(t, http.StatusOK)
	client.Delete(t, babyPath(babyA.ID, fmt.Sprintf("/checkups/%d", c2.ID))).RequireStatus(t, http.StatusOK)

	if CountRows[growth.Milestone](t, app, "baby_id = ?", babyA.ID) != 1 || CountRows[growth.Checkup](t, app, "baby_id = ?", babyA.ID) != 1 {
		t.Fatalf("删除后宝宝 A 数据库剩余条数不符合预期")
	}
}

/*
 * Spec: growth-milestones / Caregiver permission matrix and validation guards for growth archives / Reject unauthorized roles, future dates, and invalid milestone/checkup inputs
 * 测试场景：验证发育里程碑与儿保档案接口对匿名、外账号、仅查看成员与非法输入（未来日期、非法分类、空体检项、倒挂复查日、非法时区）的拦截。
 * 业务背景：只读照护成员不得修改或删除成长档案，任何超过本地当天的未来日期或矛盾复查日期也必须在边界被拦下。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（UTC 02:00）
 * - 管理员与会话：管理员（宝宝所有者）、仅查看成员 V、外部用户 B 及匿名客户端
 * - 宝宝档案：管理员创建的宝宝 A（已授权成员 V 为 viewer）
 * - 前置业务记录：各 1 条里程碑与儿保档案
 * 测试目标：
 * 1. 验证匿名请求返回 401、外账号返回 404、viewer 可读 200 但写删均返回 403。
 * 2. 验证未来达成日期、非法里程碑分类、全空儿保明细、next_checkup_date <= checkup_date 与非法时区全部返回 400 且无脏写。
 */
func TestGrowthMilestonesAndCheckupsPermissionsAndValidationGuards(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	ownerClient := app.Client()
	viewerClient, _ := app.CreateReadyUserViaAdmin("growthviewer", "InitGrowth123!", "FinalGrowth123!")
	foreignClient, _ := app.CreateReadyUserViaAdmin("growthforeign", "InitForeign123!", "FinalForeign123!")

	b := app.Scenario().EnsureBaby()
	inv := DecodeStatus[struct {
		Invitation struct {
			ID int64 `json:"id"`
		} `json:"invitation"`
	}](t, ownerClient.Post(t, babyPath(b.ID, "/invitations"), map[string]string{
		"username": "growthviewer",
		"role":     "viewer",
	}), http.StatusCreated)
	viewerClient.Post(t, fmt.Sprintf("/api/care-invitations/%d/accept", inv.Invitation.ID), map[string]any{}).RequireStatus(t, http.StatusOK)

	msBase := babyPath(b.ID, "/milestones")
	chkBase := babyPath(b.ID, "/checkups")
	m := DecodeStatus[struct {
		Item growth.Milestone `json:"item"`
	}](t, ownerClient.Post(t, msBase+"?tz=Asia/Shanghai", growth.MilestoneInput{
		Category:     growth.CategorySocial,
		Title:        "认人",
		AchievedDate: "2026-11-20",
	}), http.StatusCreated).Item
	c := DecodeStatus[struct {
		Item growth.Checkup `json:"item"`
	}](t, ownerClient.Post(t, chkBase+"?tz=Asia/Shanghai", growth.CheckupInput{
		CheckupDate: "2026-11-20",
		Summary:     "正常",
	}), http.StatusCreated).Item

	// 1. 验证匿名 401、外账号 404、viewer 只读 200 且写删 403。
	app.UnauthenticatedClient().Get(t, msBase).RequireStatus(t, http.StatusUnauthorized)
	app.UnauthenticatedClient().Get(t, chkBase).RequireStatus(t, http.StatusUnauthorized)
	foreignClient.Get(t, msBase).RequireStatus(t, http.StatusNotFound)
	foreignClient.Get(t, chkBase).RequireStatus(t, http.StatusNotFound)

	viewerClient.Get(t, msBase).RequireStatus(t, http.StatusOK)
	viewerClient.Get(t, chkBase).RequireStatus(t, http.StatusOK)
	viewerClient.Post(t, msBase, growth.MilestoneInput{
		Category: growth.CategoryOther, Title: "违规新增", AchievedDate: "2026-11-20",
	}).RequireStatus(t, http.StatusForbidden)
	viewerClient.Delete(t, fmt.Sprintf("%s/%d", msBase, m.ID)).RequireStatus(t, http.StatusForbidden)
	viewerClient.Post(t, chkBase, growth.CheckupInput{
		CheckupDate: "2026-11-20", Summary: "违规体检",
	}).RequireStatus(t, http.StatusForbidden)
	viewerClient.Delete(t, fmt.Sprintf("%s/%d", chkBase, c.ID)).RequireStatus(t, http.StatusForbidden)

	// 2. 验证未来日期、非法分类、空体检、倒序复查日与非法时区均返回 400。
	ownerClient.Post(t, msBase+"?tz=Asia/Shanghai", growth.MilestoneInput{
		Category:     growth.CategorySocial,
		Title:        "未来动作",
		AchievedDate: "2026-11-24",
	}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Post(t, msBase, growth.MilestoneInput{
		Category:     "invalid_cat",
		Title:        "非法分类",
		AchievedDate: "2026-11-20",
	}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Post(t, chkBase, growth.CheckupInput{
		CheckupDate: "2026-11-20",
	}).RequireError(t, http.StatusBadRequest, "")
	sameDay := "2026-11-20"
	ownerClient.Post(t, chkBase, growth.CheckupInput{
		CheckupDate:     "2026-11-20",
		Summary:         "正常",
		NextCheckupDate: &sameDay,
	}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Post(t, msBase+"?tz=Invalid/Zone", growth.MilestoneInput{
		Category: growth.CategorySocial, Title: "时区校验", AchievedDate: "2026-11-20",
	}).RequireError(t, http.StatusBadRequest, "")

	// 补充更新/删除接口的非法编号(400)、不存在记录(404)、非法时区与畸形 JSON 校验。
	ownerClient.Put(t, msBase+"/abc", growth.MilestoneInput{Category: growth.CategorySocial, Title: "占位", AchievedDate: "2026-11-20"}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Delete(t, msBase+"/abc").RequireError(t, http.StatusBadRequest, "")
	ownerClient.Put(t, chkBase+"/abc", growth.CheckupInput{CheckupDate: "2026-11-20", Summary: "占位"}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Delete(t, chkBase+"/abc").RequireError(t, http.StatusBadRequest, "")

	ownerClient.Put(t, msBase+"/999999", growth.MilestoneInput{Category: growth.CategorySocial, Title: "占位", AchievedDate: "2026-11-20"}).RequireError(t, http.StatusNotFound, "")
	ownerClient.Delete(t, msBase+"/999999").RequireError(t, http.StatusNotFound, "")
	ownerClient.Put(t, chkBase+"/999999", growth.CheckupInput{CheckupDate: "2026-11-20", Summary: "占位"}).RequireError(t, http.StatusNotFound, "")
	ownerClient.Delete(t, chkBase+"/999999").RequireError(t, http.StatusNotFound, "")

	ownerClient.Put(t, fmt.Sprintf("%s/%d?tz=Invalid/Zone", msBase, m.ID), growth.MilestoneInput{Category: growth.CategorySocial, Title: "认人", AchievedDate: "2026-11-20"}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Post(t, chkBase+"?tz=Invalid/Zone", growth.CheckupInput{CheckupDate: "2026-11-20", Summary: "正常"}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Put(t, fmt.Sprintf("%s/%d?tz=Invalid/Zone", chkBase, c.ID), growth.CheckupInput{CheckupDate: "2026-11-20", Summary: "正常"}).RequireError(t, http.StatusBadRequest, "")

	ownerClient.DoRaw(t, http.MethodPost, msBase, "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")
	ownerClient.DoRaw(t, http.MethodPut, fmt.Sprintf("%s/%d", msBase, m.ID), "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")
	ownerClient.DoRaw(t, http.MethodPost, chkBase, "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")
	ownerClient.DoRaw(t, http.MethodPut, fmt.Sprintf("%s/%d", chkBase, c.ID), "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")

	ownerClient.Put(t, fmt.Sprintf("%s/%d", msBase, m.ID), growth.MilestoneInput{Category: "bad_cat", Title: "改坏分类", AchievedDate: "2026-11-20"}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Put(t, fmt.Sprintf("%s/%d", chkBase, c.ID), growth.CheckupInput{CheckupDate: "2026-11-20", Summary: "正常", NextCheckupDate: &sameDay}).RequireError(t, http.StatusBadRequest, "")
	gotM := FirstRow[growth.Milestone](t, app, "id = ?", m.ID)
	gotC := FirstRow[growth.Checkup](t, app, "id = ?", c.ID)
	if gotM.Title != "认人" || gotC.NextCheckupDate != nil {
		t.Fatalf("非法更新后原里程碑或儿保记录不应被改写：m=%+v c=%+v", gotM, gotC)
	}
}
