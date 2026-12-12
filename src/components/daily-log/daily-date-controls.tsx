import { format } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, XIcon } from 'lucide-react';
import { type ComponentProps, createContext, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { DayButton, Matcher } from 'react-day-picker';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { QuickChip, SegmentedControl } from '@/components/ui/choice-controls';
import { DatePicker } from '@/components/ui/date-picker';
import { Drawer, DrawerClose, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer';
import { Field, FieldLabel } from '@/components/ui/field';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  buildPresetDateRange,
  buildWeekStripDates,
  computeInclusiveDaySpan,
  DAILY_LOG_RANGE_PRESET_OPTIONS,
  type DailyLogCalendarMarker,
  type DailyLogMode,
  type DailyLogRangePreset,
  detectRangePreset,
  getMonthGridRange,
  MAX_DAILY_LOG_SPAN_DAYS,
  shiftDateKey,
  useDailyLogCalendarQuery,
} from '@/lib/daily-log';
import { formatLocalDateKey, parseLocalDateKey } from '@/lib/time';
import { cn } from '@/lib/utils';

type MarkerLookup = ReadonlyMap<string, DailyLogCalendarMarker>;

const EMPTY_MARKERS: MarkerLookup = new Map();
const CalendarMarkersContext = createContext<MarkerLookup>(EMPTY_MARKERS);

function buildMarkerLookup(dates?: readonly DailyLogCalendarMarker[]): MarkerLookup {
  if (!dates || dates.length === 0) return EMPTY_MARKERS;
  const map = new Map<string, DailyLogCalendarMarker>();
  for (const item of dates) {
    map.set(item.date, item);
  }
  return map;
}

function CalendarMarkerDots({
  marker,
  selected,
  dotSizeClass,
}: {
  readonly marker: DailyLogCalendarMarker | undefined;
  readonly selected: boolean;
  readonly dotSizeClass: 'size-1' | 'size-1.5';
}) {
  return (
    <span className="flex h-1.5 items-center justify-center gap-0.5" aria-hidden="true">
      {marker?.has_records ? (
        <span className={cn(dotSizeClass, 'rounded-full', selected ? 'bg-primary-foreground' : 'bg-primary')} />
      ) : null}
      {marker?.has_scheduled_vaccine ? (
        <span className={cn(dotSizeClass, 'rounded-full', selected ? 'bg-primary-foreground/80' : 'bg-info')} />
      ) : null}
    </span>
  );
}

const MODE_OPTIONS: ReadonlyArray<{ readonly value: DailyLogMode; readonly label: string }> = [
  { value: 'day', label: '按日查看' },
  { value: 'range', label: '时间段' },
];

const MARKED_DAY_BUTTON_CLASS = cn(
  'relative isolate z-10 flex aspect-square size-auto w-full min-w-(--cell-size) flex-col items-center justify-center gap-0.5 border-0 leading-none font-normal tabular-nums',
  'group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:border-ring group-data-[focused=true]/day:ring-3 group-data-[focused=true]/day:ring-ring/25',
  'data-[selected-single=true]:bg-primary data-[selected-single=true]:font-medium data-[selected-single=true]:text-primary-foreground data-[selected-single=true]:hover:bg-primary/90 data-[selected-single=true]:hover:text-primary-foreground',
);

function DailyCalendarDayButton({ className, day, modifiers, children, ...props }: ComponentProps<typeof DayButton>) {
  const ref = useRef<HTMLButtonElement>(null);
  const markers = useContext(CalendarMarkersContext);

  useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);

  const dateKey = formatLocalDateKey(day.date);
  const marker = markers.get(dateKey);
  const isSelected = Boolean(modifiers.selected);

  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon"
      data-day={dateKey}
      data-selected-single={isSelected}
      className={className ? cn(MARKED_DAY_BUTTON_CLASS, className) : MARKED_DAY_BUTTON_CLASS}
      {...props}
    >
      <span>{children}</span>
      <CalendarMarkerDots marker={marker} selected={isSelected} dotSizeClass="size-1" />
    </Button>
  );
}

// 顶层稳定组件映射，避免日历重渲染时销毁重建 DayButton 节点导致翻月焦点丢失。
const DAILY_CALENDAR_COMPONENTS = {
  DayButton: DailyCalendarDayButton,
} satisfies ComponentProps<typeof Calendar>['components'];

interface MonthCalendarPopoverProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly selectedDate: string;
  readonly todayKey: string;
  readonly birthDate?: string;
  readonly triggerLabel: string;
  readonly onSelectDate: (dateKey: string) => void;
}

