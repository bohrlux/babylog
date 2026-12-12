import { Apple, ShieldAlert, ShieldCheck, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { QuickChip } from '@/components/ui/choice-controls';
import { Skeleton } from '@/components/ui/skeleton';
import { ACCEPTANCE_LABELS, SOLID_REACTION_LABELS, useSolidsSummaryQuery } from '@/lib/records';
import { formatLocalDateTimeShort } from '@/lib/time';

type SolidsFilter = 'all' | 'unlocked' | 'watching' | 'allergic';

const FILTER_OPTIONS: ReadonlyArray<{ value: SolidsFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unlocked', label: '已解锁' },
  { value: 'watching', label: '观察/需留意' },
  { value: 'allergic', label: '疑似过敏' },
];

/** 辅食已解锁食材库与 3 天排敏观察汇总卡片。 */
export function SolidsAllergenCard() {
  const [filter, setFilter] = useState<SolidsFilter>('all');
  const query = useSolidsSummaryQuery();
  const data = query.data;

  const filteredItems = (data?.items ?? []).filter((item) => {
    if (filter === 'all') return true;
    if (filter === 'allergic') return item.reaction_status === 'allergic';
    if (filter === 'watching') return item.reaction_status === 'watch' || item.in_observation;
    return item.reaction_status !== 'allergic' && item.reaction_status !== 'watch' && !item.in_observation;
  });

  if (query.isLoading) {
    return <Skeleton className="h-28 rounded-2xl" />;
  }

  if (query.isError || !data || data.items.length === 0) {
    return null;
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <CardTitle className="flex items-center gap-2 text-base">
              <Apple className="size-4 text-feeding" />
              已解锁食材库与排敏观察
            </CardTitle>
            <CardDescription>每次新食材首尝建议观察 3 天（72 小时）</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Badge variant="success" className="gap-1">
              <ShieldCheck className="size-3" />
              已解锁 {data.unlocked_count}
            </Badge>
            <Badge variant="warning" className="gap-1">
              <Sparkles className="size-3" />
              观察中 {data.watching_count}
            </Badge>
            {data.allergic_count > 0 ? (
              <Badge variant="destructive" className="gap-1">
                <ShieldAlert className="size-3" />
                需避开 {data.allergic_count}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-2">
          {FILTER_OPTIONS.map((opt) => (
            <QuickChip key={opt.value} active={filter === opt.value} onClick={() => setFilter(opt.value)}>
              {opt.label}
            </QuickChip>
          ))}
        </div>
      </CardHeader>

      <CardContent className="space-y-2">
        {filteredItems.length === 0 ? (
          <p className="text-xs text-muted-foreground">当前筛选状态下暂无食材。</p>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {filteredItems.map((item) => {
              const badgeVariant =
                item.reaction_status === 'allergic'
                  ? 'destructive'
                  : item.reaction_status === 'watch' || item.in_observation
                    ? 'warning'
                    : 'success';
              const badgeText =
                item.reaction_status === 'allergic'
                  ? SOLID_REACTION_LABELS.allergic
                  : item.reaction_status === 'watch'
                    ? SOLID_REACTION_LABELS.watch
                    : item.in_observation
                      ? '3 天观察中'
                      : '已解锁';

              return (
                <div
                  key={item.food}
                  className="flex items-start justify-between gap-2 rounded-xl border border-border/75 bg-muted/20 px-3 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-foreground">{item.food}</span>
                      <Badge variant={badgeVariant}>{badgeText}</Badge>
                      {item.latest_acceptance ? (
                        <Badge variant="outline">{ACCEPTANCE_LABELS[item.latest_acceptance]}</Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      尝试 {item.try_count} 次 · 首尝 {formatLocalDateTimeShort(item.first_tried_at)} · 最近{' '}
                      {formatLocalDateTimeShort(item.last_tried_at)}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
