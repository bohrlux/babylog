package records_test

import (
	"context"
	"errors"
	"github.com/nt1r/babylog/backend/internal/testutil"
	"path/filepath"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/baby"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/timeutil"
)

func strPtr(v string) *string     { return &v }
func intPtr(v int) *int           { return &v }
func floatPtr(v float64) *float64 { return &v }

func openTestStores(t *testing.T, now time.Time) (*records.Store, int64) {
	t.Helper()

	db, err := database.Open(filepath.Join(testutil.TempDir(t), "data"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	clock := func() time.Time { return now }
	authStore := auth.NewStore(db.Gorm()).WithClock(clock)
	if err := authStore.InitializeAdministrator(context.Background(), "admin", "records-store-secret-123"); err != nil {
		t.Fatalf("init admin: %v", err)
	}
	babyStore := baby.NewStore(db.Gorm()).WithClock(clock)
	profile, err := babyStore.CreateForUser(context.Background(), 1, baby.UpsertInput{
		Nickname:  "小团子",
		BirthDate: "2026-08-01",
		Gender:    "female",
	}, nil)
	if err != nil {
		t.Fatalf("create baby: %v", err)
	}

	return records.NewStore(db.Gorm()).WithClock(clock), profile.ID
}

// TestReadWindowBoundariesAndOverlap 验证内部时间窗口快照查询的区间边界、跨夜重叠及多 babyID 隔离契约。
func TestReadWindowBoundariesAndOverlap(t *testing.T) {
	ctx := context.Background()
	shanghai, err := timeutil.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load shanghai: %v", err)
	}
	now := time.Date(2026, 11, 23, 18, 0, 0, 0, shanghai)
	store, babyID := openTestStores(t, now)

	dayStart, dayEnd := timeutil.LocalDayBounds(now, shanghai)

	// 窗口边界外：前一天 23:59:59 喂养（不应落入今日窗口）
	if _, err := store.CreateFeeding(ctx, babyID, records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   intPtr(90),
		RecordedAt: "2026-11-22T23:59:59+08:00",
	}); err != nil {
		t.Fatalf("create prev feeding: %v", err)
	}
	// 窗口起点整点：00:00:00 喂养（左闭区间，应落入今日窗口；与前一天 23:59:59 仅差 1 秒，需显式 Force 构造跨零点边界夹具）
	if _, err := store.CreateFeeding(ctx, babyID, records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   intPtr(120),
		RecordedAt: "2026-11-23T00:00:00+08:00",
	}, records.WriteOptions{Force: true}); err != nil {
		t.Fatalf("create today feeding: %v", err)
	}
	// 跨夜睡眠：前一天 22:00 -> 今日 06:00（与今日窗口存在交集，应包含）；先写入今日晚些时段的小睡，验证 ReadWindow 仍按 started_at ASC 升序返回。
	if _, err := store.CreateSleep(ctx, babyID, records.SleepInput{
		Subtype:   records.SleepSubtypeNap,
		StartedAt: "2026-11-23T13:00:00+08:00",
		EndedAt:   "2026-11-23T14:00:00+08:00",
	}); err != nil {
		t.Fatalf("create afternoon nap: %v", err)
	}
	if _, err := store.CreateSleep(ctx, babyID, records.SleepInput{
		Subtype:   records.SleepSubtypeNight,
		StartedAt: "2026-11-22T22:00:00+08:00",
		EndedAt:   "2026-11-23T06:00:00+08:00",
	}); err != nil {
		t.Fatalf("create cross-midnight sleep: %v", err)
	}
	// ended_at == dayStart 不构成交集，不应包含（刻意与上方跨夜睡眠重叠以核验边界筛选，故显式 Force）
	if _, err := store.CreateSleep(ctx, babyID, records.SleepInput{
		Subtype:   records.SleepSubtypeNap,
		StartedAt: "2026-11-22T23:00:00+08:00",
		EndedAt:   "2026-11-23T00:00:00+08:00",
	}, records.WriteOptions{Force: true}); err != nil {
		t.Fatalf("create boundary sleep: %v", err)
	}
	if _, err := store.CreateCare(ctx, babyID, records.CareInput{
		Subtype:    records.CareSubtypeDiaper,
		DiaperKind: strPtr("pee"),
		RecordedAt: "2026-11-23T08:00:00+08:00",
	}); err != nil {
		t.Fatalf("create care: %v", err)
	}
	if _, err := store.CreateHealth(ctx, babyID, records.HealthInput{
		Subtype:      records.HealthSubtypeTemperature,
		TemperatureC: floatPtr(36.7),
		RecordedAt:   "2026-11-23T09:00:00+08:00",
	}); err != nil {
		t.Fatalf("create health: %v", err)
	}
	// 同日写入 2 条无序生长记录（时间晚的先写），验证 ReadWindow 内部按 (recorded_at ASC, id ASC) 有序返回并与 Health 分离。
	if _, err := store.CreateHealth(ctx, babyID, records.HealthInput{
		Subtype:    records.HealthSubtypeGrowth,
		WeightKg:   floatPtr(6.4),
		RecordedAt: "2026-11-23T11:00:00+08:00",
	}); err != nil {
		t.Fatalf("create later growth: %v", err)
	}
	if _, err := store.CreateHealth(ctx, babyID, records.HealthInput{
		Subtype:    records.HealthSubtypeGrowth,
		HeightCm:   floatPtr(62.5),
		RecordedAt: "2026-11-23T08:30:00+08:00",
	}); err != nil {
		t.Fatalf("create earlier growth: %v", err)
	}

	snap, err := store.ReadWindow(ctx, babyID, records.WindowQuery{Start: dayStart, End: dayEnd})
	if err != nil {
		t.Fatalf("ReadWindow: %v", err)
	}
	if len(snap.Feedings) != 1 || snap.Feedings[0].AmountML == nil || *snap.Feedings[0].AmountML != 120 {
		t.Fatalf("expected 1 today feeding (120ml), got %#v", snap.Feedings)
	}
	if len(snap.Sleeps) != 2 || snap.Sleeps[0].Subtype != records.SleepSubtypeNight || snap.Sleeps[1].Subtype != records.SleepSubtypeNap {
		t.Fatalf("expected 2 sleeps ordered ascending by started_at (night then nap), got %#v", snap.Sleeps)
	}
	if len(snap.Cares) != 1 || len(snap.Healths) != 1 || len(snap.Growths) != 2 {
		t.Fatalf("expected 1 care, 1 clinical health & 2 growths, got cares=%d healths=%d growths=%d", len(snap.Cares), len(snap.Healths), len(snap.Growths))
	}
	if snap.Growths[0].RecordedAt >= snap.Growths[1].RecordedAt {
		t.Fatalf("expected growths ordered ascending by recorded_at, got %q then %q", snap.Growths[0].RecordedAt, snap.Growths[1].RecordedAt)
	}

	// 按需分类筛选：仅请求 Growth 时不加载 Feeding/Sleep/Care/Healths，仅请求 Health 时不混入 Growths。
	growthOnly, err := store.ReadWindow(ctx, babyID, records.WindowQuery{
		Start:      dayStart,
		End:        dayEnd,
		Categories: []records.WindowCategory{records.WindowCategoryGrowth},
	})
	if err != nil {
		t.Fatalf("ReadWindow growth only: %v", err)
	}
	if len(growthOnly.Feedings) != 0 || len(growthOnly.Sleeps) != 0 || len(growthOnly.Cares) != 0 || len(growthOnly.Healths) != 0 || len(growthOnly.Growths) != 2 {
		t.Fatalf("expected only 2 growths for growth-scoped query, got %#v", growthOnly)
	}
	healthOnly, err := store.ReadWindow(ctx, babyID, records.WindowQuery{
		Start:      dayStart,
		End:        dayEnd,
		Categories: []records.WindowCategory{records.WindowCategoryHealth},
	})
	if err != nil {
		t.Fatalf("ReadWindow health only: %v", err)
	}
	if len(healthOnly.Healths) != 1 || len(healthOnly.Growths) != 0 {
		t.Fatalf("expected 1 clinical health and 0 growths for health-scoped query, got healths=%d growths=%d", len(healthOnly.Healths), len(healthOnly.Growths))
	}

	// 未知分类应显式返回校验错误，防止调用方拼写错误导致静默空返。
	var valErr *records.ValidationError
	if _, err := store.ReadWindow(ctx, babyID, records.WindowQuery{
		Start:      dayStart,
		End:        dayEnd,
		Categories: []records.WindowCategory{"unknown"},
	}); !errors.As(err, &valErr) {
		t.Fatalf("expected ValidationError for unknown window category, got %v", err)
	}

	// 空/反向窗口与无关 babyID 均应返回空快照
	emptySnap, err := store.ReadWindow(ctx, babyID, records.WindowQuery{Start: dayEnd, End: dayStart})
	if err != nil {
		t.Fatalf("ReadWindow reversed: %v", err)
	}
	if len(emptySnap.Feedings) != 0 || len(emptySnap.Sleeps) != 0 || len(emptySnap.Cares) != 0 || len(emptySnap.Healths) != 0 || len(emptySnap.Growths) != 0 {
		t.Fatalf("expected empty snapshot for reversed window, got %#v", emptySnap)
	}
	otherSnap, err := store.ReadWindow(ctx, babyID+999, records.WindowQuery{Start: dayStart, End: dayEnd})
	if err != nil {
		t.Fatalf("ReadWindow other baby: %v", err)
	}
	if len(otherSnap.Feedings) != 0 || len(otherSnap.Sleeps) != 0 || len(otherSnap.Cares) != 0 || len(otherSnap.Healths) != 0 || len(otherSnap.Growths) != 0 {
		t.Fatalf("expected empty snapshot for other baby, got %#v", otherSnap)
	}
}

