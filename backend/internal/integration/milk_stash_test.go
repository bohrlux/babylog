package integration_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/milkstash"
	"github.com/nt1r/babylog/backend/internal/records"
)

/*
 * Spec: milk-stash / Pumping bag CRUD, validation, and FIFO inventory overview / Create, update, list FIFO, and delete milk stash bags
 * Spec: milk-stash / Atomic bag consumption with optional bottle breast feeding record / Consume a stash bag atomically into a bottle feeding record
 * 测试场景：验证吸奶入库（含左右侧自动汇总）、FIFO 先吸先用排序与临期统计、解冻状态切换、原子消耗并同步生成瓶喂母乳记录、重复消耗 409 与多宝宝数据隔离及删除。
 * 业务背景：背奶家庭常同时存在冷藏奶与冻奶库存，必须按吸奶时间先入先出展示临期提醒，并在宝宝喝掉时一并记为瓶喂母乳。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（UTC 02:00，Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员
 * - 宝宝档案：同账号下大宝（目标宝宝）与二宝（用于验证跨宝宝隔离）
 * - 前置业务记录：大宝写入冻奶 A（较早，180ml）、快到期冷藏奶 B（左右各 60+70=130ml）、冷藏奶 C（100ml）；二宝写入冷藏奶 D（90ml）
 * 测试目标：
 * 1. 验证创建冷藏与冷冻母乳袋、自动求和左+右奶量、FIFO 排序（pumped_at 升序）、分仓总量及临期计数准确且两宝宝严格隔离。
 * 2. 验证将冻奶切换为 thawed，然后原子消耗并开启 log_feeding 生成对应的瓶喂母乳 feeding_records 记录，二次消耗返回 409。
 * 3. 验证删除未消耗的冷藏奶 C 后库存总量相应减少且后续检索移除。
 */
