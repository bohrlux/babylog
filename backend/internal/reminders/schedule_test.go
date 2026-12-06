package reminders

import (
	"testing"
	"time"
)

func TestScheduleCalendarBoundaries(t *testing.T) {
	t.Parallel()
	plan := Plan{ID: 1, Revision: 1, Kind: "custom", Title: "测试", StartDate: "2026-01-01", LocalTime: "09:00", Timezone: "Asia/Shanghai", Recurrence: "daily"}
	now := time.Date(2026, 12, 7, 2, 0, 0, 0, time.UTC)
	pending := pendingForPlan(plan, now, map[string]bool{})
	if len(pending) != 9 || pending[0].LocalDate != "2026-12-06" || pending[1].LocalDate != "2026-12-07" {
		t.Fatal("每日窗口或跨日计算错误")
	}
	plan.Paused = true
	if len(pendingForPlan(plan, now, nil)) != 0 {
		t.Fatal("暂停仍生成待办")
	}
	plan.Paused = false
	plan.Recurrence = "weekly"
	pending = pendingForPlan(plan, now, nil)
	for _, p := range pending {
		date, _ := time.Parse("2006-01-02", p.LocalDate)
		if date.Weekday() != time.Thursday {
			t.Fatal("每周日期未遵循开始日")
		}
	}
	plan.Recurrence = "once"
	plan.StartDate = "2026-12-07"
	if len(pendingForPlan(plan, now, map[string]bool{"1/2026-12-07": true})) != 0 {
		t.Fatal("已处理事项重复出现")
	}
	plan.Recurrence = "daily"
	plan.EndDate = "2026-12-07"
	if len(pendingForPlan(plan, now, nil)) != 1 {
		t.Fatal("截止日期未生效")
	}
}

func TestScheduleDSTAndValidation(t *testing.T) {
	t.Parallel()
	plan := Plan{StartDate: "2026-01-01", LocalTime: "02:30", Timezone: "America/New_York", Recurrence: "daily"}
	if _, ok := scheduledTime(plan, "2026-03-08"); ok {
		t.Fatal("不存在的春季墙钟时刻不应生成")
	}
	plan.LocalTime = "01:30"
	ts, ok := scheduledTime(plan, "2026-11-01")
	if !ok || ts.Format(time.RFC3339) != "2026-11-01T05:30:00Z" {
		t.Fatal("重叠时刻应固定选取最早一次")
	}
	valid := Input{Kind: "custom", Title: "提醒", StartDate: "2026-12-07", LocalTime: "09:00", Timezone: "Asia/Shanghai", Recurrence: "daily"}
	if _, err := validate(valid); err != nil {
		t.Fatal("有效计划被拒绝")
	}
	for _, alter := range []func(*Input){func(p *Input) { p.Timezone = "Local" }, func(p *Input) { p.StartDate = "2026-02-30" }, func(p *Input) { p.Kind = "unknown" }, func(p *Input) { p.EndDate = "2026-01-01" }, func(p *Input) { p.Kind = "medicine" }} {
		in := valid
		alter(&in)
		if _, err := validate(in); err == nil {
			t.Fatal("无效计划未被拒绝")
		}
	}
}
