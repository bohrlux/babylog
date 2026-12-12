import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { AlertCircle, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LittleMoments } from '@/components/brand/little-moments';
import { DailyDateControls } from '@/components/daily-log/daily-date-controls';
import { AllDayEventsStrip, TimelineEventList } from '@/components/daily-log/daily-event-timeline';
import { DailyFilterBar } from '@/components/daily-log/daily-filter-bar';
import { DailyRangeDayCard } from '@/components/daily-log/daily-range-day-card';
import { DaySummaryCard, RangeSummaryCard } from '@/components/daily-log/daily-summary-cards';
import { Button } from '@/components/ui/button';
import { Empty, EmptyActions, EmptyDescription, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { useActiveBaby } from '@/lib/baby';
import {
  buildDailyLogSearch,
  buildPresetDateRange,
  type DailyLogFilterCategory,
  type DailyLogMode,
  type DailyLogSortOrder,
  filterDayEvents,
  filterRangeDays,
  formatDailyDateHeading,
  parseDailyLogSearch,
  type ResolvedDailyLogState,
  resolveDailyLogRouteState,
  shouldAutoExpandRangeDays,
  toggleDailyLogFilter,
  useDailyLogQuery,
} from '@/lib/daily-log';
import { formatLocalDateKey } from '@/lib/time';

export const Route = createFileRoute('/_app/daily')({
  validateSearch: (search) => parseDailyLogSearch(search),
  component: DailyLogPage,
});

function DailyLogSkeleton({ isRange }: { readonly isRange: boolean }) {
  return (
    <div className="space-y-4">
      <Skeleton className="h-28 w-full rounded-2xl" />
      {isRange ? (
        <div className="space-y-2.5">
          <Skeleton className="h-20 w-full rounded-2xl" />
          <Skeleton className="h-20 w-full rounded-2xl" />
          <Skeleton className="h-20 w-full rounded-2xl" />
        </div>
      ) : (
        <div className="space-y-2.5">
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
        </div>
      )}
    </div>
  );
}

function DailyLogPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { activeBaby } = useActiveBaby();
  const birthDate = activeBaby?.birth_date;

  const localTodayKey = formatLocalDateKey(new Date());
  const resolved = useMemo<ResolvedDailyLogState>(
    () => resolveDailyLogRouteState(search, birthDate, localTodayKey),
    [search, birthDate, localTodayKey],
  );

  // URL 携带越界或切娃前旧日期时，静默规范化地址栏参数避免刷新或返回反复撞上非法日期。
  useEffect(() => {
    const normalized = buildDailyLogSearch(resolved, localTodayKey);
    const same =
      (search.mode ?? undefined) === (normalized.mode ?? undefined) &&
      (search.date ?? undefined) === (normalized.date ?? undefined) &&
      (search.from ?? undefined) === (normalized.from ?? undefined) &&
      (search.to ?? undefined) === (normalized.to ?? undefined);
    if (!same) {
      void navigate({ search: normalized, replace: true });
    }
  }, [resolved, localTodayKey, search.mode, search.date, search.from, search.to, navigate]);

  const queryStart = resolved.mode === 'day' ? resolved.date : resolved.start;
  const queryEnd = resolved.mode === 'day' ? resolved.date : resolved.end;
  const dailyLogQuery = useDailyLogQuery(queryStart, queryEnd);

  const serverTodayKey = dailyLogQuery.data?.today ?? localTodayKey;
  const [selectedCategories, setSelectedCategories] = useState<DailyLogFilterCategory[]>([]);
  const [sortOrder, setSortOrder] = useState<DailyLogSortOrder>('asc');
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});

  // 切换查询区间或筛选条件时重置单日手动展开覆写，使自动展开阈值规则保持直观一致。
  useEffect(() => {
    setExpandedOverrides({});
  }, [queryStart, queryEnd, selectedCategories]);

  const handleModeChange = useCallback(
    (nextMode: DailyLogMode) => {
      if (nextMode === 'day') {
        const targetDate = resolved.mode === 'day' ? resolved.date : serverTodayKey;
        void navigate({ search: buildDailyLogSearch({ mode: 'day', date: targetDate }, localTodayKey) });
        return;
      }
      const preset = buildPresetDateRange(7, serverTodayKey, birthDate);
      void navigate({
        search: buildDailyLogSearch({ mode: 'range', start: preset.start, end: preset.end }, localTodayKey),
      });
    },
    [resolved, serverTodayKey, localTodayKey, birthDate, navigate],
  );

  const handleSelectDate = useCallback(
    (dateKey: string) => {
      void navigate({ search: buildDailyLogSearch({ mode: 'day', date: dateKey }, localTodayKey) });
    },
    [localTodayKey, navigate],
  );

  const handleSelectRange = useCallback(
    (start: string, end: string) => {
      void navigate({ search: buildDailyLogSearch({ mode: 'range', start, end }, localTodayKey) });
    },
    [localTodayKey, navigate],
  );

  const handleToggleCategory = useCallback((target: 'all' | DailyLogFilterCategory) => {
    setSelectedCategories((prev) => toggleDailyLogFilter(prev, target));
  }, []);

  const handleToggleSortOrder = useCallback(() => {
    setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
  }, []);

  const data = dailyLogQuery.data;
  const singleDay = resolved.mode === 'day' ? data?.days[0] : undefined;
  const filteredSingleDay = useMemo(
    () => (singleDay ? filterDayEvents(singleDay, selectedCategories, sortOrder) : null),
    [singleDay, selectedCategories, sortOrder],
  );

  const filteredRangeDays = useMemo(
    () => (resolved.mode === 'range' && data ? filterRangeDays(data.days, selectedCategories, sortOrder) : []),
    [resolved.mode, data, selectedCategories, sortOrder],
  );

  const totalRangeFilteredItems = useMemo(
    () => filteredRangeDays.reduce((acc, entry) => acc + entry.totalMatched, 0),
    [filteredRangeDays],
  );

  const defaultRangeExpanded = useMemo(
    () => shouldAutoExpandRangeDays(data?.total_days ?? 0, totalRangeFilteredItems),
    [data?.total_days, totalRangeFilteredItems],
  );

  const handleToggleRangeDayCard = useCallback(
    (dateKey: string) => {
      setExpandedOverrides((prev) => {
        const effective = prev[dateKey] ?? defaultRangeExpanded;
        return { ...prev, [dateKey]: !effective };
      });
    },
    [defaultRangeExpanded],
  );

  const selectedDate = resolved.mode === 'day' ? resolved.date : serverTodayKey;
  const defaultRange = useMemo(() => buildPresetDateRange(7, serverTodayKey, birthDate), [serverTodayKey, birthDate]);
  const rangeStart = resolved.mode === 'range' ? resolved.start : defaultRange.start;
  const rangeEnd = resolved.mode === 'range' ? resolved.end : defaultRange.end;

  return (
    <div className="flex flex-col gap-3.5 sm:gap-4">
      <DailyDateControls
        mode={resolved.mode}
        selectedDate={selectedDate}
        rangeStart={rangeStart}
        rangeEnd={rangeEnd}
        todayKey={serverTodayKey}
        birthDate={birthDate}
        onModeChange={handleModeChange}
        onSelectDate={handleSelectDate}
        onSelectRange={handleSelectRange}
      />

      <DailyFilterBar
        selectedCategories={selectedCategories}
        sortOrder={sortOrder}
        onToggleCategory={handleToggleCategory}
        onToggleSortOrder={handleToggleSortOrder}
      />

      {dailyLogQuery.isLoading ? (
        <DailyLogSkeleton isRange={resolved.mode === 'range'} />
      ) : dailyLogQuery.isError ? (
        <Empty className="border-solid bg-card shadow-2xs">
          <EmptyMedia>
            <span className="flex size-11 items-center justify-center rounded-2xl bg-destructive-soft text-destructive-soft-foreground">
              <AlertCircle className="size-5" />
            </span>
          </EmptyMedia>
          <EmptyTitle>每日日志加载失败</EmptyTitle>
          <EmptyDescription>
            {dailyLogQuery.error instanceof Error ? dailyLogQuery.error.message : '暂时无法读取日志，请稍后重试。'}
          </EmptyDescription>
          <EmptyActions>
            <Button variant="outline" onClick={() => void dailyLogQuery.refetch()}>
              <RotateCw className="size-4" />
              重新加载
            </Button>
          </EmptyActions>
        </Empty>
      ) : resolved.mode === 'day' ? (
        filteredSingleDay ? (
          <div className="space-y-4">
            <DaySummaryCard
              dateKey={filteredSingleDay.day.date}
              todayKey={serverTodayKey}
              birthDate={birthDate}
              summary={filteredSingleDay.day.summary}
            />

            {filteredSingleDay.totalMatched === 0 ? (
              <Empty className="border-solid bg-card py-10 shadow-2xs">
                <EmptyMedia>
                  <LittleMoments className="h-24 w-28" />
                </EmptyMedia>
                <EmptyTitle>当前筛选下暂无事件</EmptyTitle>
                <EmptyDescription>当天有其他分类的照护记录，切换为「全部」可查看完整时间轴。</EmptyDescription>
                <EmptyActions>
                  <Button variant="outline" size="sm" onClick={() => setSelectedCategories([])}>
                    显示全部分类
                  </Button>
                </EmptyActions>
              </Empty>
            ) : (
              <div className="space-y-4">
                <AllDayEventsStrip items={filteredSingleDay.allDayItems} />
                <TimelineEventList items={filteredSingleDay.timeline} />
              </div>
            )}
          </div>
        ) : (
          <Empty className="border-solid bg-card py-10 shadow-2xs">
            <EmptyMedia>
              <LittleMoments className="h-24 w-28" />
            </EmptyMedia>
            <EmptyTitle>{formatDailyDateHeading(resolved.date, serverTodayKey)} 暂无记录</EmptyTitle>
            <EmptyDescription>
              这一天还没有照护、成长或接种记录，可点上方周历条或日历查看带圆点的日期。
            </EmptyDescription>
            {resolved.date !== serverTodayKey ? (
              <EmptyActions>
                <Button variant="outline" size="sm" onClick={() => handleSelectDate(serverTodayKey)}>
                  回到今天
                </Button>
              </EmptyActions>
            ) : null}
          </Empty>
        )
      ) : data && data.active_days > 0 ? (
        <div className="space-y-4">
          <RangeSummaryCard
            startDate={data.start_date}
            endDate={data.end_date}
            totalDays={data.total_days}
            activeDays={data.active_days}
            summary={data.range_summary}
          />

          {filteredRangeDays.length === 0 ? (
            <Empty className="border-solid bg-card py-10 shadow-2xs">
              <EmptyMedia>
                <LittleMoments className="h-24 w-28" />
              </EmptyMedia>
              <EmptyTitle>所选分类在此时段内暂无记录</EmptyTitle>
              <EmptyDescription>
                此时段共有 {data.active_days} 天含其他类别记录，可切换为「全部」浏览。
              </EmptyDescription>
              <EmptyActions>
                <Button variant="outline" size="sm" onClick={() => setSelectedCategories([])}>
                  显示全部分类
                </Button>
              </EmptyActions>
            </Empty>
          ) : (
            <div className="space-y-3">
              {filteredRangeDays.map((entry) => {
                const expanded = expandedOverrides[entry.day.date] ?? defaultRangeExpanded;
                return (
                  <DailyRangeDayCard
                    key={entry.day.date}
                    entry={entry}
                    todayKey={serverTodayKey}
                    birthDate={birthDate}
                    expanded={expanded}
                    onToggleExpand={handleToggleRangeDayCard}
                    onOpenSingleDay={handleSelectDate}
                  />
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <Empty className="border-solid bg-card py-10 shadow-2xs">
          <EmptyMedia>
            <LittleMoments className="h-24 w-28" />
          </EmptyMedia>
          <EmptyTitle>所选时段内暂无记录</EmptyTitle>
          <EmptyDescription>
            {queryStart} 至 {queryEnd} 期间没有照护、成长或接种记录，可以扩大时间范围再看看。
          </EmptyDescription>
        </Empty>
      )}
    </div>
  );
}
