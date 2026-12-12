import { babyApiRequest, useBabyQuery } from '@/lib/baby-api';
import type { SleepSession } from '@/lib/live-sleep';
import type { CareRecord, FeedingRecord, HealthRecord } from '@/lib/records';
import type { ReminderOccurrence } from '@/lib/reminders';

export interface Handoff {
  records: {
    started_at: string;
    updated_at: string;
    feedings: FeedingRecord[];
    medicines: HealthRecord[];
    diapers: CareRecord[];
  };
  sleep: SleepSession | null;
  pending: ReminderOccurrence[];
}

/** 交接查询仅获取服务端确认记录，按宝宝和时间窗隔离并参与记录写入失效。 */
export function useHandoffQuery(window: { hours?: number; start?: string }) {
  return useBabyQuery({
    queryKey: (id) => ['babies', id, 'handoff', window],
    queryFn: (id, signal) => babyApiRequest<Handoff>(id, '/handoff', { query: window, signal }),
    refetchInterval: 60_000,
  });
}
