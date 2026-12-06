// Package reminders 管理宝宝照护提醒计划、按本地日期生成的日程与不可重复处理的历史。
package reminders

import "errors"

// ErrNotFound 表示计划不属于指定宝宝或不存在。
var ErrNotFound = errors.New("提醒计划不存在")

// ErrConflict 表示计划已更新或该次事项已按另一动作处理。
var ErrConflict = errors.New("提醒已发生变化，请刷新后重试")

// ValidationError 表示可向家长展示的提醒参数错误。
type ValidationError struct{ Message string }

// Error 返回提醒字段的中文校验提示。
func (e *ValidationError) Error() string { return e.Message }

// Plan 保存每个宝宝的周期提醒；所有日期与时间都由 Timezone 解释。
type Plan struct {
	ID             int64  `json:"id" gorm:"primaryKey"`
	BabyID         int64  `json:"-"`
	Kind           string `json:"kind"`
	Title          string `json:"title"`
	StartDate      string `json:"start_date"`
	LocalTime      string `json:"local_time"`
	Timezone       string `json:"timezone"`
	Recurrence     string `json:"recurrence"`
	EndDate        string `json:"end_date"`
	Location       string `json:"location"`
	Note           string `json:"note"`
	MedicineName   string `json:"medicine_name"`
	MedicineDosage string `json:"medicine_dosage"`
	Paused         bool   `json:"paused"`
	Revision       int64  `json:"revision"`
}

// TableName 绑定提醒计划表。
func (Plan) TableName() string { return "reminder_plans" }

// Input 明确列出可编辑字段，不接受客户端修改 ID 或归属。
type Input struct {
	Kind           string `json:"kind"`
	Title          string `json:"title"`
	StartDate      string `json:"start_date"`
	LocalTime      string `json:"local_time"`
	Timezone       string `json:"timezone"`
	Recurrence     string `json:"recurrence"`
	EndDate        string `json:"end_date"`
	Location       string `json:"location"`
	Note           string `json:"note"`
	MedicineName   string `json:"medicine_name"`
	MedicineDosage string `json:"medicine_dosage"`
	Paused         bool   `json:"paused"`
	Revision       int64  `json:"revision"`
}

// Occurrence 为推导出的单次待办，计划 ID 和本地日期共同标识身份。
type Occurrence struct {
	PlanID      int64  `json:"plan_id"`
	Revision    int64  `json:"revision"`
	LocalDate   string `json:"local_date"`
	ScheduledAt string `json:"scheduled_at"`
	Title       string `json:"title"`
	Kind        string `json:"kind"`
	Today       bool   `json:"today"`
	Overdue     bool   `json:"overdue"`
}

// Outcome 保存单次完成或跳过，快照文案不会随计划修改而改变。
type Outcome struct {
	ID             int64  `json:"id" gorm:"primaryKey"`
	PlanID         int64  `json:"plan_id"`
	LocalDate      string `json:"local_date"`
	ScheduledAt    string `json:"scheduled_at"`
	Action         string `json:"action"`
	Title          string `json:"title"`
	Kind           string `json:"kind"`
	HandledAt      string `json:"handled_at"`
	ActualAt       string `json:"actual_at"`
	HealthRecordID *int64 `json:"health_record_id"`
}

// TableName 绑定提醒处理结果表。
func (Outcome) TableName() string { return "reminder_outcomes" }

// HandleInput 表达家长确认的本次动作和实际用药细节。
type HandleInput struct {
	Revision       int64  `json:"revision"`
	LocalDate      string `json:"local_date"`
	ScheduledAt    string `json:"scheduled_at"`
	Action         string `json:"action"`
	ActualAt       string `json:"actual_at"`
	MedicineName   string `json:"medicine_name"`
	MedicineDosage string `json:"medicine_dosage"`
}

// Overview 返回有界待办、计划和最近处理历史。
type Overview struct {
	Plans            []Plan       `json:"plans"`
	Pending          []Occurrence `json:"pending"`
	History          []Outcome    `json:"history"`
	HistoryTruncated bool         `json:"history_truncated"`
}
