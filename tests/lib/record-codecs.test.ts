import { describe, expect, it } from 'vitest';
import {
  buildDiaperCareInput,
  buildDirectBreastInput,
  buildMilkFeedingInput,
  FEEDING_BOUNDS,
  resolveFeedingPresets,
  validateNotFutureTimestamp,
  validateRecordNote,
} from '@/lib/record-codecs';
import { createSmartDefaults } from '../helpers/fixtures';

describe('resolveFeedingPresets', () => {
  it('冷启动或空辅食历史时回退默认兜底配置', () => {
    const cold = resolveFeedingPresets(undefined);
    expect(cold.frequentMilk).toEqual([60, 90, 120]);
    expect(cold.solidPresets.length).toBeGreaterThanOrEqual(5);
    expect(cold.lastBreastSide).toBeNull();
    expect(cold.suggestedBreastSide).toBe('left');

    const emptySolids = resolveFeedingPresets(
      createSmartDefaults({
        feeding: {
          frequent_milk_ml: [150, 180],
          recent_solids: [],
          last_breast_side: 'right',
          suggested_breast_side: 'left',
        },
      }),
    );
    expect(emptySolids.frequentMilk).toEqual([150, 180]);
    expect(emptySolids.solidPresets[0]?.food).toBe('高铁米粉');
    expect(emptySolids.lastBreastSide).toBe('right');
    expect(emptySolids.suggestedBreastSide).toBe('left');
  });

  it('有历史记录时优先采用时段高频奶量与排序辅食，无时段字段时回退通用智能默认值', () => {
    const defaults = createSmartDefaults();
    const resolved = resolveFeedingPresets(defaults);
    expect(resolved.frequentMilk).toEqual([120, 90, 150]);
    expect(resolved.solidPresets).toEqual([{ food: '高铁米粉', amount: '3 勺' }]);
    expect(resolved.lastBreastSide).toBe('left');
    expect(resolved.suggestedBreastSide).toBe('right');

    const slotDefaults = createSmartDefaults({
      feeding: {
        time_slot_frequent_milk_ml: [120, 150, 180],
        ranked_solids: [{ food: '南瓜泥', amount: '半碗' }],
      },
    });
    const slotResolved = resolveFeedingPresets(slotDefaults, true);
    expect(slotResolved.frequentMilk).toEqual([120, 150, 180]);
    expect(slotResolved.solidPresets).toEqual([{ food: '南瓜泥', amount: '半碗' }]);
    // 往日补录隔离今日时段奶量档位，回退通用高频奶量
    expect(resolveFeedingPresets(slotDefaults, false).frequentMilk).toEqual([120, 90, 150]);
  });
});

describe('validateRecordNote', () => {
  it('裁剪首尾空白并按 Unicode 码点计数校验 500 字上限', () => {
    // 500 个 emoji（每个占 2 个 UTF-16 码元、1 个 Unicode 码点）应合法通过
    const exactly500Emoji = '🍼'.repeat(500);
    expect(validateRecordNote(`  ${exactly500Emoji}  `)).toEqual({ ok: true, note: exactly500Emoji });

    const over500Emoji = '🍼'.repeat(501);
    const failed = validateRecordNote(over500Emoji);
    expect(failed).toEqual({ ok: false, error: '备注最多 500 个字' });
  });
});

describe('validateNotFutureTimestamp', () => {
  const now = new Date('2026-11-23T10:00:00.000Z');

  it('允许不超过 5 分钟时钟偏移的时间戳，超过 5 分钟或非法格式拒绝', () => {
    expect(validateNotFutureTimestamp('2026-11-23T09:55:00.000Z', now)).toBeNull();
    expect(validateNotFutureTimestamp('2026-11-23T10:05:00.000Z', now)).toBeNull();
    expect(validateNotFutureTimestamp('2026-11-23T10:05:01.000Z', now)).toBe('记录时间不能晚于当前时间');
    expect(validateNotFutureTimestamp('2026-11-23T10:06:00.000Z', now, '自定义提示')).toBe('自定义提示');
    expect(validateNotFutureTimestamp('invalid-iso', now)).toBe('请选择有效的记录日期与时间');
  });
});

