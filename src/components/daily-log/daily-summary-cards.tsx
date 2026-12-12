import { Baby, HeartPulse, Milk, MoonStar, Ruler, Syringe } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  type DailyLogDaySummary,
  type DailyLogRangeSummary,
  formatDailyBabyAge,
  formatDailyDateHeading,
} from '@/lib/daily-log';
import { getTemperatureSeverity } from '@/lib/records';
import { formatDurationMin } from '@/lib/time';
import { cn } from '@/lib/utils';

interface MetricTileProps {
  readonly icon: ReactNode;
  readonly iconClassName: string;
  readonly label: string;
  readonly value: string;
  readonly sub?: string;
}

function SummaryMetricTile({ icon, iconClassName, label, value, sub }: MetricTileProps) {
  return (
    <div className="flex min-w-0 items-start gap-2.5 rounded-xl border border-border/70 bg-muted/25 px-3 py-2.5">
      <span className={cn('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg', iconClassName)}>
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-sm font-semibold text-foreground tabular-nums">{value}</p>
        {sub ? <p className="text-xs text-muted-foreground tabular-nums">{sub}</p> : null}
      </div>
    </div>
  );
}

function getTempIconClassName(maxTempC: number | null): string {
  const severity = maxTempC !== null ? getTemperatureSeverity(maxTempC) : null;
  if (severity?.level === 'destructive') {
    return 'bg-destructive-soft text-destructive-soft-foreground';
  }
  if (severity?.level === 'warning') {
    return 'bg-warning-soft text-warning-soft-foreground';
  }
  return 'bg-health-soft text-health-soft-foreground';
}

function buildDaySummaryMetrics(summary: DailyLogDaySummary): MetricTileProps[] {
  const tiles: MetricTileProps[] = [];

  if (summary.feeding.total_count > 0) {
    let value = `${summary.feeding.total_count} 次`;
    const subParts: string[] = [];
    if (summary.feeding.total_ml > 0) {
      value = `${summary.feeding.total_ml} ml`;
      if (summary.feeding.direct_breast_count > 0) {
        subParts.push(`亲喂 ${summary.feeding.direct_breast_count} 次(${summary.feeding.direct_breast_min}分)`);
      }
      if (summary.feeding.solid_count > 0) subParts.push(`辅食 ${summary.feeding.solid_count} 次`);
      if (subParts.length === 0) subParts.push(`共 ${summary.feeding.total_count} 次`);
    } else if (summary.feeding.direct_breast_count > 0) {
      value = `亲喂 ${summary.feeding.direct_breast_min} 分`;
      subParts.push(`亲喂 ${summary.feeding.direct_breast_count} 次`);
      if (summary.feeding.solid_count > 0) subParts.push(`辅食 ${summary.feeding.solid_count} 次`);
    } else if (summary.feeding.solid_count > 0) {
      value = `辅食 ${summary.feeding.solid_count} 次`;
      subParts.push(`共 ${summary.feeding.total_count} 次`);
    }
    tiles.push({
      icon: <Milk className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-feeding-soft text-feeding-soft-foreground',
      label: '喂养',
      value,
      sub: subParts.join(' · '),
    });
  }

  if (summary.sleep.total_min > 0) {
    const subParts: string[] = [];
    if (summary.sleep.night_min > 0) subParts.push(`夜觉 ${formatDurationMin(summary.sleep.night_min)}`);
    if (summary.sleep.nap_count > 0) subParts.push(`小睡 ${summary.sleep.nap_count} 次`);
    tiles.push({
      icon: <MoonStar className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-sleep-soft text-sleep-soft-foreground',
      label: '睡眠',
      value: formatDurationMin(summary.sleep.total_min),
      sub: subParts.length > 0 ? subParts.join(' · ') : undefined,
    });
  }

  if (summary.care.total_count > 0) {
    const diaperParts: string[] = [];
    if (summary.care.pee_count > 0) diaperParts.push(`嘘 ${summary.care.pee_count}`);
    if (summary.care.poop_count > 0) diaperParts.push(`便 ${summary.care.poop_count}`);
    const subParts: string[] = [];
    if (summary.care.bath_count > 0) subParts.push(`洗澡 ${summary.care.bath_count} 次`);
    if (summary.care.other_count > 0) subParts.push(`其他 ${summary.care.other_count} 次`);
    if (subParts.length === 0) subParts.push(`共 ${summary.care.total_count} 次`);
    tiles.push({
      icon: <Baby className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-care-soft text-care-soft-foreground',
      label: '护理',
      value: diaperParts.length > 0 ? diaperParts.join(' · ') : `护理 ${summary.care.total_count} 次`,
      sub: subParts.join(' · '),
    });
  }

  if (summary.max_temp_c !== null || summary.medicine_count > 0) {
    const value =
      summary.max_temp_c !== null ? `最高 ${summary.max_temp_c.toFixed(1)} ℃` : `用药 ${summary.medicine_count} 次`;
    const subParts: string[] = [];
    if (summary.temp_count > 0) subParts.push(`测温 ${summary.temp_count} 次`);
    if (summary.max_temp_c !== null && summary.medicine_count > 0) subParts.push(`用药 ${summary.medicine_count} 次`);
    tiles.push({
      icon: <HeartPulse className="size-3.5" aria-hidden="true" />,
      iconClassName: getTempIconClassName(summary.max_temp_c),
      label: '健康观察',
      value,
      sub: subParts.length > 0 ? subParts.join(' · ') : undefined,
    });
  }

  if (summary.growth_count > 0) {
    tiles.push({
      icon: <Ruler className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-secondary text-secondary-foreground',
      label: '生长发育',
      value: `${summary.growth_count} 条记录`,
    });
  }

  if (summary.vaccine_count > 0) {
    tiles.push({
      icon: <Syringe className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-info-soft text-info-soft-foreground',
      label: '疫苗接种',
      value: `${summary.vaccine_count} 剂`,
    });
  }

  return tiles;
}

