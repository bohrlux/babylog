import { create } from 'zustand';
import { babyApiRequest } from '@/lib/baby-api';
import { extractEntryGuardWarnings } from '@/lib/entry-guard';
import { ApiError } from '@/lib/http';
import { useAuthStore } from '@/stores/auth';

/** 每个账号/宝宝保留一个待确认提交；只在用户明确操作时发送，不注册联网自动重试。 */
interface PendingSave {
  id: string;
  userId: number;
  babyId: number;
  category: string;
  payload: unknown;
  recordId?: number;
  rejected?: boolean;
}

interface SaveReceipt<T> {
  state: 'saved' | 'removed';
  result?: T;
}

export const usePendingSaves = create<{ revision: number }>(() => ({ revision: 0 }));
const inFlight = new Set<string>();
const prefix = 'babylog-pending-save-v1:';

function scope(userId: number, babyId: number) {
  return `${prefix}${userId}:${babyId}`;
}

function currentUserId(): number {
  const user = useAuthStore.getState().user;
  if (!user || user.must_change_password) throw new ApiError(401, '请先重新登录原账号，再核对保存结果。');
  return user.id;
}

function requireSameAccount(userId: number) {
  if (currentUserId() !== userId) throw new ApiError(401, '账号已切换，请返回原账号核对保存结果。');
}

/** 只读取当前已认证账号作用域；存储损坏时阻止新写入，避免丢失原操作身份后重复记账。 */
export function getPendingSave(babyId: number): PendingSave | null {
  const userId = currentUserId();
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(scope(userId, babyId));
  } catch {
    throw new Error('浏览器无法保留保存信息，尚未发送；请保留当前输入并检查浏览器存储设置。');
  }
  if (!raw) return null;
  try {
    const item = JSON.parse(raw) as PendingSave;
    if (
      item.userId !== userId ||
      item.babyId !== babyId ||
      typeof item.id !== 'string' ||
      typeof item.category !== 'string' ||
      !item.payload
    )
      throw new Error();
    return item;
  } catch {
    throw new Error('本标签页的保存信息无法读取，请先核对记录，再关闭此标签页清理。');
  }
}

function remember(item: PendingSave) {
  try {
    sessionStorage.setItem(scope(item.userId, item.babyId), JSON.stringify(item));
  } catch {
    throw new Error('未能保留输入，尚未发送；请检查浏览器存储空间并保留当前表单。');
  }
  usePendingSaves.setState((state) => ({ revision: state.revision + 1 }));
}

export function clearPendingSave(babyId: number) {
  const key = scope(currentUserId(), babyId);
  if (inFlight.has(key)) throw new Error('正在核对或保存，请稍候。');
  sessionStorage.removeItem(key);
  usePendingSaves.setState((state) => ({ revision: state.revision + 1 }));
}

/** 暴露当前宝宝的真实在途状态，避免请求尚未结束就提示结果未知。 */
export function isSaveInFlight(babyId: number): boolean {
  return inFlight.has(scope(currentUserId(), babyId));
}

function validResult(item: PendingSave, result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const hasID = (record: unknown) =>
    Boolean(
      record &&
        typeof record === 'object' &&
        'id' in record &&
        Number.isSafeInteger(record.id) &&
        Number(record.id) > 0,
    );
  if (item.category !== 'batch') return 'record' in result && hasID(result.record);
  const payload = item.payload as { feedings?: unknown[]; cares?: unknown[] };
  if (
    !('feedings' in result) ||
    !('cares' in result) ||
    !Array.isArray(result.feedings) ||
    !Array.isArray(result.cares)
  )
    return false;
  return (
    result.feedings.length === (payload.feedings?.length ?? 0) &&
    result.cares.length === (payload.cares?.length ?? 0) &&
    result.feedings.every(hasID) &&
    result.cares.every(hasID)
  );
}

function expireGuard(item: PendingSave) {
  if (Date.now() - Number(item.id.split('-')[0]) >= 30 * 24 * 60 * 60 * 1000) {
    throw new ApiError(410, '已超过30天核对期限，请先人工检查记录，勿直接重复保存。');
  }
}

async function queryReceipt<T>(item: PendingSave): Promise<SaveReceipt<T> | null> {
  requireSameAccount(item.userId);
  expireGuard(item);
  if (item.recordId !== undefined) throw new Error('上次编辑结果待确认，请先查看原记录；编辑不会自动重发。');
  try {
    const result = await babyApiRequest<SaveReceipt<T>>(item.babyId, `/records/operations/${item.id}`, {
      query: { expected_user_id: item.userId },
      signal: AbortSignal.timeout(20_000),
    });
    requireSameAccount(item.userId);
    if (
      !result ||
      !['saved', 'removed'].includes(result.state) ||
      (result.state === 'saved' && !validResult(item, result.result))
    )
      throw new Error('保存结果无法解析，请稍后核对。');
    return result;
  } catch (error) {
    requireSameAccount(item.userId);
    if (error instanceof ApiError && error.code === 'SAVE_NOT_FOUND') return null;
    throw error;
  }
}

