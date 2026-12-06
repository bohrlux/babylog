import { useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { useEffect, useReducer, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { getBabyRefreshState, refreshBabyQueries } from '@/lib/baby-refresh';

/** 在已认证的宝宝页面中挂载一次；恢复前台刷新过期数据，表单草稿仍由原表单管理。 */
export function BabyRefreshStatus({ babyId }: { babyId: number }) {
  const client = useQueryClient();
  const [, update] = useReducer((value: number) => value + 1, 0);
  const manualPending = useRef(false);
  useEffect(() => {
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        ['updated', 'observerAdded', 'observerRemoved'].includes(event.type) &&
        event.query.queryKey[0] === 'babies' &&
        event.query.queryKey[1] === babyId
      ) {
        update();
      }
    });
    let lastForeground = -Infinity;
    const refreshOnForeground = () => {
      if (document.visibilityState !== 'visible' || performance.now() - lastForeground < 1000) return;
      lastForeground = performance.now();
      void refreshBabyQueries(client, babyId, true);
    };
    window.addEventListener('focus', refreshOnForeground);
    document.addEventListener('visibilitychange', refreshOnForeground);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', refreshOnForeground);
      document.removeEventListener('visibilitychange', refreshOnForeground);
    };
  }, [client, babyId]);

  const state = getBabyRefreshState(client, babyId);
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
  async function refresh() {
    if (manualPending.current) return;
    manualPending.current = true;
    try {
      await refreshBabyQueries(client, babyId, false);
    } finally {
      manualPending.current = false;
    }
  }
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
