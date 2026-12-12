package milkstash

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func assertValErr(t *testing.T, label string, err error) {
	t.Helper()
	var vErr *ValidationError
	if !errors.As(err, &vErr) || strings.TrimSpace(vErr.Message) == "" {
		t.Fatalf("%s: expected non-empty *ValidationError, got %T: %v", label, err, err)
	}
}

func TestValidateBagCoreAndExpiryFlags(t *testing.T) {
	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	pumped := "2026-11-23T08:00:00Z"

	// 自动汇总左右奶量并推导默认效期（冷藏 +96h、冷冻 +180d）。
	fridge, err := validateBagCore(pumped, 60, 70, 0, StorageFridge, nil, "  晨奶 ", now)
	if err != nil {
		t.Fatalf("valid fridge auto-sum error: %v", err)
	}
	if fridge.amountML != 130 || fridge.expiresAt != "2026-11-27T08:00:00Z" || fridge.note != "晨奶" {
		t.Fatalf("unexpected normalized fridge bag: %+v", fridge)
	}

	freezer, err := validateBagCore(pumped, 0, 0, 180, StorageFreezer, nil, "", now)
	if err != nil || freezer.amountML != 180 || freezer.expiresAt != "2027-05-22T08:00:00Z" {
		t.Fatalf("unexpected freezer normalization: bag=%+v err=%v", freezer, err)
	}

	badExp := "2026-11-23T07:00:00Z"
	invalid := []struct {
		name string
		fn   func() error
	}{
		{"左右总和不匹配", func() error { _, e := validateBagCore(pumped, 50, 50, 120, StorageFridge, nil, "", now); return e }},
		{"总奶量为0", func() error { _, e := validateBagCore(pumped, 0, 0, 0, StorageFridge, nil, "", now); return e }},
		{"非法存放类型", func() error { _, e := validateBagCore(pumped, 0, 0, 100, "room", nil, "", now); return e }},
		{"未来吸奶时间", func() error {
			_, e := validateBagCore("2026-11-23T10:10:00Z", 0, 0, 100, StorageFridge, nil, "", now)
			return e
		}},
		{"有效期早于吸奶时间", func() error { _, e := validateBagCore(pumped, 0, 0, 100, StorageFridge, &badExp, "", now); return e }},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			assertValErr(t, tc.name, tc.fn())
		})
	}

	// 验证临期与过期标志。
	expiringBag := Bag{Storage: StorageFridge, Status: StatusInStock, ExpiresAt: "2026-11-24T06:00:00Z"}
	populateExpiryFlags(&expiringBag, now)
	if !expiringBag.ExpiringSoon || expiringBag.Expired {
		t.Fatalf("expected fridge <24h bag expiring_soon=true expired=false, got %+v", expiringBag)
	}
	expiredBag := Bag{Storage: StorageFreezer, Status: StatusThawed, ExpiresAt: "2026-11-23T09:00:00Z"}
	populateExpiryFlags(&expiredBag, now)
	if !expiredBag.ExpiringSoon || !expiredBag.Expired {
		t.Fatalf("expected expired bag flags true, got %+v", expiredBag)
	}
}
