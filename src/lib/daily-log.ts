import { addDays, differenceInCalendarDays, endOfMonth, endOfWeek, format, startOfMonth, startOfWeek } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import { babyApiRequest, useBabyQuery } from '@/lib/baby-api';
import { babyDailyLogQueryKey } from '@/lib/query-client';
import type {
  CareDailySummary,
  CareRecord,
  FeedingDailySummary,
  FeedingRecord,
  HealthRecord,
  SleepDailySummary,
  SleepRecord,
} from '@/lib/records';
import {
  formatBabyAge,
  formatDurationMin,
  formatLocalDateKey,
  formatLocalTimeFromISO,
  parseLocalDateKey,
} from '@/lib/time';
import type { VaccineCategory } from '@/lib/vaccines';

export const MAX_DAILY_LOG_SPAN_DAYS = 90;
const AUTO_EXPAND_MAX_DAYS = 3;
const AUTO_EXPAND_MAX_ITEMS = 20;

export type DailyLogMode = 'day' | 'range';
export type DailyLogSortOrder = 'asc' | 'desc';
export type DailyLogRangePreset = '7' | '14' | '30' | 'custom';
export type DailyLogFilterCategory = 'feeding' | 'sleep' | 'care' | 'health' | 'growth_vaccine';

export const DAILY_LOG_RANGE_PRESET_OPTIONS: ReadonlyArray<{
  readonly value: Exclude<DailyLogRangePreset, 'custom'>;
  readonly days: 7 | 14 | 30;
  readonly label: string;
}> = [
  { value: '7', days: 7, label: '近 7 天' },
  { value: '14', days: 14, label: '近 14 天' },
  { value: '30', days: 30, label: '近 30 天' },
];

export const DAILY_LOG_FILTER_OPTIONS: ReadonlyArray<{
  readonly value: DailyLogFilterCategory;
  readonly label: string;
}> = [
  { value: 'feeding', label: '喂养' },
  { value: 'sleep', label: '睡眠' },
  { value: 'care', label: '护理' },
  { value: 'health', label: '健康' },
  { value: 'growth_vaccine', label: '成长与疫苗' },
];

const WEEKDAY_SHORT_CN = ['日', '一', '二', '三', '四', '五', '六'] as const;

export interface DailyLogRangeSummary {
  avg_milk_ml: number;
  avg_direct_breast_min: number;
  total_solid_count: number;
  avg_sleep_hours: number;
  total_pee_count: number;
  total_poop_count: number;
  total_bath_count: number;
  max_temp_c: number | null;
  total_medicine_count: number;
  growth_count: number;
  vaccine_count: number;
}

export interface DailyLogDaySummary {
  feeding: FeedingDailySummary;
  sleep: SleepDailySummary;
  care: CareDailySummary;
  max_temp_c: number | null;
  temp_count: number;
  medicine_count: number;
  growth_count: number;
  vaccine_count: number;
}

interface DailyLogSleepSpan {
  record: SleepRecord;
  day_minutes: number;
  starts_prev: boolean;
  ends_next: boolean;
}

export interface DailyLogVaccineEvent {
  id: number;
  vaccine_name: string;
  dose_number: number;
  total_doses: number;
  category: VaccineCategory;
  status: 'completed' | 'scheduled';
  alert_state: 'completed' | 'scheduled' | 'scheduled_soon' | 'scheduled_overdue';
  scheduled_time: string | null;
  clinic_name: string;
  site: string;
  reaction: string;
  note: string;
}

export interface DailyLogAllDayItem {
  kind: 'growth' | 'teeth' | 'vaccine';
  health?: HealthRecord;
  vaccine?: DailyLogVaccineEvent;
}

export interface DailyLogTimelineItem {
  kind: 'feeding' | 'sleep' | 'care' | 'health' | 'vaccine';
  time_hhmm: string;
  feeding?: FeedingRecord;
  sleep?: DailyLogSleepSpan;
  care?: CareRecord;
  health?: HealthRecord;
  vaccine?: DailyLogVaccineEvent;
}

interface DailyLogDay {
  date: string;
  summary: DailyLogDaySummary;
  all_day_items: DailyLogAllDayItem[];
  timeline: DailyLogTimelineItem[];
}

interface DailyLogResponse {
  start_date: string;
  end_date: string;
  today: string;
  total_days: number;
  active_days: number;
  range_summary: DailyLogRangeSummary;
  days: DailyLogDay[];
}

export interface DailyLogCalendarMarker {
  date: string;
  has_records: boolean;
  has_scheduled_vaccine: boolean;
}

interface DailyLogCalendarResponse {
  dates: DailyLogCalendarMarker[];
}