// TestListSleepSub30sCrossMidnightDateKey 验证零点前不足 30 秒入睡（入睡日舍入为 0 分钟）时仍保留入睡日小计键，确保昨日小睡统计不丢失。
func TestListSleepSub30sCrossMidnightDateKey(t *testing.T) {
	ctx := context.Background()
	shanghai, err := timeutil.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load shanghai: %v", err)
	}
	now := time.Date(2026, 11, 23, 14, 0, 0, 0, shanghai)
	store, babyID := openTestStores(t, now)

	if _, err := store.CreateSleep(ctx, babyID, records.SleepInput{
		Subtype:   records.SleepSubtypeNap,
		StartedAt: "2026-11-22T14:00:00+08:00",
		EndedAt:   "2026-11-22T14:45:00+08:00",
	}); err != nil {
		t.Fatalf("create yesterday nap: %v", err)
	}
	if _, err := store.CreateSleep(ctx, babyID, records.SleepInput{
		Subtype:   records.SleepSubtypeNight,
		StartedAt: "2026-11-22T23:59:40+08:00",
		EndedAt:   "2026-11-23T06:00:00+08:00",
	}); err != nil {
		t.Fatalf("create sub-30s cross-midnight sleep: %v", err)
	}

	res, err := store.ListSleep(ctx, babyID, records.ListFilter{Range: "today", Loc: shanghai})
	if err != nil {
		t.Fatalf("ListSleep today: %v", err)
	}
	if yest, ok := res.DailySummaries["2026-11-22"]; !ok || yest.TotalMin != 45 || yest.NapCount != 1 {
		t.Fatalf("expected 2026-11-22 key preserved for sub-30s pre-midnight sleep, got ok=%v sum=%+v", ok, yest)
	}
	if today, ok := res.DailySummaries["2026-11-23"]; !ok || today.TotalMin != 360 || today.NightMin != 360 {
		t.Fatalf("expected 2026-11-23 summary 360m, got ok=%v sum=%+v", ok, today)
	}
}

