import { addDays, addMinutes, differenceInCalendarDays, parseISO, subMinutes } from 'date-fns';
import { type CategoryBuildResult, validateNotFutureTimestamp, validateRecordNote } from '@/lib/record-codecs';
import type { SleepInput, SleepRecord, SleepSubtype, SmartDefaults } from '@/lib/records';
import {
  combineLocalDateTimeToISO,
  formatDurationMin,
  formatLocalDateKey,
  guessSleepSubtype,
  parseLocalDateKey,
  splitLocalDateTime,
} from '@/lib/time';

const SLEEP_BOUNDS = {
  minMin: 1,
  maxMin: 24 * 60,
  defaultNapMin: 60,
  defaultNightMin: 480,
  /** 达到或超过 4 小时的连续睡眠默认视作夜觉，防止 19:xx 早睡宝宝在微调入睡/醒来时间时被误判为小睡。 */
  longSleepNightMin: 240,
} as const;

/**
 * 在用户未显式锁定睡眠类型的前提下，结合新入睡时刻与总时长推导睡眠子类型：
 * - 已锁定时始终保持用户选择；
 * - 有效时长达到 4 小时及以上时稳定判为夜觉，避免 19:00–19:59 入睡的整夜觉被硬编码钟点规则翻回小睡；
 * - 其余短时睡眠按入睡钟点回退常规昼夜判断。
 */
export function inferSleepSubtypeOnTimeEdit(
  currentSubtype: SleepSubtype,
  nextStartDate: Date,
  nextDurationMin: number,
  subtypeLocked: boolean,
): SleepSubtype {
  if (subtypeLocked) {
    return currentSubtype;
  }
  if (nextDurationMin >= SLEEP_BOUNDS.longSleepNightMin) {
    return 'night';
  }
  return guessSleepSubtype(nextStartDate);
}

const DEFAULT_NAP_DURATION_PRESETS: readonly number[] = [30, 45, 60, 90, 120];
const DEFAULT_NIGHT_DURATION_PRESETS: readonly number[] = [360, 420, 480, 540, 600];

export interface SleepFormState {
  subtype: SleepSubtype;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  durationHint?: string;
}

interface SleepBuildContext {
  readonly note: string;
  readonly editId?: number;
  readonly now?: Date;
}

/** 解析睡眠快捷时长档位（优先消费当前子类型的宝宝习惯时长档，无历史回退标准预设）。 */
export function resolveSleepDurationPresets(subtype: SleepSubtype, defaults?: SmartDefaults): readonly number[] {
  if (subtype === 'night') {
    const custom = defaults?.sleep.night_duration_presets;
    return custom && custom.length > 0 ? custom : DEFAULT_NIGHT_DURATION_PRESETS;
  }
  const custom = defaults?.sleep.nap_duration_presets;
  return custom && custom.length > 0 ? custom : DEFAULT_NAP_DURATION_PRESETS;
}

/** 统一计算睡眠草稿的分钟数，作为界面预览与提交校验的单一事实来源。 */
export function computeSleepDurationMin(
  state: Pick<SleepFormState, 'startDate' | 'startTime' | 'endDate' | 'endTime'>,
): number {
  const st = combineLocalDateTimeToISO(state.startDate, state.startTime);
  const et = combineLocalDateTimeToISO(state.endDate, state.endTime);
  if (!st || !et) return 0;
  return Math.round((new Date(et).getTime() - new Date(st).getTime()) / 60000);
}

/**
 * 按上下文锚点构造睡眠初始表单：
 * - anchorMode='end'（默认，日常新建与非睡眠记录跨分类切换）：以锚点为醒来时刻倒推习惯中位数时长；
 * - anchorMode='start'（历史日期分组头进入）：以锚点为入睡起点正推习惯时长并钳位不超过 now，确保落在该自然日内。
 */
