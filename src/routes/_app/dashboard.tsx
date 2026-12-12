import { createFileRoute, Link } from '@tanstack/react-router';
import { format } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import { AlertCircle, ArrowUpRight, ClipboardList, PlusIcon, RotateCw, Zap } from 'lucide-react';
import { memo, useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { BreastfeedingTimerCard } from '@/components/breastfeeding/timer-card';
import { CareRhythmBarChart, ChartCard, ChartTooltipCard, ChartTooltipRow } from '@/components/chart-card';
import { DashboardHero } from '@/components/dashboard/dashboard-hero';
import {
  DashboardGrowthCard,
  DashboardVaccineBanner,
  DashboardVaccineCard,
  PostVaccineTempCueBar,
} from '@/components/dashboard/growth-immunity-section';
import { EntryGuardDialog } from '@/components/entry-guard/entry-guard-dialog';
import { LiveSleepCard } from '@/components/live-sleep-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { WakeWindowBanner } from '@/components/wake-window-banner';
import { useOneTapRecord } from '@/hooks/use-one-tap-record';
import { type BabyProfile, useActiveBaby } from '@/lib/baby';
import { RECORD_CATEGORY_META } from '@/lib/categories';
import {
  buildDashboardKpiCards,
  buildDashboardOneTapPresets,
  computeWakeWindowStatus,
  type DashboardSummary,
  type DashboardTrends,
  type DashboardTrendTab,
  findRecentCompletedVaccineForTempCue,
  selectDashboardVaccineAlert,
  selectTrendView,
  useDashboardSummaryQuery,
  useDashboardTrendsQuery,
} from '@/lib/dashboard';
import { useLiveSleepQuery } from '@/lib/live-sleep';
import { useSmartDefaultsQuery } from '@/lib/records';
import { useRemindersQuery } from '@/lib/reminders';
import { formatDurationMin } from '@/lib/time';
import { cn } from '@/lib/utils';
import { useVaccinesOverviewQuery, VACCINE_OVERVIEW_STALE_MS } from '@/lib/vaccines';
import { useOverlayStore } from '@/stores/overlays';

export const Route = createFileRoute('/_app/dashboard')({
  component: DashboardPage,
});

type DailyTrendPoint = DashboardTrends['daily'][number];

const TREND_CHART_MARGIN = { top: 8, right: 8, left: -16, bottom: 0 };

const trendChartConfig: ChartConfig = {
  feeding_ml: {
    label: '每日奶量',
    color: 'var(--feeding)',
  },
  direct_breast_min: {
    label: '每日亲喂',
    color: 'var(--feeding)',
  },
  sleep_hours: {
    label: '每日睡眠',
    color: 'var(--sleep)',
  },
};

// 共享分钟级时钟源：仅订阅 Hero 问候与今日概览「距上次」卡片，避免每分钟刷新触发整页与 Recharts 重绘。
let minuteClockNow = new Date();
let minuteClockBucket = Math.floor(minuteClockNow.getTime() / 60_000);
const minuteClockListeners = new Set<() => void>();
let minuteClockTimer: number | null = null;

function refreshMinuteClockIfNeeded(): Date {
  const nowMs = Date.now();
  const nextBucket = Math.floor(nowMs / 60_000);
  if (nextBucket !== minuteClockBucket) {
    minuteClockNow = new Date(nowMs);
    minuteClockBucket = nextBucket;
  }
  return minuteClockNow;
}

function subscribeMinuteClock(listener: () => void): () => void {
  if (minuteClockListeners.size === 0 && typeof window !== 'undefined') {
    refreshMinuteClockIfNeeded();
    minuteClockTimer = window.setInterval(() => {
      minuteClockNow = new Date();
      minuteClockBucket = Math.floor(minuteClockNow.getTime() / 60_000);
      for (const cb of minuteClockListeners) cb();
    }, 60_000);
  }
  minuteClockListeners.add(listener);
  return () => {
    minuteClockListeners.delete(listener);
    if (minuteClockListeners.size === 0 && minuteClockTimer !== null) {
      window.clearInterval(minuteClockTimer);
      minuteClockTimer = null;
    }
  };
}

function getMinuteClockSnapshot(): Date {
  // 离开页面停表后再返回时，同一分钟内保持引用稳定，跨分钟则首帧即返回最新时刻避免旧值闪烁。
  return refreshMinuteClockIfNeeded();
}

function useMinuteClock(): Date {
  return useSyncExternalStore(subscribeMinuteClock, getMinuteClockSnapshot, getMinuteClockSnapshot);
}

const DashboardHeroSection = memo(function DashboardHeroSection({
  baby,
}: {
  readonly baby: BabyProfile | null | undefined;
}) {
  const now = useMinuteClock();
  const todayLabel = format(now, 'M月d日 · EEEE', { locale: zhCN });
  return <DashboardHero now={now} todayLabel={todayLabel} baby={baby} />;
});

const DashboardWakeWindowSection = memo(function DashboardWakeWindowSection({
  lastSleepEndedAt,
  birthDate,
  isSleeping,
}: {
  readonly lastSleepEndedAt: string | null | undefined;
  readonly birthDate: string | undefined;
  readonly isSleeping: boolean;
}) {
  const now = useMinuteClock();
  const wakeWindowStatus = useMemo(
    () => computeWakeWindowStatus(lastSleepEndedAt, birthDate, now, isSleeping),
    [lastSleepEndedAt, birthDate, now, isSleeping],
  );
  return <WakeWindowBanner status={wakeWindowStatus} compact />;
});

const DashboardKpiSection = memo(function DashboardKpiSection({
  summary,
  isSleeping,
  feedingWarnHours,
  diaperWarnHours,
  isLoading,
  isError,
  error,
  onRetry,
}: {
  readonly summary: DashboardSummary | undefined;
  readonly isSleeping: boolean;
  readonly feedingWarnHours?: number;
  readonly diaperWarnHours?: number;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const now = useMinuteClock();
  const kpiCards = useMemo(
    () =>
      buildDashboardKpiCards(summary, now, isSleeping, {
        feedingWarnHours,
        diaperWarnHours,
      }),
    [summary, now, isSleeping, feedingWarnHours, diaperWarnHours],
  );

  return (
    <section aria-label="今日照护概览" className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-xs font-semibold text-muted-foreground">今日概览</span>
        <Link to="/daily" className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline">
          查看今日日志
          <ArrowUpRight className="size-3.5" />
        </Link>
      </div>

      {isError ? (
        <Card className="border-destructive/40 bg-destructive-soft/30">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="flex items-center gap-2.5 text-sm text-destructive-soft-foreground">
              <AlertCircle className="size-4 shrink-0" />
              <span>{error instanceof Error ? error.message : '今日数据加载失败'}</span>
            </div>
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RotateCw className="size-3.5" />
              重新加载
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 @4xl/main:grid-cols-4 @4xl/main:gap-4">
          {kpiCards.map((card) => {
            const Icon = card.icon;
            return (
              <Link key={card.id} to={card.to} className="group block outline-none">
                <Card className="h-full gap-2.5 [--card-spacing:--spacing(3.5)] transition-[border-color,box-shadow] duration-150 group-hover:border-primary/40 group-hover:shadow-xs group-focus-visible:ring-2 group-focus-visible:ring-ring sm:gap-3 sm:[--card-spacing:--spacing(5)]">
                  <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
                    <CardDescription className="truncate text-[13px] font-medium text-muted-foreground sm:text-sm">
                      {card.label}
                    </CardDescription>
                    <span
                      className={cn(
                        'flex size-8 shrink-0 items-center justify-center rounded-xl sm:size-9',
                        card.iconClass,
                      )}
                    >
                      <Icon className="size-4 sm:size-4.5" strokeWidth={1.8} />
                    </span>
                  </CardHeader>
                  <CardContent className="space-y-1 sm:space-y-1.5">
                    {isLoading ? (
                      <Skeleton className="h-7 w-20 rounded-lg sm:h-8 sm:w-24" />
                    ) : (
                      <p
                        className={cn(
                          'truncate text-xl font-semibold tracking-tight tabular-nums sm:text-2xl',
                          card.alertTone === 'destructive' && 'text-destructive',
                          card.alertTone === 'warning' && 'text-warning-soft-foreground',
                        )}
                      >
                        {card.value}
                      </p>
                    )}
                    <div className="flex items-center justify-between gap-1.5 text-xs text-muted-foreground">
                      <span className="truncate tabular-nums">{card.sub}</span>
                      <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary" />
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
});

interface TrendTooltipProps {
  readonly active?: boolean;
  readonly label?: string | number;
  readonly payload?: ReadonlyArray<{ payload?: DailyTrendPoint }>;
  readonly tab: DashboardTrendTab;
  readonly isDirectBreastMode: boolean;
}

/** 自定义趋势悬浮提示：亲喂与混合喂养场景同时清晰呈现奶量与亲喂时长/次数。 */
function DashboardTrendTooltip({ active, label, payload, tab, isDirectBreastMode }: TrendTooltipProps) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;

  return (
    <ChartTooltipCard title={`${label}（${point.date.slice(5)}）`}>
      {tab === 'sleep' ? (
        <ChartTooltipRow label="每日睡眠" value={`${point.sleep_hours} 小时`} swatchClass="bg-sleep" />
      ) : isDirectBreastMode ? (
        <>
          <ChartTooltipRow
            label="亲喂时长"
            value={formatDurationMin(point.direct_breast_min)}
            swatchClass="bg-feeding"
          />
          <ChartTooltipRow label="亲喂次数" value={`${point.direct_breast_count} 次`} />
        </>
      ) : (
        <>
          <ChartTooltipRow label="每日奶量" value={`${point.feeding_ml} ml`} swatchClass="bg-feeding" />
          {point.direct_breast_count > 0 ? (
            <ChartTooltipRow
              label="亲喂补充"
              value={`${point.direct_breast_count} 次 · ${formatDurationMin(point.direct_breast_min)}`}
            />
          ) : null}
        </>
      )}
    </ChartTooltipCard>
  );
}

const DashboardTrendsSection = memo(function DashboardTrendsSection({
  trends,
  trendTab,
  trendDays,
  isLoading,
  isError,
  errorMessage,
  onTrendTabChange,
  onTrendDaysChange,
  onRetry,
  onCreateCategory,
}: {
  readonly trends: DashboardTrends | undefined;
  readonly trendTab: DashboardTrendTab;
  readonly trendDays: 7 | 30;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly errorMessage: string;
  readonly onTrendTabChange: (tab: DashboardTrendTab) => void;
  readonly onTrendDaysChange: (days: 7 | 30) => void;
  readonly onRetry: () => void;
  readonly onCreateCategory: (category: DashboardTrendTab) => void;
}) {
  const trendView = useMemo(() => selectTrendView(trends, trendTab), [trends, trendTab]);
  const slots = trends?.slots ?? [];

  return (
    <div className="grid grid-cols-1 items-stretch gap-4 @4xl/main:grid-cols-3">
      <ChartCard
        className="@4xl/main:col-span-2"
        title={`近 ${trendDays} 日照护趋势`}
        description={trendView.description}
        titleExtra={
          <Link
            to="/insights"
            className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
          >
            详细分析
            <ArrowUpRight className="size-3.5" />
          </Link>
        }
        headerExtra={
          <>
            <Tabs value={`${trendDays}`} onValueChange={(value) => onTrendDaysChange(value === '30' ? 30 : 7)}>
              <TabsList>
                <TabsTrigger value="7">近 7 天</TabsTrigger>
                <TabsTrigger value="30">近 30 天</TabsTrigger>
              </TabsList>
            </Tabs>
            <Tabs value={trendTab} onValueChange={(value) => onTrendTabChange(value === 'sleep' ? 'sleep' : 'feeding')}>
              <TabsList>
                <TabsTrigger value="feeding">喂养</TabsTrigger>
                <TabsTrigger value="sleep">睡眠</TabsTrigger>
              </TabsList>
            </Tabs>
          </>
        }
        status={{
          isLoading,
          isError,
          errorMessage,
          onRetry,
        }}
        empty={{
          isEmpty: !trendView.hasCurrentTrendData,
          title: trendTab === 'sleep' ? `近 ${trendDays} 日还没有睡眠记录` : `近 ${trendDays} 日还没有喂养记录`,
          action: (
            <Button size="sm" variant="outline" onClick={() => onCreateCategory(trendTab)}>
              <PlusIcon className="size-3.5" />
              {RECORD_CATEGORY_META[trendTab].createLabel}
            </Button>
          ),
        }}
      >
        <ChartContainer config={trendChartConfig} className="aspect-auto h-60 w-full">
          <AreaChart data={trendView.daily} margin={TREND_CHART_MARGIN}>
            <defs>
              <linearGradient id="trendMetricFill" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor={trendTab === 'feeding' ? 'var(--feeding)' : 'var(--sleep)'}
                  stopOpacity={0.32}
                />
                <stop
                  offset="95%"
                  stopColor={trendTab === 'feeding' ? 'var(--feeding)' : 'var(--sleep)'}
                  stopOpacity={0.02}
                />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={trendDays > 7 ? 24 : 8}
            />
            <YAxis tickLine={false} axisLine={false} tickMargin={8} />
            <ChartTooltip
              content={<DashboardTrendTooltip tab={trendTab} isDirectBreastMode={trendView.isDirectBreastMode} />}
            />
            <Area
              type="monotone"
              dataKey={trendView.dataKey}
              stroke={trendTab === 'feeding' ? 'var(--feeding)' : 'var(--sleep)'}
              strokeWidth={2.2}
              fill="url(#trendMetricFill)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
      </ChartCard>

      <ChartCard
        title="每日照护节律"
        description={`近 ${trendDays} 日各时段照护次数`}
        status={{
          isLoading,
          isError,
          errorMessage: '节律分布加载失败',
          onRetry,
        }}
        empty={{
          isEmpty: !trendView.hasSlotData,
          title: '暂无时段分布',
          description: '记下几笔日常后这里会呈现宝宝的活跃节律',
        }}
      >
        <CareRhythmBarChart slots={slots} maxBarSize={32} />
      </ChartCard>
    </div>
  );
});

function DashboardPage() {
  const openCreate = useOverlayStore((state) => state.openQuickCreate);
  const openBatch = useOverlayStore((state) => state.openBatchRecord);
  const openGrowthCreate = useOverlayStore((state) => state.openGrowthCreate);
  const { busyKey: quickBusyKey, trigger: triggerOneTap, guardDialogProps } = useOneTapRecord();
  const [trendTab, setTrendTab] = useState<DashboardTrendTab>('feeding');
  const [trendDays, setTrendDays] = useState<7 | 30>(7);

  const { activeBaby } = useActiveBaby();
  const summaryQuery = useDashboardSummaryQuery();
  const trendsQuery = useDashboardTrendsQuery(trendDays);
  const defaultsQuery = useSmartDefaultsQuery();
  const liveSleepQuery = useLiveSleepQuery();
  const remindersQuery = useRemindersQuery();
  const dueReminders = remindersQuery.data?.pending.filter((item) => item.today || item.overdue) ?? [];
  // 与 60 秒轮询解耦：设置 5 分钟缓存，首次访问自动触发国家免疫规划懒初始化，疫苗变更后由 mutation 精确失效。
  const vaccinesQuery = useVaccinesOverviewQuery(true, VACCINE_OVERVIEW_STALE_MS);

  const baby = activeBaby;
  const summary = summaryQuery.data;
  const trends = trendsQuery.data;
  const vaccines = vaccinesQuery.data;
  const defaultsReady = !defaultsQuery.isLoading;

  const isSleeping = Boolean(liveSleepQuery.data?.session);
  const vaccineAlert = useMemo(() => selectDashboardVaccineAlert(vaccines), [vaccines]);
  const postVaccineCue = useMemo(() => findRecentCompletedVaccineForTempCue(vaccines), [vaccines]);
  const oneTapPresets = useMemo(
    () => buildDashboardOneTapPresets(defaultsQuery.data, defaultsReady),
    [defaultsQuery.data, defaultsReady],
  );

  const refetchSummary = summaryQuery.refetch;
  const refetchTrends = trendsQuery.refetch;
  const handleRetrySummary = useCallback(() => {
    void refetchSummary();
  }, [refetchSummary]);
  const handleRetryTrends = useCallback(() => {
    void refetchTrends();
  }, [refetchTrends]);
  const handleCreateCategory = useCallback((category: DashboardTrendTab) => openCreate(category), [openCreate]);

  return (
    <div className="flex flex-col gap-5 md:gap-6">
      {/* 绘本风时光问候与宝宝名片 Hero（独立分钟时钟订阅） */}
      <DashboardHeroSection baby={baby} />
      <DashboardWakeWindowSection
        lastSleepEndedAt={summary?.sleep.last_sleep_ended_at}
        birthDate={baby?.birth_date}
        isSleeping={isSleeping}
      />
      <Button variant="outline" render={<Link to="/handoff" />} nativeButton={false}>
        查看照护交接摘要
      </Button>
      <LiveSleepCard babyId={activeBaby?.id ?? null} canWrite={!!activeBaby && activeBaby.access_role !== 'viewer'} />
      <BreastfeedingTimerCard />
      {dueReminders.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-care-soft p-4 text-care-soft-foreground">
          <p className="text-sm">
            今日与逾期待办 {dueReminders.length} 项 · {dueReminders[0]?.title}
          </p>
          <Button variant="outline" render={<Link to="/reminders" />} nativeButton={false}>
            查看提醒
          </Button>
        </div>
      )}

      {/* 条件浮现：需关注疫苗常驻提醒条 */}
      {vaccineAlert ? <DashboardVaccineBanner alert={vaccineAlert} /> : null}

      {/* 高频一键直记：移动端 2×2 触控宫格 / 桌面端 4 列等宽卡片 */}
      <section aria-label="一键直记" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <Zap className="size-3.5 text-primary" />
              一键直记
            </span>
            <span className="hidden text-xs text-muted-foreground sm:inline">轻点即记 · 支持撤销</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openBatch()}
            className="h-7 gap-1.5 rounded-full px-2.5 text-xs"
          >
            <ClipboardList className="size-3.5 text-primary" strokeWidth={1.8} />
            <span>批量补录</span>
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-2.5 @3xl/main:grid-cols-4 @3xl/main:gap-3">
          {oneTapPresets.map((preset) => {
            const Icon = preset.icon;
            const busy = quickBusyKey === preset.key;
            return (
              <button
                key={preset.key}
                type="button"
                disabled={quickBusyKey !== null || Boolean(preset.disabled)}
                onClick={() => void triggerOneTap(preset)}
                className={cn(
                  'group flex min-h-14 cursor-pointer items-center gap-2.5 rounded-2xl border px-3 py-2.5 text-left shadow-2xs transition-[color,background-color,border-color,transform] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 sm:gap-3 sm:px-3.5',
                  preset.tileClass,
                )}
              >
                <span
                  className={cn(
                    'flex size-9 shrink-0 items-center justify-center rounded-xl transition-transform group-hover:scale-105',
                    preset.iconClass,
                  )}
                >
                  {busy ? (
                    <Spinner className="size-4" aria-hidden="true" role="presentation" />
                  ) : (
                    <Icon className="size-4.5" strokeWidth={1.8} />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-foreground sm:text-sm">
                    {preset.title}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground tabular-nums">{preset.hint}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 今日照护概览：独立分钟时钟订阅，避免每分钟刷新触发下方图表重绘 */}
      <DashboardKpiSection
        summary={summary}
        isSleeping={isSleeping}
        feedingWarnHours={baby?.feeding_warn_hours}
        diaperWarnHours={baby?.diaper_warn_hours}
        isLoading={summaryQuery.isLoading}
        isError={summaryQuery.isError}
        error={summaryQuery.error}
        onRetry={handleRetrySummary}
      />

      {/* 接种后 48 小时轻量测温联动条：独立于 summaryQuery 错误状态，确保疫苗状态不受今日汇总失败牵连 */}
      {postVaccineCue ? (
        <PostVaccineTempCueBar cue={postVaccineCue} onLogTemperature={() => openCreate('health', 'temperature')} />
      ) : null}

      {/* 2:1 喂养/睡眠趋势与时段分布图 */}
      <DashboardTrendsSection
        trends={trends}
        trendTab={trendTab}
        trendDays={trendDays}
        isLoading={trendsQuery.isLoading}
        isError={trendsQuery.isError}
        errorMessage={trendsQuery.error instanceof Error ? trendsQuery.error.message : '趋势数据加载失败'}
        onTrendTabChange={setTrendTab}
        onTrendDaysChange={setTrendDays}
        onRetry={handleRetryTrends}
        onCreateCategory={handleCreateCategory}
      />

      {/* 2 列「成长与免疫」双卡：疫苗接种计划 + 最新生长发育 */}
      <div className="grid grid-cols-1 items-stretch gap-4 @4xl/main:grid-cols-2">
        <DashboardVaccineCard
          overview={vaccines}
          isLoading={vaccinesQuery.isLoading}
          isError={vaccinesQuery.isError}
          onRetry={() => void vaccinesQuery.refetch()}
        />
        <DashboardGrowthCard
          growth={summary?.growth}
          referenceDateStr={summary?.date}
          isLoading={summaryQuery.isLoading}
          isError={summaryQuery.isError && !summaryQuery.data}
          onRetry={handleRetrySummary}
          onOpenCreate={openGrowthCreate}
        />
      </div>

      <EntryGuardDialog {...guardDialogProps} />
    </div>
  );
}
