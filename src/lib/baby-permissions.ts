import type { QueryClient } from '@tanstack/react-query';
import { babiesQueryKey, babyScopeQueryKey } from '@/lib/query-client';
import { useBabyStore } from '@/stores/baby';
import { useOverlayStore } from '@/stores/overlays';

/** 撤权或只读变化后立即停止旧查询并清除业务缓存/草稿，随后刷新当前账号可访问的宝宝。 */
export function clearChangedBabyAccess(client: QueryClient, userId: number | null, babyId: number, lost: boolean) {
  void client.cancelQueries({ queryKey: babyScopeQueryKey(babyId) });
  client.removeQueries({ queryKey: babyScopeQueryKey(babyId) });
  if (useBabyStore.getState().activeBabyId === babyId) {
    useOverlayStore.getState().resetBabyScoped();
    if (lost) useBabyStore.getState().setActiveBabyId(userId, null);
  }
  if (lost)
    client.setQueryData<{ id: number }[]>(babiesQueryKey(userId), (items) =>
      items?.filter((item) => item.id !== babyId),
    );
  void client.invalidateQueries({ queryKey: babiesQueryKey(userId) });
}
