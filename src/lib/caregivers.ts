import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { apiRequest } from '@/lib/http';
import { babiesQueryKey } from '@/lib/query-client';

interface CareInvitation {
  id: number;
  baby_id: number;
  baby_name: string;
  target_name: string;
  role: string;
  expires_at: string;
}

export interface Caregiver {
  user_id: number;
  username: string;
  role: string;
}

/** 查询当前已登录账号收到的待处理照护邀请收件箱。 */
export function useCareInvitationInboxQuery(userId: number | null) {
  return useQuery({
    queryKey: ['care-invitations', userId],
    queryFn: () => apiRequest<{ invitations: CareInvitation[] }>('/api/care-invitations'),
    enabled: userId !== null,
    refetchInterval: 30_000,
  });
}

/** 查询指定宝宝当前关联的照护成员列表。 */
export function useBabyCaregiversQuery(babyId: number | undefined) {
  return useQuery({
    queryKey: ['babies', babyId, 'caregivers'],
    queryFn: () => apiRequest<{ caregivers: Caregiver[] }>(`/api/babies/${babyId}/caregivers`),
    enabled: babyId !== undefined,
  });
}

/** 查询指定宝宝已发出但尚未被接受的照护邀请列表（仅管理员/建档者开启）。 */
export function useBabySentInvitationsQuery(babyId: number | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['babies', babyId, 'invitations'],
    queryFn: () => apiRequest<{ invitations: CareInvitation[] }>(`/api/babies/${babyId}/invitations`),
    enabled: babyId !== undefined && enabled,
  });
}

/** 返回刷新邀请收件箱、宝宝档案列表与照护成员缓存的稳定回调。 */
export function useInvalidateCaregiverQueries() {
  const client = useQueryClient();
  return useCallback(
    async (userId: number | null, babyId: number | undefined, babiesOnly = false) => {
      if (babiesOnly) {
        await client.invalidateQueries({ queryKey: babiesQueryKey(userId) });
        return;
      }
      await Promise.all([
        client.invalidateQueries({ queryKey: ['care-invitations', userId] }),
        client.invalidateQueries({ queryKey: babiesQueryKey(userId) }),
        client.invalidateQueries({ queryKey: ['babies', babyId] }),
      ]);
    },
    [client],
  );
}
