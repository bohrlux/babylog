package records

import (
	"context"
	"fmt"
	"strings"

	"gorm.io/gorm"

	"github.com/nt1r/babylog/backend/internal/timeutil"
)

const (
	// MaxImportBundleItems 限制单次宝宝 JSON 导入的总记录条数，防止恶意超大事务。
	MaxImportBundleItems = 2000
	maxExportPerCategory = 10000
)

// ImportBundleInput 表示宝宝四类日常记录的批量导入载荷。
type ImportBundleInput struct {
	Feedings []FeedingInput `json:"feedings"`
	Sleeps   []SleepInput   `json:"sleeps"`
	Cares    []CareInput    `json:"cares"`
	Healths  []HealthInput  `json:"healths"`
}

// ImportBundleResult 表示单次 JSON 导入的新增统计与自然键去重跳过计数。
type ImportBundleResult struct {
	ImportedFeedings  int `json:"imported_feedings"`
	ImportedSleeps    int `json:"imported_sleeps"`
	ImportedCares     int `json:"imported_cares"`
	ImportedHealths   int `json:"imported_healths"`
	SkippedDuplicates int `json:"skipped_duplicates"`
}

func feedingDedupeKey(babyID int64, subtype, recordedAt string, mode, side, food *string, amountML, durationMin *int) string {
	return fmt.Sprintf("%d|%s|%s|%s|%s|%d|%d|%s",
		babyID,
		subtype,
		recordedAt,
		derefStr(mode),
		derefStr(side),
		derefInt(amountML),
		derefInt(durationMin),
		strings.ToLower(strings.TrimSpace(derefStr(food))),
	)
}

func sleepDedupeKey(babyID int64, subtype, startedAt, endedAt string) string {
	return fmt.Sprintf("%d|%s|%s|%s", babyID, subtype, startedAt, endedAt)
}

func careDedupeKey(babyID int64, subtype, recordedAt string, diaperKind, careTitle *string) string {
	return fmt.Sprintf("%d|%s|%s|%s|%s",
		babyID,
		subtype,
		recordedAt,
		derefStr(diaperKind),
		strings.ToLower(strings.TrimSpace(derefStr(careTitle))),
	)
}