describe('buildMilkFeedingInput 与 buildDirectBreastInput', () => {
  const recordedAt = '2026-11-23T02:00:00.000Z';

  it('校验奶量上下界 [1, 1000] 并区分配方奶与瓶喂母乳载荷形态', () => {
    const formula = buildMilkFeedingInput({
      kind: 'formula',
      amountText: String(FEEDING_BOUNDS.milkMin),
      recordedAt,
      note: '温奶',
    });
    expect(formula).toEqual({
      ok: true,
      amountML: 1,
      payload: { subtype: 'formula', amount_ml: 1, recorded_at: recordedAt, note: '温奶' },
    });

    const bottle = buildMilkFeedingInput({
      kind: 'bottle_breast',
      amountText: String(FEEDING_BOUNDS.milkMax),
      recordedAt,
      note: '',
    });
    expect(bottle).toEqual({
      ok: true,
      amountML: 1000,
      payload: {
        subtype: 'breast',
        feeding_mode: 'bottle',
        amount_ml: 1000,
        recorded_at: recordedAt,
        note: '',
      },
    });

    for (const bad of ['', '0', '-10', '1001', '90.5', '90ml']) {
      const res = buildMilkFeedingInput({ kind: 'formula', amountText: bad, recordedAt, note: '' });
      expect(res.ok).toBe(false);
    }
  });

  it('校验亲喂时长上下界 [1, 180] 并组装直喂载荷', () => {
    const ok = buildDirectBreastInput({
      side: 'both',
      durationText: String(FEEDING_BOUNDS.breastMax),
      recordedAt,
      note: '睡前',
    });
    expect(ok).toEqual({
      ok: true,
      durationMin: 180,
      payload: {
        subtype: 'breast',
        feeding_mode: 'direct',
        breast_side: 'both',
        duration_min: 180,
        recorded_at: recordedAt,
        note: '睡前',
      },
    });

    for (const bad of ['', '0', '181', '15.5']) {
      const res = buildDirectBreastInput({
        side: 'left',
        durationText: bad,
        recordedAt,
        note: '',
        errorMessage: '时长越界',
      });
      expect(res).toEqual({ ok: false, error: '时长越界' });
    }
  });
});

describe('buildDiaperCareInput', () => {
  const recordedAt = '2026-11-23T02:00:00.000Z';

  it('仅嘘嘘时强制清空隐藏的大便性状与颜色置 null，含便便时保留选值或转 null', () => {
    expect(
      buildDiaperCareInput({
        diaperKind: 'pee',
        stoolConsistency: 'soft',
        stoolColor: 'yellow',
        recordedAt,
        note: '刚换',
      }),
    ).toEqual({
      subtype: 'diaper',
      diaper_kind: 'pee',
      stool_consistency: null,
      stool_color: null,
      recorded_at: recordedAt,
      note: '刚换',
    });

    expect(
      buildDiaperCareInput({
        diaperKind: 'poop',
        stoolConsistency: 'soft',
        stoolColor: '',
        recordedAt,
        note: '',
      }),
    ).toEqual({
      subtype: 'diaper',
      diaper_kind: 'poop',
      stool_consistency: 'soft',
      stool_color: null,
      recorded_at: recordedAt,
      note: '',
    });

    expect(
      buildDiaperCareInput({
        diaperKind: 'both',
        stoolConsistency: 'formed',
        stoolColor: 'green',
        recordedAt,
        note: '',
      }),
    ).toEqual({
      subtype: 'diaper',
      diaper_kind: 'both',
      stool_consistency: 'formed',
      stool_color: 'green',
      recorded_at: recordedAt,
      note: '',
    });
  });
});
