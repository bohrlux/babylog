import { fetchSession, type User } from '@/lib/auth';
import { babyApiRequest } from '@/lib/baby-api';
import { extractEntryGuardWarnings } from '@/lib/entry-guard';
import { ApiError, apiRequest } from '@/lib/http';
import { lockOfflineQueue, OFFLINE_ACCOUNT_KEY } from '@/lib/offline-access';
import type { SaveRecordRequest } from '@/lib/records';

type QueueStatus = 'queued' | 'unknown' | 'rejected' | 'saved' | 'removed' | 'expired';
interface QueueEntry<TDraft = unknown> {
  id: string;
  babyId: number;
  draft: TDraft;
  request: SaveRecordRequest;
  status: QueueStatus;
  message: string;
  createdAt: number;
}
interface OfflineProfile<TDraft = unknown> {
  version: 1;
  userId: number;
  username: string;
  babies: { id: number; nickname: string }[];
  entries: QueueEntry<TDraft>[];
}
const pointer = OFFLINE_ACCOUNT_KEY;
const prefix = 'babylog-offline-queue-v1:';
const lock = 'babylog-offline-queue-v1';
const ttl = 30 * 24 * 60 * 60 * 1000;

function notify() {
  window.dispatchEvent(new Event('babylog-offline-change'));
}
function supported() {
  if (!navigator.locks || !crypto.randomUUID) throw new Error('此浏览器暂不支持可靠的本机暂存，请使用支持的浏览器。');
}
function locked<T>(work: () => Promise<T> | T): Promise<T> {
  supported();
  return navigator.locks.request(lock, work);
}
function read<TDraft = unknown>(userId: number): OfflineProfile<TDraft> | null {
  const raw = localStorage.getItem(prefix + userId);
  if (!raw) return null;
  try {
    const profile = JSON.parse(raw) as OfflineProfile<TDraft>;
    if (
      profile.version !== 1 ||
      profile.userId !== userId ||
      !Array.isArray(profile.babies) ||
      !Array.isArray(profile.entries)
    )
      throw new Error();
    for (const entry of profile.entries) {
      if (
        !entry.id ||
        !entry.babyId ||
        !entry.draft ||
        !entry.request ||
        !Number.isFinite(entry.createdAt) ||
        !['queued', 'unknown', 'rejected', 'saved', 'removed', 'expired'].includes(entry.status)
      )
        throw new Error();
    }
    return profile;
  } catch {
    throw new Error('本机暂存格式无法读取，已停止写入；请保留浏览器数据并联系维护者。');
  }
}
function write<TDraft>(profile: OfflineProfile<TDraft>) {
  const text = JSON.stringify(profile);
  if (profile.entries.length > 100 || text.length * 2 > 512 * 1024)
    throw new Error('本机暂存已满，请先同步并清理已处理记录。当前输入尚未暂存。');
  try {
    localStorage.setItem(prefix + profile.userId, text);
  } catch {
    throw new Error('本机存储不可用或空间不足，当前输入尚未暂存，请保留表单。');
  }
  notify();
}

/** 读取明确解锁的本机账号，绝不把本地标记设置为服务端认证会话。 */
export function readOfflineProfile<TDraft = unknown>(): OfflineProfile<TDraft> | null {
  const raw = localStorage.getItem(pointer);
  if (!raw) return null;
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('本机账号标记无效，请在线登录后重新开启。');
  return read<TDraft>(id);
}

async function authenticatedUser(expected: number): Promise<User> {
  const user = await fetchSession(AbortSignal.timeout(15_000));
  if (!user || user.id !== expected || user.must_change_password) {
    lockOfflineQueue();
    throw new ApiError(401, '请在线登录原账号后重新开启本机暂存。');
  }
  return user;
}

function assertUnlocked(userId: number) {
  if (localStorage.getItem(pointer) !== String(userId))
    throw new ApiError(401, '本机暂存已锁定，请在线登录原账号后继续。');
}

