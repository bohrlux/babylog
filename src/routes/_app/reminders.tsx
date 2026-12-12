import { createFileRoute, Link } from '@tanstack/react-router';
import { BellRing, Plus, Syringe } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DateTimeInputRow } from '@/components/date-time-input-row';
import { EntityDrawer } from '@/components/entity-drawer';
import { ListPageCard } from '@/components/list-page-card';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { TimePicker } from '@/components/ui/time-picker';
import { useActiveBaby, useActiveBabyId } from '@/lib/baby';
import { exportReminderCalendar } from '@/lib/ics';
import {
  type ReminderInput,
  type ReminderOccurrence,
  type ReminderPlan,
  reminderInputFromPlan,
  useReminderMutation,
  useRemindersQuery,
} from '@/lib/reminders';
import { formatLocalDateKey, getBrowserTimeZone } from '@/lib/time';

export const Route = createFileRoute('/_app/reminders')({ component: RemindersPage });
const KINDS = { medicine: '用药', checkup: '儿保体检', custom: '自定义' } as const;
const REPEATS = { once: '一次性', daily: '每天', weekly: '每周' } as const;
function blankPlan(): ReminderInput {
  return {
    kind: 'custom',
    title: '',
    start_date: formatLocalDateKey(new Date()),
    local_time: '09:00',
    timezone: getBrowserTimeZone(),
    recurrence: 'once',
    end_date: '',
    location: '',
    note: '',
    medicine_name: '',
    medicine_dosage: '',
    paused: false,
    revision: 0,
  };
}
function localDateTimeNow() {
  const now = new Date();
  return `${formatLocalDateKey(now)}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}
function RemindersPage() {
  const babyId = useActiveBabyId();
  const { activeBaby } = useActiveBaby();
  const canWrite = !!activeBaby && activeBaby.access_role !== 'viewer';
  const query = useRemindersQuery();
  const mutation = useReminderMutation();
  const lock = useRef(false);
  const [view, setView] = useState<'today' | 'upcoming' | 'history' | 'plans'>('today');
  const [editing, setEditing] = useState<{ id?: number; draft: ReminderInput } | null>(null);
  const [handling, setHandling] = useState<{
    occurrence: ReminderOccurrence;
    plan: ReminderPlan;
    actual: string;
    name: string;
    dosage: string;
  } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setEditing(null);
    setHandling(null);
    setError('');
  }, [babyId, canWrite]);
  const pending = mutation.isPending;
  const data = query.data;
  async function write(request: Parameters<typeof mutation.mutateAsync>[0], close = false) {
    if (!canWrite || lock.current) return;
    lock.current = true;
    setError('');
    try {
      await mutation.mutateAsync(request);
      if (close) {
        setEditing(null);
        setHandling(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试');
    } finally {
      lock.current = false;
    }
  }
  function editField<K extends keyof ReminderInput>(key: K, value: ReminderInput[K]) {
    setEditing((current) => {
      if (!current) return null;
      const draft = { ...current.draft, [key]: value };
      if (key === 'kind' && value !== 'medicine') {
        draft.medicine_name = '';
        draft.medicine_dosage = '';
      }
      if (key === 'recurrence' && value === 'once') draft.end_date = '';
      return { ...current, draft };
    });
  }
  const occurrences = (data?.pending ?? []).filter((item) =>
    view === 'today' ? item.today || item.overdue : !item.today && !item.overdue,
  );
  return (
    <>
      <ListPageCard
        title="提醒待办"
        badge={<BellRing className="size-5 text-care" />}
        actions={
          <Button
            disabled={pending || !canWrite}
            onClick={() => {
              setError('');
              setEditing({ draft: blankPlan() });
            }}
          >
            <Plus className="size-4" />
            新增提醒
          </Button>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            这里显示应用内待办。导入系统日历后由日历应用提醒；如需关闭应用后接收通知，可在设置中配置 Bark、ntfy、Webhook
            或企微飞书推送。
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" render={<Link to="/vaccines" />} nativeButton={false}>
              <Syringe className="size-4" />
              查看疫苗接种计划
            </Button>
            <Button variant="outline" render={<Link to="/settings" />} nativeButton={false}>
              配置后台推送通知
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {(['today', 'upcoming', 'history', 'plans'] as const).map((key) => (
              <Button key={key} variant={view === key ? 'secondary' : 'ghost'} onClick={() => setView(key)}>
                {{ today: '今日与逾期', upcoming: '即将到期', history: '已处理', plans: '全部计划' }[key]}
              </Button>
            ))}
          </div>
          {error && !editing && !handling && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {query.isLoading && <p className="text-sm text-muted-foreground">正在加载提醒…</p>}
          {query.isError && !data && (
            <Button variant="outline" onClick={() => void query.refetch()}>
              加载失败，重试
            </Button>
          )}
          {view === 'plans' ? (
            (data?.plans ?? []).map((plan) => (
              <div key={plan.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
                <div>
                  <p className="font-medium">
                    {plan.title} · {KINDS[plan.kind]}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {REPEATS[plan.recurrence]} {plan.local_time} · {plan.timezone}
                    {plan.paused ? ' · 已暂停' : ''}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={pending || !canWrite}
                    onClick={() => {
                      setError('');
                      setEditing({ id: plan.id, draft: reminderInputFromPlan(plan) });
                    }}
                  >
                    编辑
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={pending || !canWrite}
                    onClick={() =>
                      void write({
                        type: 'save',
                        id: plan.id,
                        input: { ...reminderInputFromPlan(plan), paused: !plan.paused },
                      })
                    }
                  >
                    {plan.paused ? '恢复' : '暂停'}
                  </Button>
                </div>
              </div>
            ))
          ) : view === 'history' ? (
            <>
              {(data?.history ?? []).map((item) => (
                <div key={item.id} className="rounded-xl border p-4">
                  <p className="font-medium">
                    {item.title} · {item.action === 'completed' ? '已完成' : '已跳过'}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {item.local_date} ·{' '}
                    {item.actual_at
                      ? `实际完成于 ${new Date(item.actual_at).toLocaleString('zh-CN')}`
                      : `处理于 ${new Date(item.handled_at).toLocaleString('zh-CN')}`}
                    {item.health_record_id ? ' · 已关联用药记录' : ''}
                  </p>
                </div>
              ))}
              {data?.history_truncated && <p className="text-sm text-muted-foreground">显示最近 100 次处理记录。</p>}
            </>
          ) : (
            occurrences.map((item) => {
              const plan = data?.plans.find((candidate) => candidate.id === item.plan_id);
              if (!plan) return null;
              return (
                <div key={`${item.plan_id}/${item.local_date}`} className="space-y-3 rounded-xl border p-4">
                  <div>
                    <p className="font-medium">
                      {item.title} · {KINDS[item.kind]}
                      {item.overdue ? ' · 已到时间' : ''}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {new Date(item.scheduled_at).toLocaleString('zh-CN')} · 计划时区 {plan.timezone}
                    </p>
                    {plan.location && <p className="text-sm">{plan.location}</p>}
                    {plan.note && <p className="text-sm text-muted-foreground">{plan.note}</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={pending || !canWrite}
                      onClick={() => {
                        setError('');
                        setHandling({
                          occurrence: item,
                          plan,
                          actual: localDateTimeNow(),
                          name: plan.medicine_name,
                          dosage: plan.medicine_dosage,
                        });
                      }}
                    >
                      {item.kind === 'medicine' ? '确认已用药' : '完成'}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={pending || !canWrite}
                      onClick={() =>
                        void write({
                          type: 'handle',
                          id: item.plan_id,
                          input: {
                            revision: item.revision,
                            local_date: item.local_date,
                            scheduled_at: item.scheduled_at,
                            action: 'skipped',
                            actual_at: '',
                            medicine_name: '',
                            medicine_dosage: '',
                          },
                        })
                      }
                    >
                      跳过本次
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => {
                        if (babyId !== null)
                          exportReminderCalendar({
                            babyId,
                            planId: item.plan_id,
                            localDate: item.local_date,
                            scheduledAt: item.scheduled_at,
                            title: item.title,
                            location: plan.location,
                            note: plan.note,
                          });
                      }}
                    >
                      保存到日历
                    </Button>
                  </div>
                </div>
              );
            })
          )}
          {data &&
            (view === 'plans'
              ? data.plans.length === 0
              : view === 'history'
                ? data.history.length === 0
                : occurrences.length === 0) && (
              <p className="py-6 text-center text-sm text-muted-foreground">这里暂时没有事项。</p>
            )}
        </div>
      </ListPageCard>
      <EntityDrawer
        open={canWrite && editing !== null}
        pending={pending}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title={editing?.id ? '编辑提醒' : '新增提醒'}
        description="时间按计划时区重复，暂停或修改计划不会改写已处理历史。"
      >
        {editing && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void write({ type: 'save', id: editing.id, input: editing.draft }, true);
            }}
          >
            <Field>
              <FieldLabel>类型</FieldLabel>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(KINDS) as Array<ReminderInput['kind']>).map((key) => (
                  <Button
                    key={key}
                    type="button"
                    disabled={pending || !canWrite}
                    variant={editing.draft.kind === key ? 'secondary' : 'outline'}
                    onClick={() => editField('kind', key)}
                  >
                    {KINDS[key]}
                  </Button>
                ))}
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="reminder-title">标题</FieldLabel>
              <Input
                id="reminder-title"
                required
                maxLength={80}
                disabled={pending || !canWrite}
                value={editing.draft.title}
                onChange={(e) => editField('title', e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>重复方式</FieldLabel>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(REPEATS) as Array<ReminderInput['recurrence']>).map((key) => (
                  <Button
                    key={key}
                    type="button"
                    disabled={pending || !canWrite}
                    variant={editing.draft.recurrence === key ? 'secondary' : 'outline'}
                    onClick={() => editField('recurrence', key)}
                  >
                    {REPEATS[key]}
                  </Button>
                ))}
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="reminder-start">开始日期</FieldLabel>
              <DatePicker
                id="reminder-start"
                ariaLabel="开始日期"
                disabled={pending || !canWrite}
                value={editing.draft.start_date}
                onChange={(value) => editField('start_date', value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="reminder-time">提醒时间</FieldLabel>
              <TimePicker
                id="reminder-time"
                ariaLabel="提醒时间"
                disabled={pending || !canWrite}
                value={editing.draft.local_time}
                onChange={(value) => editField('local_time', value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="reminder-zone">计划时区</FieldLabel>
              <Input
                id="reminder-zone"
                required
                disabled={pending || !canWrite}
                value={editing.draft.timezone}
                onChange={(e) => editField('timezone', e.target.value)}
              />
            </Field>
            {editing.draft.recurrence !== 'once' && (
              <Field>
                <FieldLabel htmlFor="reminder-end">截止日期（可留空）</FieldLabel>
                <DatePicker
                  id="reminder-end"
                  ariaLabel="截止日期"
                  clearable
                  disabled={pending || !canWrite}
                  value={editing.draft.end_date}
                  min={editing.draft.start_date}
                  onChange={(value) => editField('end_date', value)}
                />
              </Field>
            )}
            {editing.draft.kind === 'medicine' && (
              <>
                <Field>
                  <FieldLabel htmlFor="reminder-medicine">药品名称</FieldLabel>
                  <Input
                    id="reminder-medicine"
                    required
                    maxLength={80}
                    disabled={pending || !canWrite}
                    value={editing.draft.medicine_name}
                    onChange={(e) => editField('medicine_name', e.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="reminder-dosage">计划剂量</FieldLabel>
                  <Input
                    id="reminder-dosage"
                    maxLength={40}
                    disabled={pending || !canWrite}
                    value={editing.draft.medicine_dosage}
                    onChange={(e) => editField('medicine_dosage', e.target.value)}
                  />
                </Field>
              </>
            )}
            <Field>
              <FieldLabel htmlFor="reminder-location">地点</FieldLabel>
              <Input
                id="reminder-location"
                maxLength={160}
                disabled={pending || !canWrite}
                value={editing.draft.location}
                onChange={(e) => editField('location', e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="reminder-note">准备事项或备注</FieldLabel>
              <Input
                id="reminder-note"
                maxLength={500}
                disabled={pending || !canWrite}
                value={editing.draft.note}
                onChange={(e) => editField('note', e.target.value)}
              />
            </Field>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" disabled={pending || !canWrite}>
              {pending ? '保存中…' : '保存提醒'}
            </Button>
          </form>
        )}
      </EntityDrawer>
      <EntityDrawer
        open={canWrite && handling !== null}
        pending={pending}
        onOpenChange={(open) => {
          if (!open) setHandling(null);
        }}
        title="确认本次完成"
        description={handling?.plan.title}
      >
        {handling && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const actual = new Date(handling.actual);
              if (!Number.isFinite(actual.getTime())) {
                setError('请填写有效时间');
                return;
              }
              void write(
                {
                  type: 'handle',
                  id: handling.occurrence.plan_id,
                  input: {
                    revision: handling.occurrence.revision,
                    local_date: handling.occurrence.local_date,
                    scheduled_at: handling.occurrence.scheduled_at,
                    action: 'completed',
                    actual_at: actual.toISOString(),
                    medicine_name: handling.name,
                    medicine_dosage: handling.dosage,
                  },
                },
                true,
              );
            }}
          >
            <Field>
              <FieldLabel htmlFor="reminder-actual">实际完成时间（当前设备时区）</FieldLabel>
              <DateTimeInputRow
                dateId="reminder-actual"
                dateAriaLabel="实际完成日期"
                timeAriaLabel="实际完成时间"
                disabled={pending || !canWrite}
                dateValue={handling.actual.split('T')[0] ?? ''}
                timeValue={handling.actual.split('T')[1] ?? ''}
                onDateChange={(value) =>
                  setHandling({ ...handling, actual: `${value}T${handling.actual.split('T')[1] ?? ''}` })
                }
                onTimeChange={(value) =>
                  setHandling({ ...handling, actual: `${handling.actual.split('T')[0] ?? ''}T${value}` })
                }
              />
            </Field>
            {handling.plan.kind === 'medicine' && (
              <>
                <Field>
                  <FieldLabel htmlFor="reminder-actual-name">实际药品名称</FieldLabel>
                  <Input
                    id="reminder-actual-name"
                    required
                    maxLength={80}
                    disabled={pending || !canWrite}
                    value={handling.name}
                    onChange={(e) => setHandling({ ...handling, name: e.target.value })}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="reminder-actual-dose">实际剂量</FieldLabel>
                  <Input
                    id="reminder-actual-dose"
                    maxLength={40}
                    disabled={pending || !canWrite}
                    value={handling.dosage}
                    onChange={(e) => setHandling({ ...handling, dosage: e.target.value })}
                  />
                </Field>
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" disabled={pending || !canWrite}>
              {pending ? '保存中…' : '确认完成并保存'}
            </Button>
          </form>
        )}
      </EntityDrawer>
    </>
  );
}
