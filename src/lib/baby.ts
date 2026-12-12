import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import { invalidateBabyDomain } from '@/lib/baby-api';
import { apiRequest } from '@/lib/http';
import { parseOptionalStrictNumber, parseStrictInt } from '@/lib/number';
import { babiesQueryKey, babyScopeQueryKey } from '@/lib/query-client';
import { formatLocalDateKey, getBrowserTimeZone } from '@/lib/time';
import { useAuthStore } from '@/stores/auth';
import { useBabyStore } from '@/stores/baby';
import { useOverlayStore } from '@/stores/overlays';

export type BabyGender = 'male' | 'female' | 'unknown';

export const MAX_BABIES_PER_USER = 10;

export interface BabyProfile {
  access_role: 'owner' | 'manager' | 'recorder' | 'viewer';
  id: number;
  nickname: string;
  birth_date: string;
  gender: BabyGender;
  birth_weight_kg: number | null;
  birth_height_cm: number | null;
  default_clinic_name: string;
  feeding_warn_hours: number;
  diaper_warn_hours: number;
  created_at: string;
  updated_at: string;
}

interface BabyUpsertInput {
  nickname: string;
  birth_date: string;
  gender: BabyGender;
  birth_weight_kg: number | null;
  birth_height_cm: number | null;
  default_clinic_name?: string;
  feeding_warn_hours?: number;
  diaper_warn_hours?: number;
}

interface BabiesListResponse {
  babies: BabyProfile[];
}

export const BABY_GENDER_LABELS: Record<BabyGender, string> = {
  male: '男宝',
  female: '女宝',
  unknown: '暂不透露',
};

export const BABY_PROFILE_BOUNDS = {
  nicknameMaxLength: 32,
  minBirthDate: '1900-01-01',
  birthWeightMin: 0.3,
  birthWeightMax: 15,
  birthHeightMin: 20,
  birthHeightMax: 100,
  clinicMaxLength: 80,
  careWarnMaxHours: 24,
} as const;

export interface BabyProfileDraft {
  nickname: string;
  birthDate: string;
  gender: BabyGender;
  birthWeight: string;
  birthHeight: string;
  defaultClinicName?: string;
  feedingWarnHours?: string;
  diaperWarnHours?: string;
}

export interface BabyFormValidationErrors {
  nickname?: string;
  birthDate?: string;
  birthWeight?: string;
  birthHeight?: string;
  defaultClinicName?: string;
  feedingWarnHours?: string;
  diaperWarnHours?: string;
}

/** 构造宝宝档案表单草稿：传入已有档案时按当前服务端快照回填，否则生成新建态初始草稿。 */
export function createBabyProfileDraft(source?: BabyProfile | null, todayStr?: string): BabyProfileDraft {
  if (source) {
    return {
      nickname: source.nickname,
      birthDate: source.birth_date,
      gender: source.gender,
      birthWeight: source.birth_weight_kg !== null ? String(source.birth_weight_kg) : '',
      birthHeight: source.birth_height_cm !== null ? String(source.birth_height_cm) : '',
      defaultClinicName: source.default_clinic_name ?? '',
      feedingWarnHours: String(source.feeding_warn_hours ?? 0),
      diaperWarnHours: String(source.diaper_warn_hours ?? 0),
    };
  }
  return {
    nickname: '',
    birthDate: todayStr ?? formatLocalDateKey(new Date()),
    gender: 'unknown',
    birthWeight: '',
    birthHeight: '',
  };
}

