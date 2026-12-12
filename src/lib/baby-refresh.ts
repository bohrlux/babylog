import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { babyScopeQueryKey } from '@/lib/query-client';

/** 刷新当前宝宝的活跃查询；已有请求继续执行，避免连点或前台事件取消并重发请求。 */
async function refreshBabyQueries(client: QueryClient, babyId: number | null, staleOnly: boolean) {
  if (babyId === null) return;
  await client.refetchQueries(
    { queryKey: babyScopeQueryKey(babyId), type: 'active', ...(staleOnly ? { stale: true } : {}) },
    { cancelRefetch: false },
  );
}

/** 读取当前页面缓存状态；失败时保持上次成功时间，不把本机刷新动作冒充成功同步。 */
function getBabyRefreshState(client: QueryClient, babyId: number) {
  const queries = client.getQueryCache().findAll({ queryKey: babyScopeQueryKey(babyId), type: 'active' });
  const times = queries.map((query) => query.state.dataUpdatedAt);
  return {
    fetching: queries.some((query) => query.state.fetchStatus === 'fetching'),
    paused: queries.some((query) => query.state.fetchStatus === 'paused'),
    failed: queries.some((query) => query.state.status === 'error'),
    updatedAt: times.length > 0 && times.every((time) => time > 0) ? Math.min(...times) : 0,
  };
}

/** 订阅当前宝宝活跃查询状态并绑定前台切回自动刷新与手动防重入刷新。 */
export function useBabyRefreshStatus(babyId: number) {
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
  const refresh = useCallback(async () => {
    if (manualPending.current) return;
    manualPending.current = true;
    try {
      await refreshBabyQueries(client, babyId, false);
    } finally {
      manualPending.current = false;
    }
  }, [client, babyId]);

  return { state, refresh };
}