interface DaySummaryCardProps {
  readonly dateKey: string;
  readonly todayKey: string;
  readonly birthDate?: string;
  readonly summary: DailyLogDaySummary;
}

/** 单日模式顶部「当日汇总」卡：日期 + 宝宝当日月龄 + 完整分类小计（不受下方筛选隐藏）。 */
export const DaySummaryCard = memo(function DaySummaryCard({
  dateKey,
  todayKey,
  birthDate,
  summary,
}: DaySummaryCardProps) {
  const heading = formatDailyDateHeading(dateKey, todayKey);
  const ageLabel = formatDailyBabyAge(birthDate, dateKey, todayKey);
  const metrics = buildDaySummaryMetrics(summary);

  return (
    <Card className="[--card-spacing:--spacing(4)] sm:[--card-spacing:--spacing(5)]">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-1">
        <CardTitle className="text-base font-semibold text-foreground">{heading}</CardTitle>
        {ageLabel ? (
          <Badge variant="secondary" className="tabular-nums">
            {ageLabel}
          </Badge>
        ) : null}
      </CardHeader>
      {metrics.length > 0 ? (
        <CardContent className="pt-2">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            {metrics.map((tile) => (
              <SummaryMetricTile key={tile.label} {...tile} />
            ))}
          </div>
        </CardContent>
      ) : null}
    </Card>
  );
});

interface RangeSummaryCardProps {
  readonly startDate: string;
  readonly endDate: string;
  readonly totalDays: number;
  readonly activeDays: number;
  readonly summary: DailyLogRangeSummary;
}

