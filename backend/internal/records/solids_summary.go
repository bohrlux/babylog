package records

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

const solidObservationWindow = 72 * time.Hour

// SolidFoodSummaryItem 表示按归一化辅食名称聚合的排敏与解锁详情。
type SolidFoodSummaryItem struct {
	Food             string  `json:"food"`
	TryCount         int     `json:"try_count"`
	FirstTriedAt     string  `json:"first_tried_at"`
	LastTriedAt      string  `json:"last_tried_at"`
	LatestAcceptance *string `json:"latest_acceptance"`
	ReactionStatus   string  `json:"reaction_status"`
	InObservation    bool    `json:"in_observation"`
}

// SolidsSummary 表示单宝宝的已解锁食材库与排敏观察汇总。
type SolidsSummary struct {
	Items         []SolidFoodSummaryItem `json:"items"`
	UnlockedCount int                    `json:"unlocked_count"`
	WatchingCount int                    `json:"watching_count"`
	AllergicCount int                    `json:"allergic_count"`
}

func reactionPrecedence(status string) int {
	switch status {
	case ReactionAllergic:
		return 3
	case ReactionWatch:
		return 2
	case ReactionNone:
		return 1
	default:
		return 0
	}
}

func itemSortPriority(it SolidFoodSummaryItem) int {
	if it.ReactionStatus == ReactionAllergic {
		return 0
	}
	if it.ReactionStatus == ReactionWatch {
		return 1
	}
	if it.InObservation {
		return 2
	}
	return 3
}

func buildSolidsSummaryFromRecords(recs []FeedingRecord, now time.Time) *SolidsSummary {
	type foodGroup struct {
		item             SolidFoodSummaryItem
		hasExplicitFirst bool
	}

	sorted := append([]FeedingRecord(nil), recs...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].RecordedAt == sorted[j].RecordedAt {
			return sorted[i].ID < sorted[j].ID
		}
		return sorted[i].RecordedAt < sorted[j].RecordedAt
	})

	groups := make(map[string]*foodGroup)
	keys := make([]string, 0)

	for _, rec := range sorted {
		if rec.Subtype != FeedingSubtypeSolid || rec.SolidFood == nil {
			continue
		}
		name := strings.TrimSpace(*rec.SolidFood)
		if name == "" {
			continue
		}
		key := strings.ToLower(name)
		g, ok := groups[key]
		if !ok {
			g = &foodGroup{
				item: SolidFoodSummaryItem{
					Food:           name,
					FirstTriedAt:   rec.RecordedAt,
					LastTriedAt:    rec.RecordedAt,
					ReactionStatus: "unknown",
				},
			}
			groups[key] = g
			keys = append(keys, key)
		}

		g.item.Food = name
		g.item.TryCount++
		g.item.LastTriedAt = rec.RecordedAt
		if rec.Acceptance != nil {
			acc := *rec.Acceptance
			g.item.LatestAcceptance = &acc
		}
		if rec.FirstTry && !g.hasExplicitFirst {
			g.hasExplicitFirst = true
			g.item.FirstTriedAt = rec.RecordedAt
		}
		if rec.Reaction != nil && reactionPrecedence(*rec.Reaction) > reactionPrecedence(g.item.ReactionStatus) {
			g.item.ReactionStatus = *rec.Reaction
		}
	}

	items := make([]SolidFoodSummaryItem, 0, len(keys))
	summary := &SolidsSummary{}

	for _, key := range keys {
		it := groups[key].item
		if it.ReactionStatus != ReactionAllergic {
			if firstAt, err := timeutil.ParseTimestamp(it.FirstTriedAt); err == nil {
				elapsed := now.Sub(firstAt)
				if elapsed >= 0 && elapsed < solidObservationWindow {
					it.InObservation = true
				}
			}
		}

		switch {
		case it.ReactionStatus == ReactionAllergic:
			summary.AllergicCount++
		case it.ReactionStatus == ReactionWatch || it.InObservation:
			summary.WatchingCount++
		default:
			summary.UnlockedCount++
		}
		items = append(items, it)
	}

	sort.SliceStable(items, func(i, j int) bool {
		pi, pj := itemSortPriority(items[i]), itemSortPriority(items[j])
		if pi != pj {
			return pi < pj
		}
		if items[i].LastTriedAt != items[j].LastTriedAt {
			return items[i].LastTriedAt > items[j].LastTriedAt
		}
		return items[i].Food < items[j].Food
	})
	summary.Items = items
	return summary
}

// GetSolidsSummary 查询并聚合指定宝宝的辅食首次尝试日期、3 天排敏窗口与已解锁食材库统计。
func (s *Store) GetSolidsSummary(ctx context.Context, babyID int64) (*SolidsSummary, error) {
	var recs []FeedingRecord
	if err := s.db.WithContext(ctx).
		Where("baby_id = ? AND subtype = ? AND solid_food IS NOT NULL", babyID, FeedingSubtypeSolid).
		Order("recorded_at ASC, id ASC").
		Find(&recs).Error; err != nil {
		return nil, err
	}
	return buildSolidsSummaryFromRecords(recs, s.now()), nil
}