/** 对比表单草稿与服务端宝宝档案快照，判断是否存在未保存的修改。 */
export function isBabyProfileDraftDirty(draft: BabyProfileDraft, baby: BabyProfile): boolean {
  const baseline = createBabyProfileDraft(baby);
  return (
    draft.nickname !== baseline.nickname ||
    draft.birthDate !== baseline.birthDate ||
    draft.gender !== baseline.gender ||
    draft.birthWeight !== baseline.birthWeight ||
    draft.birthHeight !== baseline.birthHeight ||
    (draft.defaultClinicName ?? '') !== (baseline.defaultClinicName ?? '') ||
    (draft.feedingWarnHours ?? '0') !== (baseline.feedingWarnHours ?? '0') ||
    (draft.diaperWarnHours ?? '0') !== (baseline.diaperWarnHours ?? '0')
  );
}

/** 统一校验宝宝档案表单草稿（供建档页、添加宝宝弹窗与设置页复用，上下限与后端保持一致）。 */
export function validateBabyProfileForm(input: BabyProfileDraft & { readonly todayStr: string }): {
  payload: BabyUpsertInput | null;
  errors: BabyFormValidationErrors;
} {
  const errors: BabyFormValidationErrors = {};
  const trimmedName = input.nickname.trim();
  if (!trimmedName) {
    errors.nickname = '请填写宝宝昵称';
  } else if (Array.from(trimmedName).length > BABY_PROFILE_BOUNDS.nicknameMaxLength) {
    errors.nickname = `宝宝昵称最多 ${BABY_PROFILE_BOUNDS.nicknameMaxLength} 个字`;
  }
  if (!input.birthDate) {
    errors.birthDate = '请选择出生日期';
  } else if (input.birthDate < BABY_PROFILE_BOUNDS.minBirthDate) {
    errors.birthDate = `出生日期不能早于 ${BABY_PROFILE_BOUNDS.minBirthDate}`;
  } else if (input.birthDate > input.todayStr) {
    errors.birthDate = '出生日期不能晚于今天';
  }

  const weight = parseOptionalStrictNumber(input.birthWeight);
  if (
    weight === 'invalid' ||
    (weight !== null && (weight < BABY_PROFILE_BOUNDS.birthWeightMin || weight > BABY_PROFILE_BOUNDS.birthWeightMax))
  ) {
    errors.birthWeight = `请输入 ${BABY_PROFILE_BOUNDS.birthWeightMin} 至 ${BABY_PROFILE_BOUNDS.birthWeightMax} kg 之间的数值`;
  }

  const height = parseOptionalStrictNumber(input.birthHeight);
  if (
    height === 'invalid' ||
    (height !== null && (height < BABY_PROFILE_BOUNDS.birthHeightMin || height > BABY_PROFILE_BOUNDS.birthHeightMax))
  ) {
    errors.birthHeight = `请输入 ${BABY_PROFILE_BOUNDS.birthHeightMin} 至 ${BABY_PROFILE_BOUNDS.birthHeightMax} cm 之间的数值`;
  }

  let normalizedClinic: string | undefined;
  if (input.defaultClinicName !== undefined) {
    const trimmedClinic = input.defaultClinicName.trim();
    if (Array.from(trimmedClinic).length > BABY_PROFILE_BOUNDS.clinicMaxLength) {
      errors.defaultClinicName = `常去接种门诊最多 ${BABY_PROFILE_BOUNDS.clinicMaxLength} 个字`;
    } else {
      normalizedClinic = trimmedClinic;
    }
  }

  let normalizedFeedingWarn: number | undefined;
  if (input.feedingWarnHours !== undefined) {
    const raw = input.feedingWarnHours.trim();
    const parsed = raw === '' ? 0 : parseStrictInt(raw);
    if (parsed === null || parsed < 0 || parsed > BABY_PROFILE_BOUNDS.careWarnMaxHours) {
      errors.feedingWarnHours = `请输入 0 至 ${BABY_PROFILE_BOUNDS.careWarnMaxHours} 之间的整数小时（0 为关闭）`;
    } else {
      normalizedFeedingWarn = parsed;
    }
  }

  let normalizedDiaperWarn: number | undefined;
  if (input.diaperWarnHours !== undefined) {
    const raw = input.diaperWarnHours.trim();
    const parsed = raw === '' ? 0 : parseStrictInt(raw);
    if (parsed === null || parsed < 0 || parsed > BABY_PROFILE_BOUNDS.careWarnMaxHours) {
      errors.diaperWarnHours = `请输入 0 至 ${BABY_PROFILE_BOUNDS.careWarnMaxHours} 之间的整数小时（0 为关闭）`;
    } else {
      normalizedDiaperWarn = parsed;
    }
  }

  if (
    errors.nickname ||
    errors.birthDate ||
    errors.birthWeight ||
    errors.birthHeight ||
    errors.defaultClinicName ||
    errors.feedingWarnHours ||
    errors.diaperWarnHours
  ) {
    return { payload: null, errors };
  }

  return {
    payload: {
      nickname: trimmedName,
      birth_date: input.birthDate,
      gender: input.gender,
      birth_weight_kg: weight === 'invalid' ? null : weight,
      birth_height_cm: height === 'invalid' ? null : height,
      ...(normalizedClinic !== undefined ? { default_clinic_name: normalizedClinic } : {}),
      ...(normalizedFeedingWarn !== undefined ? { feeding_warn_hours: normalizedFeedingWarn } : {}),
      ...(normalizedDiaperWarn !== undefined ? { diaper_warn_hours: normalizedDiaperWarn } : {}),
    },
    errors: {},
  };
}

