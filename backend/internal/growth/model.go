// Package growth 管理宝宝发育里程碑与儿保体检档案的校验及持久化存储。
package growth

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/timeutil"
)

const (
	// 里程碑分类标准常量，用于前后契约一致的枚举校验。
	CategoryGrossMotor = "gross_motor"
	CategoryFineMotor  = "fine_motor"
	CategoryLanguage   = "language"
	CategorySocial     = "social"
	CategoryOther      = "other"

	minDateStr        = "1900-01-01"
	maxMilestoneTitle = 80
	maxClinicLen      = 80
	maxDoctorLen      = 40
	maxHemoglobinLen  = 40
	maxVitaminDLen    = 120
	maxNoteLen        = records.MaxNoteLength
)

// ValidationError 表示发育里程碑或儿保体检输入不符合业务规则，映射为 HTTP 400。
type ValidationError struct {
	Message string
}

// Error 实现内置 error 接口，返回中文校验提示。
func (e *ValidationError) Error() string { return e.Message }

// ErrNotFound 表示目标里程碑或体检档案不存在，映射为 HTTP 404。
var ErrNotFound = errors.New("成长档案记录不存在或已被删除")

// Milestone 对应 SQLite 中的 growth_milestones 表。
type Milestone struct {
	records.Attribution
	ID           int64  `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	BabyID       int64  `gorm:"column:baby_id;not null" json:"-"`
	Category     string `gorm:"column:category;not null" json:"category"`
	Title        string `gorm:"column:title;not null" json:"title"`
	AchievedDate string `gorm:"column:achieved_date;not null" json:"achieved_date"`
	Note         string `gorm:"column:note;not null;default:''" json:"note"`
	CreatedAt    string `gorm:"column:created_at;not null" json:"created_at"`
	UpdatedAt    string `gorm:"column:updated_at;not null" json:"updated_at"`
}

// TableName 指定 GORM 映射的底层表名为 growth_milestones。
func (Milestone) TableName() string { return "growth_milestones" }

// MilestoneInput 表示创建或更新发育里程碑的请求载荷。
type MilestoneInput struct {
	Category     string `json:"category"`
	Title        string `json:"title"`
	AchievedDate string `json:"achieved_date"`
	Note         string `json:"note"`
}

// Checkup 对应 SQLite 中的 checkup_records 表。
type Checkup struct {
	records.Attribution
	ID              int64   `gorm:"column:id;primaryKey;autoIncrement" json:"id"`
	BabyID          int64   `gorm:"column:baby_id;not null" json:"-"`
	CheckupDate     string  `gorm:"column:checkup_date;not null" json:"checkup_date"`
	ClinicName      string  `gorm:"column:clinic_name;not null;default:''" json:"clinic_name"`
	DoctorName      string  `gorm:"column:doctor_name;not null;default:''" json:"doctor_name"`
	Hemoglobin      string  `gorm:"column:hemoglobin;not null;default:''" json:"hemoglobin"`
	VitaminDNote    string  `gorm:"column:vitamin_d_note;not null;default:''" json:"vitamin_d_note"`
	Summary         string  `gorm:"column:summary;not null;default:''" json:"summary"`
	NextCheckupDate *string `gorm:"column:next_checkup_date" json:"next_checkup_date"`
	CreatedAt       string  `gorm:"column:created_at;not null" json:"created_at"`
	UpdatedAt       string  `gorm:"column:updated_at;not null" json:"updated_at"`
}

// TableName 指定 GORM 映射的底层表名为 checkup_records。
func (Checkup) TableName() string { return "checkup_records" }

// CheckupInput 表示创建或更新儿保体检档案的请求载荷。
type CheckupInput struct {
	CheckupDate     string  `json:"checkup_date"`
	ClinicName      string  `json:"clinic_name"`
	DoctorName      string  `json:"doctor_name"`
	Hemoglobin      string  `json:"hemoglobin"`
	VitaminDNote    string  `json:"vitamin_d_note"`
	Summary         string  `json:"summary"`
	NextCheckupDate *string `json:"next_checkup_date"`
}

func validatePastOrTodayDate(raw string, label string, now time.Time, loc *time.Location) (string, error) {
	loc = timeutil.OrDefaultLocation(loc)
	trimmed := strings.TrimSpace(raw)
	if _, err := time.Parse(timeutil.DateLayout, trimmed); err != nil {
		return "", &ValidationError{Message: label + "格式应为 YYYY-MM-DD"}
	}
	if trimmed < minDateStr {
		return "", &ValidationError{Message: label + "不能早于 1900-01-01"}
	}
	todayStr := timeutil.LocalDateKey(now, loc)
	if trimmed > todayStr {
		return "", &ValidationError{Message: label + "不能晚于今天"}
	}
	return trimmed, nil
}

func validateTextBound(raw string, maxRunes int, label string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > maxRunes {
		return "", &ValidationError{Message: label + "长度超出限制"}
	}
	return trimmed, nil
}

func validateMilestone(in MilestoneInput, now time.Time, loc *time.Location) (MilestoneInput, error) {
	cat := strings.TrimSpace(in.Category)
	switch cat {
	case CategoryGrossMotor, CategoryFineMotor, CategoryLanguage, CategorySocial, CategoryOther:
	default:
		return MilestoneInput{}, &ValidationError{Message: "请选择有效的里程碑分类"}
	}

	title, err := validateTextBound(in.Title, maxMilestoneTitle, "里程碑内容")
	if err != nil {
		return MilestoneInput{}, err
	}
	if title == "" {
		return MilestoneInput{}, &ValidationError{Message: "请填写里程碑名称"}
	}

	achievedDate, err := validatePastOrTodayDate(in.AchievedDate, "达成日期", now, loc)
	if err != nil {
		return MilestoneInput{}, err
	}

	note, err := validateTextBound(in.Note, maxNoteLen, "备注")
	if err != nil {
		return MilestoneInput{}, err
	}

	return MilestoneInput{
		Category:     cat,
		Title:        title,
		AchievedDate: achievedDate,
		Note:         note,
	}, nil
}

func validateCheckup(in CheckupInput, now time.Time, loc *time.Location) (CheckupInput, error) {
	checkupDate, err := validatePastOrTodayDate(in.CheckupDate, "体检日期", now, loc)
	if err != nil {
		return CheckupInput{}, err
	}
	parsedCheckup, _ := time.Parse(timeutil.DateLayout, checkupDate)

	clinic, err := validateTextBound(in.ClinicName, maxClinicLen, "体检机构")
	if err != nil {
		return CheckupInput{}, err
	}
	doctor, err := validateTextBound(in.DoctorName, maxDoctorLen, "医生姓名")
	if err != nil {
		return CheckupInput{}, err
	}
	hemo, err := validateTextBound(in.Hemoglobin, maxHemoglobinLen, "血红蛋白值")
	if err != nil {
		return CheckupInput{}, err
	}
	vitD, err := validateTextBound(in.VitaminDNote, maxVitaminDLen, "维生素 D 医嘱")
	if err != nil {
		return CheckupInput{}, err
	}
	summary, err := validateTextBound(in.Summary, maxNoteLen, "医生建议或总结")
	if err != nil {
		return CheckupInput{}, err
	}

	if clinic == "" && doctor == "" && hemo == "" && vitD == "" && summary == "" {
		return CheckupInput{}, &ValidationError{Message: "请至少填写一项儿保体检信息"}
	}

	var nextDate *string
	if in.NextCheckupDate != nil && strings.TrimSpace(*in.NextCheckupDate) != "" {
		nd := strings.TrimSpace(*in.NextCheckupDate)
		parsedNext, parseErr := time.Parse(timeutil.DateLayout, nd)
		if parseErr != nil {
			return CheckupInput{}, &ValidationError{Message: "下次儿保复查日期格式应为 YYYY-MM-DD"}
		}
		if !parsedNext.After(parsedCheckup) {
			return CheckupInput{}, &ValidationError{Message: "下次儿保复查日期必须晚于本次体检日期"}
		}
		if parsedNext.After(parsedCheckup.AddDate(5, 0, 0)) {
			return CheckupInput{}, &ValidationError{Message: "下次复查日期不能超过本次体检后 5 年"}
		}
		nextDate = &nd
	}

	return CheckupInput{
		CheckupDate:     checkupDate,
		ClinicName:      clinic,
		DoctorName:      doctor,
		Hemoglobin:      hemo,
		VitaminDNote:    vitD,
		Summary:         summary,
		NextCheckupDate: nextDate,
	}, nil
}