// TestCrossBabyIDMutationIsolation 验证记录存储层底层按 baby_id 隔离写入与删除的防越权契约。
func TestCrossBabyIDMutationIsolation(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 11, 23, 12, 0, 0, 0, time.UTC)
	store, babyID := openTestStores(t, now)

	feed, err := store.CreateFeeding(ctx, babyID, records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   intPtr(120),
		RecordedAt: "2026-11-23T08:00:00Z",
	})
	if err != nil {
		t.Fatalf("CreateFeeding: %v", err)
	}
	care, err := store.CreateCare(ctx, babyID, records.CareInput{
		Subtype:    records.CareSubtypeBath,
		RecordedAt: "2026-11-23T09:00:00Z",
	})
	if err != nil {
		t.Fatalf("CreateCare: %v", err)
	}

	if _, err := store.UpdateFeeding(ctx, babyID+1, feed.ID, records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   intPtr(90),
		RecordedAt: "2026-11-23T08:00:00Z",
	}); !errors.Is(err, records.ErrNotFound) {
		t.Fatalf("expected ErrNotFound for wrong babyID UpdateFeeding, got %v", err)
	}
	if err := store.DeleteCare(ctx, babyID+1, care.ID); !errors.Is(err, records.ErrNotFound) {
		t.Fatalf("expected ErrNotFound for wrong babyID DeleteCare, got %v", err)
	}
}