function MonthCalendarPicker({
  open,
  onOpenChange,
  selectedDate,
  todayKey,
  birthDate,
  triggerLabel,
  onSelectDate,
}: MonthCalendarPopoverProps) {
  const isMobile = useIsMobile();
  const parsedSelected = useMemo(() => parseLocalDateKey(selectedDate), [selectedDate]);
  const [displayMonth, setDisplayMonth] = useState<Date>(() => {
    const base = parsedSelected ?? new Date();
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });

  useEffect(() => {
    if (!open) return;
    const base = parsedSelected ?? new Date();
    setDisplayMonth(new Date(base.getFullYear(), base.getMonth(), 1));
  }, [open, parsedSelected]);

  const monthRange = useMemo(() => getMonthGridRange(displayMonth), [displayMonth]);
  const calendarQuery = useDailyLogCalendarQuery(monthRange.start, monthRange.end, open);

  const markerMap = useMemo<MarkerLookup>(
    () => buildMarkerLookup(calendarQuery.data?.dates),
    [calendarQuery.data?.dates],
  );

  const disabledMatcher = useMemo<Matcher | undefined>(() => {
    const minDate = birthDate ? parseLocalDateKey(birthDate) : undefined;
    return minDate ? { before: minDate } : undefined;
  }, [birthDate]);

  const { startMonth, endMonth } = useMemo(() => {
    const minDate = birthDate ? parseLocalDateKey(birthDate) : undefined;
    const nowYear = new Date().getFullYear();
    const anchorYear = parsedSelected?.getFullYear() ?? nowYear;
    return {
      startMonth: minDate ? new Date(minDate.getFullYear(), minDate.getMonth(), 1) : new Date(nowYear - 10, 0, 1),
      endMonth: new Date(Math.max(nowYear, anchorYear) + 5, 11, 1),
    };
  }, [birthDate, parsedSelected]);

  const triggerButton = (
    <Button
      type="button"
      variant="ghost"
      aria-label={`选择查看日期，当前 ${triggerLabel}`}
      className="h-10 min-w-0 gap-1.5 rounded-xl px-2.5 text-sm font-semibold text-foreground tabular-nums hover:bg-muted/70 sm:px-3"
    >
      <CalendarDays className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <span className="truncate">{triggerLabel}</span>
      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Button>
  );

  const calendarPanel = (
    <CalendarMarkersContext value={markerMap}>
      <div className="flex flex-col items-center gap-2.5">
        <Calendar
          mode="single"
          selected={parsedSelected}
          month={displayMonth}
          onMonthChange={setDisplayMonth}
          disabled={disabledMatcher}
          startMonth={startMonth}
          endMonth={endMonth}
          captionLayout="dropdown"
          components={DAILY_CALENDAR_COMPONENTS}
          onSelect={(date) => {
            if (date) {
              onSelectDate(formatLocalDateKey(date));
            }
            onOpenChange(false);
          }}
        />
        <div className="flex w-full items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs text-muted-foreground">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
              有记录
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-info" aria-hidden="true" />
              预约疫苗
            </span>
          </div>
          {selectedDate !== todayKey ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-primary hover:text-primary"
              onClick={() => {
                onSelectDate(todayKey);
                onOpenChange(false);
              }}
            >
              回到今天
            </Button>
          ) : null}
        </div>
      </div>
    </CalendarMarkersContext>
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} swipeDirection="down" showSwipeHandle>
        <DrawerTrigger render={triggerButton} />
        <DrawerContent>
          <DrawerHeader className="flex-row items-center justify-between px-5 py-3">
            <DrawerTitle>选择日志日期</DrawerTitle>
            <DrawerClose render={<Button type="button" variant="ghost" size="icon-sm" aria-label="关闭日期选择器" />}>
              <XIcon className="size-4" />
            </DrawerClose>
          </DrawerHeader>
          <div className="px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+1rem)]">{calendarPanel}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={triggerButton} />
      <PopoverContent align="center" className="w-auto p-3">
        {calendarPanel}
      </PopoverContent>
    </Popover>
  );
}

interface DailyDateControlsProps {
  readonly mode: DailyLogMode;
  readonly selectedDate: string;
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly todayKey: string;
  readonly birthDate?: string;
  readonly onModeChange: (mode: DailyLogMode) => void;
  readonly onSelectDate: (dateKey: string) => void;
  readonly onSelectRange: (start: string, end: string) => void;
}

