import { createFileRoute, Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { DateTimeInputRow } from '@/components/date-time-input-row';
import { DeleteConfirmDialog } from '@/components/delete-confirm-dialog';
import { CareFields } from '@/components/quick-record/care-fields';
import {
  buildQuickRecordSubmission,
  createQuickRecordDraft,
  type QuickRecordDraft,
} from '@/components/quick-record/codecs/draft';
import { resolveTemperaturePresets } from '@/components/quick-record/codecs/health';
import { FeedingFields } from '@/components/quick-record/feeding-fields';
import { HealthFields } from '@/components/quick-record/health-fields';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChoiceCardButton, SegmentedControl } from '@/components/ui/choice-controls';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useDraftUnloadGuard } from '@/hooks/use-draft-unload-guard';
import { lockOfflineQueue } from '@/lib/offline-access';
import {
  disableOfflineQueue,
  enableOfflineQueue,
  enqueueOfflineRecord,
  readOfflineProfile,
  removeOfflineEntry,
  syncOfflineQueue,
} from '@/lib/offline-queue';
import { formatLocalDateKey } from '@/lib/time';
import { useAuthStore } from '@/stores/auth';

export const Route = createFileRoute('/offline')({ component: OfflinePage });
const categories = [
  { value: 'feeding', label: '喂养' },
  { value: 'care', label: '护理' },
  { value: 'health', label: '体温 / 用药' },
] as const;
const stateLabels = {
  queued: '待同步',
  unknown: '结果待确认',
  rejected: '需要修正',
  saved: '已同步',
  removed: '原记录已移除',
  expired: '已到期',
};

