import { babyApiRequest, invalidateBabyDomain, useBabyMutation, useBabyQuery } from '@/lib/baby-api';
import { babyRecordsQueryKey } from '@/lib/query-client';
import type { FeedingRecord } from '@/lib/records';

export type MilkStashStorage = 'fridge' | 'freezer';
type MilkStashStatus = 'in_stock' | 'thawed' | 'consumed';
export type MilkStashFilterStatus = 'active' | 'consumed' | 'all';

export interface MilkStashBag {
  readonly id: number;
  readonly pumped_at: string;
  readonly left_ml: number;
  readonly right_ml: number;
  readonly amount_ml: number;
  readonly storage: MilkStashStorage;
  readonly expires_at: string;
  readonly status: MilkStashStatus;
  readonly consumed_at: string | null;
  readonly feeding_record_id: number | null;
  readonly note: string;
  readonly expiring_soon: boolean;
  readonly expired: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface MilkStashOverview {
  readonly bags: MilkStashBag[];
  readonly fridge_total_ml: number;
  readonly freezer_total_ml: number;
  readonly in_stock_count: number;
  readonly expiring_soon_count: number;
}

interface MilkStashCreateInput {
  readonly pumped_at: string;
  readonly left_ml: number;
  readonly right_ml: number;
  readonly amount_ml: number;
  readonly storage: MilkStashStorage;
  readonly expires_at?: string | null;
  readonly note: string;
}

interface MilkStashUpdateInput extends MilkStashCreateInput {
  readonly status: 'in_stock' | 'thawed';
}

interface MilkStashConsumeInput {
  readonly log_feeding: boolean;
  readonly consumed_at?: string | null;
  readonly note: string;
}

interface MilkStashConsumeResult {
  readonly bag: MilkStashBag;
  readonly feeding_record: FeedingRecord | null;
}

export const MILK_STORAGE_LABELS: Record<MilkStashStorage, string> = {
  fridge: '冷藏',
  freezer: '冷冻',
};

export const MILK_STATUS_LABELS: Record<MilkStashStatus, string> = {
  in_stock: '在库',
  thawed: '解冻中',
  consumed: '已消耗',
};

/** 查询宝宝吸奶与母乳库存台账（支持 active/consumed/all 筛选）。 */
export function useMilkStashQuery(status: MilkStashFilterStatus) {
  return useBabyQuery({
    queryKey: (babyId) => [...babyRecordsQueryKey(babyId), 'milk-stash', status],
    queryFn: (babyId, signal) =>
      babyApiRequest<MilkStashOverview>(babyId, '/milk-stash', {
        query: { status },
        signal,
      }),
  });
}

/** 创建吸奶与母乳库存记录。 */
export function useCreateMilkStashMutation() {
  return useBabyMutation({
    mutationFn: (babyId, input: MilkStashCreateInput) =>
      babyApiRequest<{ bag: MilkStashBag }>(babyId, '/milk-stash', {
        method: 'POST',
        body: input,
      }),
    invalidate: 'records',
  });
}

/** 更新未消耗母乳库存袋信息或解冻状态。 */
export function useUpdateMilkStashMutation() {
  return useBabyMutation({
    mutationFn: (babyId, { id, input }: { readonly id: number; readonly input: MilkStashUpdateInput }) =>
      babyApiRequest<{ bag: MilkStashBag }>(babyId, `/milk-stash/${id}`, {
        method: 'PUT',
        body: input,
      }),
    invalidate: 'records',
  });
}

/** 原子消耗指定母乳袋（可选同步写入瓶喂母乳喂养记录）并刷新库存与喂养列表缓存。 */
export function useConsumeMilkStashMutation() {
  return useBabyMutation({
    mutationFn: async (
      babyId,
      { id, input }: { readonly id: number; readonly input: MilkStashConsumeInput },
      queryClient,
    ) => {
      const res = await babyApiRequest<MilkStashConsumeResult>(babyId, `/milk-stash/${id}/consume`, {
        method: 'POST',
        body: input,
      });
      invalidateBabyDomain(queryClient, babyId, 'records');
      return res;
    },
    invalidate: 'records',
  });
}

/** 删除指定母乳库存袋。 */
export function useDeleteMilkStashMutation() {
  return useBabyMutation({
    mutationFn: (babyId, id: number) =>
      babyApiRequest<{ deleted: boolean }>(babyId, `/milk-stash/${id}`, {
        method: 'DELETE',
      }),
    invalidate: 'records',
  });
}
