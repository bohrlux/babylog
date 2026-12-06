package reminders

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

func validate(in Input) (Plan, error) {
	p := Plan{Kind: in.Kind, Title: strings.TrimSpace(in.Title), StartDate: in.StartDate, LocalTime: in.LocalTime, Timezone: in.Timezone, Recurrence: in.Recurrence, EndDate: in.EndDate, Location: strings.TrimSpace(in.Location), Note: strings.TrimSpace(in.Note), MedicineName: strings.TrimSpace(in.MedicineName), MedicineDosage: strings.TrimSpace(in.MedicineDosage), Paused: in.Paused}
	invalid := func(message string) (Plan, error) { return Plan{}, &ValidationError{message} }
	if p.Kind != "medicine" && p.Kind != "checkup" && p.Kind != "custom" {
		return invalid("请选择提醒类型")
	}
	if p.Title == "" || utf8.RuneCountInString(p.Title) > 80 || utf8.RuneCountInString(p.Location) > 160 || utf8.RuneCountInString(p.Note) > 500 {
		return invalid("请检查标题、地点或备注长度")
	}
	if p.Recurrence != "once" && p.Recurrence != "daily" && p.Recurrence != "weekly" {
		return invalid("请选择重复方式")
	}
	start, err := time.Parse("2006-01-02", p.StartDate)
	if err != nil || start.Year() < 1900 || start.Year() > 2199 {
		return invalid("开始日期无效")
	}
	if p.EndDate != "" {
		end, err := time.Parse("2006-01-02", p.EndDate)
		if err != nil || end.Before(start) || end.Year() > 2199 {
			return invalid("截止日期不得早于开始日期")
		}
	}
	if _, err := time.Parse("15:04", p.LocalTime); err != nil || len(p.LocalTime) != 5 {
		return invalid("请填写有效的提醒时间")
	}
	if p.Timezone == "" || strings.EqualFold(p.Timezone, "Local") {
		return invalid("请选择明确的时区")
	}
	if _, err := time.LoadLocation(p.Timezone); err != nil {
		return invalid("时区无效")
	}
	if p.Kind == "medicine" {
		if p.MedicineName == "" || utf8.RuneCountInString(p.MedicineName) > 80 || utf8.RuneCountInString(p.MedicineDosage) > 40 {
			return invalid("请检查药名和剂量")
		}
	} else {
		p.MedicineName = ""
		p.MedicineDosage = ""
	}
	return p, nil
}

func scheduledTime(p Plan, date string) (time.Time, bool) {
	day, err := time.Parse("2006-01-02", date)
	if err != nil || date < p.StartDate || (p.EndDate != "" && date > p.EndDate) {
		return time.Time{}, false
	}
	start, _ := time.Parse("2006-01-02", p.StartDate)
	if p.Recurrence == "once" && date != p.StartDate {
		return time.Time{}, false
	}
	if p.Recurrence == "weekly" && day.Weekday() != start.Weekday() {
		return time.Time{}, false
	}
	loc, err := time.LoadLocation(p.Timezone)
	if err != nil {
		return time.Time{}, false
	}
	t, err := time.ParseInLocation("2006-01-02 15:04", date+" "+p.LocalTime, loc)
	// 春季跳时导致不存在的墙钟时刻不生成事项；秋季重叠固定选择最早时点。
	if err != nil || t.In(loc).Format("2006-01-02 15:04") != date+" "+p.LocalTime {
		return time.Time{}, false
	}
	for _, delta := range []time.Duration{-2 * time.Hour, -time.Hour, -30 * time.Minute} {
		candidate := t.Add(delta)
		if candidate.In(loc).Format("2006-01-02 15:04") == date+" "+p.LocalTime && candidate.Before(t) {
			t = candidate
		}
	}
	return t.UTC(), true
}

func pendingForPlan(p Plan, now time.Time, handled map[string]bool) []Occurrence {
	out := []Occurrence{}
	if p.Paused {
		return out
	}
	loc, err := time.LoadLocation(p.Timezone)
	if err != nil {
		return out
	}
	today := now.In(loc).Format("2006-01-02")
	base, _ := time.Parse("2006-01-02", today)
	appendDate := func(date string) bool {
		scheduled, ok := scheduledTime(p, date)
		if !ok || handled[fmt.Sprintf("%d/%s", p.ID, date)] {
			return false
		}
		out = append(out, Occurrence{PlanID: p.ID, Revision: p.Revision, LocalDate: date, ScheduledAt: scheduled.Format(time.RFC3339), Title: p.Title, Kind: p.Kind, Today: date == today, Overdue: scheduled.Before(now)})
		return true
	}
	if p.Recurrence == "once" {
		if p.StartDate <= base.AddDate(0, 0, 7).Format("2006-01-02") {
			appendDate(p.StartDate)
		}
		return out
	}
	// 最多回溯 366 个自然日，暂停恢复不会遍历多年历史或造成提醒风暴。
	for i := 1; i <= 366; i++ {
		date := base.AddDate(0, 0, -i).Format("2006-01-02")
		if date < p.StartDate {
			break
		}
		if appendDate(date) {
			break
		}
	}
	for i := 0; i <= 7; i++ {
		appendDate(base.AddDate(0, 0, i).Format("2006-01-02"))
	}
	return out
}