/** 本机入口独立于在线业务布局；本地账号标识只解锁队列，不能代替服务器认证。 */
function OfflinePage() {
  const user = useAuthStore((state) => state.user);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const actionLock = useRef(false);
  const [message, setMessage] = useState('');
  const [cleanup, setCleanup] = useState<{ userId: number; id?: string; count: number } | null>(null);
  const [babyId, setBabyId] = useState<number | null>(null);
  const [editing, setEditing] = useState<string | undefined>();
  const [draft, setDraft] = useState(() =>
    createQuickRecordDraft({ mode: 'create', category: 'feeding' }, undefined, new Date()),
  );
  useDraftUnloadGuard(draft.userTouched);
  let profile: ReturnType<typeof readOfflineProfile<QuickRecordDraft>> = null;
  let readError = '';
  try {
    profile = readOfflineProfile<QuickRecordDraft>();
  } catch (error) {
    readError = error instanceof Error ? error.message : '无法读取本机暂存';
  }
  const ownerId = profile?.userId;
  useEffect(() => {
    if (user && ownerId && user.id !== ownerId) lockOfflineQueue();
  }, [user, ownerId]);
  if (user && profile && user.id !== profile.userId) profile = null;
  const activeBaby = profile?.babies.find((b) => b.id === babyId) ?? profile?.babies[0];

  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    window.addEventListener('storage', refresh);
    window.addEventListener('babylog-offline-change', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('babylog-offline-change', refresh);
    };
  }, []);
  useEffect(() => {
    setDraft(createQuickRecordDraft({ mode: 'create', category: 'feeding' }, undefined, new Date()));
    setEditing(undefined);
    setBabyId(null);
  }, [ownerId]);
  useEffect(() => {
    if (!ownerId) return;
    let disposed = false;
    const sync = () => {
      if (!navigator.onLine) return;
      void syncOfflineQueue().catch((error) => {
        if (!disposed) setMessage(error instanceof Error ? error.message : '同步失败');
      });
    };
    sync();
    window.addEventListener('online', sync);
    return () => {
      disposed = true;
      window.removeEventListener('online', sync);
    };
  }, [ownerId]);

  function patch(change: Partial<QuickRecordDraft>) {
    setDraft((prev) => ({ ...prev, ...change, userTouched: true }));
  }
  async function action(work: () => Promise<void>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setMessage('');
    try {
      await work();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '操作未完成，请保留当前输入');
    } finally {
      actionLock.current = false;
      setBusy(false);
      setRevision((n) => n + 1);
    }
  }

  return (
    <main className="mx-auto min-h-svh max-w-3xl space-y-5 px-4 py-6" data-revision={revision}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">本机暂存</h1>
        <Button variant="outline" render={<Link to="/login" search={{ redirect: '/offline' }} />} nativeButton={false}>
          在线登录
        </Button>
      </div>
      <Alert>这里的记录仅保存在此浏览器。显示“已同步”才代表服务器已确认。首版支持喂养、护理、体温和用药新增。</Alert>
      {(message || readError) && <Alert>{message || readError}</Alert>}
      {!profile ? (
        <Card>
          <CardHeader>
            <CardTitle>开启本机暂存</CardTitle>
            <CardDescription>
              每账号最多100笔、512
              KB，30天后停止自动同步。会保存宝宝昵称及照护内容，共享设备请勿开启。退出或切换账号后锁定，原账号在线登录后才能重新解锁。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              disabled={busy || !user || user.must_change_password}
              onClick={() =>
                void action(async () => {
                  if (!user) return;
                  await enableOfflineQueue(user.id);
                  setMessage('本机暂存已开启，离线入口已准备好。');
                })
              }
            >
              {busy ? '准备中…' : user ? '开启并准备离线入口' : '请先在线登录'}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>{profile.username} · 此浏览器</CardTitle>
              <CardDescription>
                当前共 {profile.entries.length} 笔；关闭或清理前请检查未同步项。页面打开且联网时尝试同步。
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <Button
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    await syncOfflineQueue();
                    setMessage('本轮核对已结束，请查看每笔状态。');
                  })
                }
              >
                立即核对与同步
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setCleanup({ userId: profile.userId, count: profile.entries.length })}
              >
                关闭并清理
              </Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{editing ? '修正本机记录' : '暂存一笔'}</CardTitle>
              <CardDescription>
                目标宝宝：{activeBaby?.nickname}。尚未提交的表单刷新前会提示，点击“暂存到本机”后才会持久保存。
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                className="space-y-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void action(async () => {
                    if (!activeBaby) throw new Error('请选择宝宝');
                    const built = buildQuickRecordSubmission(draft, { mode: 'create', category: draft.category });
                    if (!built.ok) throw new Error(built.error);
                    await enqueueOfflineRecord(activeBaby.id, draft, built.request, editing);
                    setDraft(
                      createQuickRecordDraft({ mode: 'create', category: draft.category }, undefined, new Date()),
                    );
                    setEditing(undefined);
                    setMessage('已暂存到本机，尚未确认服务器保存。');
                    if (navigator.onLine) await syncOfflineQueue();
                  });
                }}
              >
                <fieldset disabled={busy} className="space-y-5">
                  <div className="flex flex-wrap gap-2">
                    {profile.babies.map((b) => (
                      <ChoiceCardButton key={b.id} active={activeBaby?.id === b.id} onClick={() => setBabyId(b.id)}>
                        {b.nickname}
                      </ChoiceCardButton>
                    ))}
                  </div>
                  <SegmentedControl
                    ariaLabel="记录分类"
                    options={categories}
                    value={draft.category === 'sleep' ? 'feeding' : draft.category}
                    onChange={(category) => patch({ category })}
                  />
                  {draft.category === 'feeding' && (
                    <FeedingFields
                      state={draft.feeding}
                      frequentMilk={[]}
                      solidPresets={[]}
                      lastBreastSide={null}
                      suggestedBreastSide="left"
                      onChange={(change) => patch({ feeding: { ...draft.feeding, ...change } })}
                    />
                  )}
                  {draft.category === 'care' && (
                    <CareFields
                      state={draft.care}
                      otherPresets={[]}
                      onChange={(change) => patch({ care: { ...draft.care, ...change } })}
                    />
                  )}
                  {draft.category === 'health' && (
                    <HealthFields
                      state={draft.health}
                      temperaturePresets={resolveTemperaturePresets(undefined, false)}
                      medicinePresets={[]}
                      onChange={(change) => patch({ health: { ...draft.health, ...change } })}
                    />
                  )}
                  <DateTimeInputRow
                    dateValue={draft.dateStr}
                    timeValue={draft.timeStr}
                    maxDate={formatLocalDateKey(new Date())}
                    dateAriaLabel="记录日期"
                    timeAriaLabel="记录时间"
                    dateLabel="日期"
                    timeLabel="时间"
                    onDateChange={(dateStr) => patch({ dateStr })}
                    onTimeChange={(timeStr) => patch({ timeStr })}
                  />
                  <Field>
                    <FieldLabel htmlFor="offline-note">备注</FieldLabel>
                    <Input
                      id="offline-note"
                      value={draft.note}
                      onChange={(event) => patch({ note: event.target.value })}
                    />
                  </Field>
                  <Button type="submit" disabled={busy}>
                    {busy ? '处理中…' : '暂存到本机'}
                  </Button>
                </fieldset>
              </form>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>本机记录</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {profile.entries.length === 0 ? (
                <p className="text-sm text-muted-foreground">暂无本机记录。</p>
              ) : (
                profile.entries.map((entry) => (
                  <div key={entry.id} className="space-y-2 rounded-lg border p-3">
                    <p className="font-medium">
                      {profile.babies.find((b) => b.id === entry.babyId)?.nickname ?? '原宝宝'} · {entry.draft.dateStr}{' '}
                      {entry.draft.timeStr} · {categories.find((c) => c.value === entry.request.category)?.label}
                    </p>
                    <p className="text-sm">
                      {stateLabels[entry.status]} · {entry.message}
                    </p>
                    {entry.draft.note && <p className="text-sm text-muted-foreground">{entry.draft.note}</p>}
                    <div className="flex flex-wrap gap-2">
                      {['queued', 'rejected'].includes(entry.status) && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            setDraft(entry.draft);
                            setBabyId(entry.babyId);
                            setEditing(entry.id);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                        >
                          修正
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setCleanup({ userId: profile.userId, id: entry.id, count: 1 })}
                      >
                        清理本机条目
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </>
      )}
      <DeleteConfirmDialog
        open={cleanup !== null}
        onOpenChange={(open) => {
          if (!open) setCleanup(null);
        }}
        title={cleanup?.id ? '清理本机条目？' : '关闭并清理本机暂存？'}
        description={`将清除此浏览器中的${cleanup?.count ?? 0}笔记录，包括尚未同步项。待确认项可能已保存在服务器，请先核对，避免重复录入。服务器记录不会改变。`}
        pending={busy}
        confirmLabel="确认清理"
        onConfirm={() =>
          action(async () => {
            if (!cleanup) return;
            const current = readOfflineProfile();
            if (current?.userId !== cleanup.userId) throw new Error('账号已变化，已取消清理');
            if (cleanup.id) await removeOfflineEntry(cleanup.id);
            else await disableOfflineQueue(cleanup.userId);
            setCleanup(null);
          })
        }
      />
    </main>
  );
}
