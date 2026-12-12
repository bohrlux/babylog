import { describe, expect, it, vi } from 'vitest';
import type { EntryGuardWarning } from '@/lib/entry-guard';
import { ApiError } from '@/lib/http';
import { createOneTapRecordRunner, type OneTapRecordAction } from '@/lib/one-tap-record';
import type { SaveRecordRequest } from '@/lib/records';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createAction(
  overrides: Partial<OneTapRecordAction<'formula' | 'pee'>> = {},
): OneTapRecordAction<'formula' | 'pee'> {
  return {
    key: 'formula',
    toastTitle: '已记录配方奶 120 ml',
    undoToastTitle: '已撤销配方奶记录',
    buildRequest: (recordedAt): SaveRecordRequest => ({
      category: 'feeding',
      payload: { subtype: 'formula', amount_ml: 120, recorded_at: recordedAt, note: '' },
    }),
    ...overrides,
  };
}

describe('createOneTapRecordRunner 同步锁、409 确认回放与单次撤销守卫', () => {
  it('正常写入并支持单次撤销守卫（重复点击撤销仅发一次 DELETE），撤销失败弹出错误提示', async () => {
    const save = vi.fn(async () => ({ id: 88 }));
    const remove = vi.fn(async () => {});
    const onBusyChange = vi.fn();
    let capturedUndo: (() => void | Promise<void>) | undefined;
    const notify = {
      success: vi.fn((_title, _desc, opts?: { action?: { onClick: () => void | Promise<void> } }) => {
        capturedUndo = opts?.action?.onClick;
      }),
      info: vi.fn(),
      error: vi.fn(),
    };

    const fixedNow = new Date('2026-11-23T09:15:00.000Z');
    const runner = createOneTapRecordRunner({
      save,
      remove,
      notify,
      now: () => fixedNow,
      formatTime: () => '17:15',
      onBusyChange,
    });

    const ok = await runner.trigger(createAction());
    expect(ok).toBe(true);
    expect(save).toHaveBeenCalledWith({
      category: 'feeding',
      payload: { subtype: 'formula', amount_ml: 120, recorded_at: '2026-11-23T09:15:00.000Z', note: '' },
    });
    expect(onBusyChange.mock.calls).toEqual([['formula'], [null]]);
    expect(notify.success).toHaveBeenCalledWith('已记录配方奶 120 ml', '记录时间 17:15', expect.any(Object));

    // 连续触发两次撤销，第二次必须被单次守卫拦截
    await Promise.all([capturedUndo?.(), capturedUndo?.()]);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('feeding', 88);
    expect(notify.info).toHaveBeenCalledWith('已撤销配方奶记录');

    // 撤销接口失败时弹出错误 Toast（保留自定义兜底或异常消息）
    let failUndo: (() => void | Promise<void>) | undefined;
    const notifyUndoErr = {
      success: vi.fn((_title, _desc, opts?: { action?: { onClick: () => void | Promise<void> } }) => {
        failUndo = opts?.action?.onClick;
      }),
      info: vi.fn(),
      error: vi.fn(),
    };
    const failRunner = createOneTapRecordRunner({
      save: vi.fn(async () => ({ id: 89 })),
      remove: vi.fn(async () => {
        throw new Error('记录已不存在');
      }),
      notify: notifyUndoErr,
      now: () => fixedNow,
      formatTime: () => '17:15',
      onBusyChange: vi.fn(),
    });
    expect(await failRunner.trigger(createAction())).toBe(true);
    await failUndo?.();
    expect(notifyUndoErr.error).toHaveBeenCalledWith('撤销失败', '记录已不存在');
  });

  it('禁用动作直接跳过；并发高频连点被同步防重入锁拦截直到前序完成', async () => {
    const pendingSave = createDeferred<{ id: number }>();
    const save = vi.fn(() => pendingSave.promise);
    const onBusyChange = vi.fn();
    const notify = { success: vi.fn(), info: vi.fn(), error: vi.fn() };

    const runner = createOneTapRecordRunner({
      save,
      remove: vi.fn(async () => {}),
      notify,
      now: () => new Date('2026-11-23T09:00:00.000Z'),
      formatTime: () => '09:00',
      onBusyChange,
    });

    expect(await runner.trigger(createAction({ disabled: true }))).toBe(false);
    expect(save).not.toHaveBeenCalled();

    const first = runner.trigger(createAction({ key: 'formula' }));
    const second = await runner.trigger(createAction({ key: 'pee' }));
    expect(second).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);

    pendingSave.resolve({ id: 12 });
    expect(await first).toBe(true);
    expect(onBusyChange.mock.calls).toEqual([['formula'], [null]]);
  });

  it('命中 409 Entry Guard 时保持锁直至用户确认，并沿用初始采样时间戳以 force: true 重放', async () => {
    const warning: EntryGuardWarning = {
      kind: 'near_duplicate',
      category: 'feeding',
      item_label: '配方奶 120 ml',
    };
    const confirmDeferred = createDeferred<boolean>();
    const confirmWarnings = vi.fn(() => confirmDeferred.promise);
    let clockCall = 0;
    const save = vi
      .fn<(req: SaveRecordRequest) => Promise<{ id: number }>>()
      .mockRejectedValueOnce(new ApiError(409, '附近已有记录', 'ENTRY_GUARD_WARNING', { warnings: [warning] }))
      .mockResolvedValueOnce({ id: 99 });
    const notify = { success: vi.fn(), info: vi.fn(), error: vi.fn() };
    const onBusyChange = vi.fn();

    const runner = createOneTapRecordRunner({
      save,
      remove: vi.fn(async () => {}),
      confirmWarnings,
      getScope: () => 1,
      notify,
      now: () => {
        clockCall += 1;
        return new Date(clockCall === 1 ? '2026-11-23T09:00:00.000Z' : '2026-11-23T09:10:00.000Z');
      },
      formatTime: () => '09:00',
      onBusyChange,
    });

    const firstPromise = runner.trigger(createAction());
    await vi.waitFor(() => {
      expect(confirmWarnings).toHaveBeenCalledWith([warning]);
    });

    // 确认弹框打开期间锁仍生效，阻止并发触发其他直记动作
    expect(await runner.trigger(createAction({ key: 'pee' }))).toBe(false);

    confirmDeferred.resolve(true);
    expect(await firstPromise).toBe(true);

    // 强提重放须复用第一次采样的时间戳 09:00:00Z 并携带 force: true
    expect(save).toHaveBeenNthCalledWith(2, {
      category: 'feeding',
      force: true,
      payload: { subtype: 'formula', amount_ml: 120, recorded_at: '2026-11-23T09:00:00.000Z', note: '' },
    });
    expect(notify.error).not.toHaveBeenCalled();
    expect(onBusyChange).toHaveBeenLastCalledWith(null);
  });

  it('409 确认取消或在途发生切娃/卸载作用域变化时静默中止且不弹错误 Toast', async () => {
    const warning: EntryGuardWarning = {
      kind: 'near_duplicate',
      category: 'feeding',
      item_label: '配方奶 120 ml',
    };
    const err409 = new ApiError(409, '疑似重复', 'ENTRY_GUARD_WARNING', { warnings: [warning] });

    // 1. 用户取消确认
    const notifyCancel = { success: vi.fn(), info: vi.fn(), error: vi.fn() };
    const saveCancel = vi.fn().mockRejectedValueOnce(err409);
    const runnerCancel = createOneTapRecordRunner({
      save: saveCancel,
      remove: vi.fn(async () => {}),
      confirmWarnings: vi.fn(async () => false),
      notify: notifyCancel,
      now: () => new Date('2026-11-23T09:00:00.000Z'),
      formatTime: () => '09:00',
      onBusyChange: vi.fn(),
    });
    expect(await runnerCancel.trigger(createAction())).toBe(false);
    expect(saveCancel).toHaveBeenCalledTimes(1);
    expect(notifyCancel.error).not.toHaveBeenCalled();

    // 2. 首次请求在途时切换宝宝（scope 改变），不得弹出过期确认框
    let currentBabyId = 1;
    const pendingFail = createDeferred<{ id: number }>();
    const confirmOnSwitch = vi.fn(async () => true);
    const notifySwitch = { success: vi.fn(), info: vi.fn(), error: vi.fn() };
    const runnerSwitch = createOneTapRecordRunner({
      save: () => pendingFail.promise,
      remove: vi.fn(async () => {}),
      confirmWarnings: confirmOnSwitch,
      getScope: () => currentBabyId,
      notify: notifySwitch,
      now: () => new Date('2026-11-23T09:00:00.000Z'),
      formatTime: () => '09:00',
      onBusyChange: vi.fn(),
    });
    const switchPromise = runnerSwitch.trigger(createAction());
    currentBabyId = 2;
    pendingFail.reject(err409);
    expect(await switchPromise).toBe(false);
    expect(confirmOnSwitch).not.toHaveBeenCalled();
    expect(notifySwitch.error).not.toHaveBeenCalled();

    // 3. 普通错误或未提供 confirmWarnings 时走错误 Toast
    const notifyErr = { success: vi.fn(), info: vi.fn(), error: vi.fn() };
    const runnerErr = createOneTapRecordRunner({
      save: vi.fn().mockRejectedValueOnce(new Error('服务繁忙')),
      remove: vi.fn(async () => {}),
      notify: notifyErr,
      now: () => new Date('2026-11-23T09:00:00.000Z'),
      formatTime: () => '09:00',
      onBusyChange: vi.fn(),
    });
    expect(await runnerErr.trigger(createAction())).toBe(false);
    expect(notifyErr.error).toHaveBeenCalledWith('服务繁忙');
  });
});
