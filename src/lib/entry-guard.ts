import type { RecordCategory } from '@/lib/categories';
import { ApiError } from '@/lib/http';
import { formatDurationMin, formatLocalTimeFromISO } from '@/lib/time';

const ENTRY_GUARD_CODE = 'ENTRY_GUARD_WARNING';

type EntryGuardWarningKind = 'near_duplicate' | 'sleep_overlap' | 'numeric_outlier';
type EntryGuardOutlierMetric = 'amount_ml' | 'breast_duration_min' | 'sleep_duration_min' | 'temperature_c';
type EntryGuardOutlierDirection = 'low' | 'high';
type EntryGuardOutlierUnit = 'ml' | 'min' | 'c';

interface EntryGuardMatch {
  readonly id?: number;
  readonly intra_batch?: boolean;
  readonly recorded_at?: string;
  readonly delta_min?: number;
  readonly started_at?: string;
  readonly ended_at?: string;
  readonly overlap_min?: number;
  readonly summary: string;
}

export interface EntryGuardWarning {
  readonly kind: EntryGuardWarningKind;
  readonly category: RecordCategory;
  readonly item_label: string;
  readonly item_index?: number;
  readonly matches?: readonly EntryGuardMatch[];
  readonly total_matches?: number;
  readonly metric?: EntryGuardOutlierMetric;
  readonly direction?: EntryGuardOutlierDirection;
  readonly value?: number;
  readonly unit?: EntryGuardOutlierUnit;
  readonly baseline_median?: number;
  readonly sample_count?: number;
  readonly threshold?: number;
}

interface FormattedEntryGuardLine {
  readonly key: string;
  readonly text: string;
}

interface FormattedEntryGuardWarning {
  readonly key: string;
  readonly category: RecordCategory;
  readonly kindLabel: string;
  readonly itemLabel: string;
  readonly lines: readonly FormattedEntryGuardLine[];
  readonly footerNote?: string;
}

function isRecordCategory(value: unknown): value is RecordCategory {
  return value === 'feeding' || value === 'sleep' || value === 'care' || value === 'health';
}

function isWarningKind(value: unknown): value is EntryGuardWarningKind {
  return value === 'near_duplicate' || value === 'sleep_overlap' || value === 'numeric_outlier';
}

function isEntryGuardWarning(value: unknown): value is EntryGuardWarning {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    isWarningKind(candidate.kind) &&
    isRecordCategory(candidate.category) &&
    typeof candidate.item_label === 'string' &&
    candidate.item_label.length > 0
  );
}

/**
 * 从接口异常中提取 Entry Guard 软确认告警列表；
 * 仅当 HTTP 状态码为 409、错误码为 ENTRY_GUARD_WARNING 且包含有效告警条目时返回非空数组，否则返回 null。
 */
export function extractEntryGuardWarnings(cause: unknown): readonly EntryGuardWarning[] | null {
  if (!(cause instanceof ApiError) || cause.status !== 409 || cause.code !== ENTRY_GUARD_CODE) {
    return null;
  }
  const payload = cause.payload;
  if (!payload || typeof payload !== 'object' || !('warnings' in payload)) {
    return null;
  }
  const rawWarnings = (payload as { warnings?: unknown }).warnings;
  if (!Array.isArray(rawWarnings)) return null;
  const valid = rawWarnings.filter(isEntryGuardWarning);
  return valid.length > 0 ? valid : null;
}

function formatCompactNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
}

function formatDeltaDirection(deltaMin: number | undefined): string {
  if (deltaMin === undefined || deltaMin === 0) return '同一时刻';
  if (deltaMin < 0) return `${Math.abs(deltaMin)} 分钟前`;
  return `${deltaMin} 分钟后`;
}

function formatOutlierValue(value: number, unit: EntryGuardOutlierUnit | undefined): string {
  switch (unit) {
    case 'ml':
      return `${formatCompactNumber(value)} ml`;
    case 'min':
      return formatDurationMin(Math.round(value));
    case 'c':
      return `${value.toFixed(1)} ℃`;
    default:
      return formatCompactNumber(value);
  }
}

function formatOutlierLine(warning: EntryGuardWarning): string {
  const value = warning.value;
  const threshold = warning.threshold;
  if (value === undefined) {
    return '本次录入数值与常见范围差异较大，请核对后再保存。';
  }
  const valText = formatOutlierValue(value, warning.unit);
  const median = warning.baseline_median;
  const sampleCount = warning.sample_count ?? 0;

  switch (warning.metric) {
    case 'amount_ml':
      if (warning.direction === 'low') {
        const boundText = threshold !== undefined ? `${formatCompactNumber(threshold)} ml` : '10 ml';
        return `本次奶量 ${valText} 低于 ${boundText}，请确认是否漏输了一位数字。`;
      }
      if (median !== undefined && sampleCount >= 5) {
        const refText = threshold !== undefined ? `，提示参考 ${formatCompactNumber(threshold)} ml` : '';
        return `本次奶量 ${valText} 明显高于宝宝最近 ${sampleCount} 次常见奶量（中位数约 ${formatCompactNumber(median)} ml${refText}）。`;
      }
      return `本次奶量 ${valText} 高于常规单次参考（${formatCompactNumber(threshold ?? 300)} ml），请确认是否多输了数字。`;

    case 'breast_duration_min':
      if (median !== undefined && sampleCount >= 5) {
        const refText = threshold !== undefined ? `，提示参考 ${formatCompactNumber(threshold)} 分钟` : '';
        return `本次亲喂时长 ${valText} 明显长于宝宝最近 ${sampleCount} 次习惯时长（中位数约 ${formatCompactNumber(median)} 分钟${refText}）。`;
      }
      return `本次亲喂时长 ${valText} 超过常规参考（${formatCompactNumber(threshold ?? 60)} 分钟），请确认是否输错数字。`;

    case 'sleep_duration_min':
      if (warning.direction === 'low') {
        const boundText = formatDurationMin(Math.round(threshold ?? 5));
        return `本次${warning.item_label}仅 ${valText}（低于常见 ${boundText}），请确认起止时间或睡眠类型是否有误。`;
      }
      return `本次${warning.item_label}长达 ${valText}（超过常见 ${formatDurationMin(Math.round(threshold ?? 240))}），请确认日期或上午/下午是否有误。`;

    case 'temperature_c':
      if (warning.direction === 'low') {
        return `本次体温 ${valText} 低于 ${(threshold ?? 35.5).toFixed(1)} ℃，请确认是否输错小数或数字。`;
      }
      return `本次体温 ${valText} 达到 ${(threshold ?? 40.5).toFixed(1)} ℃ 以上，请确认是否输错小数或数字。`;

    default:
      return `本次数值 ${valText} 超出常见范围，请核对是否输入有误。`;
  }
}

