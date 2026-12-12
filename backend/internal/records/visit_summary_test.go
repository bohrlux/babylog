package records

import (
	"testing"
	"time"
)

func TestParseVisitSummaryHours(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		want    int
		wantErr bool
	}{
		{name: "空串默认72小时", raw: "", want: 72},
		{name: "支持24小时", raw: "24", want: 24},
		{name: "支持48小时", raw: "48", want: 48},
		{name: "支持72小时", raw: "72", want: 72},
		{name: "支持168小时", raw: "168", want: 168},
		{name: "拒绝未支持小时数", raw: "36", wantErr: true},
		{name: "拒绝零值", raw: "0", wantErr: true},
		{name: "拒绝非数字", raw: "abc", wantErr: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseVisitSummaryHours(tc.raw)
			if tc.wantErr {
				assertValidationErr(t, tc.name, err)
				return
			}
			if err != nil {
				t.Fatalf("%s: unexpected error: %v", tc.name, err)
			}
			if got != tc.want {
				t.Fatalf("%s: expected %d, got %d", tc.name, tc.want, got)
			}
		})
	}
}

func TestBuildVisitSummaryPureAggregation(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC) // 2026-11-23 10:00+08:00
	t1 := 36.8
	t2 := 38.6
	t3 := 38.6
	watery := StoolConsistencyWatery
	abnormal := StoolColorAbnormal
	poop := DiaperKindPoop
	both := DiaperKindBoth
	pee := DiaperKindPee
	ml1 := 120
	bottle := FeedingModeBottle
	weight := 7.85
	weightAt := "2026-11-20T04:00:00Z"

	healths := []HealthRecord{
		{ID: 1, Subtype: HealthSubtypeTemperature, TemperatureC: &t1, RecordedAt: "2026-11-22T12:00:00Z"},
		{ID: 2, Subtype: HealthSubtypeTemperature, TemperatureC: &t2, RecordedAt: "2026-11-22T20:00:00Z"},
		{ID: 3, Subtype: HealthSubtypeTemperature, TemperatureC: &t3, RecordedAt: "2026-11-23T01:00:00Z"},
		{ID: 4, Subtype: HealthSubtypeMedicine, MedicineName: strPtr("泰诺林"), MedicineDosage: strPtr("1.2ml"), RecordedAt: "2026-11-22T22:00:00Z"},
		// 小幅未来偏移 +2 分钟：elapsed_min 应钳位为 0。
		{ID: 5, Subtype: HealthSubtypeMedicine, MedicineName: strPtr(" 泰诺林 "), MedicineDosage: strPtr("1.5ml"), RecordedAt: "2026-11-23T02:02:00Z"},
		{ID: 6, Subtype: HealthSubtypeMedicine, MedicineName: strPtr("Ibuprofen"), MedicineDosage: strPtr("2.5ml"), RecordedAt: "2026-11-23T00:30:00Z"},
		{ID: 7, Subtype: HealthSubtypeMedicine, MedicineName: strPtr("ibuprofen"), MedicineDosage: strPtr("2.0ml"), RecordedAt: "2026-11-22T18:00:00Z"},
	}
	feedings := []FeedingRecord{
		{ID: 1, Subtype: FeedingSubtypeBreast, FeedingMode: &bottle, AmountML: &ml1, RecordedAt: "2026-11-23T01:00:00Z"},
		{ID: 2, Subtype: FeedingSubtypeSolid, RecordedAt: "2026-11-22T05:00:00Z"},
	}
	cares := []CareRecord{
		{ID: 1, Subtype: CareSubtypeDiaper, DiaperKind: &both, StoolConsistency: &watery, StoolColor: &abnormal, RecordedAt: "2026-11-23T01:15:00Z"},
		{ID: 2, Subtype: CareSubtypeDiaper, DiaperKind: &poop, StoolConsistency: &watery, RecordedAt: "2026-11-22T04:00:00Z"},
		{ID: 3, Subtype: CareSubtypeDiaper, DiaperKind: &pee, RecordedAt: "2026-11-21T03:00:00Z"},
	}

	summary := buildVisitSummaryFromData(now, 72, loc, healths, feedings, cares, &weight, &weightAt)
	if summary.FeverCount != 2 || summary.PeakTempC == nil || *summary.PeakTempC != 38.6 || summary.PeakTempAt == nil || *summary.PeakTempAt != "2026-11-23T01:00:00Z" {
		t.Fatalf("unexpected fever peak aggregation: %+v", summary)
	}
	if len(summary.MedicineLatest) != 2 {
		t.Fatalf("expected 2 grouped medicine items, got %d", len(summary.MedicineLatest))
	}
	if summary.MedicineLatest[0].ElapsedMin != 0 || summary.MedicineLatest[0].DoseCount != 2 {
		t.Fatalf("expected clamped elapsed 0 and dose_count 2, got %+v", summary.MedicineLatest[0])
	}
	if summary.MedicineLatest[1].ElapsedMin != 90 || summary.MedicineLatest[1].DoseCount != 2 {
		t.Fatalf("expected 90 min elapsed and case-insensitive dose_count 2, got %+v", summary.MedicineLatest[1])
	}
	if len(summary.DailyIntake) != 3 || summary.DailyIntake[0].Date != "2026-11-23" ||
		summary.DailyIntake[0].TotalML != 120 || summary.DailyIntake[0].WateryPoopCount != 1 || summary.DailyIntake[0].AbnormalStoolCount != 1 {
		t.Fatalf("unexpected daily intake summary: %+v", summary.DailyIntake)
	}
	if summary.DailyIntake[1].Date != "2026-11-22" || summary.DailyIntake[1].SolidCount != 1 || summary.DailyIntake[1].WateryPoopCount != 1 {
		t.Fatalf("unexpected yesterday intake summary: %+v", summary.DailyIntake[1])
	}
	if summary.DailyIntake[2].Date != "2026-11-21" || summary.DailyIntake[2].PeeCount != 1 {
		t.Fatalf("unexpected two-days-ago intake summary: %+v", summary.DailyIntake[2])
	}
}
