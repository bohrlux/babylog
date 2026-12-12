import { babyApiRequest, useBabyMutation, useBabyQuery } from '@/lib/baby-api';

export type MilestoneCategory = 'gross_motor' | 'fine_motor' | 'language' | 'social' | 'other';

export interface GrowthMilestone {
  readonly id: number;
  readonly category: MilestoneCategory;
  readonly title: string;
  readonly achieved_date: string;
  readonly note: string;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface MilestoneInput {
  readonly category: MilestoneCategory;
  readonly title: string;
  readonly achieved_date: string;
  readonly note: string;
}

export interface PediatricCheckup {
  readonly id: number;
  readonly checkup_date: string;
  readonly clinic_name: string;
  readonly doctor_name: string;
  readonly hemoglobin: string;
  readonly vitamin_d_note: string;
  readonly summary: string;
  readonly next_checkup_date: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CheckupInput {
  readonly checkup_date: string;
  readonly clinic_name: string;
  readonly doctor_name: string;
  readonly hemoglobin: string;
  readonly vitamin_d_note: string;
  readonly summary: string;
  readonly next_checkup_date: string | null;
}

export const MILESTONE_CATEGORY_LABELS: Record<MilestoneCategory, string> = {
  gross_motor: '大运动',
  fine_motor: '精细动作',
  language: '语言发展',
  social: '社交情感',
  other: '其他时刻',
};

export const MILESTONE_PRESETS: ReadonlyArray<{ readonly category: MilestoneCategory; readonly title: string }> = [
  { category: 'social', title: '首次社交微笑' },
  { category: 'gross_motor', title: '俯卧抬头稳定' },
  { category: 'gross_motor', title: '独立翻身' },
  { category: 'fine_motor', title: '主动伸手抓握' },
  { category: 'gross_motor', title: '不用扶可独坐' },
  { category: 'gross_motor', title: '开始爬行' },
  { category: 'language', title: '无意识叫爸妈' },
  { category: 'gross_motor', title: '扶站迈步' },
];

/** 查询宝宝发育里程碑列表（按达成日期倒序）。 */
export function useMilestonesQuery() {
  return useBabyQuery({
    queryKey: (babyId) => ['babies', babyId, 'milestones'],
    queryFn: async (babyId, signal) => {
      const res = await babyApiRequest<{ items: GrowthMilestone[] }>(babyId, '/milestones', { signal });
      return Array.isArray(res.items) ? res.items : [];
    },
  });
}

/** 创建发育里程碑。 */
export function useCreateMilestoneMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, input: MilestoneInput, queryClient) => {
      const res = await babyApiRequest<{ item: GrowthMilestone }>(babyId, '/milestones', {
        method: 'POST',
        tz: true,
        body: input,
      });
      void queryClient.invalidateQueries({ queryKey: ['babies', babyId, 'milestones'] });
      return res.item;
    },
  });
}

/** 更新发育里程碑。 */
export function useUpdateMilestoneMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, { id, input }: { readonly id: number; readonly input: MilestoneInput }, queryClient) => {
      const res = await babyApiRequest<{ item: GrowthMilestone }>(babyId, `/milestones/${id}`, {
        method: 'PUT',
        tz: true,
        body: input,
      });
      void queryClient.invalidateQueries({ queryKey: ['babies', babyId, 'milestones'] });
      return res.item;
    },
  });
}

/** 删除发育里程碑。 */
export function useDeleteMilestoneMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, id: number, queryClient) => {
      await babyApiRequest<{ deleted: boolean }>(babyId, `/milestones/${id}`, {
        method: 'DELETE',
      });
      void queryClient.invalidateQueries({ queryKey: ['babies', babyId, 'milestones'] });
    },
  });
}

/** 查询宝宝儿保体检档案列表（按体检日期倒序）。 */
export function useCheckupsQuery() {
  return useBabyQuery({
    queryKey: (babyId) => ['babies', babyId, 'checkups'],
    queryFn: async (babyId, signal) => {
      const res = await babyApiRequest<{ items: PediatricCheckup[] }>(babyId, '/checkups', { signal });
      return Array.isArray(res.items) ? res.items : [];
    },
  });
}

/** 创建儿保体检档案。 */
export function useCreateCheckupMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, input: CheckupInput, queryClient) => {
      const res = await babyApiRequest<{ item: PediatricCheckup }>(babyId, '/checkups', {
        method: 'POST',
        tz: true,
        body: input,
      });
      void queryClient.invalidateQueries({ queryKey: ['babies', babyId, 'checkups'] });
      return res.item;
    },
  });
}

/** 更新儿保体检档案。 */
export function useUpdateCheckupMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, { id, input }: { readonly id: number; readonly input: CheckupInput }, queryClient) => {
      const res = await babyApiRequest<{ item: PediatricCheckup }>(babyId, `/checkups/${id}`, {
        method: 'PUT',
        tz: true,
        body: input,
      });
      void queryClient.invalidateQueries({ queryKey: ['babies', babyId, 'checkups'] });
      return res.item;
    },
  });
}

/** 删除儿保体检档案。 */
export function useDeleteCheckupMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, id: number, queryClient) => {
      await babyApiRequest<{ deleted: boolean }>(babyId, `/checkups/${id}`, {
        method: 'DELETE',
      });
      void queryClient.invalidateQueries({ queryKey: ['babies', babyId, 'checkups'] });
    },
  });
}
