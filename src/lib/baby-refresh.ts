import type { QueryClient } from '@tanstack/react-query';
import { babyScopeQueryKey } from '@/lib/query-client';

/** 刷新当前宝宝的活跃查询；已有请求继续执行，避免连点或前台事件取消并重发请求。 */
export async function refreshBabyQueries(client: QueryClient, babyId: number | null, staleOnly: boolean) {
  if (babyId === null) return;
  await client.refetchQueries(
    { queryKey: babyScopeQueryKey(babyId), type: 'active', ...(staleOnly ? { stale: true } : {}) },
    { cancelRefetch: false },
  );
}

/** 读取当前页面缓存状态；失败时保持上次成功时间，不把本机刷新动作冒充成功同步。 */
export function getBabyRefreshState(client: QueryClient, babyId: number) {
  const queries = client.getQueryCache().findAll({ queryKey: babyScopeQueryKey(babyId), type: 'active' });
  const times = queries.map((query) => query.state.dataUpdatedAt);
  return {
    fetching: queries.some((query) => query.state.fetchStatus === 'fetching'),
    paused: queries.some((query) => query.state.fetchStatus === 'paused'),
    failed: queries.some((query) => query.state.status === 'error'),
    updatedAt: times.length > 0 && times.every((time) => time > 0) ? Math.min(...times) : 0,
  };
}
