import { parseISO, subMinutes } from 'date-fns';
import { CalendarClock, ChevronDown, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DateTimeInputRow } from '@/components/date-time-input-row';
import { QuickChip } from '@/components/ui/choice-controls';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { TimeSuggestion } from '@/lib/records';
import { formatLocalDateKey, shiftLocalDateTimeByMinutes, splitLocalDateTime } from '@/lib/time';
import { cn } from '@/lib/utils';

const TIME_OFFSETS = [
  { label: '刚刚', minutes: 0 },
  { label: '15 分钟前', minutes: 15 },
  { label: '30 分钟前', minutes: 30 },
  { label: '1 小时前', minutes: 60 },
] as const;

const RELATIVE_STEPPERS = [
  { label: '-1小时', minutes: -60 },
  { label: '-15分', minutes: -15 },
  { label: '+15分', minutes: 15 },
  { label: '+1小时', minutes: 60 },
] as const;

interface TimeOffsetPickerProps {
  readonly dateStr: string;
  readonly timeStr: string;
  readonly maxDate: string;
  /** 基于历史习惯钟点或稳定间隔生成的预测时间胶囊（仅普通实时新建态传入，最多 2 个）。 */
  readonly timeSuggestions?: readonly TimeSuggestion[];
  /** 编辑、再记一笔或从历史日期分组点入等锚定场景启用相对所选时间的微调胶囊；新建态改到非今天日期也会自动切换。 */
  readonly anchored?: boolean;
  /** 编辑或历史锚定场景下默认展开完整日期时间选择器；新建态默认收起以缩短抽屉首屏高度。 */
  readonly defaultExpanded?: boolean;
  /** 抽屉重新打开或切换记录目标时变化的复位键，确保上次手动展开态不残留。 */
  readonly resetKey?: string;
  readonly disabled?: boolean;
  readonly onChange: (nextDate: string, nextTime: string) => void;
}

