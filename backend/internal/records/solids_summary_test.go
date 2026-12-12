package records

import (
	"testing"
	"time"
)

func TestBuildSolidsSummaryFromRecords(t *testing.T) {
	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	like := AcceptanceLike
	neutral := AcceptanceNeutral
	dislike := AcceptanceDislike
	none := ReactionNone
	watch := ReactionWatch
	allergic := ReactionAllergic

	recs := []FeedingRecord{
		{ID: 1, Subtype: FeedingSubtypeSolid, SolidFood: strPtr("胡萝卜泥"), Acceptance: &like, FirstTry: true, Reaction: &none, RecordedAt: "2026-11-18T10:00:00Z"},
		{ID: 2, Subtype: FeedingSubtypeSolid, SolidFood: strPtr("蛋黄泥"), Acceptance: &neutral, FirstTry: true, Reaction: &none, RecordedAt: "2026-11-22T09:00:00Z"},
		{ID: 3, Subtype: FeedingSubtypeSolid, SolidFood: strPtr("Apple"), FirstTry: true, Reaction: &watch, RecordedAt: "2026-11-19T10:00:00Z"},
		{ID: 4, Subtype: FeedingSubtypeSolid, SolidFood: strPtr("apple"), Acceptance: &dislike, Reaction: &allergic, RecordedAt: "2026-11-21T10:00:00Z"},
		{ID: 5, Subtype: FeedingSubtypeFormula, AmountML: intPtr(120), RecordedAt: "2026-11-23T08:00:00Z"},
	}

	got := buildSolidsSummaryFromRecords(recs, now)
	if got.AllergicCount != 1 || got.WatchingCount != 1 || got.UnlockedCount != 1 || len(got.Items) != 3 {
		t.Fatalf("unexpected solids summary counts: %+v", got)
	}
	if got.Items[0].Food != "apple" || got.Items[0].TryCount != 2 || got.Items[0].ReactionStatus != ReactionAllergic || got.Items[0].InObservation {
		t.Fatalf("allergic item priority or precedence mismatch: %+v", got.Items[0])
	}
	if got.Items[1].Food != "蛋黄泥" || !got.Items[1].InObservation {
		t.Fatalf("expected 72h observation window true: %+v", got.Items[1])
	}
	if got.Items[2].Food != "胡萝卜泥" || got.Items[2].InObservation {
		t.Fatalf("expected unlocked food outside 72h window: %+v", got.Items[2])
	}
}