/**
 * 将后端返回的结构化 Entry Guard 告警格式化为面向家长的自然中文展示模型，
 * 本地钟点由前端按浏览器时区动态格式化（支持注入 formatTime 便于纯逻辑测试）。
 */
export function formatEntryGuardWarning(
  warning: EntryGuardWarning,
  fallbackIndex: number,
  formatTime: (iso: string) => string = formatLocalTimeFromISO,
): FormattedEntryGuardWarning {
  const keySlot = warning.item_index ?? fallbackIndex;
  const baseKey = `${warning.kind}-${warning.category}-${keySlot}-${warning.item_label}`;

  if (warning.kind === 'near_duplicate') {
    const matches = warning.matches ?? [];
    const total = warning.total_matches ?? matches.length;
    const lines: FormattedEntryGuardLine[] = matches.map((match, matchIdx) => {
      const direction = formatDeltaDirection(match.delta_min);
      const clock = match.recorded_at ? formatTime(match.recorded_at) : '';
      const timePart = clock ? `${direction}（${clock}）` : direction;
      const text = match.intra_batch
        ? `同批次内 ${timePart} 已有「${match.summary}」`
        : `${timePart}已记录「${match.summary}」`;
      return {
        key: `${baseKey}-dup-${match.id ?? 0}-${match.recorded_at ?? ''}-${match.intra_batch ? 'batch' : 'db'}-${matchIdx}`,
        text,
      };
    });
    const footerNote =
      total > matches.length
        ? `前后 15 分钟内共找到 ${total} 条类似记录（仅展示最近的 ${matches.length} 条）`
        : undefined;

    return {
      key: `${baseKey}-${matches[0]?.id ?? 0}`,
      category: warning.category,
      kindLabel: '疑似重复',
      itemLabel: warning.item_label,
      lines:
        lines.length > 0
          ? lines
          : [{ key: `${baseKey}-dup-fallback`, text: '前后 15 分钟内已有类似记录，请确认是否重复录入。' }],
      footerNote,
    };
  }

  if (warning.kind === 'sleep_overlap') {
    const matches = warning.matches ?? [];
    const total = warning.total_matches ?? matches.length;
    const lines: FormattedEntryGuardLine[] = matches.map((match, matchIdx) => {
      const startText = match.started_at ? formatTime(match.started_at) : '--:--';
      const endText = match.ended_at ? formatTime(match.ended_at) : '--:--';
      const overlapText = match.overlap_min !== undefined ? `（重叠 ${formatDurationMin(match.overlap_min)}）` : '';
      return {
        key: `${baseKey}-ov-${match.id ?? 0}-${match.started_at ?? ''}-${match.ended_at ?? ''}-${matchIdx}`,
        text: `与已有${match.summary} ${startText}–${endText} 时段重叠${overlapText}`,
      };
    });
    const footerNote =
      total > matches.length ? `共与 ${total} 条睡眠记录重叠（仅展示重叠最长的 ${matches.length} 条）` : undefined;

    return {
      key: `${baseKey}-${matches[0]?.id ?? 0}`,
      category: warning.category,
      kindLabel: '时段重叠',
      itemLabel: warning.item_label,
      lines:
        lines.length > 0
          ? lines
          : [{ key: `${baseKey}-ov-fallback`, text: '与已有睡眠时间段重叠，请确认入睡和醒来时间。' }],
      footerNote,
    };
  }

  return {
    key: `${baseKey}-${warning.metric ?? 'value'}`,
    category: warning.category,
    kindLabel: '数值核对',
    itemLabel: warning.item_label,
    lines: [{ key: `${baseKey}-outlier-${warning.metric ?? 'value'}`, text: formatOutlierLine(warning) }],
  };
}

/** 根据告警集合推导弹窗标题，帮助家长在 1 秒内辨别冲突类型。 */
export function resolveEntryGuardDialogTitle(warnings: readonly EntryGuardWarning[]): string {
  const hasDuplicate = warnings.some((w) => w.kind === 'near_duplicate');
  const hasSleepOverlap = warnings.some((w) => w.kind === 'sleep_overlap');
  const hasOutlier = warnings.some((w) => w.kind === 'numeric_outlier');
  const kindCount = Number(hasDuplicate) + Number(hasSleepOverlap) + Number(hasOutlier);

  if (kindCount > 1) return '请核对以下录入提醒';
  if (hasSleepOverlap) return '发现重叠的睡眠时段';
  if (hasOutlier) return '请确认录入数值无误';
  return '附近已有类似记录';
}
