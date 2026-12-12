import { Moon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DateTimeInputRow } from '@/components/date-time-input-row';
import { EntityDrawer } from '@/components/entity-drawer';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { elapsedSleepMinutes, type SleepSession, useLiveSleepMutation, useLiveSleepQuery } from '@/lib/live-sleep';
import { formatDurationMin, formatLocalDateKey } from '@/lib/time';

function localParts(date: Date) {
  return {
    date: formatLocalDateKey(date),
    time: `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`,
  };
}
interface SleepDraft {
  mode: 'start' | 'edit' | 'finish' | 'cancel';
  session: SleepSession | null;
  date: string;
  time: string;
  subtype: 'nap' | 'night';
  note: string;
}

/** 进行中睡眠独立于已完成统计；草稿仅在显式打开时初始化，后台刷新不会覆写。 */
export function LiveSleepCard({ babyId, canWrite }: { readonly babyId: number | null; readonly canWrite: boolean }) {
  const query = useLiveSleepQuery();
  const mutation = useLiveSleepMutation();
  const [now, setNow] = useState(Date.now);
  const [draft, setDraft] = useState<SleepDraft | null>(null);
  const [error, setError] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const lock = useRef(false);
  useEffect(() => {
    setDraft(null);
    setError('');
    setSavedMessage('');
  }, [babyId, canWrite]);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const session = query.data?.session ?? null;
  const minutes = session ? elapsedSleepMinutes(session.started_at, now) : 0;
  function open(mode: SleepDraft['mode']) {
    if (!canWrite) return;
    const parts = localParts(mode === 'edit' && session ? new Date(session.started_at) : new Date());
    setError('');
    setSavedMessage('');
    setDraft({ mode, session, ...parts, subtype: session?.subtype ?? 'nap', note: session?.note ?? '' });
  }
  async function submit() {
    if (!canWrite || !draft || lock.current) return;
    lock.current = true;
    setError('');
    try {
      if (draft.mode === 'cancel' && draft.session) {
        await mutation.mutateAsync({
          action: 'cancel',
          id: draft.session.id,
          revision: draft.session.revision,
          ended_at: '',
        });
      } else {
        const timestamp = new Date(`${draft.date}T${draft.time}`);
        if (!Number.isFinite(timestamp.getTime())) throw new Error('请填写有效日期与时间');
        if (draft.mode === 'finish' && draft.session) {
          const result = await mutation.mutateAsync({
            action: 'finish',
            id: draft.session.id,
            revision: draft.session.revision,
            ended_at: timestamp.toISOString(),
          });
          setSavedMessage(result.record_id ? '睡眠记录已保存。' : '这次睡眠此前已结束，原记录已移除。');
        } else {
          await mutation.mutateAsync({
            action: 'save',
            id: draft.session?.id,
            revision: draft.session?.revision ?? 0,
            subtype: draft.subtype,
            started_at: timestamp.toISOString(),
            note: draft.note,
          });
        }
      }
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试');
    } finally {
      lock.current = false;
    }
  }
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Moon className="size-4 text-sleep" />
            {session ? '正在睡眠' : '睡眠计时'}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {savedMessage && (
            <p role="status" className="text-sm text-success-soft-foreground">
              {savedMessage}
            </p>
          )}
          {query.isLoading ? (
            <p className="text-sm text-muted-foreground">正在读取睡眠状态…</p>
          ) : query.isError && !query.data ? (
            <Button variant="outline" onClick={() => void query.refetch()}>
              状态加载失败，重试
            </Button>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {session
                  ? `${new Date(session.started_at).toLocaleString('zh-CN')} 开始 · 已持续 ${formatDurationMin(minutes)}`
                  : '睡着时记下开始，醒来后确认结束。'}
              </p>
              {minutes > 1440 && (
                <p className="text-sm text-destructive">已超过 24 小时，请修正开始或结束时间后保存。</p>
              )}
              <div className="flex flex-wrap gap-2">
                {session ? (
                  <>
                    <Button disabled={mutation.isPending || !canWrite} onClick={() => open('finish')}>
                      醒了，确认结束
                    </Button>
                    <Button variant="outline" disabled={mutation.isPending || !canWrite} onClick={() => open('edit')}>
                      修正开始
                    </Button>
                    <Button variant="ghost" disabled={mutation.isPending || !canWrite} onClick={() => open('cancel')}>
                      取消误触
                    </Button>
                  </>
                ) : (
                  <Button disabled={mutation.isPending || !canWrite} onClick={() => open('start')}>
                    睡着了
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">进行中时长尚未计入已完成睡眠统计。</p>
            </>
          )}
        </CardContent>
      </Card>
      <EntityDrawer
        open={canWrite && draft !== null}
        pending={mutation.isPending}
        onOpenChange={(value) => {
          if (!value) setDraft(null);
        }}
        title={draft?.mode === 'finish' ? '确认醒来时间' : draft?.mode === 'cancel' ? '取消本次计时' : '记录入睡时间'}
      >
        {draft && (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {draft.mode === 'cancel' ? (
              <p className="text-sm">取消后不会生成睡眠记录，确认这是一次误触？</p>
            ) : (
              <>
                <DateTimeInputRow
                  dateValue={draft.date}
                  timeValue={draft.time}
                  dateAriaLabel="睡眠日期"
                  timeAriaLabel="睡眠时间"
                  dateLabel={draft.mode === 'finish' ? '醒来日期' : '入睡日期'}
                  timeLabel={draft.mode === 'finish' ? '醒来时间' : '入睡时间'}
                  disabled={mutation.isPending || !canWrite}
                  onDateChange={(date) => setDraft({ ...draft, date })}
                  onTimeChange={(time) => setDraft({ ...draft, time })}
                />
                {draft.mode !== 'finish' && (
                  <>
                    <div className="flex gap-2">
                      {(['nap', 'night'] as const).map((subtype) => (
                        <Button
                          key={subtype}
                          type="button"
                          variant={draft.subtype === subtype ? 'secondary' : 'outline'}
                          disabled={mutation.isPending || !canWrite}
                          onClick={() => setDraft({ ...draft, subtype })}
                        >
                          {subtype === 'nap' ? '白天小睡' : '夜间睡眠'}
                        </Button>
                      ))}
                    </div>
                    <Field>
                      <FieldLabel htmlFor="sleep-session-note">备注</FieldLabel>
                      <Input
                        id="sleep-session-note"
                        disabled={mutation.isPending || !canWrite}
                        value={draft.note}
                        onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                      />
                    </Field>
                  </>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" disabled={mutation.isPending || !canWrite}>
              {mutation.isPending ? '保存中…' : draft.mode === 'cancel' ? '确认取消' : '确认保存'}
            </Button>
          </form>
        )}
      </EntityDrawer>
    </>
  );
}
