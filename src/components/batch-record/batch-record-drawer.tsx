import { subDays } from 'date-fns';
import { AlertCircle, Check, ClipboardList } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type BatchRecordDraft,
  type BatchSessionEntry,
  buildBatchPreview,
  buildRelativeTimeChips,
  createInitialBatchDraft,
  resetBatchDraftForContinue,
  resolveLastSessionBreastSide,
  resolveSessionSuggestedBreastSide,
  validateAndBuildBatchSubmission,
} from '@/components/batch-record/batch-codec';
import { BatchFeedingSection } from '@/components/batch-record/batch-feeding-section';
import { BatchSessionStrip } from '@/components/batch-record/batch-session-strip';
import { BatchTimeSection } from '@/components/batch-record/batch-time-section';
import { EntityDrawer } from '@/components/entity-drawer';
import { EntryGuardDialog } from '@/components/entry-guard/entry-guard-dialog';
import { StoolObservationPanel } from '@/components/quick-record/stool-observation-panel';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChoiceCardButton } from '@/components/ui/choice-controls';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { useDraftUnloadGuard } from '@/hooks/use-draft-unload-guard';
import { useActiveBaby } from '@/lib/baby';
import { type EntryGuardWarning, extractEntryGuardWarnings } from '@/lib/entry-guard';
import { FEEDING_BOUNDS, resolveFeedingPresets } from '@/lib/record-codecs';
import {
  type BatchUndoTarget,
  type BreastSide,
  type StoolColor,
  type StoolConsistency,
  useBatchCreateRecordsMutation,
  useInvalidateBabyRecords,
  useSmartDefaultsQuery,
  useUndoBatchRecordsMutation,
} from '@/lib/records';
import { formatLocalDateKey, formatShortCnDate } from '@/lib/time';
import { hasNestedOverlay, useOverlayStore } from '@/stores/overlays';

type ValidBatchSubmission = Extract<ReturnType<typeof validateAndBuildBatchSubmission>, { readonly ok: true }>;

interface PendingBatchGuard {
  readonly mode: 'continue' | 'close';
  readonly dateStr: string;
  readonly timeStr: string;
  readonly built: ValidBatchSubmission;
  readonly warnings: readonly EntryGuardWarning[];
}

interface BatchRecordDrawerProps {
  readonly open: boolean;
  readonly onOpenChangeComplete?: (open: boolean) => void;
}

const EMPTY_WARNINGS: readonly EntryGuardWarning[] = [];

/**
 * 喂养与护理批量补录抽屉：
 * 面向对照月嫂纸质本按时间点连续录入场景，编排日期时间、喂养、排尿排便（自动合并 both）与会话撤销子模块；
 * 配备同步防重入提交/撤销锁、Entry Guard 原子软确认、会话期延后刷新背景缓存及子区块记忆化，
 * 确保高频连续补录顺滑且撤销后换侧/跳时建议即时回退。
 */