async function fetchBabies(signal?: AbortSignal): Promise<BabyProfile[]> {
  const res = await apiRequest<BabiesListResponse>('/api/babies', { signal });
  return Array.isArray(res.babies) ? res.babies : [];
}

async function createBabyProfile(input: BabyUpsertInput): Promise<BabyProfile> {
  const tz = encodeURIComponent(getBrowserTimeZone());
  const res = await apiRequest<{ baby: BabyProfile }>(`/api/babies?tz=${tz}`, {
    method: 'POST',
    body: input,
  });
  return res.baby;
}

async function updateBabyProfile(babyId: number, input: BabyUpsertInput): Promise<BabyProfile> {
  const tz = encodeURIComponent(getBrowserTimeZone());
  const res = await apiRequest<{ baby: BabyProfile }>(`/api/babies/${babyId}?tz=${tz}`, {
    method: 'PUT',
    body: input,
  });
  return res.baby;
}

async function deleteBabyProfile(babyId: number): Promise<void> {
  await apiRequest<{ deleted: boolean }>(`/api/babies/${babyId}`, {
    method: 'DELETE',
  });
}

/** 查询当前登录用户旗下的全部宝宝档案列表（按创建顺序升序）。 */
export function useBabiesQuery(enabled = true) {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  return useQuery({
    queryKey: babiesQueryKey(userId),
    queryFn: ({ signal }) => fetchBabies(signal),
    enabled: enabled && userId !== null,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
}

/**
 * 顶层认证布局专用的宝宝列表与当前选中宝宝同步 Hook：
 * 全应用仅在 `_app.tsx` 挂载一处，读取 `localStorage` 并在绘制前同步 `useBabyStore`，
 * 避免各业务子组件重复读写 `localStorage` 或触发多次冗余同步副作用。
 */
export function useSyncActiveBaby(enabled = true) {
  const previous = useRef<BabyProfile[]>([]);
  const client = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const syncedUserId = useBabyStore((state) => state.syncedUserId);
  const syncActiveBaby = useBabyStore((state) => state.syncActiveBaby);
  const babiesQuery = useBabiesQuery(enabled);
  const babies = babiesQuery.data ?? [];

  useLayoutEffect(() => {
    if (!enabled || userId === null || !babiesQuery.isSuccess) return;
    for (const old of previous.current) {
      const next = babies.find((item) => item.id === old.id);
      if (!next || next.access_role !== old.access_role) {
        void client.cancelQueries({ queryKey: babyScopeQueryKey(old.id) });
        client.removeQueries({ queryKey: babyScopeQueryKey(old.id) });
        if (useBabyStore.getState().activeBabyId === old.id) useOverlayStore.getState().resetBabyScoped();
      }
    }
    previous.current = babies;
    syncActiveBaby(userId, babies);
  }, [enabled, userId, babiesQuery.isSuccess, babies, syncActiveBaby, client]);

  return {
    babies,
    babiesQuery,
    isSynced: !enabled || userId === null || !babiesQuery.isSuccess || syncedUserId === userId,
  };
}

/** 轻量只读 Selector：直接读取当前选中的宝宝 ID，不触发列表查询与存储副作用。 */
export function useActiveBabyId(): number | null {
  return useBabyStore((state) => state.activeBabyId);
}

/** 读取当前宝宝列表、活跃宝宝实体及切换动作（仅在需要宝宝详情或切换 UI 的页面/组件调用）。 */
export function useActiveBaby(enabled = true) {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const storedBabyId = useBabyStore((state) => state.activeBabyId);
  const setActiveBabyId = useBabyStore((state) => state.setActiveBabyId);
  const babiesQuery = useBabiesQuery(enabled);

  const babies = babiesQuery.data ?? [];
  const activeBaby =
    (storedBabyId !== null ? babies.find((b) => b.id === storedBabyId) : undefined) ?? babies[0] ?? null;

  return {
    babies,
    activeBaby,
    activeBabyId: activeBaby?.id ?? null,
    babiesQuery,
    selectBaby: (babyId: number) => setActiveBabyId(userId, babyId),
  };
}

/** 创建宝宝档案并在成功后追加至缓存且设为当前活跃宝宝。 */
export function useCreateBabyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createBabyProfile,
    onSuccess: (baby) => {
      const userId = useAuthStore.getState().user?.id ?? null;
      if (userId !== null) {
        queryClient.setQueryData<BabyProfile[]>(babiesQueryKey(userId), (prev) => {
          const list = prev ?? [];
          if (list.some((item) => item.id === baby.id)) return list;
          return [...list, baby];
        });
        useBabyStore.getState().setActiveBabyId(userId, baby.id);
      }
    },
  });
}

