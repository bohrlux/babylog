import { MoonStar, SunMedium } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface WakeWindowBannerStatus {
  readonly state: 'sleeping' | 'empty' | 'fresh' | 'window' | 'overdue' | 'stale';
  readonly awakeLabel: string;
  readonly wakeUpAtLabel: string;
  readonly referenceLabel: string;
  readonly statusLabel: string;
  readonly hint: string;
}

interface WakeWindowBannerProps {
  readonly status: WakeWindowBannerStatus;
  readonly compact?: boolean;
}

/** 展示距上次睡醒的实时清醒时长与按月龄的温和参考清醒间隔（仅作参考，因娃而异）。 */
export function WakeWindowBanner({ status, compact = false }: WakeWindowBannerProps) {
  const Icon = status.state === 'sleeping' ? MoonStar : SunMedium;

  const badgeVariant =
    status.state === 'overdue'
      ? 'warning'
      : status.state === 'window' || status.state === 'sleeping'
        ? 'sleep'
        : 'secondary';

  return (
    <Card
      className={cn(
        'border-border/75 [--card-spacing:--spacing(3.5)] sm:[--card-spacing:--spacing(4)]',
        status.state === 'overdue' && 'border-warning/35 bg-warning-soft/20',
        status.state === 'window' && 'border-sleep/35 bg-sleep-soft/20',
      )}
    >
      <CardContent className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
          <span
            className={cn(
              'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl sm:mt-0',
              status.state === 'overdue'
                ? 'bg-warning-soft text-warning-soft-foreground'
                : 'bg-sleep-soft text-sleep-soft-foreground',
            )}
          >
            <Icon className="size-4" strokeWidth={1.8} />
          </span>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-foreground tabular-nums">
                {status.state === 'sleeping'
                  ? '宝宝正在睡眠中'
                  : status.state === 'empty'
                    ? '已清醒时长待开启'
                    : `已清醒 ${status.awakeLabel}`}
              </span>
              <Badge variant={badgeVariant} className="text-xs">
                {status.statusLabel}
              </Badge>
              {status.wakeUpAtLabel ? (
                <span className="text-xs text-muted-foreground tabular-nums">{status.wakeUpAtLabel}</span>
              ) : null}
            </div>
            <p className={cn('text-xs text-muted-foreground', compact && 'line-clamp-2')}>{status.hint}</p>
          </div>
        </div>
        {!compact && status.state !== 'empty' ? (
          <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
            参考清醒：{status.referenceLabel}
          </span>
        ) : null}
      </CardContent>
    </Card>
  );
}