interface DailyLogSearchParams {
  readonly mode?: DailyLogMode;
  readonly date?: string;
  readonly from?: string;
  readonly to?: string;
}

export type ResolvedDailyLogState =
  | { readonly mode: 'day'; readonly date: string }
  | { readonly mode: 'range'; readonly start: string; readonly end: string };

interface WeekStripCell {
  readonly dateKey: string;
  readonly weekdayShort: string;
  readonly dayNumber: number;
  readonly isToday: boolean;
  readonly isSelected: boolean;
  readonly disabled: boolean;
}

export interface FilteredDayEvents {
  readonly day: DailyLogDay;
  readonly allDayItems: readonly DailyLogAllDayItem[];
  readonly timeline: readonly DailyLogTimelineItem[];
  readonly totalMatched: number;
}

/** 校验并提取 `/daily` URL 查询参数（保留合法字符串字段，无效值交由状态归一化回退）。 */
export function parseDailyLogSearch(raw: Record<string, unknown>): DailyLogSearchParams {
  const mode = raw.mode === 'day' || raw.mode === 'range' ? raw.mode : undefined;
  const date = typeof raw.date === 'string' && raw.date.trim() ? raw.date.trim() : undefined;
  const from = typeof raw.from === 'string' && raw.from.trim() ? raw.from.trim() : undefined;
  const to = typeof raw.to === 'string' && raw.to.trim() ? raw.to.trim() : undefined;
  return {
    ...(mode ? { mode } : {}),
    ...(date ? { date } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

/** 计算两个合法本地日期键的含首尾自然日天数；任一非法或倒置时返回 null。 */
export function computeInclusiveDaySpan(startKey: string, endKey: string): number | null {
  const start = parseLocalDateKey(startKey);
  const end = parseLocalDateKey(endKey);
  if (!start || !end) return null;
  const diff = differenceInCalendarDays(end, start);
  if (diff < 0) return null;
  return diff + 1;
}

/** 按自然日偏移 YYYY-MM-DD（基于 date-fns 日历步进，安全跨月/跨年/跨夏令时）。 */
export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = parseLocalDateKey(dateKey);
  if (!base) return dateKey;
  return formatLocalDateKey(addDays(base, deltaDays));
}

/** 根据预设天数与宝宝出生日期生成合法闭区间，新生儿阶段起点自动向 birthDate 钳位。 */
export function buildPresetDateRange(
  days: 7 | 14 | 30,
  todayKey: string,
  birthDate?: string,
): { readonly start: string; readonly end: string } {
  const rawStart = shiftDateKey(todayKey, -(days - 1));
  if (birthDate && parseLocalDateKey(birthDate)) {
    if (birthDate > todayKey) {
      return { start: todayKey, end: todayKey };
    }
    if (rawStart < birthDate) {
      return { start: birthDate, end: todayKey };
    }
  }
  return { start: rawStart, end: todayKey };
}

/** 判断当前起止日期是否命中某一个快捷预设范围，否则归类为自定义。 */
export function detectRangePreset(
  startKey: string,
  endKey: string,
  todayKey: string,
  birthDate?: string,
): DailyLogRangePreset {
  for (const option of DAILY_LOG_RANGE_PRESET_OPTIONS) {
    const preset = buildPresetDateRange(option.days, todayKey, birthDate);
    if (preset.start === startKey && preset.end === endKey) {
      return option.value;
    }
  }
  return 'custom';
}

/**
 * 将 URL 查询参数结合当前宝宝出生日期与本地今天归一化为确定态：
 * - 单日模式下若日期非法或早于宝宝出生日期（如切换至更小月龄宝宝），自动复位到今天；
 * - 时间段模式下校验合法区间与 90 天上限，越界或早于出生日期时安全钳位或回退至近 7 天预设。
 */
export function resolveDailyLogRouteState(
  search: DailyLogSearchParams,
  birthDate: string | undefined,
  todayKey: string,
): ResolvedDailyLogState {
  const validBirth = birthDate && parseLocalDateKey(birthDate) ? birthDate : undefined;
  const wantsRange = search.mode === 'range' || (search.mode !== 'day' && Boolean(search.from && search.to));

  if (wantsRange) {
    if (search.from && search.to && parseLocalDateKey(search.from) && parseLocalDateKey(search.to)) {
      let start = search.from;
      const end = search.to;
      if (validBirth && end >= validBirth && start < validBirth) {
        start = validBirth;
      }
      const span = computeInclusiveDaySpan(start, end);
      const validAgainstBirth = !validBirth || end >= validBirth;
      if (span !== null && span <= MAX_DAILY_LOG_SPAN_DAYS && validAgainstBirth) {
        return { mode: 'range', start, end };
      }
    }
    const fallback = buildPresetDateRange(7, todayKey, validBirth);
    return { mode: 'range', start: fallback.start, end: fallback.end };
  }

  if (search.date && parseLocalDateKey(search.date)) {
    if (!validBirth || search.date >= validBirth) {
      return { mode: 'day', date: search.date };
    }
  }
  return { mode: 'day', date: todayKey };
}

/** 生成干净的 `/daily` URL 查询参数（单日看今天时省略参数保持短路径）。 */
export function buildDailyLogSearch(state: ResolvedDailyLogState, todayKey: string): DailyLogSearchParams {
  if (state.mode === 'range') {
    return { mode: 'range', from: state.start, to: state.end };
  }
  if (state.date === todayKey) {
    return {};
  }
  return { date: state.date };
}

/** 生成锚定日期所在自然周（周一至周日）的 7 天周历条单元，出生前日期置为禁用态。 */
export function buildWeekStripDates(
  anchorDateKey: string,
  todayKey: string,
  birthDate?: string,
): readonly WeekStripCell[] {
  const anchor = parseLocalDateKey(anchorDateKey) ?? parseLocalDateKey(todayKey) ?? new Date();
  const monday = startOfWeek(anchor, { weekStartsOn: 1 });
  const validBirth = birthDate && parseLocalDateKey(birthDate) ? birthDate : undefined;

  const cells: WeekStripCell[] = [];
  for (let i = 0; i < 7; i++) {
    const day = addDays(monday, i);
    const key = formatLocalDateKey(day);
    cells.push({
      dateKey: key,
      weekdayShort: WEEKDAY_SHORT_CN[day.getDay()] ?? '',
      dayNumber: day.getDate(),
      isToday: key === todayKey,
      isSelected: key === anchorDateKey,
      disabled: Boolean(validBirth && key < validBirth),
    });
  }
  return cells;
}

/** 计算月历面板（周一为周首，含首尾补齐邻月日期）覆盖的起止自然日区间（最多 42 天）。 */
export function getMonthGridRange(monthDate: Date): { readonly start: string; readonly end: string } {
  const gridStart = startOfWeek(startOfMonth(monthDate), { weekStartsOn: 1 });
  const gridEnd = endOfWeek(endOfMonth(monthDate), { weekStartsOn: 1 });
  return {
    start: formatLocalDateKey(gridStart),
    end: formatLocalDateKey(gridEnd),
  };
}

/** 切换多选分类筛选胶囊：空数组代表「全部」；选中全部 5 类或取消最后一项时自动归位为「全部」。 */
export function toggleDailyLogFilter(
  selected: readonly DailyLogFilterCategory[],
  target: 'all' | DailyLogFilterCategory,
): DailyLogFilterCategory[] {
  if (target === 'all') {
    return [];
  }
  const exists = selected.includes(target);
  const next = exists ? selected.filter((item) => item !== target) : [...selected, target];
  if (next.length === 0 || next.length === DAILY_LOG_FILTER_OPTIONS.length) {
    return [];
  }
  return next;
}

function timelineItemMatchesFilter(
  item: DailyLogTimelineItem,
  selectedSet: ReadonlySet<DailyLogFilterCategory>,
): boolean {
  if (selectedSet.size === 0) return true;
  if (item.kind === 'vaccine') {
    return selectedSet.has('growth_vaccine');
  }
  return selectedSet.has(item.kind);
}

/** 按已选分类集合与正/倒序过滤单日事件，始终原样保留 `day.summary` 完整口径。 */
export function filterDayEvents(
  day: DailyLogDay,
  selectedCategories: readonly DailyLogFilterCategory[],
  sortOrder: DailyLogSortOrder,
): FilteredDayEvents {
  const selectedSet = new Set<DailyLogFilterCategory>(selectedCategories);
  const includeAllDay = selectedSet.size === 0 || selectedSet.has('growth_vaccine');
  const allDayItems = includeAllDay ? day.all_day_items : [];
  const filteredTimeline = day.timeline.filter((item) => timelineItemMatchesFilter(item, selectedSet));
  const timeline = sortOrder === 'desc' ? [...filteredTimeline].reverse() : filteredTimeline;

  return {
    day,
    allDayItems,
    timeline,
    totalMatched: allDayItems.length + timeline.length,
  };
}

/** 过滤多日列表：启用分类筛选时自动隐藏零命中日期，便于家长在长时段内直达目标日期。 */
export function filterRangeDays(
  days: readonly DailyLogDay[],
  selectedCategories: readonly DailyLogFilterCategory[],
  sortOrder: DailyLogSortOrder,
): FilteredDayEvents[] {
  const filtered = days.map((day) => filterDayEvents(day, selectedCategories, sortOrder));
  if (selectedCategories.length === 0) {
    return filtered;
  }
  return filtered.filter((entry) => entry.totalMatched > 0);
}

/** 多天视图自动展开判定：跨度 <= 3 天或筛选后总事件数 <= 20 条时默认展开，否则默认以紧凑摘要卡收起。 */
export function shouldAutoExpandRangeDays(totalDays: number, totalFilteredItems: number): boolean {
  return totalDays <= AUTO_EXPAND_MAX_DAYS || totalFilteredItems <= AUTO_EXPAND_MAX_ITEMS;
}

/** 生成睡眠条目的时间区间与跨午夜分段时长说明（与当日睡眠小计口径一致）。 */
export function formatSleepSpanDetail(span: DailyLogSleepSpan): {
  readonly timeDisplay: string;
  readonly title: string;
  readonly subtitle: string;
} {
  const startClock = formatLocalTimeFromISO(span.record.started_at);
  const endClock = formatLocalTimeFromISO(span.record.ended_at);
  const dayText = formatDurationMin(span.day_minutes);
  const totalText = formatDurationMin(span.record.duration_min);

  if (span.starts_prev) {
    return {
      timeDisplay: '延续',
      title: `当日 ${dayText}`,
      subtitle: `延续前日 ${startClock} → ${endClock} · 共 ${totalText}`,
    };
  }
  if (span.ends_next) {
    return {
      timeDisplay: startClock,
      title: `当日 ${dayText}`,
      subtitle: `${startClock} → 次日 ${endClock} · 共 ${totalText}`,
    };
  }
  return {
    timeDisplay: startClock,
    title: totalText,
    subtitle: `${startClock} → ${endClock}`,
  };
}

/** 判定既有记录备注是否需要折行并提供点击展开/收起交互。 */
export function shouldClampNote(note: string): boolean {
  const trimmed = note.trim();
  return trimmed.length > 48 || trimmed.includes('\n');
}

/** 格式化指定日期（YYYY-MM-DD）的中文日期标题。 */
export function formatDailyDateHeading(dateKey: string, todayKey: string): string {
  const parsed = parseLocalDateKey(dateKey);
  if (!parsed) return dateKey;
  const sameYear = dateKey.slice(0, 4) === todayKey.slice(0, 4);
  const datePart = format(parsed, sameYear ? 'M月d日' : 'yyyy年M月d日', { locale: zhCN });
  const weekday = format(parsed, 'EEEE', { locale: zhCN });
  if (dateKey === todayKey) {
    return `今天 · ${datePart} ${weekday}`;
  }
  const yesterdayKey = shiftDateKey(todayKey, -1);
  if (dateKey === yesterdayKey) {
    return `昨天 · ${datePart} ${weekday}`;
  }
  return `${datePart} ${weekday}`;
}

/** 计算宝宝在指定日期（历史/今天/未来）的月龄展示文案。 */
export function formatDailyBabyAge(birthDate: string | undefined, targetDateKey: string, todayKey: string): string {
  if (!birthDate) return '';
  const target = parseLocalDateKey(targetDateKey);
  if (!target) return '';
  if (targetDateKey < birthDate) return '';
  if (targetDateKey === birthDate) {
    return targetDateKey === todayKey ? '出生第 1 天' : '出生当天';
  }
  return formatBabyAge(birthDate, target).ageLabel;
}

/** 查询指定自然日区间内的每日日志完整数据与时段概览。 */
export function useDailyLogQuery(startDate: string, endDate: string, enabled = true) {
  return useBabyQuery<DailyLogResponse>({
    queryKey: (babyId) => [...babyDailyLogQueryKey(babyId), 'entries', startDate, endDate] as const,
    queryFn: (babyId, signal) =>
      babyApiRequest<DailyLogResponse>(babyId, '/daily-log', {
        tz: true,
        query: { start: startDate, end: endDate },
        signal,
      }),
    enabled: enabled && Boolean(startDate && endDate),
    staleTime: 30_000,
  });
}

/** 查询周历条或月历面板覆盖区间内的有记录与预约疫苗圆点标记。 */
export function useDailyLogCalendarQuery(startDate: string, endDate: string, enabled = true) {
  return useBabyQuery<DailyLogCalendarResponse>({
    queryKey: (babyId) => [...babyDailyLogQueryKey(babyId), 'calendar', startDate, endDate] as const,
    queryFn: (babyId, signal) =>
      babyApiRequest<DailyLogCalendarResponse>(babyId, '/daily-log/calendar', {
        tz: true,
        query: { start: startDate, end: endDate },
        signal,
      }),
    enabled: enabled && Boolean(startDate && endDate),
    staleTime: 60_000,
  });
}