function formatCompactDateTimeLabel(dateStr: string, timeStr: string): string {
  const todayKey = formatLocalDateKey(new Date());
  const timePart = timeStr || '--:--';
  if (!dateStr || dateStr === todayKey) {
    return `今天 ${timePart}`;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return `${dateStr} ${timePart}`;
  const currentYear = new Date().getFullYear();
  return y === currentYear ? `${m}月${d}日 ${timePart}` : `${y}年${m}月${d}日 ${timePart}`;
}

function resolveSuggestionChip(item: TimeSuggestion, todayKey: string) {
  const parsed = parseISO(item.recorded_at);
  if (Number.isNaN(parsed.getTime())) return null;
  const parts = splitLocalDateTime(parsed);
  const timeLabel = parts.date === todayKey ? parts.time : `昨天 ${parts.time}`;
  const sourceDesc = item.source === 'interval' ? '按规律间隔推算' : '按习惯时段推算';
  return {
    key: `${item.recorded_at}-${item.source}`,
    date: parts.date,
    time: parts.time,
    display: `${timeLabel} · ${item.label}`,
    ariaLabel: `${sourceDesc}：${timeLabel}（${item.label}）`,
  };
}

/**
 * 渐进披露式记录时间选择器：
 * - 普通新建且日期为今天：单行展示摘要、面向当下的偏移胶囊及最多 2 个历史预测时间胶囊，点击「自选时间」展开完整日期时间选择器；
 * - 历史/锚定场景（编辑、再记一笔、历史日期分组进入或手动切换到非今天日期）：切换为围绕当前所选时间的微调胶囊
 *   （-1小时 / -15分 / +15分 / +1小时，超当前时刻置灰禁用）并在标题栏提供一键「设为现在」。
 */
export function TimeOffsetPicker({
  dateStr,
  timeStr,
  maxDate,
  timeSuggestions,
  anchored = false,
  defaultExpanded = false,
  resetKey,
  disabled = false,
  onChange,
}: TimeOffsetPickerProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const todayKey = maxDate || formatLocalDateKey(new Date(nowMs));
  const isRelativeStepperMode = anchored || (Boolean(dateStr) && dateStr !== todayKey);

  useEffect(() => {
    // 借 resetKey 变更显式重置折叠区展开态并校准时钟，避免切换抽屉意图或重开后残留上次展开态或旧时刻。
    void resetKey;
    setExpanded(defaultExpanded);
    setNowMs(Date.now());
  }, [defaultExpanded, resetKey]);

  useEffect(() => {
    if (!isRelativeStepperMode) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [isRelativeStepperMode]);

  function applyOffset(minutesAgo: number) {
    const now = new Date();
    setNowMs(now.getTime());
    const dt = splitLocalDateTime(subMinutes(now, minutesAgo));
    onChange(dt.date, dt.time);
  }

  function applyRelativeStep(deltaMinutes: number) {
    const currentNowMs = Date.now();
    setNowMs(currentNowMs);
    const shifted = shiftLocalDateTimeByMinutes(dateStr, timeStr, deltaMinutes);
    if (!shifted) return;
    if (deltaMinutes > 0 && shifted.timestampMs > currentNowMs) return;
    onChange(shifted.date, shifted.time);
  }

  const suggestionChips =
    !isRelativeStepperMode && timeSuggestions && timeSuggestions.length > 0
      ? timeSuggestions
          .slice(0, 2)
          .map((item) => resolveSuggestionChip(item, todayKey))
          .filter((chip): chip is NonNullable<typeof chip> => chip !== null)
      : [];

  return (
    <Collapsible
      open={expanded}
      onOpenChange={(next) => {
        if (disabled) return;
        setExpanded(next);
      }}
      className="space-y-2 rounded-2xl border border-border/75 bg-muted/20 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-foreground">
          <CalendarClock className="size-3.5 shrink-0 text-primary" aria-hidden="true" strokeWidth={1.8} />
          <span className="shrink-0">记录时间</span>
          <span className="rounded-md bg-background/85 px-1.5 py-0.5 text-xs font-semibold text-foreground tabular-nums ring-1 ring-border/70">
            {formatCompactDateTimeLabel(dateStr, timeStr)}
          </span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {isRelativeStepperMode ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => applyOffset(0)}
              className="inline-flex h-7 cursor-pointer items-center rounded-full px-1.5 text-xs font-medium text-primary transition-colors hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            >
              设为现在
            </button>
          ) : null}

          <CollapsibleTrigger
            disabled={disabled}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              expanded
                ? 'border-primary/45 bg-accent/70 text-accent-foreground'
                : 'border-border/80 bg-background/70 text-muted-foreground hover:border-primary/40 hover:text-foreground',
            )}
          >
            <span>{expanded ? '收起' : isRelativeStepperMode ? '自选' : '自选时间'}</span>
            <ChevronDown className="size-3.5 transition-transform duration-200 group-data-panel-open/collapsible-trigger:rotate-180" />
          </CollapsibleTrigger>
        </div>
      </div>

      {isRelativeStepperMode ? (
        <div className="flex flex-wrap gap-1.5">
          {RELATIVE_STEPPERS.map((item) => {
            const shifted = shiftLocalDateTimeByMinutes(dateStr, timeStr, item.minutes);
            const isDisabled = disabled || shifted === null || (item.minutes > 0 && shifted.timestampMs > nowMs);
            return (
              <QuickChip
                key={item.label}
                variant="outline"
                disabled={isDisabled}
                onClick={() => applyRelativeStep(item.minutes)}
              >
                {item.label}
              </QuickChip>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {suggestionChips.map((chip) => {
            const active = dateStr === chip.date && timeStr === chip.time;
            return (
              <QuickChip
                key={chip.key}
                tone="primary"
                variant="outline"
                active={active}
                disabled={disabled}
                ariaLabel={chip.ariaLabel}
                onClick={() => onChange(chip.date, chip.time)}
                className={cn(!active && 'border-primary/45 bg-accent/45 text-accent-foreground hover:bg-accent/80')}
              >
                <Sparkles className="mr-1 size-3 shrink-0" aria-hidden="true" />
                <span>{chip.display}</span>
              </QuickChip>
            );
          })}
          {TIME_OFFSETS.map((item) => (
            <QuickChip key={item.label} variant="outline" disabled={disabled} onClick={() => applyOffset(item.minutes)}>
              {item.label}
            </QuickChip>
          ))}
        </div>
      )}

      <CollapsibleContent>
        <div className="border-t border-border/60 pt-2.5">
          <DateTimeInputRow
            dateValue={dateStr}
            timeValue={timeStr}
            maxDate={maxDate}
            disabled={disabled}
            dateAriaLabel="记录日期"
            timeAriaLabel="记录时间"
            onDateChange={(nextDate) => onChange(nextDate, timeStr)}
            onTimeChange={(nextTime) => onChange(dateStr, nextTime)}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
