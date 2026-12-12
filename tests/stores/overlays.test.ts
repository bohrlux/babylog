import { beforeEach, describe, expect, it } from 'vitest';
import { hasActiveOverlay, hasNestedOverlay, useOverlayStore } from '@/stores/overlays';
import { createFeedingRecord, createHealthRecord } from '../helpers/fixtures';

beforeEach(() => {
  useOverlayStore.getState().resetAll();
});

describe('useOverlayStore 互斥槽位、锁归属与异常释放不变量', () => {
  it('单一活跃槽位互斥切换，未传 category 时沿用上次意图分类，关闭时保留意图防滑出闪烁', () => {
    const store = useOverlayStore.getState();
    expect(store.active).toBeNull();
    expect(hasActiveOverlay()).toBe(false);
    expect(hasNestedOverlay()).toBe(false);

    store.openQuickEdit({ category: 'feeding', record: createFeedingRecord({ id: 5 }) });
    expect(useOverlayStore.getState().active).toBe('quick-record');
    expect(hasActiveOverlay()).toBe(true);

    // 切换到生长编辑原子替换 active，不叠开
    store.openGrowthEdit(createHealthRecord({ id: 8, subtype: 'teeth', tooth_note: '下中切牙' }));
    expect(useOverlayStore.getState().active).toBe('growth-record');

    // 未指定分类再次新建快捷记录，沿用上次 quickRecordIntent 所属分类 feeding
    store.openQuickCreate();
    expect(useOverlayStore.getState().quickRecordIntent).toEqual({
      mode: 'create',
      category: 'feeding',
      initialSubtype: undefined,
      initialAnchor: undefined,
    });

    // 关闭后保留 quickRecordIntent 供滑出动画稳定渲染
    store.close('quick-record');
    expect(useOverlayStore.getState().active).toBeNull();
    expect(useOverlayStore.getState().quickRecordIntent).toMatchObject({ mode: 'create', category: 'feeding' });
  });

  it('close(id) 与 setLocked(id, locked) 严格绑定当前活跃槽位归属，阻断过期退场回调与越权解锁', () => {
    const store = useOverlayStore.getState();
    store.openQuickCreate('sleep', 'nap');

    // 非当前活跃槽位无权加锁或关闭当前抽屉
    store.setLocked('export', true);
    expect(useOverlayStore.getState().locked).toBe(false);
    store.close('batch-record');
    expect(useOverlayStore.getState().active).toBe('quick-record');

    // 持有槽位加锁后，拦截一切切换、命令面板切换与关闭操作
    store.setLocked('quick-record', true);
    expect(useOverlayStore.getState().locked).toBe(true);
    store.openBatchRecord({ dateStr: '2026-11-23', timeStr: '09:00' });
    store.toggleCommandPalette();
    store.close('quick-record');
    store.close();
    expect(useOverlayStore.getState().active).toBe('quick-record');

    // 其他槽位无法越权解锁
    store.setLocked('batch-record', false);
    expect(useOverlayStore.getState().locked).toBe(true);

    // 仅持有锁的槽位可正常解锁并关闭
    store.setLocked('quick-record', false);
    store.close('quick-record');
    expect(useOverlayStore.getState().active).toBeNull();
    expect(useOverlayStore.getState().locked).toBe(false);
  });

  it('resetBabyScoped 区分宝宝作用域与用户级浮层，并尊重进行中锁定任务；resetAll 无条件强清', () => {
    const store = useOverlayStore.getState();

    // 1. 未锁定的宝宝作用域浮层在切娃时关闭并重置全部保留意图
    store.openBatchRecord({ dateStr: '2026-11-20', timeStr: '08:00' });
    store.openExport('90');
    store.resetBabyScoped();
    expect(useOverlayStore.getState().active).toBeNull();
    expect(useOverlayStore.getState().batchInitialDateTime).toBeNull();
    expect(useOverlayStore.getState().exportPreset).toBe('30');

    // 2. 用户级浮层（add-baby）在切娃时保持打开，同时清理其他宝宝级保留意图
    store.openQuickDuplicate({ category: 'feeding', record: createFeedingRecord({ id: 9 }) });
    store.openAddBaby();
    store.resetBabyScoped();
    expect(useOverlayStore.getState().active).toBe('add-baby');
    expect(useOverlayStore.getState().quickRecordIntent).toEqual({ mode: 'create', category: 'feeding' });

    // 3. 锁定中的宝宝级浮层（如正在下载 Excel）切娃时保持打开与当前预设，仅清理其余非活跃宝宝意图
    store.openBatchRecord({ dateStr: '2026-11-21', timeStr: '10:00' });
    store.openExport('7');
    store.setLocked('export', true);
    store.resetBabyScoped();
    expect(useOverlayStore.getState().active).toBe('export');
    expect(useOverlayStore.getState().locked).toBe(true);
    expect(useOverlayStore.getState().exportPreset).toBe('7');
    expect(useOverlayStore.getState().batchInitialDateTime).toBeNull();

    // 4. 退出登录 / 401 resetAll 无条件清除锁定态与全部浮层
    store.resetAll();
    expect(useOverlayStore.getState().active).toBeNull();
    expect(useOverlayStore.getState().locked).toBe(false);
    expect(useOverlayStore.getState().exportPreset).toBe('30');
  });

  it('toggleCommandPalette 在非锁定状态下正常开关命令面板', () => {
    const store = useOverlayStore.getState();
    store.toggleCommandPalette();
    expect(useOverlayStore.getState().active).toBe('command-palette');
    store.toggleCommandPalette();
    expect(useOverlayStore.getState().active).toBeNull();
    store.openCommandPalette();
    expect(useOverlayStore.getState().active).toBe('command-palette');
  });
});