export function createAnchoredSleepForm(
  anchorDate: Date,
  initialSubtype?: string,
  defaults?: SmartDefaults,
  anchorMode: 'end' | 'start' = 'end',
  now: Date = anchorDate,
  allowLivePredictions = true,
): SleepFormState {
  const safeAnchor = anchorDate.getTime() > now.getTime() ? now : anchorDate;
  const explicitSubtype: SleepSubtype | undefined =
    initialSubtype === 'nap' || initialSubtype === 'night' ? initialSubtype : undefined;
  const learnedSubtype = allowLivePredictions ? defaults?.sleep.suggested_subtype : undefined;
  const subtype: SleepSubtype = explicitSubtype ?? learnedSubtype ?? guessSleepSubtype(safeAnchor);

  const predictedSubtypeMatches =
    allowLivePredictions &&
    defaults?.sleep.suggested_duration_min !== undefined &&
    subtype === (defaults.sleep.suggested_subtype ?? guessSleepSubtype(safeAnchor));

  const defaultMin = predictedSubtypeMatches
    ? (defaults.sleep.suggested_duration_min ?? SLEEP_BOUNDS.defaultNapMin)
    : subtype === 'night'
      ? (defaults?.sleep.suggested_night_min ?? SLEEP_BOUNDS.defaultNightMin)
      : (defaults?.sleep.suggested_nap_min ?? SLEEP_BOUNDS.defaultNapMin);
  const durationHint = predictedSubtypeMatches ? defaults?.sleep.suggested_duration_reason : undefined;

  if (anchorMode === 'start') {
    const rawEnd = addMinutes(safeAnchor, defaultMin);
    const clampedEnd = rawEnd.getTime() > now.getTime() ? now : rawEnd;
    const startParts = splitLocalDateTime(safeAnchor);
    const endParts = splitLocalDateTime(clampedEnd);
    // 表单精度为分钟，须按分钟级时长校验，避免同分钟秒差产出 0 分钟区间。
    if (
      computeSleepDurationMin({
        startDate: startParts.date,
        startTime: startParts.time,
        endDate: endParts.date,
        endTime: endParts.time,
      }) >= SLEEP_BOUNDS.minMin
    ) {
      return {
        subtype,
        startDate: startParts.date,
        startTime: startParts.time,
        endDate: endParts.date,
        endTime: endParts.time,
      };
    }
  }

  const startParts = splitLocalDateTime(subMinutes(safeAnchor, defaultMin));
  const endParts = splitLocalDateTime(safeAnchor);
  return {
    subtype,
    startDate: startParts.date,
    startTime: startParts.time,
    endDate: endParts.date,
    endTime: endParts.time,
    ...(durationHint ? { durationHint } : {}),
  };
}

/** 从既有睡眠记录完整还原原始起止时刻与类型（编辑态与「再记一笔」态共用）。 */
export function sleepFormFromRecord(record: SleepRecord): SleepFormState {
  const st = splitLocalDateTime(parseISO(record.started_at));
  const et = splitLocalDateTime(parseISO(record.ended_at));
  return {
    subtype: record.subtype,
    startDate: st.date,
    startTime: st.time,
    endDate: et.date,
    endTime: et.time,
  };
}

/**
 * 睡眠起止日期智能联动：
 * 仅当单独修改入睡或醒来日期会导致区间非法（≤0、>24h 或醒来晚于 maxDate）时，
 * 才按原有跨日偏移（0 或 +1 天）同步另一端日期并钳位不超过今天；合法跨夜手调保持原样不动。
 */
