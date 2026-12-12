import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from '@/components/ui/toast';
import { useActiveBabyId } from '@/lib/baby';
import type { EntryGuardWarning } from '@/lib/entry-guard';
import { createOneTapRecordRunner } from '@/lib/one-tap-record';
import { useDeleteRecordMutation, useSaveRecordMutation } from '@/lib/records';
import { formatLocalTimeFromISO } from '@/lib/time';

interface PendingOneTapGuard {
  readonly warnings: readonly EntryGuardWarning[];
  readonly resolve: (confirmed: boolean) => void;
}

/**
 * 一键直记与单次撤销 Hook：将日常记录读写 Mutation、Entry Guard 软确认弹层状态、Toast 与时间格式化适配至纯逻辑执行器，
 * 对外暴露当前提交中的 busyKey、稳定的 trigger 触发函数及供 <EntryGuardDialog> 消费的受控属性。
 */
export function useOneTapRecord<K extends string = string>() {
  const activeBabyId = useActiveBabyId();
  const saveMutation = useSaveRecordMutation();
  const deleteMutation = useDeleteRecordMutation();
  const [busyKey, setBusyKey] = useState<K | null>(null);
  const [pendingGuard, setPendingGuard] = useState<PendingOneTapGuard | null>(null);
  const [confirmPending, setConfirmPending] = useState(false);

  // 通过 useLayoutEffect 同步最新 mutation 回调，避免渲染期写 Ref 并保持执行器内同步防重入锁跨渲染稳定。
  const saveRef = useRef(saveMutation.mutateAsync);
  const deleteRef = useRef(deleteMutation.mutateAsync);
  const pendingGuardRef = useRef<PendingOneTapGuard | null>(null);
  // 单调递增作用域版本号：任意切娃（含 A→B→A 折返）或卸载立即失效在途请求与未决确认，彻底阻断跨宝宝误强提。
  const scopeVersionRef = useRef(0);
  const prevBabyIdRef = useRef(activeBabyId);

  useLayoutEffect(() => {
    saveRef.current = saveMutation.mutateAsync;
    deleteRef.current = deleteMutation.mutateAsync;
    pendingGuardRef.current = pendingGuard;
  }, [saveMutation.mutateAsync, deleteMutation.mutateAsync, pendingGuard]);

  useEffect(() => {
    if (prevBabyIdRef.current !== activeBabyId) {
      prevBabyIdRef.current = activeBabyId;
      scopeVersionRef.current += 1;
      if (pendingGuardRef.current) {
        const current = pendingGuardRef.current;
        pendingGuardRef.current = null;
        setPendingGuard(null);
        setConfirmPending(false);
        current.resolve(false);
      }
    }
  }, [activeBabyId]);

  useEffect(() => {
    return () => {
      scopeVersionRef.current += 1;
      if (pendingGuardRef.current) {
        const current = pendingGuardRef.current;
        pendingGuardRef.current = null;
        current.resolve(false);
      }
    };
  }, []);

  const [runner] = useState(() =>
    createOneTapRecordRunner<K>({
      save: (req) => saveRef.current(req),
      remove: (category, id) => deleteRef.current({ category, id }),
      getScope: () => scopeVersionRef.current,
      confirmWarnings: (warnings) =>
        new Promise<boolean>((resolve) => {
          const entry: PendingOneTapGuard = { warnings, resolve };
          pendingGuardRef.current = entry;
          setConfirmPending(false);
          setPendingGuard(entry);
        }),
      notify: toast,
      now: () => new Date(),
      formatTime: formatLocalTimeFromISO,
      onBusyChange: (nextBusy) => {
        setBusyKey(nextBusy);
        if (nextBusy === null) {
          pendingGuardRef.current = null;
          setPendingGuard(null);
          setConfirmPending(false);
        }
      },
    }),
  );

  function handleGuardCancel() {
    if (confirmPending) return;
    const current = pendingGuardRef.current;
    pendingGuardRef.current = null;
    setPendingGuard(null);
    setConfirmPending(false);
    current?.resolve(false);
  }

  function handleGuardConfirm() {
    if (confirmPending) return;
    const current = pendingGuardRef.current;
    if (!current) return;
    // 确认后保持弹窗打开并进入 pending 锁定态，待强制写入完成（onBusyChange(null)）后自动收口。
    setConfirmPending(true);
    current.resolve(true);
  }

  return {
    busyKey,
    trigger: runner.trigger,
    guardDialogProps: {
      open: pendingGuard !== null,
      warnings: pendingGuard?.warnings ?? [],
      pending: confirmPending,
      cancelLabel: '取消',
      confirmLabel: '仍要保存',
      onCancel: handleGuardCancel,
      onConfirm: handleGuardConfirm,
    },
  };
}