/** 在线开启只保存最少档案信息，静态入口准备成功后才允许离线写入。 */
export async function enableOfflineQueue(userId: number) {
  supported();
  const user = await authenticatedUser(userId);
  const { babies } = await apiRequest<{ babies: { id: number; nickname: string }[] }>('/api/babies', {
    signal: AbortSignal.timeout(15_000),
  });
  if (!babies.length) throw new Error('请先创建宝宝档案。');
  await prepareOfflineShell();
  await locked(async () => {
    await authenticatedUser(userId);
    const existing = read(userId);
    const profile: OfflineProfile = {
      version: 1,
      userId,
      username: user.username,
      babies: babies.map(({ id, nickname }) => ({ id, nickname })),
      entries: existing?.entries ?? [],
    };
    write(profile);
    localStorage.setItem(pointer, String(userId));
    notify();
  });
}

/** 关闭前由界面明确确认未同步数量，持久化清理与锁定在跨标签页锁内完成。 */
export async function disableOfflineQueue(userId: number) {
  await locked(() => {
    assertUnlocked(userId);
    localStorage.removeItem(prefix + userId);
    localStorage.removeItem(pointer);
    notify();
  });
}

/** 接收已由正式表单 codec 构建好的载荷，仅接收支持范围内新增；返回成功意味着本机持久化已完成。 */
export async function enqueueOfflineRecord<TDraft>(
  babyId: number,
  draft: TDraft,
  request: SaveRecordRequest,
  replaceId?: string,
) {
  const original = readOfflineProfile();
  if (!original) throw new Error('请先在线开启本机暂存。');
  if (
    request.id !== undefined ||
    !['feeding', 'care', 'health'].includes(request.category) ||
    (request.category === 'health' && !['temperature', 'medicine'].includes(request.payload.subtype))
  )
    throw new Error('本机暂存仅支持喂养、护理、体温和用药新增。');
  await locked(() => {
    assertUnlocked(original.userId);
    const profile = readOfflineProfile<TDraft>();
    if (!profile) throw new Error('请先在线开启本机暂存。');
    if (!profile.babies.some((b) => b.id === babyId)) throw new Error('此宝宝尚未在本机初始化。');
    if (replaceId) {
      const prior = profile.entries.find((e) => e.id === replaceId);
      if (!prior || !['queued', 'rejected'].includes(prior.status))
        throw new Error('这笔记录结果待确认或已处理，不能直接修改重发。');
      profile.entries = profile.entries.filter((e) => e.id !== replaceId);
    }
    profile.entries.push({
      id: `${Date.now()}-${crypto.randomUUID()}`,
      babyId,
      draft,
      request,
      status: 'queued',
      message: '仅保存在此浏览器，尚未同步',
      createdAt: Date.now(),
    });
    write(profile);
  });
}

/** 清理仅移除本机条目，界面须提示未知提交仍可能已存在于服务器。 */
export async function removeOfflineEntry(id: string) {
  await locked(() => {
    const profile = readOfflineProfile();
    if (!profile) throw new Error('请先解锁原账号。');
    profile.entries = profile.entries.filter((e) => e.id !== id);
    write(profile);
  });
}

interface Receipt {
  state: 'saved' | 'removed';
  result?: { record?: { id?: number } };
}
function receiptState(receipt: Receipt): 'saved' | 'removed' {
  if (receipt?.state === 'removed') return 'removed';
  if (
    receipt?.state === 'saved' &&
    Number.isSafeInteger(receipt.result?.record?.id) &&
    Number(receipt.result?.record?.id) > 0
  )
    return 'saved';
  throw new Error('服务器回执不完整，保留原提交等待核对。');
}

