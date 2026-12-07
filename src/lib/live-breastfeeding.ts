import { babyApiRequest, invalidateBabyDomain, useBabyMutation, useBabyQuery } from '@/lib/baby-api';

export interface BreastfeedingSession {
  id: number;
  status: 'active' | 'paused' | 'completed' | 'cancelled';
  side: 'left' | 'right';
  started_at: string;
  changed_at: string;
  segments: { side: 'left' | 'right'; start: string; end: string }[];
  revision: number;
  left_min: number;
  right_min: number;
  record_id: number | null;
}
interface TimerAction {
  id?: number;
  action: 'start' | 'switch' | 'pause' | 'resume' | 'finish' | 'cancel';
  side?: 'left' | 'right';
  at: string;
  revision: number;
  left_min?: number;
  right_min?: number;
  note?: string;
}

/** 时间戳累计有效区间，计时回调仅刷新界面，不参与累计。 */
export function breastfeedingElapsed(session: BreastfeedingSession, now: number) {
  const seconds = { left: 0, right: 0 };
  for (const segment of session.segments) {
    const start = Date.parse(segment.start),
      end = Date.parse(segment.end);
    if (Number.isFinite(start) && Number.isFinite(end)) seconds[segment.side] += Math.max(0, (end - start) / 1000);
  }
  if (session.status === 'active') {
    const start = Date.parse(session.changed_at);
    if (Number.isFinite(start)) seconds[session.side] += Math.max(0, (now - start) / 1000);
  }
  return seconds;
}

/** 当前宝宝计时和原会话回执共用查询，支持明确核对完成响应。 */
export function useBreastfeedingQuery() {
  return useBabyQuery({
    queryKey: (id) => ['babies', id, 'live-breastfeeding'],
    queryFn: (id, signal) =>
      babyApiRequest<{ session: BreastfeedingSession | null }>(id, '/breastfeeding-session', { signal }),
    refetchInterval: 30_000,
  });
}

/** 不自动重发计时动作；成功后刷新计时及正式记录，失败后也允许重新读取最新版本。 */
export function useBreastfeedingMutation() {
  return useBabyMutation({
    networkMode: 'always',
    mutationFn: async (babyId, request: TimerAction, client) => {
      const { id, ...input } = request;
      try {
        const result = await babyApiRequest<{ session: BreastfeedingSession }>(
          babyId,
          `/breastfeeding-session${id ? `/${id}` : ''}`,
          { method: 'POST', body: input, signal: AbortSignal.timeout(20_000) },
        );
        invalidateBabyDomain(client, babyId, 'records');
        return result.session;
      } finally {
        void client.invalidateQueries({ queryKey: ['babies', babyId, 'live-breastfeeding'] });
      }
    },
  });
}