/** 时间段模式顶部「所选时段概览」卡：展示活跃天数、日均奶量/睡眠与累计事件数。 */
export const RangeSummaryCard = memo(function RangeSummaryCard({
  startDate,
  endDate,
  totalDays,
  activeDays,
  summary,
}: RangeSummaryCardProps) {
  const tiles: MetricTileProps[] = [];

  if (summary.avg_milk_ml > 0 || summary.avg_direct_breast_min > 0 || summary.total_solid_count > 0) {
    let value = `辅食共 ${summary.total_solid_count} 次`;
    const subParts: string[] = [];
    if (summary.avg_milk_ml > 0) {
      value = `日均 ${summary.avg_milk_ml} ml`;
      if (summary.avg_direct_breast_min > 0) subParts.push(`亲喂 ${summary.avg_direct_breast_min} 分/天`);
      if (summary.total_solid_count > 0) subParts.push(`辅食 ${summary.total_solid_count} 次`);
    } else if (summary.avg_direct_breast_min > 0) {
      value = `亲喂 ${summary.avg_direct_breast_min} 分/天`;
      if (summary.total_solid_count > 0) subParts.push(`辅食 ${summary.total_solid_count} 次`);
    }
    tiles.push({
      icon: <Milk className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-feeding-soft text-feeding-soft-foreground',
      label: '喂养日均',
      value,
      sub: subParts.length > 0 ? subParts.join(' · ') : undefined,
    });
  }

  if (summary.avg_sleep_hours > 0) {
    tiles.push({
      icon: <MoonStar className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-sleep-soft text-sleep-soft-foreground',
      label: '睡眠日均',
      value: `${summary.avg_sleep_hours.toFixed(1)} 小时`,
    });
  }

  if (summary.total_pee_count + summary.total_poop_count + summary.total_bath_count > 0) {
    const diaperParts: string[] = [];
    if (summary.total_pee_count > 0) diaperParts.push(`嘘 ${summary.total_pee_count}`);
    if (summary.total_poop_count > 0) diaperParts.push(`便 ${summary.total_poop_count}`);
    tiles.push({
      icon: <Baby className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-care-soft text-care-soft-foreground',
      label: '护理累计',
      value: diaperParts.length > 0 ? diaperParts.join(' · ') : `洗澡 ${summary.total_bath_count} 次`,
      sub: diaperParts.length > 0 && summary.total_bath_count > 0 ? `洗澡 ${summary.total_bath_count} 次` : undefined,
    });
  }

  if (summary.max_temp_c !== null || summary.total_medicine_count > 0) {
    tiles.push({
      icon: <HeartPulse className="size-3.5" aria-hidden="true" />,
      iconClassName: getTempIconClassName(summary.max_temp_c),
      label: '健康观察',
      value:
        summary.max_temp_c !== null
          ? `最高 ${summary.max_temp_c.toFixed(1)} ℃`
          : `用药共 ${summary.total_medicine_count} 次`,
      sub:
        summary.max_temp_c !== null && summary.total_medicine_count > 0
          ? `用药共 ${summary.total_medicine_count} 次`
          : undefined,
    });
  }

  if (summary.growth_count > 0 || summary.vaccine_count > 0) {
    const value = summary.growth_count > 0 ? `生长 ${summary.growth_count} 条` : `疫苗 ${summary.vaccine_count} 剂`;
    const sub = summary.growth_count > 0 && summary.vaccine_count > 0 ? `疫苗 ${summary.vaccine_count} 剂` : undefined;
    tiles.push({
      icon: <Syringe className="size-3.5" aria-hidden="true" />,
      iconClassName: 'bg-info-soft text-info-soft-foreground',
      label: '成长与疫苗',
      value,
      sub,
    });
  }

  return (
    <Card className="[--card-spacing:--spacing(4)] sm:[--card-spacing:--spacing(5)]">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-1">
        <div className="min-w-0">
          <CardTitle className="text-base font-semibold text-foreground">所选时段概览</CardTitle>
          <p className="text-xs text-muted-foreground tabular-nums">
            {startDate} 至 {endDate}
          </p>
        </div>
        <Badge variant="secondary" className="tabular-nums">
          {activeDays}/{totalDays} 天有记录
        </Badge>
      </CardHeader>
      {tiles.length > 0 ? (
        <CardContent className="pt-2">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            {tiles.map((tile) => (
              <SummaryMetricTile key={tile.label} {...tile} />
            ))}
          </div>
        </CardContent>
      ) : null}
    </Card>
  );
});
