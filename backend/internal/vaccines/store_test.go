package vaccines_test

import (
	"context"
	"github.com/nt1r/babylog/backend/internal/testutil"
	"path/filepath"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/baby"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/timeutil"
	"github.com/nt1r/babylog/backend/internal/vaccines"
)

func strPtr(v string) *string { return &v }

// TestStoreSamplesClockOncePerRequest 验证每次读写请求仅采样一次时钟，消除跨午夜请求内的日期/时间戳分裂风险。
func TestStoreSamplesClockOncePerRequest(t *testing.T) {
	ctx := context.Background()
	shanghai, err := timeutil.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load shanghai: %v", err)
	}
	db, err := database.Open(filepath.Join(testutil.TempDir(t), "data"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	// 固定前一日 23:59:59，若同一请求采样第二次则会跳到次日 00:00:01。
	ticks := 0
	baseTime := time.Date(2026, 6, 15, 23, 59, 59, 0, shanghai)
	steppingClock := func() time.Time {
		ticks++
		if ticks == 1 {
			return baseTime
		}
		return baseTime.Add(2 * time.Second)
	}

	authStore := auth.NewStore(db.Gorm()).WithClock(func() time.Time { return baseTime })
	if err := authStore.InitializeAdministrator(ctx, "admin", "vaccines-store-secret-123"); err != nil {
		t.Fatalf("init admin: %v", err)
	}
	babyStore := baby.NewStore(db.Gorm()).WithClock(func() time.Time { return baseTime })
	profile, err := babyStore.CreateForUser(ctx, 1, baby.UpsertInput{
		Nickname:  "团团",
		BirthDate: "2026-01-15",
		Gender:    "female",
	}, shanghai)
	if err != nil {
		t.Fatalf("create baby: %v", err)
	}

	store := vaccines.NewStore(db.Gorm()).WithClock(steppingClock)

	assertSingleSample := func(name string, fn func() error) {
		t.Helper()
		ticks = 0
		if err := fn(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if ticks != 1 {
			t.Fatalf("%s sampled clock %d times, want 1", name, ticks)
		}
	}

	var firstDoseID int64
	assertSingleSample("GetOverview(含首次NIP初始化)", func() error {
		ov, err := store.GetOverview(ctx, profile, shanghai)
		if err != nil {
			return err
		}
		if ov.Today != "2026-06-15" {
			t.Fatalf("expected Today=2026-06-15, got %s", ov.Today)
		}
		firstDoseID = ov.Doses[0].ID
		return nil
	})

	assertSingleSample("AddFromTemplate", func() error {
		_, err := store.AddFromTemplate(ctx, profile, shanghai, vaccines.AddTemplateInput{TemplateCode: "ev71"})
		return err
	})

	assertSingleSample("CreateCustom", func() error {
		_, err := store.CreateCustom(ctx, profile, shanghai, vaccines.CreateCustomInput{
			VaccineName: "四联疫苗",
			Category:    vaccines.CategoryOptional,
			Doses:       []vaccines.DosePlanInput{{AgeMonths: 3}},
		})
		return err
	})

	assertSingleSample("UpdateDose", func() error {
		_, err := store.UpdateDose(ctx, profile, firstDoseID, shanghai, vaccines.UpdateDoseInput{
			Status:       vaccines.StatusCompleted,
			VaccinatedAt: strPtr("2026-01-15"),
			ClinicName:   "产院",
		})
		return err
	})

	assertSingleSample("BatchUpdate", func() error {
		_, err := store.BatchUpdate(ctx, profile, shanghai, vaccines.BatchUpdateInput{
			Action:        vaccines.BatchActionSchedule,
			DoseIDs:       []int64{firstDoseID},
			ScheduledDate: strPtr("2026-06-20"),
		})
		return err
	})
}

// TestStoreListCompletedAndScheduledInRange 验证只读区间查询不触发 NIP 懒初始化、短路非法边界、过滤 pending 并准确派生提醒状态。
func TestStoreListCompletedAndScheduledInRange(t *testing.T) {
	ctx := context.Background()
	shanghai, err := timeutil.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load shanghai: %v", err)
	}
	db, err := database.Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	baseTime := time.Date(2026, 6, 15, 10, 0, 0, 0, shanghai)
	authStore := auth.NewStore(db.Gorm()).WithClock(func() time.Time { return baseTime })
	if err := authStore.InitializeAdministrator(ctx, "admin", "vaccines-range-secret-123"); err != nil {
		t.Fatalf("init admin: %v", err)
	}
	babyStore := baby.NewStore(db.Gorm()).WithClock(func() time.Time { return baseTime })
	profile, err := babyStore.CreateForUser(ctx, 1, baby.UpsertInput{
		Nickname:  "圆圆",
		BirthDate: "2026-01-15",
		Gender:    "female",
	}, shanghai)
	if err != nil {
		t.Fatalf("create baby: %v", err)
	}

	store := vaccines.NewStore(db.Gorm()).WithClock(func() time.Time { return baseTime })

	// 1. 非法入参安全短路，且冷库直查不触发 NIP 懒初始化写入。
	if empty, err := store.ListCompletedAndScheduledInRange(ctx, 0, "2026-06-01", "2026-06-30", "2026-06-15"); err != nil || len(empty) != 0 {
		t.Fatalf("无效 babyID 应返回空切片且无错误：len=%d err=%v", len(empty), err)
	}
	if empty, err := store.ListCompletedAndScheduledInRange(ctx, profile.ID, "2026-06-01", "2026-06-30", "2026-06-15"); err != nil || len(empty) != 0 {
		t.Fatalf("冷库查询应为空：len=%d err=%v", len(empty), err)
	}
	var seededCount int64
	if err := db.Gorm().Model(&vaccines.DoseRecord{}).Where("baby_id = ?", profile.ID).Count(&seededCount).Error; err != nil {
		t.Fatalf("count doses: %v", err)
	}
	if seededCount != 0 {
		t.Fatalf("只读区间查询不应触发 NIP 懒初始化，实际行数=%d", seededCount)
	}

	// 2. 初始化并写入已接种、临近预约与逾期预约各 1 剂（其余保持 pending），校验精确 ID 与 AlertState。
	ov, err := store.GetOverview(ctx, profile, shanghai)
	if err != nil || len(ov.Doses) < 4 {
		t.Fatalf("GetOverview: len=%d err=%v", len(ov.Doses), err)
	}
	completedID := ov.Doses[0].ID
	soonID := ov.Doses[1].ID
	overdueID := ov.Doses[2].ID

	if _, err := store.UpdateDose(ctx, profile, completedID, shanghai, vaccines.UpdateDoseInput{
		Status:       vaccines.StatusCompleted,
		VaccinatedAt: strPtr("2026-06-10"),
		ClinicName:   "社区卫生服务中心",
	}); err != nil {
		t.Fatalf("mark completed: %v", err)
	}
	if _, err := store.UpdateDose(ctx, profile, soonID, shanghai, vaccines.UpdateDoseInput{
		Status:        vaccines.StatusScheduled,
		ScheduledDate: strPtr("2026-06-20"),
	}); err != nil {
		t.Fatalf("schedule soon: %v", err)
	}
	if _, err := store.UpdateDose(ctx, profile, overdueID, shanghai, vaccines.UpdateDoseInput{
		Status:        vaccines.StatusScheduled,
		ScheduledDate: strPtr("2026-06-12"),
	}); err != nil {
		t.Fatalf("schedule overdue: %v", err)
	}

	hit, err := store.ListCompletedAndScheduledInRange(ctx, profile.ID, "2026-06-01", "2026-06-30", "2026-06-15")
	if err != nil {
		t.Fatalf("ListCompletedAndScheduledInRange: %v", err)
	}
	if len(hit) != 3 {
		t.Fatalf("预期仅命中 3 剂（排除其余 pending），实际 %d: %+v", len(hit), hit)
	}
	gotByID := make(map[int64]vaccines.RangeDose, len(hit))
	for _, item := range hit {
		gotByID[item.Dose.ID] = item
	}
	if gotByID[completedID].Dose.Status != vaccines.StatusCompleted || gotByID[completedID].AlertState != vaccines.AlertCompleted {
		t.Fatalf("已接种剂次状态异常：%+v", gotByID[completedID])
	}
	if gotByID[soonID].Dose.Status != vaccines.StatusScheduled || gotByID[soonID].AlertState != vaccines.AlertScheduledSoon {
		t.Fatalf("临近预约剂次状态异常：%+v", gotByID[soonID])
	}
	if gotByID[overdueID].Dose.Status != vaccines.StatusScheduled || gotByID[overdueID].AlertState != vaccines.AlertScheduledOverdue {
		t.Fatalf("逾期预约剂次状态异常：%+v", gotByID[overdueID])
	}
}
