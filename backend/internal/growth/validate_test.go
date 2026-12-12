package growth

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

func TestValidateMilestoneAndCheckup(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	// UTC 2026-11-23 18:00 == Asia/Shanghai 2026-11-24 02:00
	now := time.Date(2026, 11, 23, 18, 0, 0, 0, time.UTC)

	m, err := validateMilestone(MilestoneInput{
		Category:     CategoryGrossMotor,
		Title:        "  独立翻身  ",
		AchievedDate: "2026-11-24",
		Note:         " 床垫练习 ",
	}, now, loc)
	if err != nil || m.Title != "独立翻身" || m.Note != "床垫练习" {
		t.Fatalf("valid milestone mismatch: m=%+v err=%v", m, err)
	}

	next := "2027-01-24"
	chk, err := validateCheckup(CheckupInput{
		CheckupDate:     "2026-11-24",
		ClinicName:      "  妇幼保健院 ",
		Hemoglobin:      "118 g/L",
		VitaminDNote:    "每日 400 IU",
		NextCheckupDate: &next,
	}, now, loc)
	if err != nil || chk.ClinicName != "妇幼保健院" || chk.NextCheckupDate == nil {
		t.Fatalf("valid checkup mismatch: chk=%+v err=%v", chk, err)
	}

	sameDay := "2026-11-24"
	farFuture := "2033-01-01"
	cases := []struct {
		name string
		fn   func() error
	}{
		{"非法里程碑分类", func() error {
			_, e := validateMilestone(MilestoneInput{Category: "bad", Title: "微笑", AchievedDate: "2026-11-20"}, now, loc)
			return e
		}},
		{"空里程碑标题", func() error {
			_, e := validateMilestone(MilestoneInput{Category: CategorySocial, Title: "  ", AchievedDate: "2026-11-20"}, now, loc)
			return e
		}},
		{"未来里程碑日期", func() error {
			_, e := validateMilestone(MilestoneInput{Category: CategorySocial, Title: "微笑", AchievedDate: "2026-11-25"}, now, loc)
			return e
		}},
		{"全空儿保明细", func() error {
			_, e := validateCheckup(CheckupInput{CheckupDate: "2026-11-20"}, now, loc)
			return e
		}},
		{"复查早于或等于体检日", func() error {
			_, e := validateCheckup(CheckupInput{CheckupDate: "2026-11-24", Summary: "正常", NextCheckupDate: &sameDay}, now, loc)
			return e
		}},
		{"复查超过5年", func() error {
			_, e := validateCheckup(CheckupInput{CheckupDate: "2026-11-24", Summary: "正常", NextCheckupDate: &farFuture}, now, loc)
			return e
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assertValErr(t, tc.name, tc.fn())
		})
	}
}