export function BatchRecordDrawer({ open, onOpenChangeComplete }: BatchRecordDrawerProps) {
  useDraftUnloadGuard(open);
  const invalidateBabyRecords = useInvalidateBabyRecords();
  const batchInitialDateTime = useOverlayStore((state) => state.batchInitialDateTime);
  const closeOverlay = useOverlayStore((state) => state.close);
  const { babies, activeBaby } = useActiveBaby();
  const activeBabyId = activeBaby?.id ?? null;

  const defaultsQuery = useSmartDefaultsQuery(open);
  const batchMutation = useBatchCreateRecordsMutation();
  const undoMutation = useUndoBatchRecordsMutation();

  const [now, setNow] = useState(() => new Date());
  const [draft, setDraft] = useState<BatchRecordDraft>(() => createInitialBatchDraft(now, batchInitialDateTime));
  const [formError, setFormError] = useState('');
  const [sessionEntries, setSessionEntries] = useState<BatchSessionEntry[]>([]);
  const [sessionLogOpen, setSessionLogOpen] = useState(false);
  const [submitMode, setSubmitMode] = useState<'continue' | 'close'>('continue');
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [pendingGuard, setPendingGuard] = useState<PendingBatchGuard | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const submitLockRef = useRef(false);
  const undoLockRef = useRef(false);
  const prevBabyIdRef = useRef(activeBabyId);
  const hasOpenedRef = useRef(false);
  const wasOpenRef = useRef(open);
  const dirtyBabyIdRef = useRef<number | null>(null);

  const defaultsRef = useRef(defaultsQuery.data);
  useLayoutEffect(() => {
    defaultsRef.current = defaultsQuery.data;
  }, [defaultsQuery.data]);

  const flushPendingInvalidation = useCallback(() => {
    const dirtyBabyId = dirtyBabyIdRef.current;
    if (dirtyBabyId === null) return;
    dirtyBabyIdRef.current = null;
    invalidateBabyRecords(dirtyBabyId);
  }, [invalidateBabyRecords]);

  // 组件卸载兜底：防止路由跳转或异常退登时遗漏会话期间的延后缓存失效。
  useEffect(() => flushPendingInvalidation, [flushPendingInvalidation]);

  // 每次打开抽屉开启全新补录会话并校准本地时钟，打开期间每分钟刷新一次以保持相对跳时胶囊准确；
  // 首次挂载已由 useState 同步初始化，跳过首开冗余 setState 级联，仅在退场未结束前快速重开时复位状态。
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setPendingGuard(null);
      flushPendingInvalidation();
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      if (!hasOpenedRef.current) {
        hasOpenedRef.current = true;
      } else {
        const current = new Date();
        setNow(current);
        setDraft(createInitialBatchDraft(current, batchInitialDateTime));
        setFormError('');
        setSessionEntries([]);
        setSessionLogOpen(false);
        setUndoingId(null);
        setPendingGuard(null);
        submitLockRef.current = false;
        undoLockRef.current = false;
      }
    }

    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, [open, batchInitialDateTime, flushPendingInvalidation]);

  useEffect(() => {
    if (prevBabyIdRef.current !== activeBabyId) {
      prevBabyIdRef.current = activeBabyId;
      setPendingGuard(null);
      flushPendingInvalidation();
    }
  }, [activeBabyId, flushPendingInvalidation]);

  const nowMinuteBucket = Math.floor(now.getTime() / 60_000);
  const todayMaxDate = useMemo(() => formatLocalDateKey(now), [now]);
  const yesterdayDate = useMemo(() => formatLocalDateKey(subDays(now, 1)), [now]);
  const feedingPresets = useMemo(() => resolveFeedingPresets(defaultsQuery.data), [defaultsQuery.data]);
  const defaultBreastMin = defaultsQuery.data?.feeding.last_breast_duration_min ?? FEEDING_BOUNDS.breastDefault;

  // 上次提交时间与会话亲喂侧别直接由 sessionEntries 派生，撤销时自动回退且消除冗余镜像状态。
  const lastSubmitted = sessionEntries[0] ?? null;
  const lastSessionBreastSide = useMemo(() => resolveLastSessionBreastSide(sessionEntries), [sessionEntries]);
  const suggestedBreastSide = resolveSessionSuggestedBreastSide(
    lastSessionBreastSide,
    feedingPresets.suggestedBreastSide,
  );

  // 仅依赖影响底部条数摘要的 6 个字段，避免备注、日期时间或大便性状输入重复计算预览。
  const { directBreastSide, directBreastMinText, bottleBreastMLText, formulaMLText, hasPee, hasPoop } = draft;
  const preview = useMemo(
    () =>
      buildBatchPreview({
        directBreastSide,
        directBreastMinText,
        bottleBreastMLText,
        formulaMLText,
        hasPee,
        hasPoop,
      }),
    [directBreastSide, directBreastMinText, bottleBreastMLText, formulaMLText, hasPee, hasPoop],
  );
  const relativeTimeChips = useMemo(
    () => (lastSubmitted ? buildRelativeTimeChips(lastSubmitted.dateStr, lastSubmitted.timeStr, now) : []),
    [lastSubmitted, now],
  );
  const isDuplicateSessionTime = useMemo(
    () =>
      Boolean(
        draft.dateStr &&
          draft.timeStr &&
          sessionEntries.some((entry) => entry.dateStr === draft.dateStr && entry.timeStr === draft.timeStr),
      ),
    [draft.dateStr, draft.timeStr, sessionEntries],
  );

  const isBusy = batchMutation.isPending || undoingId !== null;

  const updateDraft = useCallback((updater: (prev: BatchRecordDraft) => BatchRecordDraft) => {
    setFormError((prev) => (prev ? '' : prev));
    setDraft(updater);
  }, []);

  const handleDateChange = useCallback(
    (dateStr: string) => updateDraft((prev) => ({ ...prev, dateStr })),
    [updateDraft],
  );
  const handleTimeChange = useCallback(
    (timeStr: string) => updateDraft((prev) => ({ ...prev, timeStr })),
    [updateDraft],
  );
  const handleDateTimeChange = useCallback(
    (dateStr: string, timeStr: string) => updateDraft((prev) => ({ ...prev, dateStr, timeStr })),
    [updateDraft],
  );

  const handleToggleBreastSide = useCallback(
    (side: BreastSide) => {
      updateDraft((prev) => {
        if (prev.directBreastSide === side) {
          return { ...prev, directBreastSide: '', directBreastMinText: '' };
        }
        const fallbackMin = String(
          defaultsRef.current?.feeding.last_breast_duration_min ?? FEEDING_BOUNDS.breastDefault,
        );
        return {
          ...prev,
          directBreastSide: side,
          directBreastMinText: prev.directBreastMinText.trim() ? prev.directBreastMinText : fallbackMin,
        };
      });
    },
    [updateDraft],
  );

  const handleClearDirectBreast = useCallback(
    () => updateDraft((prev) => ({ ...prev, directBreastSide: '', directBreastMinText: '' })),
    [updateDraft],
  );
  const handleDirectBreastMinChange = useCallback(
    (directBreastMinText: string) => updateDraft((prev) => ({ ...prev, directBreastMinText })),
    [updateDraft],
  );
  const handleBottleBreastChange = useCallback(
    (bottleBreastMLText: string) => updateDraft((prev) => ({ ...prev, bottleBreastMLText })),
    [updateDraft],
  );
  const handleFormulaChange = useCallback(
    (formulaMLText: string) => updateDraft((prev) => ({ ...prev, formulaMLText })),
    [updateDraft],
  );

  const handleTogglePee = useCallback(() => updateDraft((prev) => ({ ...prev, hasPee: !prev.hasPee })), [updateDraft]);

  const handleTogglePoop = useCallback(() => {
    updateDraft((prev) => {
      const nextPoop = !prev.hasPoop;
      // 取消勾选排便时同步清空便便观察状态，避免再次勾选残留旧选项。
      return nextPoop ? { ...prev, hasPoop: true } : { ...prev, hasPoop: false, stoolConsistency: '', stoolColor: '' };
    });
  }, [updateDraft]);

  const handleStoolChange = useCallback(
    (patch: { stoolConsistency?: StoolConsistency | ''; stoolColor?: StoolColor | '' }) =>
      updateDraft((prev) => ({ ...prev, ...patch })),
    [updateDraft],
  );

  function syncClockIfMinuteChanged(currentNow: Date) {
    if (Math.floor(currentNow.getTime() / 60_000) !== nowMinuteBucket) {
      setNow(currentNow);
    }
  }

  function completeBatchSave(
    saved: {
      readonly feedings: readonly { readonly id: number }[];
      readonly cares: readonly { readonly id: number }[];
      readonly babyId: number;
    },
    built: ValidBatchSubmission,
    mode: 'continue' | 'close',
    dateStr: string,
    timeStr: string,
    currentNow: Date,
  ) {
    const targets: BatchUndoTarget[] = [
      ...saved.feedings.map((rec) => ({ category: 'feeding' as const, id: rec.id })),
      ...saved.cares.map((rec) => ({ category: 'care' as const, id: rec.id })),
    ];

    dirtyBabyIdRef.current = saved.babyId;

    const shortDate = formatShortCnDate(dateStr, formatLocalDateKey(currentNow));
    toast.success(`已补录 ${shortDate} ${timeStr}（${targets.length} 条）`, built.summaryLabel);

    if (mode === 'close') {
      flushPendingInvalidation();
      closeOverlay('batch-record');
      return;
    }

    const entry: BatchSessionEntry = {
      id: `${dateStr}-${timeStr}-${Date.now()}`,
      dateStr,
      timeStr,
      summaryLabel: built.summaryLabel,
      usedBreastSide: built.usedBreastSide,
      targets,
    };
    setSessionEntries((prev) => [entry, ...prev]);
    setDraft(resetBatchDraftForContinue(dateStr));
    // 即时回到抽屉顶部，避免 smooth 慢滚在表单重置与会话条挂载帧里产生粘滞感。
    window.requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }
    });
  }

  async function submitBatch(mode: 'continue' | 'close') {
    // 同步防重入锁：拦截 React 重渲染前的高频连点或连按快捷键，防止并发发出两次批量写入。
    if (submitLockRef.current || undoLockRef.current || isBusy || pendingGuard !== null) return;

    const currentNow = new Date();
    syncClockIfMinuteChanged(currentNow);
    setFormError((prev) => (prev ? '' : prev));

    const built = validateAndBuildBatchSubmission(draft, currentNow);
    if (!built.ok) {
      setFormError(built.error);
      return;
    }

    const submittedDateStr = draft.dateStr;
    const submittedTimeStr = draft.timeStr;
    submitLockRef.current = true;
    setSubmitMode(mode);
    try {
      const saved = await batchMutation.mutateAsync(built.input);
      completeBatchSave(saved, built, mode, submittedDateStr, submittedTimeStr, currentNow);
    } catch (cause) {
      const warnings = extractEntryGuardWarnings(cause);
      if (warnings) {
        setPendingGuard({ mode, dateStr: submittedDateStr, timeStr: submittedTimeStr, built, warnings });
        return;
      }
      setFormError(cause instanceof Error ? cause.message : '批量补录失败，请稍后重试');
    } finally {
      submitLockRef.current = false;
    }
  }

  async function handleConfirmGuard() {
    if (!pendingGuard || submitLockRef.current || undoLockRef.current || isBusy) return;
    const { mode, dateStr, timeStr, built } = pendingGuard;
    const currentNow = new Date();
    syncClockIfMinuteChanged(currentNow);
    submitLockRef.current = true;
    setSubmitMode(mode);
    try {
      const saved = await batchMutation.mutateAsync({ ...built.input, force: true });
      setPendingGuard(null);
      completeBatchSave(saved, built, mode, dateStr, timeStr, currentNow);
    } catch (cause) {
      setPendingGuard(null);
      setFormError(cause instanceof Error ? cause.message : '批量补录失败，请稍后重试');
    } finally {
      submitLockRef.current = false;
    }
  }

  const submitBatchRef = useRef(submitBatch);
  const confirmGuardRef = useRef(handleConfirmGuard);
  const undoSessionEntryRef = useRef<(entry: BatchSessionEntry) => Promise<void>>(async () => undefined);

  async function handleUndoSessionEntry(entry: BatchSessionEntry) {
    if (undoLockRef.current || submitLockRef.current || isBusy) return;
    undoLockRef.current = true;
    setUndoingId(entry.id);
    setFormError((prev) => (prev ? '' : prev));

    try {
      const { remaining, firstError, deletedAny, babyId } = await undoMutation.mutateAsync(entry.targets);
      if (deletedAny) {
        dirtyBabyIdRef.current = babyId;
      }
      if (remaining.length === 0) {
        setSessionEntries((prev) => prev.filter((item) => item.id !== entry.id));
        toast.success('已撤销刚才的补录');
      } else {
        setSessionEntries((prev) =>
          prev.map((item) => (item.id === entry.id ? { ...item, targets: remaining } : item)),
        );
        toast.error(firstError || '部分记录撤销失败，可重试');
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '撤销失败，请稍后重试');
    } finally {
      undoLockRef.current = false;
      setUndoingId(null);
    }
  }

  useLayoutEffect(() => {
    submitBatchRef.current = submitBatch;
    confirmGuardRef.current = handleConfirmGuard;
    undoSessionEntryRef.current = handleUndoSessionEntry;
  });

  const stableUndoSessionEntry = useCallback((entry: BatchSessionEntry) => {
    void undoSessionEntryRef.current(entry);
  }, []);

  const stableConfirmGuard = useCallback(() => confirmGuardRef.current(), []);
  const stableCancelGuard = useCallback(() => {
    if (!submitLockRef.current) setPendingGuard(null);
  }, []);

  // 抽屉打开期间监听 ⌘/Ctrl + Enter（覆盖表单与 Footer 焦点），跳过 IME 组合态与嵌套弹层。
  useEffect(() => {
    if (!open) return;
    function handleWindowKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        if (hasNestedOverlay()) return;
        event.preventDefault();
        void submitBatchRef.current('continue');
      }
    }
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [open]);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitBatch('continue');
  }

  const drawerLocked = isBusy || pendingGuard !== null;

  return (
    <>
      <EntityDrawer
        open={open}
        pending={drawerLocked}
        scrollContainerRef={scrollContainerRef}
        onOpenChange={(next) => {
          if (!next && !drawerLocked) closeOverlay('batch-record');
        }}
        onOpenChangeComplete={onOpenChangeComplete}
        title="批量补录"
        description="同一时间一次记齐喂奶与嘘嘘便便，没发生的可留空"
        icon={<ClipboardList className="size-4.5" strokeWidth={1.8} />}
        badge={
          babies.length > 1 && activeBaby ? (
            <Badge variant="secondary" className="max-w-28 truncate font-normal">
              {activeBaby.nickname}
            </Badge>
          ) : undefined
        }
        className="md:max-w-lg"
        footer={
          <div className="flex w-full flex-col gap-2.5">
            {formError ? (
              <Alert variant="destructive" size="compact" className="font-medium">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                <span>{formError}</span>
              </Alert>
            ) : null}

            <p className="text-xs leading-relaxed text-muted-foreground tabular-nums">
              {preview.count > 0 ? (
                <>
                  <span className="font-medium text-foreground">本次将保存 {preview.count} 条：</span>
                  {preview.parts.join(' · ')}
                </>
              ) : (
                '至少填一项喂奶，或选一项嘘嘘/便便'
              )}
            </p>

            <div className="grid w-full grid-cols-2 gap-2.5 sm:flex sm:w-auto sm:items-center sm:justify-end">
              <Button
                type="button"
                variant="outline"
                disabled={isBusy}
                className="h-11 rounded-xl sm:h-10 sm:px-4"
                onClick={() => void submitBatch('close')}
              >
                {batchMutation.isPending && submitMode === 'close' ? (
                  <Spinner className="size-4" aria-hidden="true" role="presentation" />
                ) : null}
                {batchMutation.isPending && submitMode === 'close' ? '保存中…' : '保存并关闭'}
              </Button>
              <Button
                type="submit"
                form="batch-record-form"
                disabled={isBusy}
                className="h-11 rounded-xl sm:h-10 sm:px-5"
              >
                {batchMutation.isPending && submitMode === 'continue' ? (
                  <Spinner className="size-4" aria-hidden="true" role="presentation" />
                ) : null}
                {batchMutation.isPending && submitMode === 'continue' ? '保存中…' : '保存并继续'}
              </Button>
            </div>
          </div>
        }
      >
        <form id="batch-record-form" onSubmit={handleFormSubmit} noValidate className="flex flex-col gap-4">
          <BatchSessionStrip
            entries={sessionEntries}
            open={sessionLogOpen}
            todayMaxDate={todayMaxDate}
            isBusy={isBusy}
            undoingId={undoingId}
            onOpenChange={setSessionLogOpen}
            onUndo={stableUndoSessionEntry}
          />

          <BatchTimeSection
            dateStr={draft.dateStr}
            timeStr={draft.timeStr}
            todayMaxDate={todayMaxDate}
            yesterdayDate={yesterdayDate}
            lastSubmittedTimeStr={lastSubmitted?.timeStr ?? null}
            relativeTimeChips={relativeTimeChips}
            isDuplicateSessionTime={isDuplicateSessionTime}
            disabled={isBusy}
            onDateChange={handleDateChange}
            onTimeChange={handleTimeChange}
            onDateTimeChange={handleDateTimeChange}
          />

          <BatchFeedingSection
            directBreastSide={draft.directBreastSide}
            directBreastMinText={draft.directBreastMinText}
            bottleBreastMLText={draft.bottleBreastMLText}
            formulaMLText={draft.formulaMLText}
            frequentMilk={feedingPresets.frequentMilk}
            defaultBreastMin={defaultBreastMin}
            suggestedBreastSide={suggestedBreastSide}
            disabled={isBusy}
            onToggleBreastSide={handleToggleBreastSide}
            onClearDirectBreast={handleClearDirectBreast}
            onDirectBreastMinChange={handleDirectBreastMinChange}
            onBottleBreastChange={handleBottleBreastChange}
            onFormulaChange={handleFormulaChange}
          />

          {/* 嘘嘘与便便：独立勾选，双选自动合并为 1 条 both 尿布记录 */}
          <section aria-label="嘘嘘与便便" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[13px] font-semibold text-foreground">嘘嘘与便便</span>
              <span className="text-xs text-muted-foreground">没换可不选</span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <ChoiceCardButton
                tone="care"
                active={draft.hasPee}
                disabled={isBusy}
                onClick={handleTogglePee}
                className="h-11 gap-1.5"
              >
                {draft.hasPee ? <Check className="size-4 shrink-0" strokeWidth={2.2} aria-hidden="true" /> : null}
                <span>嘘嘘</span>
              </ChoiceCardButton>

              <ChoiceCardButton
                tone="care"
                active={draft.hasPoop}
                disabled={isBusy}
                onClick={handleTogglePoop}
                className="h-11 gap-1.5"
              >
                {draft.hasPoop ? <Check className="size-4 shrink-0" strokeWidth={2.2} aria-hidden="true" /> : null}
                <span>便便</span>
              </ChoiceCardButton>
            </div>

            {draft.hasPee && draft.hasPoop ? (
              <p className="rounded-xl bg-care-soft/55 px-3 py-1.5 text-xs text-care-soft-foreground">
                同时选了嘘嘘和便便，会合并记为 1 次「嘘嘘 + 便便」
              </p>
            ) : null}

            {draft.hasPoop ? (
              <StoolObservationPanel
                stoolConsistency={draft.stoolConsistency}
                stoolColor={draft.stoolColor}
                disabled={isBusy}
                className="rounded-2xl border-care/35 p-3.5"
                onChange={handleStoolChange}
              />
            ) : null}
          </section>

          <Field>
            <FieldLabel htmlFor="batch-record-note">备注（可选）</FieldLabel>
            <Input
              id="batch-record-note"
              value={draft.note}
              maxLength={500}
              disabled={isBusy}
              onChange={(event) => updateDraft((prev) => ({ ...prev, note: event.target.value }))}
              placeholder="会同步附带到本次每条记录，如拍嗝顺利、少量吐奶…"
            />
          </Field>
        </form>
      </EntityDrawer>

      <EntryGuardDialog
        open={pendingGuard !== null}
        warnings={pendingGuard?.warnings ?? EMPTY_WARNINGS}
        pending={batchMutation.isPending}
        cancelLabel="返回修改"
        confirmLabel="仍要保存"
        onCancel={stableCancelGuard}
        onConfirm={stableConfirmGuard}
      />
    </>
  );
}