/** 串行核对与发送；发送前写入未知态，任何中断均使用同一操作身份恢复。 */
export async function syncOfflineQueue(): Promise<void> {
  await locked(async () => {
    const profile = readOfflineProfile();
    if (!profile) return;
    for (const entry of profile.entries) {
      assertUnlocked(profile.userId);
      if (['saved', 'removed', 'expired', 'rejected'].includes(entry.status)) continue;
      if (Date.now() - entry.createdAt >= ttl) {
        entry.status = 'expired';
        entry.message = '已超过30天，请人工核对后清理';
        write(profile);
        continue;
      }
      const firstAttempt = entry.status === 'queued';
      try {
        await authenticatedUser(profile.userId);
        assertUnlocked(profile.userId);
        const accessible = await apiRequest<{ babies: { id: number; access_role: string }[] }>('/api/babies', {
          signal: AbortSignal.timeout(15_000),
        });
        if (!accessible.babies.some((b) => b.id === entry.babyId))
          throw new ApiError(403, '此宝宝已不可访问，停止同步此条记录。');
        if (accessible.babies.find((b) => b.id === entry.babyId)?.access_role === 'viewer')
          throw new ApiError(403, '当前仅可查看，已停止同步此条记录。');
        assertUnlocked(profile.userId);
        const path = `/records/operations/${entry.id}`;
        const query = { expected_user_id: profile.userId };
        let receipt: Receipt | null = null;
        try {
          receipt = await babyApiRequest<Receipt>(entry.babyId, path, { query, signal: AbortSignal.timeout(20_000) });
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'SAVE_NOT_FOUND')) throw error;
        }
        if (receipt) {
          assertUnlocked(profile.userId);
          entry.status = receiptState(receipt);
          entry.message = entry.status === 'saved' ? '服务器已保存' : '原记录已移除，未重新创建';
          write(profile);
          continue;
        }
        assertUnlocked(profile.userId);
        entry.status = 'unknown';
        entry.message = '正在核对并同步';
        write(profile);
        try {
          receipt = await babyApiRequest<Receipt>(entry.babyId, path, {
            method: 'POST',
            query,
            body: { category: entry.request.category, payload: entry.request.payload },
            signal: AbortSignal.timeout(20_000),
          });
        } catch (error) {
          if (
            (firstAttempt && error instanceof ApiError && [400, 413, 415].includes(error.status)) ||
            extractEntryGuardWarnings(error)
          ) {
            entry.status = 'rejected';
            entry.message = error instanceof Error ? error.message : '请求被拒绝，请修正后重试';
            write(profile);
            continue;
          }
          throw error;
        }
        assertUnlocked(profile.userId);
        entry.status = receiptState(receipt);
        entry.message = entry.status === 'saved' ? '服务器已保存' : '原记录已移除，未重新创建';
        write(profile);
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.code === 'ACCOUNT_CHANGED')) {
          lockOfflineQueue();
          throw error;
        }
        entry.message = error instanceof Error ? error.message : '同步未完成，保留原提交';
        if (error instanceof ApiError && error.status === 410) entry.status = 'expired';
        write(profile);
        if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) break;
      }
    }
  });
}

/** 通过受控 SW 准备当前版本静态入口；失败不宣称支持离线重开。 */
async function prepareOfflineShell(): Promise<void> {
  if (!('serviceWorker' in navigator)) throw new Error('当前环境不支持离线入口。');
  const registration = await navigator.serviceWorker.getRegistration();
  const worker = registration?.active;
  if (!worker) throw new Error('离线入口尚未就绪，请在生产版本刷新页面后重试。');
  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = window.setTimeout(() => {
      channel.port1.close();
      reject(new Error('离线入口准备超时，请联网重试。'));
    }, 60_000);
    channel.port1.onmessage = (event) => {
      window.clearTimeout(timeout);
      channel.port1.close();
      event.data?.ok ? resolve() : reject(new Error('离线资源准备失败，请联网重试。'));
    };
    worker.postMessage({ type: 'PREPARE_OFFLINE' }, [channel.port2]);
  });
}