func healthDedupeKey(babyID int64, subtype, recordedAt string, tempC *float64, medName *string, weightKg, heightCm, headCm *float64, toothNote *string) string {
	return fmt.Sprintf("%d|%s|%s|%s|%s|%s|%s|%s|%s",
		babyID,
		subtype,
		recordedAt,
		formatOptFloat(tempC, 1),
		strings.ToLower(strings.TrimSpace(derefStr(medName))),
		formatOptFloat(weightKg, 2),
		formatOptFloat(heightCm, 1),
		formatOptFloat(headCm, 1),
		strings.ToLower(strings.TrimSpace(derefStr(toothNote))),
	)
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func derefInt(p *int) int {
	if p == nil {
		return 0
	}
	return *p
}

func formatOptFloat(p *float64, decimals int) string {
	if p == nil {
		return ""
	}
	return fmt.Sprintf("%.*f", decimals, *p)
}

// ExportAllForJSON 按时间升序读取指定宝宝全部四类日常记录并转换为可移植的输入模型切片，供 JSON 导出使用。
func (s *Store) ExportAllForJSON(ctx context.Context, babyID int64) (
	feedings []FeedingInput,
	sleeps []SleepInput,
	cares []CareInput,
	healths []HealthInput,
	err error,
) {
	var rawFeedings []FeedingRecord
	if err = s.db.WithContext(ctx).
		Where("baby_id = ?", babyID).
		Order("recorded_at ASC, id ASC").
		Limit(maxExportPerCategory).
		Find(&rawFeedings).Error; err != nil {
		return nil, nil, nil, nil, err
	}
	feedings = make([]FeedingInput, 0, len(rawFeedings))
	for _, r := range rawFeedings {
		feedings = append(feedings, FeedingInput{
			Subtype:     r.Subtype,
			FeedingMode: r.FeedingMode,
			BreastSide:  r.BreastSide,
			AmountML:    r.AmountML,
			DurationMin: r.DurationMin,
			SolidFood:   r.SolidFood,
			SolidAmount: r.SolidAmount,
			Acceptance:  r.Acceptance,
			FirstTry:    r.FirstTry,
			Reaction:    r.Reaction,
			RecordedAt:  r.RecordedAt,
			Note:        r.Note,
		})
	}

	var rawSleeps []SleepRecord
	if err = s.db.WithContext(ctx).
		Where("baby_id = ?", babyID).
		Order("started_at ASC, id ASC").
		Limit(maxExportPerCategory).
		Find(&rawSleeps).Error; err != nil {
		return nil, nil, nil, nil, err
	}
	sleeps = make([]SleepInput, 0, len(rawSleeps))
	for _, r := range rawSleeps {
		sleeps = append(sleeps, SleepInput{
			Subtype:   r.Subtype,
			StartedAt: r.StartedAt,
			EndedAt:   r.EndedAt,
			Note:      r.Note,
		})
	}

	var rawCares []CareRecord
	if err = s.db.WithContext(ctx).
		Where("baby_id = ?", babyID).
		Order("recorded_at ASC, id ASC").
		Limit(maxExportPerCategory).
		Find(&rawCares).Error; err != nil {
		return nil, nil, nil, nil, err
	}
	cares = make([]CareInput, 0, len(rawCares))
	for _, r := range rawCares {
		cares = append(cares, CareInput{
			Subtype:          r.Subtype,
			DiaperKind:       r.DiaperKind,
			StoolConsistency: r.StoolConsistency,
			StoolColor:       r.StoolColor,
			CareTitle:        r.CareTitle,
			RecordedAt:       r.RecordedAt,
			Note:             r.Note,
		})
	}

	var rawHealths []HealthRecord
	if err = s.db.WithContext(ctx).
		Where("baby_id = ?", babyID).
		Order("recorded_at ASC, id ASC").
		Limit(maxExportPerCategory).
		Find(&rawHealths).Error; err != nil {
		return nil, nil, nil, nil, err
	}
	healths = make([]HealthInput, 0, len(rawHealths))
	for _, r := range rawHealths {
		healths = append(healths, HealthInput{
			Subtype:        r.Subtype,
			TemperatureC:   r.TemperatureC,
			MedicineName:   r.MedicineName,
			MedicineDosage: r.MedicineDosage,
			WeightKg:       r.WeightKg,
			HeightCm:       r.HeightCm,
			HeadCm:         r.HeadCm,
			ToothNote:      r.ToothNote,
			RecordedAt:     r.RecordedAt,
			Note:           r.Note,
		})
	}

	return feedings, sleeps, cares, healths, nil
}

// ImportBundle 校验并在单个事务内原子导入宝宝四类日常记录；
// 任一条记录未通过校验即整体拒绝（HTTP 400）零脏写，已存在的精确自然键组合自动去重跳过。
func (s *Store) ImportBundle(ctx context.Context, babyID int64, in ImportBundleInput) (*ImportBundleResult, error) {
	total := len(in.Feedings) + len(in.Sleeps) + len(in.Cares) + len(in.Healths)
	if total == 0 {
		return nil, &ValidationError{Message: "导入文件不包含任何可恢复记录"}
	}
	if total > MaxImportBundleItems {
		return nil, &ValidationError{Message: fmt.Sprintf("单次最多导入 %d 条记录", MaxImportBundleItems)}
	}

	now := s.now()
	cleanFeedings := make([]FeedingInput, 0, len(in.Feedings))
	for i, item := range in.Feedings {
		clean, err := validateFeeding(item, now)
		if err != nil {
			return nil, &ValidationError{Message: fmt.Sprintf("第 %d 条喂养记录：%s", i+1, err.Error())}
		}
		cleanFeedings = append(cleanFeedings, clean)
	}

	type validatedSleepRow struct {
		in  SleepInput
		dur int
	}
	cleanSleeps := make([]validatedSleepRow, 0, len(in.Sleeps))
	for i, item := range in.Sleeps {
		clean, dur, err := validateSleep(item, now)
		if err != nil {
			return nil, &ValidationError{Message: fmt.Sprintf("第 %d 条睡眠记录：%s", i+1, err.Error())}
		}
		cleanSleeps = append(cleanSleeps, validatedSleepRow{in: clean, dur: dur})
	}

	cleanCares := make([]CareInput, 0, len(in.Cares))
	for i, item := range in.Cares {
		clean, err := validateCare(item, now)
		if err != nil {
			return nil, &ValidationError{Message: fmt.Sprintf("第 %d 条护理记录：%s", i+1, err.Error())}
		}
		cleanCares = append(cleanCares, clean)
	}

	cleanHealths := make([]HealthInput, 0, len(in.Healths))
	for i, item := range in.Healths {
		clean, err := validateHealth(item, now)
		if err != nil {
			return nil, &ValidationError{Message: fmt.Sprintf("第 %d 条健康/生长记录：%s", i+1, err.Error())}
		}
		cleanHealths = append(cleanHealths, clean)
	}

	ts := timeutil.FormatUTC(now)
	res := &ImportBundleResult{}

	txErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if len(cleanFeedings) > 0 {
			var existing []FeedingRecord
			if err := tx.Where("baby_id = ?", babyID).Find(&existing).Error; err != nil {
				return err
			}
			seen := make(map[string]struct{}, len(existing))
			for _, r := range existing {
				seen[feedingDedupeKey(babyID, r.Subtype, r.RecordedAt, r.FeedingMode, r.BreastSide, r.SolidFood, r.AmountML, r.DurationMin)] = struct{}{}
			}
			for _, clean := range cleanFeedings {
				k := feedingDedupeKey(babyID, clean.Subtype, clean.RecordedAt, clean.FeedingMode, clean.BreastSide, clean.SolidFood, clean.AmountML, clean.DurationMin)
				if _, dup := seen[k]; dup {
					res.SkippedDuplicates++
					continue
				}
				seen[k] = struct{}{}
				rec := buildFeedingRecord(babyID, clean, ts)
				if err := tx.Create(&rec).Error; err != nil {
					return err
				}
				res.ImportedFeedings++
			}
		}

		if len(cleanSleeps) > 0 {
			var existing []SleepRecord
			if err := tx.Where("baby_id = ?", babyID).Find(&existing).Error; err != nil {
				return err
			}
			seen := make(map[string]struct{}, len(existing))
			for _, r := range existing {
				seen[sleepDedupeKey(babyID, r.Subtype, r.StartedAt, r.EndedAt)] = struct{}{}
			}
			for _, item := range cleanSleeps {
				k := sleepDedupeKey(babyID, item.in.Subtype, item.in.StartedAt, item.in.EndedAt)
				if _, dup := seen[k]; dup {
					res.SkippedDuplicates++
					continue
				}
				seen[k] = struct{}{}
				rec := SleepRecord{
					BabyID:      babyID,
					Subtype:     item.in.Subtype,
					StartedAt:   item.in.StartedAt,
					EndedAt:     item.in.EndedAt,
					DurationMin: item.dur,
					Note:        item.in.Note,
					CreatedAt:   ts,
					UpdatedAt:   ts,
				}
				if err := tx.Create(&rec).Error; err != nil {
					return err
				}
				res.ImportedSleeps++
			}
		}

		if len(cleanCares) > 0 {
			var existing []CareRecord
			if err := tx.Where("baby_id = ?", babyID).Find(&existing).Error; err != nil {
				return err
			}
			seen := make(map[string]struct{}, len(existing))
			for _, r := range existing {
				seen[careDedupeKey(babyID, r.Subtype, r.RecordedAt, r.DiaperKind, r.CareTitle)] = struct{}{}
			}
			for _, clean := range cleanCares {
				k := careDedupeKey(babyID, clean.Subtype, clean.RecordedAt, clean.DiaperKind, clean.CareTitle)
				if _, dup := seen[k]; dup {
					res.SkippedDuplicates++
					continue
				}
				seen[k] = struct{}{}
				rec := buildCareRecord(babyID, clean, ts)
				if err := tx.Create(&rec).Error; err != nil {
					return err
				}
				res.ImportedCares++
			}
		}

		if len(cleanHealths) > 0 {
			var existing []HealthRecord
			if err := tx.Where("baby_id = ?", babyID).Find(&existing).Error; err != nil {
				return err
			}
			seen := make(map[string]struct{}, len(existing))
			for _, r := range existing {
				seen[healthDedupeKey(babyID, r.Subtype, r.RecordedAt, r.TemperatureC, r.MedicineName, r.WeightKg, r.HeightCm, r.HeadCm, r.ToothNote)] = struct{}{}
			}
			for _, clean := range cleanHealths {
				k := healthDedupeKey(babyID, clean.Subtype, clean.RecordedAt, clean.TemperatureC, clean.MedicineName, clean.WeightKg, clean.HeightCm, clean.HeadCm, clean.ToothNote)
				if _, dup := seen[k]; dup {
					res.SkippedDuplicates++
					continue
				}
				seen[k] = struct{}{}
				rec := HealthRecord{
					BabyID:         babyID,
					Subtype:        clean.Subtype,
					TemperatureC:   clean.TemperatureC,
					MedicineName:   clean.MedicineName,
					MedicineDosage: clean.MedicineDosage,
					WeightKg:       clean.WeightKg,
					HeightCm:       clean.HeightCm,
					HeadCm:         clean.HeadCm,
					ToothNote:      clean.ToothNote,
					RecordedAt:     clean.RecordedAt,
					Note:           clean.Note,
					CreatedAt:      ts,
					UpdatedAt:      ts,
				}
				if err := tx.Create(&rec).Error; err != nil {
					return err
				}
				res.ImportedHealths++
			}
		}

		return nil
	})
	if txErr != nil {
		return nil, txErr
	}
	return res, nil
}