async function send<T>(item: PendingSave, firstAttempt = false, force = false): Promise<SaveReceipt<T>> {
  requireSameAccount(item.userId);
  expireGuard(item);
  try {
    const receipt =
      item.recordId === undefined
        ? await babyApiRequest<SaveReceipt<T>>(item.babyId, `/records/operations/${item.id}`, {
            query: { expected_user_id: item.userId, ...(force ? { force: 'true' } : {}) },
            method: 'POST',
            body: { category: item.category, payload: item.payload },
            signal: AbortSignal.timeout(20_000),
          })
        : {
            state: 'saved' as const,
            result: await babyApiRequest<T>(item.babyId, `/records/${item.category}/${item.recordId}`, {
              method: 'PUT',
              query: force ? { force: 'true' } : undefined,
              body: item.payload,
              signal: AbortSignal.timeout(20_000),
            }),
          };
    requireSameAccount(item.userId);
    if (
      !receipt ||
      !['saved', 'removed'].includes(receipt.state) ||
      (receipt.state === 'saved' && !validResult(item, receipt.result))
    )
      throw new Error('保存响应不完整');
    return receipt;
  } catch (error) {
    requireSameAccount(item.userId);
    // 校验拒绝与 Entry Guard 软确认（409）均明确未写入服务端；标记 rejected 允许用户修改或强制重提，其余异常继续保留原操作标识。
    if (
      (firstAttempt && error instanceof ApiError && [400, 413, 415].includes(error.status)) ||
      extractEntryGuardWarnings(error)
    ) {
      remember({ ...item, rejected: true });
      throw error;
    }
    throw new Error('保存结果待确认，输入已保留在本标签页。请先核对；不要另建一笔相同记录。');
  }
}

function consume<T>(receipt: SaveReceipt<T>): T {
  if (receipt.state === 'removed')
    throw new Error('这次保存曾成功，但其中的记录已移除，不会重新创建。请核对后清除提示。');
  if (!receipt.result) throw new Error('保存结果不完整，请稍后核对。');
  return receipt.result;
}

/** 普通、批量与编辑入口共用同步锁；修改载荷时必须先解决旧的未知结果。 */
export async function protectedSave<T>(
  babyId: number,
  category: string,
  payload: unknown,
  recordId?: number,
  options?: { readonly force?: boolean },
): Promise<T> {
  const force = Boolean(options?.force);
  const userId = currentUserId();
  const key = scope(userId, babyId);
  if (inFlight.has(key)) throw new Error('正在保存，请稍候。');
  inFlight.add(key);
  let completed = false;
  try {
    const stored = getPendingSave(babyId);
    const previous = stored?.rejected ? null : stored;
    if (
      previous &&
      (previous.category !== category ||
        previous.recordId !== recordId ||
        JSON.stringify(previous.payload) !== JSON.stringify(payload))
    ) {
      throw new Error('还有一笔保存结果待确认，请关闭表单后先核对原提交；当前修改尚未发送。');
    }
    const item = previous ?? {
      id: `${Date.now()}-${crypto.randomUUID()}`,
      userId,
      babyId,
      category,
      payload,
      ...(recordId === undefined ? {} : { recordId }),
    };
    if (!previous) remember(item);
    const receipt = previous
      ? ((await queryReceipt<T>(item)) ?? (await send<T>(item, false, force)))
      : await send<T>(item, true, force);
    const result = consume(receipt);
    completed = true;
    return result;
  } finally {
    inFlight.delete(key);
    usePendingSaves.setState((state) => ({ revision: state.revision + 1 }));
    if (completed) clearPendingSave(babyId);
  }
}

/** 页面恢复入口：只查结果，或经用户明确点击后按同一操作身份重试。 */
export async function recoverPendingSave(babyId: number, retry: boolean): Promise<'saved' | 'removed' | 'missing'> {
  const item = getPendingSave(babyId);
  if (!item) return 'missing';
  const key = scope(item.userId, babyId);
  if (inFlight.has(key)) throw new Error('正在保存，请稍候。');
  inFlight.add(key);
  let completed = false;
  try {
    const receipt = (await queryReceipt<unknown>(item)) ?? (retry ? await send<unknown>(item) : null);
    if (!receipt) return 'missing';
    completed = true;
    return receipt.state;
  } finally {
    inFlight.delete(key);
    usePendingSaves.setState((state) => ({ revision: state.revision + 1 }));
    if (completed) clearPendingSave(babyId);
  }
}
