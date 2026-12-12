// Package dailylog 提供基于本地时区的「每日日志」只读聚合与日历活跃标记服务，
// 串联喂养、睡眠、护理、健康观察、生长发育与已接种/已预约疫苗，供单日回顾与多日时间段查询共用。
package dailylog

import "github.com/nt1r/babylog/backend/internal/records"

const (
	// MaxRangeDays 限制单次每日日志与日历标记查询的最大自然日跨度（含起止两日）。
	MaxRangeDays = 90

	// 事件类型标识常量，用于全天事项与时间轴条目的判别。
	KindFeeding = "feeding"
	KindSleep   = "sleep"
	KindCare    = "care"
	KindHealth  = "health"
	KindGrowth  = "growth"
	KindTeeth   = "teeth"
	KindVaccine = "vaccine"
)

// ValidationError 表示每日日志查询参数不合法，映射为 HTTP 400 中文错误提示。
type ValidationError struct {
	Message string
}

// Error 实现内置 error 接口，返回可直接展示给家长的中文校验消息。
func (e *ValidationError) Error() string { return e.Message }

// RangeSummary 汇总所选时间段内的跨天概览指标；
// 日均指标遵循与统计分析页一致的活跃日分母口径（仅按对应指标存在有效记录的自然日取平均）。
type RangeSummary struct {
	AvgMilkML          int      `json:"avg_milk_ml"`
	AvgDirectBreastMin int      `json:"avg_direct_breast_min"`
	TotalSolidCount    int      `json:"total_solid_count"`
	AvgSleepHours      float64  `json:"avg_sleep_hours"`
	TotalPeeCount      int      `json:"total_pee_count"`
	TotalPoopCount     int      `json:"total_poop_count"`
	TotalBathCount     int      `json:"total_bath_count"`
	MaxTempC           *float64 `json:"max_temp_c"`
	TotalMedicineCount int      `json:"total_medicine_count"`
	GrowthCount        int      `json:"growth_count"`
	VaccineCount       int      `json:"vaccine_count"`
}

// DaySummary 汇总单个本地自然日的完整照护、健康、生长与疫苗计数（不受前端分类筛选影响）。
type DaySummary struct {
	Feeding       records.FeedingDailySummary `json:"feeding"`
	Sleep         records.SleepDailySummary   `json:"sleep"`
	Care          records.CareDailySummary    `json:"care"`
	MaxTempC      *float64                    `json:"max_temp_c"`
	TempCount     int                         `json:"temp_count"`
	MedicineCount int                         `json:"medicine_count"`
	GrowthCount   int                         `json:"growth_count"`
	VaccineCount  int                         `json:"vaccine_count"`
}

// SleepSpan 封装单条睡眠记录在目标本地自然日内的时间轴投影，含当日占用分钟数与跨午夜衔接标记。
type SleepSpan struct {
	Record     records.SleepRecord `json:"record"`
	DayMinutes int                 `json:"day_minutes"`
	StartsPrev bool                `json:"starts_prev"`
	EndsNext   bool                `json:"ends_next"`
}

// VaccineEvent 封装每日日志展示所需的已接种或已预约疫苗剂次精简视图。
type VaccineEvent struct {
	ID            int64   `json:"id"`
	VaccineName   string  `json:"vaccine_name"`
	DoseNumber    int     `json:"dose_number"`
	TotalDoses    int     `json:"total_doses"`
	Category      string  `json:"category"`
	Status        string  `json:"status"`
	AlertState    string  `json:"alert_state"`
	ScheduledTime *string `json:"scheduled_time"`
	ClinicName    string  `json:"clinic_name"`
	Site          string  `json:"site"`
	Reaction      string  `json:"reaction"`
	Note          string  `json:"note"`
}

// AllDayItem 表示无具体时刻的当日全天事项（生长测量、长牙、已接种疫苗、未设时刻的已预约疫苗）。
type AllDayItem struct {
	Kind    string                `json:"kind"`
	Health  *records.HealthRecord `json:"health,omitempty"`
	Vaccine *VaccineEvent         `json:"vaccine,omitempty"`

	// 内部稳定排序键，不参与 JSON 序列化。
	sortRank int
	sortID   int64
}

// TimelineItem 表示带本地时刻的统一时间轴条目（四类日常记录及设了预约时刻的疫苗）。
type TimelineItem struct {
	Kind     string                 `json:"kind"`
	TimeHHMM string                 `json:"time_hhmm"`
	Feeding  *records.FeedingRecord `json:"feeding,omitempty"`
	Sleep    *SleepSpan             `json:"sleep,omitempty"`
	Care     *records.CareRecord    `json:"care,omitempty"`
	Health   *records.HealthRecord  `json:"health,omitempty"`
	Vaccine  *VaccineEvent          `json:"vaccine,omitempty"`

	// 内部稳定排序键，不参与 JSON 序列化。
	sortTS   string
	sortRank int
	sortID   int64
}

// DayLog 承载单个活跃本地自然日的完整每日汇总、当日事项与按时间升序排列的时间轴。
type DayLog struct {
	Date        string         `json:"date"`
	Summary     DaySummary     `json:"summary"`
	AllDayItems []AllDayItem   `json:"all_day_items"`
	Timeline    []TimelineItem `json:"timeline"`
}

// Response 表示 GET /api/babies/:babyId/daily-log 的完整响应载荷。
type Response struct {
	StartDate    string       `json:"start_date"`
	EndDate      string       `json:"end_date"`
	Today        string       `json:"today"`
	TotalDays    int          `json:"total_days"`
	ActiveDays   int          `json:"active_days"`
	RangeSummary RangeSummary `json:"range_summary"`
	Days         []DayLog     `json:"days"`
}

// CalendarDateMarker 表示单个本地自然日在周历/月历上的圆点标记状态。
type CalendarDateMarker struct {
	Date                string `json:"date"`
	HasRecords          bool   `json:"has_records"`
	HasScheduledVaccine bool   `json:"has_scheduled_vaccine"`
}

// CalendarResponse 表示 GET /api/babies/:babyId/daily-log/calendar 的响应载荷。
type CalendarResponse struct {
	Dates []CalendarDateMarker `json:"dates"`
}
