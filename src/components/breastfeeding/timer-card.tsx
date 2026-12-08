import { Timer } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { EntityDrawer } from '@/components/entity-drawer';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useActiveBaby } from '@/lib/baby';
import {
  type BreastfeedingSession,
  breastfeedingElapsed,
  useBreastfeedingMutation,
  useBreastfeedingQuery,
} from '@/lib/live-breastfeeding';

interface FinishDraft {
  session: BreastfeedingSession;
  action: 'finish' | 'cancel';
  left: string;
  right: string;
  note: string;
  at: string;
}

/** 首页和喂养页读取同一持久计时；确认草稿固定原revision，后台刷新不覆写用户修正。 */
export function BreastfeedingTimerCard() {
  const { activeBaby } = useActiveBaby();
  const canWrite = !!activeBaby && activeBaby.access_role !== 'viewer';
  const query = useBreastfeedingQuery(),
    mutation = useBreastfeedingMutation();
  const [now, setNow] = useState(Date.now),
    [draft, setDraft] = useState<FinishDraft | null>(null),
    [message, setMessage] = useState('');
  const lock = useRef(false);
  useEffect(() => {
    setDraft(null);
    setMessage('');
  }, [activeBaby?.id, canWrite]);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  const session = query.data?.session;
  const elapsed = session ? breastfeedingElapsed(session, now) : { left: 0, right: 0 };
  const totalSeconds = elapsed.left + elapsed.right;
  function confirm(action: 'finish' | 'cancel') {
    if (!canWrite || !session) return;
    const at = new Date();
    const duration = breastfeedingElapsed(session, at.getTime());
    setDraft({
      session,
      action,
      left: String(Math.floor(duration.left / 60)),
      right: String(Math.floor(duration.right / 60)),
      note: '',
      at: at.toISOString(),
    });
    setMessage('');
  }
  async function act(action: 'start' | 'switch' | 'pause' | 'resume', side?: 'left' | 'right') {
    if (!canWrite || lock.current) return;
    lock.current = true;
    setMessage('');
    try {
      await mutation.mutateAsync({
        id: session?.id,
        action,
        side,
        revision: session?.revision ?? 0,
        at: new Date().toISOString(),
      });
    } catch (error) {
      setMessage(error instanceof Error ? `${error.message} 可刷新状态核对后继续。` : '操作未完成，请刷新核对');
    } finally {
      lock.current = false;
    }
  }
  async function finish() {
    if (!canWrite || !draft || lock.current) return;
    lock.current = true;
    setMessage('');
    try {
      if (!/^\d+$/.test(draft.left) || !/^\d+$/.test(draft.right)) throw new Error('请填写整数分钟');
      const left = Number(draft.left),
        right = Number(draft.right);
      if (draft.action === 'finish' && (left + right < 1 || left + right > 180))
        throw new Error('左右时长合计须在1至180分钟之间');
      const result = await mutation.mutateAsync({
        id: draft.session.id,
        action: draft.action,
        revision: draft.session.revision,
        at: draft.at,
        left_min: left,
        right_min: right,
        note: draft.note,
      });
      setMessage(
        draft.action === 'cancel'
          ? '已取消，未生成喂养记录。'
          : result.record_id
            ? '亲喂记录已保存。'
            : '这次亲喂已结束，原记录已移除。',
      );
      setDraft(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存结果待确认，可明确重试原结束操作');
    } finally {
      lock.current = false;
    }
  }
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Timer className="size-4 text-feeding" />
            亲喂计时
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {message && (
            <p role="status" className="text-sm">
              {message}
            </p>
          )}
          {query.isLoading ? (
            <p>正在读取计时…</p>
          ) : query.isError && !session ? (
            <Button variant="outline" onClick={() => void query.refetch()}>
              加载失败，重新读取
            </Button>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {session
                  ? `${session.status === 'paused' ? '已暂停' : session.side === 'left' ? '左侧进行中' : '右侧进行中'} · 左${Math.floor(elapsed.left / 60)}分${Math.floor(elapsed.left % 60)}秒 / 右${Math.floor(elapsed.right / 60)}分${Math.floor(elapsed.right % 60)}秒`
                  : '开始亲喂后可换侧、暂停，结束时确认时长。'}
              </p>
              {session && (
                <p className="text-sm">
                  有效亲喂合计 {Math.floor(totalSeconds / 60)} 分 {Math.floor(totalSeconds % 60)} 秒（不含暂停）
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {!session ? (
                  <>
                    <Button disabled={mutation.isPending || !canWrite} onClick={() => void act('start', 'left')}>
                      左侧开始
                    </Button>
                    <Button
                      variant="outline"
                      disabled={mutation.isPending || !canWrite}
                      onClick={() => void act('start', 'right')}
                    >
                      右侧开始
                    </Button>
                  </>
                ) : (
                  <>
                    {session.status === 'active' ? (
                      <>
                        <Button
                          variant="outline"
                          disabled={mutation.isPending || !canWrite}
                          onClick={() => void act('switch', session.side === 'left' ? 'right' : 'left')}
                        >
                          换到{session.side === 'left' ? '右' : '左'}侧
                        </Button>
                        <Button
                          variant="outline"
                          disabled={mutation.isPending || !canWrite}
                          onClick={() => void act('pause')}
                        >
                          暂停
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="outline"
                          disabled={mutation.isPending || !canWrite}
                          onClick={() => void act('resume', 'left')}
                        >
                          继续左侧
                        </Button>
                        <Button
                          variant="outline"
                          disabled={mutation.isPending || !canWrite}
                          onClick={() => void act('resume', 'right')}
                        >
                          继续右侧
                        </Button>
                      </>
                    )}
                    <Button disabled={mutation.isPending || !canWrite} onClick={() => confirm('finish')}>
                      结束并确认
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={mutation.isPending || !canWrite}
                      onClick={() => confirm('cancel')}
                    >
                      取消计时
                    </Button>
                  </>
                )}
                <Button variant="ghost" disabled={mutation.isPending} onClick={() => void query.refetch()}>
                  刷新状态
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      <EntityDrawer
        open={canWrite && draft !== null}
        onOpenChange={(open) => {
          if (!open) setDraft(null);
        }}
        pending={mutation.isPending}
        title={draft?.action === 'cancel' ? '取消亲喂计时' : '确认亲喂时长'}
        description={
          draft?.action === 'cancel'
            ? '取消后不会生成正式记录。'
            : '暂停时间不计入；可修正左右分钟，合计1至180分钟，最终只保存一次亲喂。'
        }
        footer={
          <Button disabled={mutation.isPending || !canWrite} onClick={() => void finish()}>
            {mutation.isPending ? '处理中…' : '确认'}
          </Button>
        }
      >
        {message && (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}
        {draft?.action === 'finish' && (
          <fieldset disabled={mutation.isPending || !canWrite} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="breast-left-min">左侧分钟</FieldLabel>
              <Input
                id="breast-left-min"
                inputMode="numeric"
                value={draft.left}
                onChange={(e) => setDraft({ ...draft, left: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="breast-right-min">右侧分钟</FieldLabel>
              <Input
                id="breast-right-min"
                inputMode="numeric"
                value={draft.right}
                onChange={(e) => setDraft({ ...draft, right: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="breast-note">备注</FieldLabel>
              <Input
                id="breast-note"
                value={draft.note}
                onChange={(e) => setDraft({ ...draft, note: e.target.value })}
              />
            </Field>
          </fieldset>
        )}
      </EntityDrawer>
    </>
  );
}