/** 更新指定宝宝档案，并同步失效该宝宝的疫苗排期与看板概览缓存。 */
export function useUpdateBabyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ babyId, input }: { readonly babyId: number; readonly input: BabyUpsertInput }) =>
      updateBabyProfile(babyId, input),
    onSuccess: (baby) => {
      const userId = useAuthStore.getState().user?.id ?? null;
      if (userId !== null) {
        queryClient.setQueryData<BabyProfile[]>(babiesQueryKey(userId), (prev) =>
          (prev ?? []).map((item) => (item.id === baby.id ? baby : item)),
        );
      }
      // 修改出生日期或出生体重/身高会联动影响疫苗预计接种日与生长概览兜底，同步失效该宝宝的两类缓存。
      invalidateBabyDomain(queryClient, baby.id, 'baby-profile');
    },
  });
}

/** 硬删除指定宝宝档案，同步移除其业务缓存并切换至剩余首个宝宝（若无剩余则置空）。 */
export function useDeleteBabyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteBabyProfile,
    onSuccess: (_data, deletedBabyId) => {
      const userId = useAuthStore.getState().user?.id ?? null;
      let remaining: BabyProfile[] = [];
      if (userId !== null) {
        queryClient.setQueryData<BabyProfile[]>(babiesQueryKey(userId), (prev) => {
          remaining = (prev ?? []).filter((item) => item.id !== deletedBabyId);
          return remaining;
        });
        const nextBabyId = remaining[0]?.id ?? null;
        useBabyStore.getState().setActiveBabyId(userId, nextBabyId);
      }
      queryClient.removeQueries({ queryKey: babyScopeQueryKey(deletedBabyId) });
    },
  });
}
