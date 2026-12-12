import { beforeEach, describe, expect, it } from 'vitest';
import { useBabyStore } from '@/stores/baby';
import { useOverlayStore } from '@/stores/overlays';

beforeEach(() => {
  useBabyStore.getState().reset();
  useOverlayStore.getState().resetAll();
});

describe('useBabyStore 活动宝宝切换与浮层收口联动', () => {
  it('syncActiveBaby 按「当前内存态 > 列表首位」解析并在空列表时归空', () => {
    const store = useBabyStore.getState();

    expect(store.syncActiveBaby(1, [])).toBeNull();
    expect(useBabyStore.getState().activeBabyId).toBeNull();

    // 首次同步回落至列表第一位宝宝
    expect(store.syncActiveBaby(1, [{ id: 10 }, { id: 20 }])).toBe(10);
    expect(useBabyStore.getState()).toMatchObject({ activeBabyId: 10, syncedUserId: 1 });

    // 当前选中的 20 号仍在列表中时保持不变
    store.setActiveBabyId(1, 20);
    expect(store.syncActiveBaby(1, [{ id: 10 }, { id: 20 }])).toBe(20);

    // 20 号被删除后自动回退至首位 10 号，并同步收口 baby-scoped 浮层
    useOverlayStore.getState().openQuickCreate('care', 'diaper');
    expect(store.syncActiveBaby(1, [{ id: 10 }])).toBe(10);
    expect(useOverlayStore.getState().active).toBeNull();
  });

  it('setActiveBabyId 仅在宝宝真正变更时触发 resetBabyScoped，重复设置同 ID 不打断当前抽屉', () => {
    const babyStore = useBabyStore.getState();
    babyStore.setActiveBabyId(1, 10);

    // 同宝宝 ID 重复写入，不得误关当前打开的快捷录入抽屉
    useOverlayStore.getState().openQuickCreate('feeding', 'formula');
    babyStore.setActiveBabyId(1, 10);
    expect(useOverlayStore.getState().active).toBe('quick-record');

    // 切换至另一个宝宝，未锁定的宝宝级抽屉关闭，但用户级弹窗保留
    babyStore.setActiveBabyId(1, 20);
    expect(useOverlayStore.getState().active).toBeNull();

    useOverlayStore.getState().openAddBaby();
    babyStore.setActiveBabyId(1, 10);
    expect(useOverlayStore.getState().active).toBe('add-baby');

    // 锁定中的宝宝级任务在切娃时不被强关
    useOverlayStore.getState().openExport('30');
    useOverlayStore.getState().setLocked('export', true);
    babyStore.setActiveBabyId(1, 20);
    expect(useOverlayStore.getState().active).toBe('export');
  });

  it('reset 清空 activeBabyId 与 syncedUserId', () => {
    useBabyStore.getState().setActiveBabyId(7, 42);
    useBabyStore.getState().reset();
    expect(useBabyStore.getState()).toMatchObject({ activeBabyId: null, syncedUserId: null });
  });
});