func TestMilkStashLifecycleAndAtomicBottleConsume(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	s := app.Scenario()
	babyA := s.EnsureBaby(BabyParams{Nickname: "大宝"})
	babyB := s.EnsureBaby(BabyParams{Nickname: "二宝"})
	client := app.Client()

	stashA := babyPath(babyA.ID, "/milk-stash")
	stashB := babyPath(babyB.ID, "/milk-stash")

	// 1. 写入三袋母乳与一袋二宝干扰库存，校验自动求和、FIFO 排序与临期计数。
	bagFreeze := DecodeStatus[struct {
		Bag milkstash.Bag `json:"bag"`
	}](t, client.Post(t, stashA, milkstash.CreateInput{
		PumpedAt: "2026-11-10T02:00:00Z",
		AmountML: 180,
		Storage:  milkstash.StorageFreezer,
		Note:     "11月上旬冻奶",
	}), http.StatusCreated).Bag

	nearExpiry := "2026-11-23T14:00:00Z" // 12 小时后到期，触发冷藏 24h 临期
	bagFridgeSoon := DecodeStatus[struct {
		Bag milkstash.Bag `json:"bag"`
	}](t, client.Post(t, stashA, milkstash.CreateInput{
		PumpedAt:  "2026-11-22T02:00:00Z",
		LeftML:    60,
		RightML:   70,
		Storage:   milkstash.StorageFridge,
		ExpiresAt: &nearExpiry,
		Note:      "晨奶自动求和",
	}), http.StatusCreated).Bag
	if bagFridgeSoon.AmountML != 130 || !bagFridgeSoon.ExpiringSoon || bagFridgeSoon.Expired {
		t.Fatalf("自动求和与临期标志异常：%+v", bagFridgeSoon)
	}

	bagFridgeLater := DecodeStatus[struct {
		Bag milkstash.Bag `json:"bag"`
	}](t, client.Post(t, stashA, milkstash.CreateInput{
		PumpedAt: "2026-11-23T01:00:00Z",
		AmountML: 100,
		Storage:  milkstash.StorageFridge,
	}), http.StatusCreated).Bag

	client.Post(t, stashB, milkstash.CreateInput{
		PumpedAt: "2026-11-23T01:30:00Z",
		AmountML: 90,
		Storage:  milkstash.StorageFridge,
	}).RequireStatus(t, http.StatusCreated)

	ovResp := client.Get(t, stashA+"?status=active")
	ovResp.RequireStatus(t, http.StatusOK)
	ov := DecodeOK[milkstash.Overview](t, ovResp)
	if ov.FreezerTotalML != 180 || ov.FridgeTotalML != 230 || ov.InStockCount != 3 || ov.ExpiringSoonCount != 1 {
		t.Fatalf("库存汇总数据异常：%+v", ov)
	}
	if len(ov.Bags) != 3 || ov.Bags[0].ID != bagFreeze.ID || ov.Bags[1].ID != bagFridgeSoon.ID || ov.Bags[2].ID != bagFridgeLater.ID {
		t.Fatalf("在库列表应按吸奶时间 FIFO 升序：%+v", ov.Bags)
	}

	// 2. 将冻奶切为解冻中并原子消耗同步记为瓶喂母乳，再次消耗返回 409。
	thawResp := client.Put(t, fmt.Sprintf("%s/%d", stashA, bagFreeze.ID), milkstash.UpdateInput{
		PumpedAt: bagFreeze.PumpedAt,
		AmountML: bagFreeze.AmountML,
		Storage:  milkstash.StorageFreezer,
		Status:   milkstash.StatusThawed,
		Note:     "移入冷藏解冻",
	})
	thawResp.RequireStatus(t, http.StatusOK)
	thawed := DecodeOK[struct {
		Bag milkstash.Bag `json:"bag"`
	}](t, thawResp).Bag
	if thawed.Status != milkstash.StatusThawed {
		t.Fatalf("解冻状态更新失败：%+v", thawed)
	}

	consumeResp := client.Post(t, fmt.Sprintf("%s/%d/consume", stashA, bagFreeze.ID), milkstash.ConsumeInput{
		LogFeeding: true,
		ConsumedAt: ptr("2026-11-23T01:50:00Z"),
		Note:       "使用先吸冻奶",
	})
	consumeResp.RequireStatus(t, http.StatusOK)
	consumed := DecodeOK[milkstash.ConsumeResult](t, consumeResp)
	if consumed.Bag.Status != milkstash.StatusConsumed || consumed.Bag.FeedingRecordID == nil ||
		consumed.FeedingRecord == nil || *consumed.FeedingRecord.AmountML != 180 ||
		*consumed.FeedingRecord.FeedingMode != records.FeedingModeBottle {
		t.Fatalf("消耗并关联瓶喂记录结果异常：%+v", consumed)
	}

	client.Post(t, fmt.Sprintf("%s/%d/consume", stashA, bagFreeze.ID), milkstash.ConsumeInput{
		LogFeeding: true,
	}).RequireError(t, http.StatusConflict, "")

	// 3. 删除冷藏奶 C，核验库存计数和列表同步减少，二宝库存不受影响。
	client.Delete(t, fmt.Sprintf("%s/%d", stashA, bagFridgeLater.ID)).RequireStatus(t, http.StatusOK)
	afterOv := DecodeOK[milkstash.Overview](t, client.Get(t, stashA+"?status=active"))
	if afterOv.InStockCount != 1 || afterOv.FridgeTotalML != 130 || afterOv.FreezerTotalML != 0 {
		t.Fatalf("消耗与删除后库存汇总异常：%+v", afterOv)
	}
	bOv := DecodeOK[milkstash.Overview](t, client.Get(t, stashB+"?status=active"))
	if bOv.FridgeTotalML != 90 || bOv.InStockCount != 1 {
		t.Fatalf("二宝母乳库存受意外影响：%+v", bOv)
	}
}

/*
 * Spec: milk-stash / Caregiver permission matrix and validation guards for milk stash / Reject unauthorized roles, consumed-bag edits, and invalid payloads
 * 测试场景：验证母乳库存接口对匿名、跨账号、仅查看照护者（403）、编辑已消耗袋（409）与非法奶量/未来时间/非法状态（400）的统一门禁拦截。
 * 业务背景：吸奶库存涉及宝宝口粮消耗与关联喂养台账，必须按照护者权限分级拦截仅查看者写入，并拒绝修改已消耗档案与不一致容量。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（UTC 02:00）
 * - 管理员与会话：管理员（宝宝所有者）、仅查看成员 V、外部普通用户 B 及匿名客户端
 * - 宝宝档案：管理员创建的宝宝 A（已授权成员 V 为 viewer）
 * - 前置业务记录：已消耗的一袋冻奶
 * 测试目标：
 * 1. 验证匿名请求返回 401、外部用户 B 返回 404、仅查看成员 V 可读 200 但写删消耗全部返回 403。
 * 2. 验证编辑已消耗袋返回 409；左右之和不等于总奶量、未来吸奶时间及非法 status 筛选全部返回 400 且无脏写。
 */
