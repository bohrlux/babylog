import { parseOptionalStrictNumber } from '@/lib/number';
import { type CategoryBuildResult, validateNotFutureTimestamp, validateRecordNote } from '@/lib/record-codecs';
import type {
  HealthInput,
  HealthRecord,
  MedicinePredictionPattern,
  MedicinePreset,
  SmartDefaults,
  TemperaturePredictionMode,
} from '@/lib/records';
import { combineLocalDateTimeToISO } from '@/lib/time';

/** 体温合法区间与步进配置（与后端 records 包 34.0–43.0 ℃ 校验边界对齐）。 */
export const HEALTH_BOUNDS = {
  tempMin: 34.0,
  tempMax: 43.0,
  tempStep: 0.1,
  tempDefault: 36.6,
} as const;

const TEMP_FALLBACK_PRESETS: readonly number[] = [36.5, 36.8, 37.3, 38.0, 38.5];

const MEDICINE_FALLBACKS: readonly MedicinePreset[] = [
  { name: '维生素 D3', dosage: '1 粒' },
  { name: '维生素 AD', dosage: '1 粒' },
];

type ClinicalHealthSubtype = 'temperature' | 'medicine';

export interface HealthFormState {
  subtype: ClinicalHealthSubtype;
  temperatureText: string;
  medicineName: string;
  medicineDosage: string;
  temperatureHint?: string;
  temperatureMode?: TemperaturePredictionMode;
  medicineAutoFillReason?: string;
}

interface HealthOneTapMedicineItem {
  readonly preset: MedicinePreset;
  readonly isSuggested: boolean;
  readonly badgeLabel?: string;
  readonly isDoneToday: boolean;
}

interface HealthOneTapMedicineSection {
  readonly items: readonly HealthOneTapMedicineItem[];
  readonly suggestionReason?: string;
}

interface HealthBuildContext {
  readonly dateStr: string;
  readonly timeStr: string;
  readonly note: string;
  readonly editId?: number;
  readonly now?: Date;
}

function resolveMedicinePatternBadge(pattern: MedicinePredictionPattern): string {
  if (pattern === 'cross_day_cycle') return '今日轮到';
  if (pattern === 'intraday_alternation') return '交替建议';
  return '今日建议';
}

/** 解析常用药品与营养剂建议（优先消费按预测排序的 ranked_medicines，空历史回退默认维 D 建议）。 */
export function resolveHealthPresets(defaults?: SmartDefaults): readonly MedicinePreset[] {
  const ranked = defaults?.health.ranked_medicines;
  if (ranked && ranked.length > 0) {
    return ranked;
  }
  return defaults && defaults.health.recent_medicines.length > 0
    ? defaults.health.recent_medicines
    : MEDICINE_FALLBACKS;
}

/** 解析动态体温快捷档位（实时新建结合常态基准或发烧观测邻近档；往日补录在当日发烧态下隔离发烧档位回退默认 5 档）。 */
export function resolveTemperaturePresets(defaults?: SmartDefaults, allowLivePredictions = true): readonly number[] {
  const tempPred = defaults?.health.temperature;
  if (!allowLivePredictions && tempPred?.mode === 'fever') {
    return TEMP_FALLBACK_PRESETS;
  }
  const presets = tempPred?.presets;
  return presets && presets.length > 0 ? presets : TEMP_FALLBACK_PRESETS;
}

/** 构建健康页顶部「常用用药 / 补剂一键直记」条状态：高置信待服药置顶高亮（含日内短间隔交替退烧药），其余今日已记或同轮换组已完成项保留可点并降权标注。 */
export function buildHealthOneTapMedicines(defaults?: SmartDefaults): HealthOneTapMedicineSection {
  const source =
    defaults?.health.ranked_medicines && defaults.health.ranked_medicines.length > 0
      ? defaults.health.ranked_medicines
      : (defaults?.health.recent_medicines ?? []);
  const topThree = source.slice(0, 3);
  const pred = defaults?.health.predicted_medicine;
  const hasHighPred = pred?.confidence === 'high';

  let matchedSuggestion = false;
  const items: HealthOneTapMedicineItem[] = topThree.map((preset) => {
    // 近 24h 短间隔退烧交替（如布洛芬 ↔ 对乙酰氨基酚）同日需多次服药，当前轮到的待服药不得被 taken_today 降权遮蔽。
    const isIntradayPred = Boolean(
      hasHighPred && pred && pred.pattern === 'intraday_alternation' && preset.name === pred.name,
    );
    const isDoneToday = !isIntradayPred && Boolean(preset.taken_today || preset.group_done_today);
    const isSuggested = Boolean(hasHighPred && pred && !isDoneToday && preset.name === pred.name);
    if (isSuggested) {
      matchedSuggestion = true;
    }
    const badgeLabel =
      isSuggested && pred ? resolveMedicinePatternBadge(pred.pattern) : isDoneToday ? '今日已记' : undefined;
    return {
      preset,
      isSuggested,
      badgeLabel,
      isDoneToday,
    };
  });

  return {
    items,
    suggestionReason: matchedSuggestion ? pred?.reason : undefined,
  };
}