/** 每日日志顶部模式切换、单日吸顶翻页栏、7 天周历条与时间段预设/自定义选择器。 */
export const DailyDateControls = memo(function DailyDateControls({
  mode,
  selectedDate,
  rangeStart,
  rangeEnd,
  todayKey,
  birthDate,
  onModeChange,
  onSelectDate,
  onSelectRange,
}: DailyDateControlsProps) {
  const [calendarOpen, setCalendarOpen] = useState(false);

  // 周历条与月历各自查询覆盖区间内的圆点标记，互不干扰。
  const weekCells = useMemo(
    () => buildWeekStripDates(selectedDate, todayKey, birthDate),
    [selectedDate, todayKey, birthDate],
  );
  const weekStart = weekCells[0]?.dateKey ?? selectedDate;
  const weekEnd = weekCells[weekCells.length - 1]?.dateKey ?? selectedDate;
  const weekCalendarQuery = useDailyLogCalendarQuery(weekStart, weekEnd, mode === 'day');

  const weekMarkers = useMemo<MarkerLookup>(
    () => buildMarkerLookup(weekCalendarQuery.data?.dates),
    [weekCalendarQuery.data?.dates],
  );

  const activePreset = useMemo<DailyLogRangePreset>(
    () => detectRangePreset(rangeStart, rangeEnd, todayKey, birthDate),
    [rangeStart, rangeEnd, todayKey, birthDate],
  );
  const [customExpanded, setCustomExpanded] = useState(activePreset === 'custom');
  const [draftStart, setDraftStart] = useState(rangeStart);
  const [draftEnd, setDraftEnd] = useState(rangeEnd);

  useEffect(() => {
    setDraftStart(rangeStart);
    setDraftEnd(rangeEnd);
    if (activePreset === 'custom') {
      setCustomExpanded(true);
    }
  }, [rangeStart, rangeEnd, activePreset]);

  const draftSpan = computeInclusiveDaySpan(draftStart, draftEnd);
  let customError = '';
  if (draftStart && draftEnd) {
    if (draftSpan === null) {
      customError = '结束日期不能早于开始日期';
    } else if (draftSpan > MAX_DAILY_LOG_SPAN_DAYS) {
      customError = `单次查询时间范围不能超过 ${MAX_DAILY_LOG_SPAN_DAYS} 天`;
    }
  }

  function handleCustomDateChange(nextStart: string, nextEnd: string) {
    setDraftStart(nextStart);
    setDraftEnd(nextEnd);
    const span = computeInclusiveDaySpan(nextStart, nextEnd);
    if (span !== null && span <= MAX_DAILY_LOG_SPAN_DAYS) {
      onSelectRange(nextStart, nextEnd);
    }
  }

  const canGoPrev = !birthDate || selectedDate > birthDate;
  const selectedParsed = parseLocalDateKey(selectedDate);
  const triggerLabel = selectedParsed
    ? format(selectedParsed, selectedDate.slice(0, 4) === todayKey.slice(0, 4) ? 'M月d日 EEE' : 'yyyy年M月d日', {
        locale: zhCN,
      })
    : selectedDate;

  // 返回 Fragment 使单日吸顶翻页栏直接挂在 `/daily` 主滚动列下，避免被子容器截断吸顶作用域。
  return (
    <>
      {/* 顶部标题与双模式切换：移动端同行紧排减少首屏占位 */}
      <div className="flex items-center justify-between gap-2.5">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight text-foreground sm:text-2xl">每日日志</h1>
          <p className="hidden text-xs text-muted-foreground sm:block">
            按日或时间段系统回看宝宝全天照护、成长与接种记录
          </p>
        </div>
        <div className="w-40 shrink-0 sm:w-48">
          <SegmentedControl
            options={MODE_OPTIONS}
            value={mode}
            onChange={onModeChange}
            ariaLabel="日志查看模式"
            columns={2}
          />
        </div>
      </div>

      {mode === 'day' ? (
        <>
          {/* 移动端与桌面端共用的吸顶轻量翻页栏（使用高不透明底色分层以守住移动端 60fps 合成器红线） */}
          <div className="sticky top-[calc(env(safe-area-inset-top)+3.5rem)] z-10 -mx-4 border-y border-border/70 bg-background/95 px-4 py-2 md:top-14 md:-mx-6 md:px-6">
            <div className="flex items-center justify-between gap-2">
              <div
                className={cn(
                  'flex min-w-0 flex-1 items-center gap-1',
                  selectedDate === todayKey ? 'justify-center' : 'justify-start sm:justify-center',
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={!canGoPrev}
                  aria-label="查看前一天"
                  onClick={() => onSelectDate(shiftDateKey(selectedDate, -1))}
                  className="size-10 shrink-0 rounded-xl text-muted-foreground hover:text-foreground"
                >
                  <ChevronLeft className="size-5" />
                </Button>

                <MonthCalendarPicker
                  open={calendarOpen}
                  onOpenChange={setCalendarOpen}
                  selectedDate={selectedDate}
                  todayKey={todayKey}
                  birthDate={birthDate}
                  triggerLabel={triggerLabel}
                  onSelectDate={onSelectDate}
                />

                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="查看后一天"
                  onClick={() => onSelectDate(shiftDateKey(selectedDate, 1))}
                  className="size-10 shrink-0 rounded-xl text-muted-foreground hover:text-foreground"
                >
                  <ChevronRight className="size-5" />
                </Button>
              </div>

              {selectedDate !== todayKey ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="回到今天"
                  onClick={() => onSelectDate(todayKey)}
                  className="h-8 shrink-0 rounded-full border-primary/50 bg-accent px-3 text-xs font-medium text-accent-foreground hover:bg-accent/80 hover:text-accent-foreground sm:h-7"
                >
                  回今天
                </Button>
              ) : null}
            </div>
          </div>

          {/* 随页面自然滚动的紧凑 7 天周历条（点任意一天秒切，带记录/预约双色圆点） */}
          <nav aria-label="本周日期快捷切换" className="grid grid-cols-7 gap-1 sm:gap-1.5">
            {weekCells.map((cell) => {
              const marker = weekMarkers.get(cell.dateKey);
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  disabled={cell.disabled}
                  aria-label={`${cell.dateKey}${cell.isToday ? '（今天）' : ''}${marker?.has_records ? '，有记录' : ''}${marker?.has_scheduled_vaccine ? '，有预约疫苗' : ''}`}
                  aria-pressed={cell.isSelected}
                  onClick={() => onSelectDate(cell.dateKey)}
                  className={cn(
                    'flex min-h-13 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl border px-1 py-1.5 tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-35',
                    cell.isSelected
                      ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                      : cell.isToday
                        ? 'border-primary/45 bg-accent/60 text-foreground hover:bg-accent'
                        : 'border-border/60 bg-card text-foreground hover:border-primary/35 hover:bg-muted/50',
                  )}
                >
                  <span
                    className={cn(
                      'text-xs leading-none',
                      cell.isSelected ? 'text-primary-foreground/85' : 'text-muted-foreground',
                    )}
                  >
                    {cell.weekdayShort}
                  </span>
                  <span className="text-sm leading-tight font-semibold">{cell.dayNumber}</span>
                  <CalendarMarkerDots marker={marker} selected={cell.isSelected} dotSizeClass="size-1.5" />
                </button>
              );
            })}
          </nav>
        </>
      ) : (
        <div className="space-y-3 rounded-2xl border border-border/80 bg-card p-3.5 shadow-2xs sm:p-4">
          <fieldset className="flex flex-wrap items-center gap-1.5 border-0 p-0" aria-label="时间段预设">
            {DAILY_LOG_RANGE_PRESET_OPTIONS.map((opt) => (
              <QuickChip
                key={opt.value}
                variant="outline"
                active={!customExpanded && activePreset === opt.value}
                onClick={() => {
                  setCustomExpanded(false);
                  const next = buildPresetDateRange(opt.days, todayKey, birthDate);
                  setDraftStart(next.start);
                  setDraftEnd(next.end);
                  onSelectRange(next.start, next.end);
                }}
              >
                {opt.label}
              </QuickChip>
            ))}
            <QuickChip
              variant="outline"
              active={customExpanded || activePreset === 'custom'}
              ariaExpanded={customExpanded}
              onClick={() => {
                setCustomExpanded(!customExpanded);
                setDraftStart(rangeStart);
                setDraftEnd(rangeEnd);
              }}
            >
              自定义
            </QuickChip>
          </fieldset>

          {customExpanded ? (
            <div className="space-y-2.5 rounded-xl border border-border/75 bg-muted/25 p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="daily-log-start-date">开始日期</FieldLabel>
                  <DatePicker
                    id="daily-log-start-date"
                    value={draftStart}
                    onChange={(next) => handleCustomDateChange(next, draftEnd)}
                    min={birthDate}
                    ariaLabel="选择日志开始日期"
                    drawerTitle="选择开始日期"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="daily-log-end-date">结束日期</FieldLabel>
                  <DatePicker
                    id="daily-log-end-date"
                    value={draftEnd}
                    onChange={(next) => handleCustomDateChange(draftStart, next)}
                    min={draftStart || birthDate}
                    ariaLabel="选择日志结束日期"
                    drawerTitle="选择结束日期"
                  />
                </Field>
              </div>
              {customError ? (
                <p role="alert" className="text-xs font-medium text-destructive">
                  {customError}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground tabular-nums">
                  {draftSpan !== null
                    ? `已选共 ${draftSpan} 天（单次最长支持 ${MAX_DAILY_LOG_SPAN_DAYS} 天）`
                    : `单次自定义查询最长支持 ${MAX_DAILY_LOG_SPAN_DAYS} 天`}
                </p>
              )}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
});