func TestMilkStashPermissionsConflictsAndValidationGuards(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	app := NewTestApp(t, WithClock(now))
	ownerClient := app.Client()
	viewerClient, _ := app.CreateReadyUserViaAdmin("milkviewer", "InitViewer123!", "FinalViewer123!")
	foreignClient, _ := app.CreateReadyUserViaAdmin("milkforeign", "InitForeign123!", "FinalForeign123!")

	b := app.Scenario().EnsureBaby()
	inv := DecodeStatus[struct {
		Invitation struct {
			ID int64 `json:"id"`
		} `json:"invitation"`
	}](t, ownerClient.Post(t, babyPath(b.ID, "/invitations"), map[string]string{
		"username": "milkviewer",
		"role":     "viewer",
	}), http.StatusCreated)
	viewerClient.Post(t, fmt.Sprintf("/api/care-invitations/%d/accept", inv.Invitation.ID), map[string]any{}).RequireStatus(t, http.StatusOK)

	stashURL := babyPath(b.ID, "/milk-stash")
	bag := DecodeStatus[struct {
		Bag milkstash.Bag `json:"bag"`
	}](t, ownerClient.Post(t, stashURL, milkstash.CreateInput{
		PumpedAt: "2026-11-23T01:00:00Z",
		AmountML: 120,
		Storage:  milkstash.StorageFridge,
	}), http.StatusCreated).Bag
	ownerClient.Post(t, fmt.Sprintf("%s/%d/consume", stashURL, bag.ID), milkstash.ConsumeInput{}).RequireStatus(t, http.StatusOK)

	// 1. 验证匿名 401、外人 404、viewer 可读 200 但写入/消耗/删除均返回 403。
	app.UnauthenticatedClient().Get(t, stashURL).RequireStatus(t, http.StatusUnauthorized)
	foreignClient.Get(t, stashURL).RequireStatus(t, http.StatusNotFound)

	viewerClient.Get(t, stashURL+"?status=all").RequireStatus(t, http.StatusOK)
	viewerClient.Post(t, stashURL, milkstash.CreateInput{
		PumpedAt: "2026-11-23T01:30:00Z",
		AmountML: 100,
		Storage:  milkstash.StorageFridge,
	}).RequireStatus(t, http.StatusForbidden)
	viewerClient.Post(t, fmt.Sprintf("%s/%d/consume", stashURL, bag.ID), milkstash.ConsumeInput{}).RequireStatus(t, http.StatusForbidden)
	viewerClient.Delete(t, fmt.Sprintf("%s/%d", stashURL, bag.ID)).RequireStatus(t, http.StatusForbidden)

	// 2. 验证编辑已消耗袋返回 409，非法容量/未来时间/筛选参数返回 400。
	ownerClient.Put(t, fmt.Sprintf("%s/%d", stashURL, bag.ID), milkstash.UpdateInput{
		PumpedAt: bag.PumpedAt,
		AmountML: 120,
		Storage:  milkstash.StorageFridge,
		Status:   milkstash.StatusInStock,
	}).RequireError(t, http.StatusConflict, "")

	ownerClient.Post(t, stashURL, milkstash.CreateInput{
		PumpedAt: "2026-11-23T01:20:00Z",
		LeftML:   50,
		RightML:  60,
		AmountML: 150,
		Storage:  milkstash.StorageFridge,
	}).RequireError(t, http.StatusBadRequest, "")

	ownerClient.Post(t, stashURL, milkstash.CreateInput{
		PumpedAt: "2026-11-23T03:00:00Z",
		AmountML: 100,
		Storage:  milkstash.StorageFridge,
	}).RequireError(t, http.StatusBadRequest, "")

	ownerClient.Get(t, stashURL+"?status=bad").RequireError(t, http.StatusBadRequest, "")

	// 补充更新/消耗/删除接口的非法编号(400)、不存在记录(404)与畸形 JSON 校验。
	ownerClient.Put(t, stashURL+"/abc", milkstash.UpdateInput{PumpedAt: bag.PumpedAt, AmountML: 120, Storage: milkstash.StorageFridge, Status: milkstash.StatusInStock}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Post(t, stashURL+"/abc/consume", milkstash.ConsumeInput{}).RequireError(t, http.StatusBadRequest, "")
	ownerClient.Delete(t, stashURL+"/abc").RequireError(t, http.StatusBadRequest, "")
	ownerClient.Put(t, stashURL+"/999999", milkstash.UpdateInput{PumpedAt: bag.PumpedAt, AmountML: 120, Storage: milkstash.StorageFridge, Status: milkstash.StatusInStock}).RequireError(t, http.StatusNotFound, "")
	ownerClient.Post(t, stashURL+"/999999/consume", milkstash.ConsumeInput{}).RequireError(t, http.StatusNotFound, "")
	ownerClient.Delete(t, stashURL+"/999999").RequireError(t, http.StatusNotFound, "")
	ownerClient.DoRaw(t, http.MethodPost, stashURL, "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")
	ownerClient.DoRaw(t, http.MethodPut, fmt.Sprintf("%s/%d", stashURL, bag.ID), "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")
	ownerClient.DoRaw(t, http.MethodPost, fmt.Sprintf("%s/%d/consume", stashURL, bag.ID), "application/json", []byte("{bad")).RequireError(t, http.StatusBadRequest, "")
}
