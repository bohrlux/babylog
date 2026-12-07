import { babyApiRequest, invalidateBabyDomain, useBabyMutation, useBabyQuery } from '@/lib/baby-api';

export interface ReminderInput {
  kind: 'medicine' | 'checkup' | 'custom';
  title: string;
  start_date: string;
  local_time: string;
  timezone: string;
  recurrence: 'once' | 'daily' | 'weekly';
  end_date: string;
  location: string;
  note: string;
  medicine_name: string;
  medicine_dosage: string;
  paused: boolean;
  revision: number;
}
export interface ReminderPlan extends ReminderInput {
  id: number;
}
export interface ReminderOccurrence {
  plan_id: number;
  revision: number;
  local_date: string;
  scheduled_at: string;
  title: string;
  kind: ReminderInput['kind'];
  today: boolean;
  overdue: boolean;
}
interface ReminderOutcome {
  id: number;
  plan_id: number;
  local_date: string;
  scheduled_at: string;
  action: 'completed' | 'skipped';
  title: string;
  kind: ReminderInput['kind'];
  handled_at: string;
  actual_at: string;
  health_record_id: number | null;
}
interface ReminderOverview {
  plans: ReminderPlan[];
  pending: ReminderOccurrence[];
  history: ReminderOutcome[];
  history_truncated: boolean;
}
interface ReminderHandling {
  revision: number;
  local_date: string;
  scheduled_at: string;
  action: 'completed' | 'skipped';
  actual_at: string;
  medicine_name: string;
  medicine_dosage: string;
}

/** 提醒总览复用当前宝宝查询范围，供首页与提醒页共享刷新。 */
export function useRemindersQuery() {
  return useBabyQuery({
    queryKey: (id) => ['babies', id, 'reminders'],
    queryFn: (id, signal) => babyApiRequest<ReminderOverview>(id, '/reminders', { signal }),
  });
}

type ReminderWrite =
  | { type: 'save'; id?: number; input: ReminderInput }
  | { type: 'handle'; id: number; input: ReminderHandling };

/** 保存后刷新提醒；完成事项同时刷新记录、默认值和看板。 */
export function useReminderMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, request: ReminderWrite, client) => {
      if (request.type === 'save') {
        await babyApiRequest(babyId, `/reminders${request.id ? `/${request.id}` : ''}`, {
          method: request.id ? 'PUT' : 'POST',
          body: request.input,
        });
      } else {
        await babyApiRequest(babyId, `/reminders/${request.id}/handle`, { method: 'POST', body: request.input });
        invalidateBabyDomain(client, babyId, 'records');
      }
      void client.invalidateQueries({ queryKey: ['babies', babyId, 'reminders'] });
      void client.invalidateQueries({ queryKey: ['babies', babyId, 'handoff'] });
    },
  });
}

/** 只复制可编辑字段，避免将服务端 ID 随严格 JSON 请求回传。 */
export function reminderInputFromPlan(plan: ReminderPlan): ReminderInput {
  const { id: _id, ...input } = plan;
  return input;
}