export function applySleepDateChange(
  state: SleepFormState,
  field: 'startDate' | 'endDate',
  nextDate: string,
  maxDate: string,
): Partial<SleepFormState> {
  const parsedNext = parseLocalDateKey(nextDate);
  if (!parsedNext) {
    return { [field]: nextDate };
  }

  const candidate: SleepFormState = { ...state, [field]: nextDate };
  const candidateDur = computeSleepDurationMin(candidate);
  const candidateEndInBounds = !maxDate || candidate.endDate <= maxDate;
  if (candidateDur >= SLEEP_BOUNDS.minMin && candidateDur <= SLEEP_BOUNDS.maxMin && candidateEndInBounds) {
    return { [field]: nextDate };
  }

  const prevStart = parseLocalDateKey(state.startDate);
  const prevEnd = parseLocalDateKey(state.endDate);
  const prevDur = computeSleepDurationMin(state);
  let dayOffset: number;
  if (prevStart && prevEnd && prevDur >= SLEEP_BOUNDS.minMin && prevDur <= SLEEP_BOUNDS.maxMin) {
    dayOffset = Math.max(0, Math.min(1, differenceInCalendarDays(prevEnd, prevStart)));
  } else {
    dayOffset = state.startTime && state.endTime && state.endTime > state.startTime ? 0 : 1;
  }

  if (field === 'startDate') {
    const rawEnd = formatLocalDateKey(addDays(parsedNext, dayOffset));
    if (maxDate && rawEnd > maxDate) {
      const clampedEnd = maxDate;
      const clampedDur = computeSleepDurationMin({
        startDate: nextDate,
        startTime: state.startTime,
        endDate: clampedEnd,
        endTime: state.endTime,
      });
      if (clampedDur >= SLEEP_BOUNDS.minMin && clampedDur <= SLEEP_BOUNDS.maxMin) {
        return { startDate: nextDate, endDate: clampedEnd };
      }
      // 跨夜区间因醒来日钳位至今天而塌缩为非法时长时，同步回退入睡日以保持原跨日偏移。
      const parsedMax = parseLocalDateKey(clampedEnd);
      if (parsedMax && dayOffset > 0) {
        return {
          startDate: formatLocalDateKey(addDays(parsedMax, -dayOffset)),
          endDate: clampedEnd,
        };
      }
      return { startDate: nextDate, endDate: clampedEnd };
    }
    return { startDate: nextDate, endDate: rawEnd };
  }

  const startDate = formatLocalDateKey(addDays(parsedNext, -dayOffset));
  return { startDate, endDate: nextDate };
}

/** 校验睡眠起止时刻与 1 分钟至 24 小时合法时长区间并组装提交载荷。 */
export function validateAndBuildSleepSubmission(state: SleepFormState, ctx: SleepBuildContext): CategoryBuildResult {
  const startedAt = combineLocalDateTimeToISO(state.startDate, state.startTime);
  const endedAt = combineLocalDateTimeToISO(state.endDate, state.endTime);
  if (!startedAt || !endedAt) {
    return { ok: false, error: '请选择有效的入睡与醒来时间' };
  }
  const startErr = validateNotFutureTimestamp(startedAt, ctx.now, '入睡时间不能晚于当前时间');
  if (startErr) {
    return { ok: false, error: startErr };
  }
  const endErr = validateNotFutureTimestamp(endedAt, ctx.now, '醒来时间不能晚于当前时间');
  if (endErr) {
    return { ok: false, error: endErr };
  }
  const noteResult = validateRecordNote(ctx.note);
  if (!noteResult.ok) {
    return noteResult;
  }

  const durationMin = computeSleepDurationMin(state);
  if (durationMin < SLEEP_BOUNDS.minMin) {
    return { ok: false, error: '醒来时间必须晚于入睡时间' };
  }
  if (durationMin > SLEEP_BOUNDS.maxMin) {
    return { ok: false, error: '单次睡眠时长不能超过 24 小时' };
  }

  const payload: SleepInput = {
    subtype: state.subtype,
    started_at: startedAt,
    ended_at: endedAt,
    note: noteResult.note,
  };

  if (ctx.editId !== undefined) {
    return {
      ok: true,
      request: { category: 'sleep', id: ctx.editId, payload },
      toastTitle: '睡眠记录已更新',
    };
  }
  return {
    ok: true,
    request: { category: 'sleep', payload },
    toastTitle: '已记录一笔睡眠',
    toastDescription: formatDurationMin(durationMin),
  };
}
