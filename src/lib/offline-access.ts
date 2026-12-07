/** 本机解锁标记只控制本地可见性，绝不保存认证凭据。 */
export const OFFLINE_ACCOUNT_KEY = 'babylog-offline-unlocked-v1';

/** 退出、401和切号立即锁住本机队列；原账号再次在线认证才能解锁。 */
export function lockOfflineQueue() {
  try {
    localStorage.removeItem(OFFLINE_ACCOUNT_KEY);
    window.dispatchEvent(new Event('babylog-offline-change'));
  } catch {
    // 存储不可用时页面也不能读取队列。
  }
}
