package baby_test

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/baby"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/testutil"
	"github.com/nt1r/babylog/backend/internal/timeutil"
)

func openBabyTestStore(t *testing.T, now time.Time) (*database.DB, *auth.Store, *baby.Store, int64) {
	t.Helper()

	db, err := database.Open(filepath.Join(testutil.TempDir(t), "data"))
	if err != nil {
		t.Fatalf("打开测试数据库失败：%v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	clock := func() time.Time { return now }
	authStore := auth.NewStore(db.Gorm()).WithClock(clock)
	if err := authStore.InitializeAdministrator(context.Background(), "baby-owner", "baby-store-secret-123"); err != nil {
		t.Fatalf("初始化管理员失败：%v", err)
	}
	babyStore := baby.NewStore(db.Gorm()).WithClock(clock)
	return db, authStore, babyStore, 1
}

func TestStoreIDAndPermissionInvariants(t *testing.T) {
	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	db, authStore, store, ownerID := openBabyTestStore(t, now)
	ctx := context.Background()

	// 1. 验证非法主语或目标编号在底层 Store 直接拦截。
	if list, err := store.ListByUser(ctx, 0); err != nil || len(list) != 0 {
		t.Fatalf("非法用户列举应返回空切片：list=%+v err=%v", list, err)
	}
	if p, err := store.GetByIDForUser(ctx, 0, 1); err != nil || p != nil {
		t.Fatalf("非法用户查询应返回 nil：p=%+v err=%v", p, err)
	}
	if p, err := store.GetByIDForUser(ctx, ownerID, 0); err != nil || p != nil {
		t.Fatalf("非法宝宝编号查询应返回 nil：p=%+v err=%v", p, err)
	}
	if _, err := store.CreateForUser(ctx, 0, baby.UpsertInput{Nickname: "无效", BirthDate: "2026-08-01", Gender: "unknown"}, nil); !errors.Is(err, baby.ErrNotFound) {
		t.Fatalf("非法用户建档应返回 ErrNotFound，实际 %v", err)
	}
	if _, err := store.UpdateForUser(ctx, 0, 1, baby.UpsertInput{Nickname: "无效", BirthDate: "2026-08-01", Gender: "unknown"}, nil); !errors.Is(err, baby.ErrNotFound) {
		t.Fatalf("非法用户更新应返回 ErrNotFound，实际 %v", err)
	}
	if err := store.DeleteForUser(ctx, 0, 1); !errors.Is(err, baby.ErrNotFound) {
		t.Fatalf("非法用户删除应返回 ErrNotFound，实际 %v", err)
	}
	if _, err := store.UpdateDefaultClinic(ctx, 0, 1, "社区医院"); !errors.Is(err, baby.ErrNotFound) {
		t.Fatalf("非法用户更新门诊应返回 ErrNotFound，实际 %v", err)
	}
	var ve *baby.ValidationError
	if err := store.RemoveCaregiver(ctx, ownerID, 1, 0); !errors.As(err, &ve) {
		t.Fatalf("移除非法照护者编号应返回 ValidationError，实际 %v", err)
	}

	// 2. 验证 loc 为 nil 回退 UTC、完整可选字段建档，以及陌生账号与只读角色直调 Store 的权限与隔离不变量。
	clinic := "海淀社区医院"
	feedWarn := 4
	diaperWarn := 6
	created, err := store.CreateForUser(ctx, ownerID, baby.UpsertInput{
		Nickname:          "小汤圆",
		BirthDate:         "2026-08-01",
		Gender:            "female",
		DefaultClinicName: &clinic,
		FeedingWarnHours:  &feedWarn,
		DiaperWarnHours:   &diaperWarn,
	}, nil)
	if err != nil {
		t.Fatalf("完整字段建档失败：%v", err)
	}
	if created.DefaultClinicName != clinic || created.FeedingWarnHours != feedWarn || created.DiaperWarnHours != diaperWarn {
		t.Fatalf("建档可选配置未持久化：%+v", created)
	}

	stranger, err := authStore.CreateUser(ctx, "baby-stranger", "stranger-secret-123", false)
	if err != nil {
		t.Fatalf("创建陌生账号失败：%v", err)
	}
	viewer, err := authStore.CreateUser(ctx, "baby-viewer", "viewer-secret-123", false)
	if err != nil {
		t.Fatalf("创建只读账号失败：%v", err)
	}
	inv, err := store.Invite(ctx, ownerID, created.ID, "baby-viewer", "viewer")
	if err != nil {
		t.Fatalf("邀请只读账号失败：%v", err)
	}
	if _, err := store.AcceptInvitation(ctx, viewer.ID, inv.ID); err != nil {
		t.Fatalf("接受邀请失败：%v", err)
	}

	if _, err := store.Caregivers(ctx, stranger.ID, created.ID); !errors.Is(err, baby.ErrNotFound) {
		t.Fatalf("陌生账号查照护者应返回 ErrNotFound，实际 %v", err)
	}
	updateIn := baby.UpsertInput{Nickname: "改名", BirthDate: "2026-08-01", Gender: "female"}
	if _, err := store.UpdateForUser(ctx, stranger.ID, created.ID, updateIn, time.UTC); !errors.Is(err, baby.ErrNotFound) {
		t.Fatalf("陌生账号更新应返回 ErrNotFound，实际 %v", err)
	}
	if _, err := store.UpdateForUser(ctx, viewer.ID, created.ID, updateIn, time.UTC); !errors.Is(err, baby.ErrPermission) {
		t.Fatalf("只读角色更新应返回 ErrPermission，实际 %v", err)
	}
	if err := store.DeleteForUser(ctx, stranger.ID, created.ID); !errors.Is(err, baby.ErrNotFound) {
		t.Fatalf("陌生账号删除应返回 ErrNotFound，实际 %v", err)
	}
	if _, err := store.UpdateDefaultClinic(ctx, stranger.ID, created.ID, "越权门诊"); !errors.Is(err, baby.ErrNotFound) {
		t.Fatalf("陌生账号更新门诊应返回 ErrNotFound，实际 %v", err)
	}
	if _, err := store.UpdateDefaultClinic(ctx, viewer.ID, created.ID, "只读门诊"); !errors.Is(err, baby.ErrPermission) {
		t.Fatalf("只读角色更新门诊应返回 ErrPermission，实际 %v", err)
	}
	if _, err := store.Invite(ctx, viewer.ID, created.ID, "baby-stranger", "viewer"); !errors.Is(err, baby.ErrPermission) {
		t.Fatalf("只读角色发邀请应返回 ErrPermission，实际 %v", err)
	}
	if err := store.CancelInvitation(ctx, viewer.ID, created.ID, inv.ID); !errors.Is(err, baby.ErrPermission) {
		t.Fatalf("只读角色取消邀请应返回 ErrPermission，实际 %v", err)
	}
	if err := store.RemoveCaregiver(ctx, viewer.ID, created.ID, ownerID); !errors.Is(err, baby.ErrPermission) {
		t.Fatalf("只读角色移除成员应返回 ErrPermission，实际 %v", err)
	}

	// 3. 验证 SyncDefaultClinicTx 拦截超长门诊名称且不改写既有门诊。
	longClinic := strings.Repeat("院", 81)
	if err := baby.SyncDefaultClinicTx(db.Gorm(), created.ID, longClinic, true, true, timeutil.FormatUTC(now)); !errors.As(err, &ve) {
		t.Fatalf("超长门诊名称应返回 ValidationError，实际 %v", err)
	}
}

func TestStoreCaregiverAndInvitationQuotaInvariants(t *testing.T) {
	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	_, authStore, store, ownerID := openBabyTestStore(t, now)
	ctx := context.Background()

	profile, err := store.CreateForUser(ctx, ownerID, baby.UpsertInput{
		Nickname:  "配额宝宝",
		BirthDate: "2026-08-01",
		Gender:    "male",
	}, time.UTC)
	if err != nil {
		t.Fatalf("建档失败：%v", err)
	}

	// 准备 21 个普通账号，验证单宝宝 20 条未处理邀请上限与 20 名照护者人数上限。
	users := make([]*auth.UserSummary, 21)
	for i := range 21 {
		u, uErr := authStore.CreateUser(ctx, fmt.Sprintf("quota-user-%02d", i+1), "quota-secret-1234", false)
		if uErr != nil {
			t.Fatalf("创建第 %d 个配额账号失败：%v", i+1, uErr)
		}
		users[i] = u
	}

	invitations := make([]*baby.CareInvitation, 20)
	for i := range 20 {
		inv, invErr := store.Invite(ctx, ownerID, profile.ID, users[i].Username, "viewer")
		if invErr != nil {
			t.Fatalf("发出第 %d 条邀请失败：%v", i+1, invErr)
		}
		invitations[i] = inv
	}

	var ve *baby.ValidationError
	if _, err := store.Invite(ctx, ownerID, profile.ID, users[20].Username, "viewer"); !errors.As(err, &ve) {
		t.Fatalf("第 21 条未处理邀请应触发 20 条上限校验错误，实际 %v", err)
	}

	for i := range 20 {
		if state, accErr := store.AcceptInvitation(ctx, users[i].ID, invitations[i].ID); accErr != nil || state != "accepted" {
			t.Fatalf("第 %d 名照护者接受邀请失败：state=%q err=%v", i+1, state, accErr)
		}
	}

	inv21, err := store.Invite(ctx, ownerID, profile.ID, users[20].Username, "viewer")
	if err != nil {
		t.Fatalf("待处理队列清空后发出第 21 名用户邀请失败：%v", err)
	}
	if _, err := store.AcceptInvitation(ctx, users[20].ID, inv21.ID); !errors.As(err, &ve) {
		t.Fatalf("第 21 名照护者接受邀请应触发 20 人上限校验错误，实际 %v", err)
	}
}
