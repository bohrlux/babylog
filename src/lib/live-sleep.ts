import { babyApiRequest, invalidateBabyDomain, useBabyMutation, useBabyQuery } from '@/lib/baby-api';

export interface SleepSession {
  id: number;
  subtype: 'nap' | 'night';
  started_at: string;
  note: string;
  status: 'active' | 'completed' | 'cancelled';
  revision: number;
  record_id: number | null;
}
type SleepWrite =
  | { action: 'save'; id?: number; subtype: 'nap' | 'night'; started_at: string; note: string; revision: number }
  | { action: 'finish' | 'cancel'; id: number; revision: number; ended_at: string };

/** 首页和睡眠页共享服务器持久化的进行中状态，恢复前台时参与宝宝范围刷新。 */
export function useLiveSleepQuery() {
  return useBabyQuery({
    queryKey: (id) => ['babies', id, 'live-sleep'],
    queryFn: (id, signal) => babyApiRequest<{ session: SleepSession | null }>(id, '/sleep-session', { signal }),
    refetchInterval: 60_000,
  });
}

/** 结束后同步刷新正式记录与首页统计；只使用请求发起时捕获的宝宝作用域。 */
export function useLiveSleepMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, request: SleepWrite, client) => {
      let result: { session: SleepSession };
      if (request.action === 'save') {
        const { action: _action, id, ...input } = request;
        result = await babyApiRequest(babyId, `/sleep-session${id ? `/${id}` : ''}`, {
          method: id ? 'PUT' : 'POST',
          body: input,
        });
      } else {
        result = await babyApiRequest(babyId, `/sleep-session/${request.id}/${request.action}`, {
          method: 'POST',
          body: { revision: request.revision, ended_at: request.ended_at },
        });
        invalidateBabyDomain(client, babyId, 'records');
      }
      await client.invalidateQueries({ queryKey: ['babies', babyId, 'live-sleep'] });
      void client.invalidateQueries({ queryKey: ['babies', babyId, 'handoff'] });
      return result.session;
    },
  });
}

/** 持续时长只依赖保存的时间戳，后台计时器暂停不会丢失分钟。 */
export function elapsedSleepMinutes(startedAt: string, now: number) {
  const start = new Date(startedAt).getTime();
  return Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 60000)) : 0;
}
