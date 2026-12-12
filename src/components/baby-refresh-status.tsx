import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useBabyRefreshStatus } from '@/lib/baby-refresh';

/** 在已认证的宝宝页面中挂载一次；恢复前台刷新过期数据，表单草稿仍由原表单管理。 */
export function BabyRefreshStatus({ babyId }: { babyId: number }) {
  const { state, refresh } = useBabyRefreshStatus(babyId);
  const time = state.updatedAt
    ? new Date(state.updatedAt).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;
  const message = state.fetching
    ? '正在刷新'
    : state.paused
      ? '网络恢复后继续刷新'
      : state.failed
        ? '刷新失败，请重试'
        : '当前页面';
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
      <span role="status">
        {message}
        {time ? ` · 更新于 ${time}` : ''}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={state.fetching || state.paused}
        onClick={() => void refresh()}
        aria-label="刷新当前宝宝页面数据"
      >
        <RotateCw className="size-3.5" aria-hidden="true" />
        {state.failed ? '重试刷新' : '刷新'}
      </Button>
    </div>
  );
}
