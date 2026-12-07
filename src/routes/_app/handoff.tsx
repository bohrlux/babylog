import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { DateTimeInputRow } from '@/components/date-time-input-row';
import { EntityDrawer } from '@/components/entity-drawer';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SegmentedControl } from '@/components/ui/choice-controls';
import { useActiveBaby } from '@/lib/baby';
import { useHandoffQuery } from '@/lib/handoff';
import {
  ACCEPTANCE_LABELS,
  BREAST_SIDE_LABELS,
  type CareRecord,
  DIAPER_KIND_LABELS,
  type EditableRecord,
  type FeedingRecord,
  type HealthRecord,
  STOOL_COLOR_LABELS,
  STOOL_CONSISTENCY_LABELS,
} from '@/lib/records';
import { combineLocalDateTimeToISO, formatLocalDateKey, getBrowserTimeZone } from '@/lib/time';
import { useOverlayStore } from '@/stores/overlays';

export const Route = createFileRoute('/_app/handoff')({ component: HandoffPage });
const modes = [
  { value: '12', label: '最近12小时' },
  { value: '24', label: '最近24小时' },
  { value: 'custom', label: '指定开始' },
] as const;
type Event = { key: string; at: string; label: string; target: EditableRecord };
function feedingLabel(r: FeedingRecord) {
  return r.subtype === 'solid'
    ? `辅食 ${r.solid_food ?? ''} ${r.solid_amount ?? ''} ${r.acceptance ? ACCEPTANCE_LABELS[r.acceptance] : ''}`
    : r.feeding_mode === 'direct'
      ? `亲喂 ${r.breast_side ? BREAST_SIDE_LABELS[r.breast_side] : ''} ${r.duration_min ?? 0}分钟`
      : `${r.subtype === 'formula' ? '配方奶' : '瓶喂母乳'} ${r.amount_ml ?? 0}毫升`;
}
function medicineLabel(r: HealthRecord) {
  return `用药 ${r.medicine_name ?? ''} ${r.medicine_dosage ?? ''}`;
}
function diaperLabel(r: CareRecord) {
  return [
    '换尿布',
    r.diaper_kind ? DIAPER_KIND_LABELS[r.diaper_kind] : '',
    r.stool_consistency ? STOOL_CONSISTENCY_LABELS[r.stool_consistency] : '',
    r.stool_color ? STOOL_COLOR_LABELS[r.stool_color] : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
function localTime(at: string) {
  return new Date(at).toLocaleString('zh-CN');
}

/** 交接把正式事件、进行中睡眠和待办分区展示，来源详情与编辑共用原始记录。 */
function HandoffPage() {
  const { activeBaby } = useActiveBaby();
  const [mode, setMode] = useState<'12' | '24' | 'custom'>('12');
  const [window, setWindow] = useState<{ hours?: number; start?: string }>({ hours: 12 });
  const [date, setDate] = useState(() => formatLocalDateKey(new Date())),
    [time, setTime] = useState('00:00'),
    [error, setError] = useState(''),
    [selected, setSelected] = useState<Event | null>(null);
  const query = useHandoffQuery(window),
    data = query.data;
  const events: Event[] = data
    ? [
        ...data.records.feedings.map((record) => ({
          key: `feeding-${record.id}`,
          at: record.recorded_at,
          label: feedingLabel(record),
          target: { category: 'feeding' as const, record },
        })),
        ...data.records.medicines.map((record) => ({
          key: `health-${record.id}`,
          at: record.recorded_at,
          label: medicineLabel(record),
          target: { category: 'health' as const, record },
        })),
        ...data.records.diapers.map((record) => ({
          key: `care-${record.id}`,
          at: record.recorded_at,
          label: diaperLabel(record),
          target: { category: 'care' as const, record },
        })),
      ].sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key))
    : [];
  const currentSelected = selected ? (events.find((event) => event.key === selected.key) ?? null) : null;
  const canWrite = activeBaby?.access_role !== 'viewer';
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">照护交接 · {activeBaby?.nickname}</h1>
        <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
          {query.isFetching ? '更新中…' : '刷新摘要'}
        </Button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>交接时间范围</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <SegmentedControl
            ariaLabel="交接时间范围"
            options={modes}
            value={mode}
            onChange={(value) => {
              setMode(value);
              setError('');
              if (value !== 'custom') setWindow({ hours: Number(value) });
            }}
          />
          {mode === 'custom' && (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                const start = combineLocalDateTimeToISO(date, time);
                if (!start) {
                  setError('请选择有效开始时间');
                  return;
                }
                setError('');
                setWindow({ start });
              }}
            >
              <DateTimeInputRow
                dateValue={date}
                timeValue={time}
                maxDate={formatLocalDateKey(new Date())}
                dateLabel="开始日期"
                timeLabel="开始时间"
                dateAriaLabel="交接开始日期"
                timeAriaLabel="交接开始时间"
                onDateChange={setDate}
                onTimeChange={setTime}
              />
              <Button type="submit">查看此后记录</Button>
            </form>
          )}
          <p className="text-sm text-muted-foreground">
            时区：{getBrowserTimeZone()}。最多查看过去七天；仅含服务器已确认记录。
          </p>
          {data && (
            <p className="text-sm">
              {localTime(data.records.started_at)} — {localTime(data.records.updated_at)} · 最近成功更新{' '}
              {new Date(query.dataUpdatedAt).toLocaleTimeString('zh-CN')}
            </p>
          )}
          {(error || query.isError) && (
            <Alert>{error || (query.error instanceof Error ? query.error.message : '摘要加载失败，请重试')}</Alert>
          )}
        </CardContent>
      </Card>
      {query.isLoading ? (
        <p>正在读取交接摘要…</p>
      ) : (
        data && (
          <>
            <Card>
              <CardHeader>
                <CardTitle>当前睡眠</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p>
                  {data.sleep
                    ? `正在${data.sleep.subtype === 'nap' ? '小睡' : '夜间睡眠'}，${localTime(data.sleep.started_at)}开始；尚未计入完成记录。`
                    : '当前没有进行中的睡眠。'}
                </p>
                <Button variant="outline" render={<Link to="/sleep" />} nativeButton={false}>
                  {canWrite ? '查看或结束睡眠' : '查看睡眠记录'}
                </Button>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>待办与未来24小时</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.pending.length === 0 ? (
                  <p className="text-sm text-muted-foreground">暂无近期未完成事项。</p>
                ) : (
                  data.pending.map((item) => (
                    <div key={`${item.plan_id}-${item.local_date}`} className="rounded-lg border p-3">
                      <p>{item.title}</p>
                      <p className="text-sm text-muted-foreground">
                        {localTime(item.scheduled_at)} · {item.overdue ? '已逾期' : '待处理'}
                      </p>
                    </div>
                  ))
                )}
                <Button variant="outline" render={<Link to="/reminders" />} nativeButton={false}>
                  {canWrite ? '查看或完成待办' : '查看待办'}
                </Button>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>已确认的照护记录（{events.length}）</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">此时间范围内没有喂养、用药或换尿布记录。</p>
                ) : (
                  events.map((event) => (
                    <div
                      key={event.key}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <p className="font-medium">{event.label}</p>
                        <p className="text-sm text-muted-foreground">
                          {localTime(event.at)} ·{' '}
                          {event.target.record.created_by
                            ? `记录人：${event.target.record.created_by}`
                            : '历史家庭记录'}
                        </p>
                        {event.target.record.note && <p className="break-words text-sm">{event.target.record.note}</p>}
                      </div>
                      <Button size="sm" variant="outline" onClick={() => setSelected(event)}>
                        查看原记录
                      </Button>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </>
        )
      )}
      <EntityDrawer
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title="原始照护记录"
        description="内容来自当前宝宝的正式记录。"
        footer={
          currentSelected && canWrite ? (
            <Button
              onClick={() => {
                const target = currentSelected.target;
                setSelected(null);
                useOverlayStore.getState().openQuickEdit(target);
              }}
            >
              修正这条记录
            </Button>
          ) : undefined
        }
      >
        {currentSelected ? (
          <div className="space-y-3">
            <p>{currentSelected.label}</p>
            <p>{localTime(currentSelected.at)}</p>
            <p>记录人：{currentSelected.target.record.created_by ?? '历史家庭记录'}</p>
            <p>创建时间：{localTime(currentSelected.target.record.created_at)}</p>
            <p>
              最近修改：{currentSelected.target.record.updated_by ?? '历史来源未知'} ·{' '}
              {localTime(currentSelected.target.record.updated_at)}
            </p>
            <p className="break-words">{currentSelected.target.record.note || '无备注'}</p>
          </div>
        ) : (
          <p>记录已更新、移除或不在当前时间范围内，请刷新核对。</p>
        )}
      </EntityDrawer>
    </div>
  );
}