/** 构建临床健康工作区（仅覆盖体温与用药子类型）的新建表单初始状态。 */
export function createDefaultHealthForm(
  initialSubtype?: string,
  defaults?: SmartDefaults,
  allowLivePredictions = true,
): HealthFormState {
  const explicitSubtype: ClinicalHealthSubtype | undefined =
    initialSubtype === 'medicine' ? 'medicine' : initialSubtype === 'temperature' ? 'temperature' : undefined;
  const subtype: ClinicalHealthSubtype =
    explicitSubtype ?? (allowLivePredictions ? defaults?.health.suggested_subtype : undefined) ?? 'temperature';

  const tempPred = defaults?.health.temperature;
  const tempValue = allowLivePredictions
    ? (tempPred?.value_c ?? defaults?.health.last_temperature_c ?? HEALTH_BOUNDS.tempDefault)
    : tempPred?.mode === 'normal'
      ? tempPred.value_c
      : tempPred?.mode === 'fever'
        ? (tempPred.normal_baseline_c ?? HEALTH_BOUNDS.tempDefault)
        : (defaults?.health.last_temperature_c ?? HEALTH_BOUNDS.tempDefault);

  const medPred = allowLivePredictions ? defaults?.health.predicted_medicine : undefined;
  const autoFillMed = medPred?.confidence === 'high' ? medPred : undefined;

  return {
    subtype,
    temperatureText: tempValue.toFixed(1),
    medicineName: autoFillMed?.name ?? '',
    medicineDosage: autoFillMed?.dosage ?? '',
    ...(allowLivePredictions && tempPred?.reason ? { temperatureHint: tempPred.reason } : {}),
    ...(allowLivePredictions && tempPred && tempPred.mode !== 'starter' ? { temperatureMode: tempPred.mode } : {}),
    ...(autoFillMed?.reason ? { medicineAutoFillReason: autoFillMed.reason } : {}),
  };
}

/** 将健康记录 DTO 回填为临床健康表单状态（体温保留 1 位小数受控文本）。 */
export function healthFormFromRecord(record: HealthRecord, defaults?: SmartDefaults): HealthFormState {
  return {
    subtype: record.subtype === 'medicine' ? 'medicine' : 'temperature',
    temperatureText: (record.temperature_c ?? defaults?.health.last_temperature_c ?? HEALTH_BOUNDS.tempDefault).toFixed(
      1,
    ),
    medicineName: record.medicine_name ?? '',
    medicineDosage: record.medicine_dosage ?? '',
  };
}

/** 校验体温或用药表单并组装提交载荷（体格生长与长牙由独立 growth-codec 承载）。 */
export function validateAndBuildHealthSubmission(state: HealthFormState, ctx: HealthBuildContext): CategoryBuildResult {
  const recordedAt = combineLocalDateTimeToISO(ctx.dateStr, ctx.timeStr);
  if (!recordedAt) {
    return { ok: false, error: '请选择有效的记录日期与时间' };
  }
  const timeErr = validateNotFutureTimestamp(recordedAt, ctx.now);
  if (timeErr) {
    return { ok: false, error: timeErr };
  }
  const noteResult = validateRecordNote(ctx.note);
  if (!noteResult.ok) {
    return noteResult;
  }

  const parsedTemp = parseOptionalStrictNumber(state.temperatureText);
  if (
    state.subtype === 'temperature' &&
    (parsedTemp === null ||
      parsedTemp === 'invalid' ||
      parsedTemp < HEALTH_BOUNDS.tempMin ||
      parsedTemp > HEALTH_BOUNDS.tempMax)
  ) {
    return {
      ok: false,
      error: `请输入 ${HEALTH_BOUNDS.tempMin.toFixed(1)} 至 ${HEALTH_BOUNDS.tempMax.toFixed(1)} ℃ 之间的有效体温`,
    };
  }
  if (state.subtype === 'medicine' && !state.medicineName.trim()) {
    return { ok: false, error: '请填写药品或营养剂名称' };
  }

  const payload: HealthInput =
    state.subtype === 'temperature'
      ? {
          subtype: 'temperature',
          temperature_c: parsedTemp === 'invalid' ? null : parsedTemp,
          recorded_at: recordedAt,
          note: noteResult.note,
        }
      : {
          subtype: 'medicine',
          medicine_name: state.medicineName.trim(),
          medicine_dosage: state.medicineDosage.trim() || null,
          recorded_at: recordedAt,
          note: noteResult.note,
        };

  return {
    ok: true,
    request: { category: 'health', id: ctx.editId, payload },
    toastTitle: ctx.editId !== undefined ? '健康记录已更新' : '已记录一笔健康数据',
  };
}
