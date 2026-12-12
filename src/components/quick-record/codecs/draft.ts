import { parseISO } from 'date-fns';
import {
  type CareFormState,
  careFormFromRecord,
  createDefaultCareForm,
  validateAndBuildCareSubmission,
} from '@/components/quick-record/codecs/care';
import {
  createDefaultFeedingForm,
  type FeedingFormState,
  feedingFormFromRecord,
  validateAndBuildFeedingSubmission,
} from '@/components/quick-record/codecs/feeding';
import {
  createDefaultHealthForm,
  type HealthFormState,
  healthFormFromRecord,
  validateAndBuildHealthSubmission,
} from '@/components/quick-record/codecs/health';
import {
  createAnchoredSleepForm,
  type SleepFormState,
  sleepFormFromRecord,
  validateAndBuildSleepSubmission,
} from '@/components/quick-record/codecs/sleep';
import type { RecordCategory } from '@/lib/categories';
import type { CategoryBuildResult } from '@/lib/record-codecs';
import type { SmartDefaults, TimeSuggestion } from '@/lib/records';
import { combineLocalDateTimeToISO, splitLocalDateTime } from '@/lib/time';
import type { ContextualDateTimeAnchor, QuickRecordIntent } from '@/stores/overlays';

const EMPTY_TIME_SUGGESTIONS: readonly TimeSuggestion[] = [];

export interface QuickRecordDraft {
  readonly category: RecordCategory;
  readonly dateStr: string;
  readonly timeStr: string;
  readonly note: string;
  readonly sleepSubtypeLocked: boolean;
  readonly feeding: FeedingFormState;
  readonly sleep: SleepFormState;
  readonly care: CareFormState;
  readonly health: HealthFormState;
  readonly userTouched: boolean;
  /** 已应用过的智能默认值版本号（对应 TanStack Query dataUpdatedAt；陈旧缓存尚在刷新时为 null）。 */
  readonly defaultsAppliedAt: number | null;
}

/** 判定当前意图是否属于「普通实时新建（今天）」：仅该模式启用依赖今日状态的自动切子类型、高置信预填与预测时间胶囊。 */
function isLiveTodayCreateIntent(intent: QuickRecordIntent): boolean {
  return intent.mode === 'create' && !intent.initialAnchor;
}

function resolveCreateAnchor(
  anchor: ContextualDateTimeAnchor | undefined,
  now: Date,
): {
  readonly date: Date;
  readonly parts: { readonly date: string; readonly time: string };
  readonly anchored: boolean;
} {
  if (!anchor) {
    return { date: now, parts: splitLocalDateTime(now), anchored: false };
  }
  const iso = combineLocalDateTimeToISO(anchor.dateStr, anchor.timeStr);
  if (!iso) {
    return { date: now, parts: splitLocalDateTime(now), anchored: false };
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return { date: now, parts: splitLocalDateTime(now), anchored: false };
  }
  const clamped = parsed.getTime() > now.getTime() ? now : parsed;
  return { date: clamped, parts: splitLocalDateTime(clamped), anchored: true };
}

function buildCreateModeSleepForm(
  intent: Extract<QuickRecordIntent, { readonly mode: 'create' }>,
  defaults: SmartDefaults | undefined,
  now: Date,
): { readonly sleep: SleepFormState; readonly dateParts: { readonly date: string; readonly time: string } } {
  const resolved = resolveCreateAnchor(intent.initialAnchor, now);
  const sleepAnchorMode = intent.category === 'sleep' && resolved.anchored ? 'start' : 'end';
  return {
    sleep: createAnchoredSleepForm(
      resolved.date,
      intent.category === 'sleep' ? intent.initialSubtype : undefined,
      defaults,
      sleepAnchorMode,
      now,
      !resolved.anchored,
    ),
    dateParts: resolved.parts,
  };
}

