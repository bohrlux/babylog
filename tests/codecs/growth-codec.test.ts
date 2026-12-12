import { describe, expect, it } from 'vitest';
import {
  buildDynamicTeethPresets,
  createGrowthFormState,
  validateAndBuildGrowthSubmission,
} from '@/components/growth/growth-codec';
import { createHealthRecord, localDate, localIso } from '../helpers/fixtures';

describe('buildDynamicTeethPresets', () => {
  it('按 20 颗乳牙常规萌出顺序推荐下一颗及相邻阶段，保证去重、最多 4 项且越界输入安全钳位', () => {
    expect(buildDynamicTeethPresets(0)).toEqual(['下中切牙（第 1 颗）', '下中切牙（第 2 颗）', '上中切牙', '上侧切牙']);
    expect(buildDynamicTeethPresets(1)).toEqual(['下中切牙（第 2 颗）', '上中切牙（第 3 颗）', '上中切牙', '上侧切牙']);
    // 已出 19 颗时下一颗为第 20 颗，不得推荐第 21 颗
    const at19 = buildDynamicTeethPresets(19);
    expect(at19[0]).toBe('第二乳磨牙（第 20 颗）');
    expect(at19.some((p) => p.includes('21'))).toBe(false);
    expect(new Set(at19).size).toBe(at19.length);
    expect(at19.length).toBeLessThanOrEqual(4);

    // 负数、NaN 与超 20 输入安全收敛
    expect(buildDynamicTeethPresets(-5)[0]).toBe('下中切牙（第 1 颗）');
    expect(buildDynamicTeethPresets(Number.NaN)[0]).toBe('下中切牙（第 1 颗）');
    expect(buildDynamicTeethPresets(99)[0]).toBe('第二乳磨牙（第 20 颗）');
  });
});

describe('createGrowthFormState 与 validateAndBuildGrowthSubmission', () => {
  const now = localDate(2026, 11, 23, 9, 15);

  it('按创建/编辑意图初始化表单，且编辑未改日期时保留原记录时间戳、选今天用 now、选历史日用当地 12:00', () => {
    const createState = createGrowthFormState({ mode: 'create', initialSubtype: 'growth' }, now);
    expect(createState).toEqual({
      subtype: 'growth',
      dateStr: '2026-11-23',
      weightKg: '',
      heightCm: '',
      headCm: '',
      toothNote: '',
      note: '',
    });

    // 今天新建 -> 使用 now.toISOString()，避免未到 12:00 时触发未来时间拦截
    const todaySubmit = validateAndBuildGrowthSubmission(
      { ...createState, weightKg: '7.8' },
      { mode: 'create', initialSubtype: 'growth' },
      now,
    );
    expect(todaySubmit).toEqual({
      ok: true,
      request: {
        category: 'health',
        id: undefined,
        payload: {
          subtype: 'growth',
          weight_kg: 7.8,
          height_cm: null,
          head_cm: null,
          recorded_at: now.toISOString(),
          note: '',
        },
      },
      toastTitle: '已记录一笔生长数据',
    });

    // 历史日期新建 -> 使用当天本地 12:00
    const histSubmit = validateAndBuildGrowthSubmission(
      { ...createState, dateStr: '2026-11-20', heightCm: '66.5' },
      { mode: 'create', initialSubtype: 'growth' },
      now,
    );
    expect(histSubmit).toMatchObject({
      ok: true,
      request: { payload: { recorded_at: localIso(2026, 11, 20, 12, 0), height_cm: 66.5 } },
    });

    // 编辑态未改日期 -> 完整保留原时间戳 11-20 08:40
    const origRecord = createHealthRecord({
      id: 31,
      subtype: 'growth',
      weight_kg: 7.4,
      height_cm: null,
      head_cm: 41.5,
      recorded_at: localIso(2026, 11, 20, 8, 40),
      note: '体检',
    });
    const editIntent = { mode: 'edit' as const, record: origRecord };
    const editState = createGrowthFormState(editIntent, now);
    expect(editState).toMatchObject({ dateStr: '2026-11-20', weightKg: '7.4', heightCm: '', headCm: '41.5' });

    const editSubmit = validateAndBuildGrowthSubmission({ ...editState, weightKg: '7.5' }, editIntent, now);
    expect(editSubmit).toMatchObject({
      ok: true,
      request: { id: 31, payload: { recorded_at: origRecord.recorded_at, weight_kg: 7.5, height_cm: null } },
      toastTitle: '生长记录已更新',
    });
  });

  it('校验体格指标上下界、至少填写一项、长牙必填及拒绝未来日期', () => {
    const intent = { mode: 'create' as const, initialSubtype: 'growth' as const };
    const base = createGrowthFormState(intent, now);

    // 拒绝未来日期与非法日期
    expect(validateAndBuildGrowthSubmission({ ...base, dateStr: '2026-11-24', weightKg: '7' }, intent, now)).toEqual({
      ok: false,
      error: '记录日期不能晚于今天',
    });
    expect(validateAndBuildGrowthSubmission({ ...base, dateStr: '2026-02-30', weightKg: '7' }, intent, now)).toEqual({
      ok: false,
      error: '请选择有效的记录日期',
    });

    // 三项体格全空拦截
    expect(validateAndBuildGrowthSubmission(base, intent, now)).toEqual({
      ok: false,
      error: '体重、身高、头围请至少填写一项',
    });

    // 边界值合法：weight [0.3, 40.0], height [20.0, 150.0], head [20.0, 70.0]
    expect(
      validateAndBuildGrowthSubmission({ ...base, weightKg: '0.3', heightCm: '150.0', headCm: '20.0' }, intent, now).ok,
    ).toBe(true);
    expect(
      validateAndBuildGrowthSubmission({ ...base, weightKg: '40.0', heightCm: '20.0', headCm: '70.0' }, intent, now).ok,
    ).toBe(true);

    // 越界与非数值拦截
    expect(validateAndBuildGrowthSubmission({ ...base, weightKg: '0.29' }, intent, now).ok).toBe(false);
    expect(validateAndBuildGrowthSubmission({ ...base, heightCm: '150.1' }, intent, now).ok).toBe(false);
    expect(validateAndBuildGrowthSubmission({ ...base, headCm: 'abc' }, intent, now).ok).toBe(false);

    // 长牙子类型：空牙位拒绝，有牙位通过且不受隐藏非法体重影响
    const teethIntent = { mode: 'create' as const, initialSubtype: 'teeth' as const };
    expect(validateAndBuildGrowthSubmission({ ...base, subtype: 'teeth', toothNote: '   ' }, teethIntent, now)).toEqual(
      { ok: false, error: '请填写萌出牙位或说明' },
    );
    expect(
      validateAndBuildGrowthSubmission(
        { ...base, subtype: 'teeth', weightKg: 'bad', toothNote: ' 下中切牙（第 1 颗） ' },
        teethIntent,
        now,
      ),
    ).toMatchObject({
      ok: true,
      request: { payload: { subtype: 'teeth', tooth_note: '下中切牙（第 1 颗）' } },
      toastTitle: '已记录一笔出牙动态',
    });
  });
});
