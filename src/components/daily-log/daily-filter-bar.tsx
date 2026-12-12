import { ArrowDownWideNarrow, ArrowUpNarrowWide } from 'lucide-react';
import { memo } from 'react';
import { Button } from '@/components/ui/button';
import { QuickChip } from '@/components/ui/choice-controls';
import { DAILY_LOG_FILTER_OPTIONS, type DailyLogFilterCategory, type DailyLogSortOrder } from '@/lib/daily-log';

const FILTER_CHIP_TONE: Record<DailyLogFilterCategory, 'feeding' | 'sleep' | 'care' | 'health' | 'primary'> = {
  feeding: 'feeding',
  sleep: 'sleep',
  care: 'care',
  health: 'health',
  growth_vaccine: 'primary',
};

interface DailyFilterBarProps {
  readonly selectedCategories: readonly DailyLogFilterCategory[];
  readonly sortOrder: DailyLogSortOrder;
  readonly onToggleCategory: (target: 'all' | DailyLogFilterCategory) => void;
  readonly onToggleSortOrder: () => void;
}

/** 每日日志 6 项多选分类筛选胶囊与单日时间轴正/倒序切换栏。 */
export const DailyFilterBar = memo(function DailyFilterBar({
  selectedCategories,
  sortOrder,
  onToggleCategory,
  onToggleSortOrder,
}: DailyFilterBarProps) {
  const isAll = selectedCategories.length === 0;

  return (
    <fieldset aria-label="按记录分类筛选与排序" className="flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0">
      <QuickChip variant="outline" tone="primary" active={isAll} onClick={() => onToggleCategory('all')}>
        全部
      </QuickChip>
      {DAILY_LOG_FILTER_OPTIONS.map((option) => (
        <QuickChip
          key={option.value}
          variant="outline"
          tone={FILTER_CHIP_TONE[option.value]}
          active={selectedCategories.includes(option.value)}
          onClick={() => onToggleCategory(option.value)}
        >
          {option.label}
        </QuickChip>
      ))}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={sortOrder === 'asc' ? '切换为最新在前倒序' : '切换为从早到晚正序'}
        onClick={onToggleSortOrder}
        className="ml-auto h-8 shrink-0 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
      >
        {sortOrder === 'asc' ? (
          <>
            <ArrowUpNarrowWide className="size-3.5" aria-hidden="true" />
            <span>从早到晚</span>
          </>
        ) : (
          <>
            <ArrowDownWideNarrow className="size-3.5" aria-hidden="true" />
            <span>最新在前</span>
          </>
        )}
      </Button>
    </fieldset>
  );
});