function parseIsoOrFallback(isoStr: string, fallback: Date): Date {
  const parsed = parseISO(isoStr);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

/**
 * 按打开意图（新建 / 编辑 / 再记一笔）构造完整的快捷录入草稿，
 * 将上下文时间锚定、实时新建预测、往日补录隔离与睡眠子类型锁定规则收敛为纯函数。
 */
export function createQuickRecordDraft(
  intent: QuickRecordIntent,
  defaults: SmartDefaults | undefined,
  now: Date,
  defaultsAppliedAt: number | null = defaults ? 1 : null,
): QuickRecordDraft {
  const initialSubtype = intent.mode === 'create' ? intent.initialSubtype : undefined;
  const allowLivePredictions = isLiveTodayCreateIntent(intent);

  const baseFeeding = createDefaultFeedingForm(
    intent.mode === 'create' && intent.category === 'feeding' ? initialSubtype : undefined,
    defaults,
    allowLivePredictions,
  );
  const baseCare = createDefaultCareForm(
    intent.mode === 'create' && intent.category === 'care' ? initialSubtype : undefined,
    defaults,
    allowLivePredictions,
  );
  const baseHealth = createDefaultHealthForm(
    intent.mode === 'create' && intent.category === 'health' ? initialSubtype : undefined,
    defaults,
    allowLivePredictions,
  );

  if (intent.mode === 'create') {
    const { sleep: baseSleep, dateParts } = buildCreateModeSleepForm(intent, defaults, now);
    return {
      category: intent.category,
      dateStr: dateParts.date,
      timeStr: dateParts.time,
      note: '',
      sleepSubtypeLocked: intent.category === 'sleep' && (initialSubtype === 'nap' || initialSubtype === 'night'),
      feeding: baseFeeding,
      sleep: baseSleep,
      care: baseCare,
      health: baseHealth,
      userTouched: false,
      defaultsAppliedAt,
    };
  }

  // 编辑态与「再记一笔」态均锚定源记录时间并隔离今日实时预测；「再记一笔」清空一次性备注并让四类 Tab 共享源时间锚点。
  const target = intent.target;
  const note = intent.mode === 'duplicate' ? '' : target.record.note;
  const anchorDate =
    target.category === 'sleep'
      ? parseIsoOrFallback(target.record.ended_at, now)
      : parseIsoOrFallback(target.record.recorded_at, now);
  const dt = splitLocalDateTime(anchorDate);
  const baseSleep = createAnchoredSleepForm(anchorDate, undefined, defaults, 'end', now, false);

  if (target.category === 'feeding') {
    return {
      category: 'feeding',
      dateStr: dt.date,
      timeStr: dt.time,
      note,
      sleepSubtypeLocked: false,
      feeding: feedingFormFromRecord(target.record, defaults),
      sleep: baseSleep,
      care: baseCare,
      health: baseHealth,
      userTouched: false,
      defaultsAppliedAt,
    };
  }

  if (target.category === 'sleep') {
    return {
      category: 'sleep',
      dateStr: dt.date,
      timeStr: dt.time,
      note,
      sleepSubtypeLocked: true,
      feeding: baseFeeding,
      sleep: sleepFormFromRecord(target.record),
      care: baseCare,
      health: baseHealth,
      userTouched: false,
      defaultsAppliedAt,
    };
  }

  if (target.category === 'care') {
    return {
      category: 'care',
      dateStr: dt.date,
      timeStr: dt.time,
      note,
      sleepSubtypeLocked: false,
      feeding: baseFeeding,
      sleep: baseSleep,
      care: careFormFromRecord(target.record),
      health: baseHealth,
      userTouched: false,
      defaultsAppliedAt,
    };
  }

  return {
    category: 'health',
    dateStr: dt.date,
    timeStr: dt.time,
    note,
    sleepSubtypeLocked: false,
    feeding: baseFeeding,
    sleep: baseSleep,
    care: baseCare,
    health: healthFormFromRecord(target.record, defaults),
    userTouched: false,
    defaultsAppliedAt,
  };
}

/**
 * 仅在「新建态 + 用户尚未编辑任何字段 + 当前版本默认值尚未应用」时回填智能默认值；
 * 当历史日期分组传入 initialAnchor 时，关闭今日实时预测并保持历史锚定，防止异步返回把历史补录重置回今天。
 */
export function applySmartDefaultsToDraft(
  draft: QuickRecordDraft,
  intent: QuickRecordIntent,
  defaults: SmartDefaults,
  defaultsUpdatedAt: number,
  now: Date = new Date(),
): QuickRecordDraft {
  if (intent.mode !== 'create' || draft.userTouched || draft.defaultsAppliedAt === defaultsUpdatedAt) {
    return draft;
  }
  const allowLivePredictions = isLiveTodayCreateIntent(intent);
  const { sleep } = buildCreateModeSleepForm(intent, defaults, now);
  return {
    ...draft,
    defaultsAppliedAt: defaultsUpdatedAt,
    feeding: createDefaultFeedingForm(
      intent.category === 'feeding' ? intent.initialSubtype : undefined,
      defaults,
      allowLivePredictions,
    ),
    sleep,
    care: createDefaultCareForm(
      intent.category === 'care' ? intent.initialSubtype : undefined,
      defaults,
      allowLivePredictions,
    ),
    health: createDefaultHealthForm(
      intent.category === 'health' ? intent.initialSubtype : undefined,
      defaults,
      allowLivePredictions,
    ),
  };
}

/** 按当前激活分类与子类型解析预测时间胶囊（仅普通实时新建生效，历史锚定、编辑、再记一笔与睡眠均返回空数组）。 */
export function resolveActiveTimeSuggestions(
  draft: QuickRecordDraft,
  intent: QuickRecordIntent,
  defaults: SmartDefaults | undefined,
): readonly TimeSuggestion[] {
  if (!isLiveTodayCreateIntent(intent) || !defaults || draft.category === 'sleep') {
    return EMPTY_TIME_SUGGESTIONS;
  }
  if (draft.category === 'feeding') {
    return defaults.feeding.time_suggestions?.[draft.feeding.subtype] ?? EMPTY_TIME_SUGGESTIONS;
  }
  if (draft.category === 'care') {
    return defaults.care.time_suggestions?.[draft.care.subtype] ?? EMPTY_TIME_SUGGESTIONS;
  }
  return defaults.health.time_suggestions?.[draft.health.subtype] ?? EMPTY_TIME_SUGGESTIONS;
}

/** 判断「再记一笔」当前草稿是否与源记录同品类且时间完全一致，用于渲染非阻塞防误重提提示。 */
export function isDuplicateMatchingSourceTime(draft: QuickRecordDraft, intent: QuickRecordIntent): boolean {
  if (intent.mode !== 'duplicate' || draft.category !== intent.target.category) {
    return false;
  }
  if (intent.target.category === 'sleep') {
    const srcStart = splitLocalDateTime(parseISO(intent.target.record.started_at));
    const srcEnd = splitLocalDateTime(parseISO(intent.target.record.ended_at));
    return (
      draft.sleep.startDate === srcStart.date &&
      draft.sleep.startTime === srcStart.time &&
      draft.sleep.endDate === srcEnd.date &&
      draft.sleep.endTime === srcEnd.time
    );
  }
  const srcTime = splitLocalDateTime(parseISO(intent.target.record.recorded_at));
  return draft.dateStr === srcTime.date && draft.timeStr === srcTime.time;
}

/** 对当前激活分类的草稿执行纯前端校验，并生成供外层 mutation 消费的保存请求与提示文案。 */
export function buildQuickRecordSubmission(
  draft: QuickRecordDraft,
  intent: QuickRecordIntent,
  now: Date = new Date(),
): CategoryBuildResult {
  const editId =
    intent.mode === 'edit' && intent.target.category === draft.category ? intent.target.record.id : undefined;

  if (draft.category === 'feeding') {
    return validateAndBuildFeedingSubmission(draft.feeding, {
      dateStr: draft.dateStr,
      timeStr: draft.timeStr,
      note: draft.note,
      editId,
      now,
    });
  }
  if (draft.category === 'sleep') {
    return validateAndBuildSleepSubmission(draft.sleep, {
      note: draft.note,
      editId,
      now,
    });
  }
  if (draft.category === 'care') {
    return validateAndBuildCareSubmission(draft.care, {
      dateStr: draft.dateStr,
      timeStr: draft.timeStr,
      note: draft.note,
      editId,
      now,
    });
  }
  return validateAndBuildHealthSubmission(draft.health, {
    dateStr: draft.dateStr,
    timeStr: draft.timeStr,
    note: draft.note,
    editId,
    now,
  });
}
