import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { memo } from 'react';
import { AllDayEventsStrip, TimelineEventList } from '@/components/daily-log/daily-event-timeline';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  type DailyLogDaySummary,
  type FilteredDayEvents,
  formatDailyBabyAge,
  formatDailyDateHeading,
} from '@/lib/daily-log';
import { getTemperatureSeverity } from '@/lib/records';
import { formatDurationMin } from '@/lib/time';
import { cn } from '@/lib/utils';

function buildCompactSummaryPills(summary: DailyLogDaySummary): Array<{
  readonly key: string;
  readonly label: string;
  readonly variant: 'feeding' | 'sleep' | 'care' | 'health' | 'warning' | 'destructive' | 'secondary' | 'info';
}> {
  const pills: Array<{
    readonly key: string;
    readonly label: string;
    readonly variant: 'feeding' | 'sleep' | 'care' | 'health' | 'warning' | 'destructive' | 'secondary' | 'info';
  }> = [];

  if (summary.feeding.total_ml > 0) {
    pills.push({ key: 'milk', label: `奶量 ${summary.feeding.total_ml} ml`, variant: 'feeding' });
  } else if (summary.feeding.direct_breast_count > 0) {
    pills.push({
      key: 'breast',
      label: `亲喂 ${summary.feeding.direct_breast_count} 次 · ${summary.feeding.direct_breast_min} 分`,
      variant: 'feeding',
    });
  } else if (summary.feeding.solid_count > 0) {
    pills.push({ key: 'solid', label: `辅食 ${summary.feeding.solid_count} 次`, variant: 'feeding' });
  }

  if (summary.sleep.total_min > 0) {
    pills.push({ key: 'sleep', label: `睡眠 ${formatDurationMin(summary.sleep.total_min)}`, variant: 'sleep' });
  }

  if (summary.care.pee_count > 0 || summary.care.poop_count > 0) {
    const parts: string[] = [];
    if (summary.care.pee_count > 0) parts.push(`嘘 ${summary.care.pee_count}`);
    if (summary.care.poop_count > 0) parts.push(`便 ${summary.care.poop_count}`);
    pills.push({ key: 'diaper', label: parts.join(' · '), variant: 'care' });
  } else if (summary.care.bath_count > 0) {
    pills.push({ key: 'bath', label: `洗澡 ${summary.care.bath_count} 次`, variant: 'care' });
  } else if (summary.care.total_count > 0) {
    pills.push({ key: 'care', label: `护理 ${summary.care.total_count} 次`, variant: 'care' });
  }

  if (summary.max_temp_c !== null) {
    const severity = getTemperatureSeverity(summary.max_temp_c);
    pills.push({
      key: 'temp',
      label: `最高 ${summary.max_temp_c.toFixed(1)} ℃`,
      variant: severity.level === 'normal' ? 'health' : severity.level,
    });
  } else if (summary.medicine_count > 0) {
    pills.push({ key: 'med', label: `用药 ${summary.medicine_count} 次`, variant: 'health' });
  }

  if (summary.growth_count > 0) {
    pills.push({ key: 'growth', label: `生长 ${summary.growth_count}`, variant: 'secondary' });
  }
  if (summary.vaccine_count > 0) {
    pills.push({ key: 'vaccine', label: `疫苗 ${summary.vaccine_count}`, variant: 'info' });
  }

  return pills;
}

interface DailyRangeDayCardProps {
  readonly entry: FilteredDayEvents;
  readonly todayKey: string;
  readonly birthDate?: string;
  readonly expanded: boolean;
  readonly onToggleExpand: (dateKey: string) => void;
  readonly onOpenSingleDay: (dateKey: string) => void;
}

/** 时间段模式下的可折叠单日卡片：展示完整当日摘要胶囊，点击就地展开明细或一键进入单日视图。 */
export const DailyRangeDayCard = memo(function DailyRangeDayCard({
  entry,
  todayKey,
  birthDate,
  expanded,
  onToggleExpand,
  onOpenSingleDay,
}: DailyRangeDayCardProps) {
  const { day, allDayItems, timeline, totalMatched } = entry;
  const heading = formatDailyDateHeading(day.date, todayKey);
  const ageLabel = formatDailyBabyAge(birthDate, day.date, todayKey);
  const summaryPills = buildCompactSummaryPills(day.summary);

  return (
    <Card className="[--card-spacing:--spacing(3.5)] sm:[--card-spacing:--spacing(4.5)]">
      <CardHeader className="gap-2 pb-1">
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={`${expanded ? '收起' : '展开'} ${heading} 的全部明细`}
            onClick={() => onToggleExpand(day.date)}
            className="group flex min-w-0 flex-1 cursor-pointer flex-col gap-2 text-left outline-none focus-visible:rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  'size-4 shrink-0 text-muted-foreground transition-transform duration-150',
                  expanded && 'rotate-180 text-primary',
                )}
              />
              <span className="text-sm font-semibold text-foreground group-hover:text-primary">{heading}</span>
              {ageLabel ? <span className="text-xs text-muted-foreground tabular-nums">{ageLabel}</span> : null}
              <span className="text-xs text-muted-foreground tabular-nums">· {totalMatched} 条</span>
            </div>

            {summaryPills.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pl-6">
                {summaryPills.map((pill) => (
                  <Badge key={pill.key} variant={pill.variant} className="tabular-nums">
                    {pill.label}
                  </Badge>
                ))}
              </div>
            ) : null}
          </button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`进入 ${heading} 单日视图`}
            onClick={() => onOpenSingleDay(day.date)}
            className="h-8 shrink-0 gap-0.5 rounded-full px-2.5 text-xs text-primary hover:bg-accent/70 hover:text-primary"
          >
            <span>查看当日</span>
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </CardHeader>

      {expanded ? (
        <CardContent className="space-y-4 border-t border-border/60 pt-3.5">
          <AllDayEventsStrip items={allDayItems} />
          <TimelineEventList items={timeline} />
        </CardContent>
      ) : null}
    </Card>
  );
});
