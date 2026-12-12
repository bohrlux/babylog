import { describe, expect, it } from 'vitest';
import {
  createDefaultFeedingForm,
  feedingFormFromRecord,
  validateAndBuildFeedingSubmission,
} from '@/components/quick-record/codecs/feeding';
import { createFeedingRecord, createSmartDefaults, localDate, localIso } from '../helpers/fixtures';

describe('createDefaultFeedingForm 与 feedingFormFromRecord', () => {
  it('按显式子类型 > 智能默认值 > 冷启动兜底构建初始喂养表单', () => {
    expect(createDefaultFeedingForm()).toEqual({
      subtype: 'formula',
      feedingMode: 'direct',
      breastSide: 'left',
      amountMLText: '90',
      breastMinText: '15',
      solidFood: '',
      solidAmount: '',
      acceptance: '',
      firstTry: false,
      reaction: '',
    });

    const defaults = createSmartDefaults({
      feeding: {
        last_feeding_subtype: 'breast',
        last_breast_mode: 'bottle',
        suggested_breast_side: 'right',
        last_milk_ml: 150,
        last_breast_duration_min: 22,
      },
    });
    expect(createDefaultFeedingForm(undefined, defaults)).toMatchObject({
      subtype: 'breast',
      feedingMode: 'bottle',
      breastSide: 'right',
      amountMLText: '150',
      breastMinText: '22',
    });

    // 非法 initialSubtype 回落至智能默认值，合法 initialSubtype 覆盖默认值
    expect(createDefaultFeedingForm('unknown', defaults).subtype).toBe('breast');
    expect(createDefaultFeedingForm('solid', defaults).subtype).toBe('solid');
  });

  it('实时新建消费时段奶量、中位亲喂时长与高置信辅食预填；往日补录隔离今日时段预测', () => {
    const slotDefaults = createSmartDefaults({
      feeding: {
        last_milk_ml: 120,
        suggested_milk_ml: 150,
        suggested_milk_reason: '此时段常喝 150 ml',
        last_breast_duration_min: 3,
        suggested_breast_duration_min: 15,
        suggested_subtype: 'solid',
        predicted_solid: { food: '高铁米粉', amount: '半碗', confidence: 'high', reason: '此时段常吃辅食' },
      },
    });
    expect(createDefaultFeedingForm(undefined, slotDefaults, true)).toMatchObject({
      subtype: 'solid',
      amountMLText: '150',
      breastMinText: '15',
      milkHint: '此时段常喝 150 ml',
      solidFood: '高铁米粉',
      solidAmount: '半碗',
      solidAutoFillReason: '此时段常吃辅食',
    });
    // 显式指定 formula 不被 suggested_subtype 覆盖
    expect(createDefaultFeedingForm('formula', slotDefaults, true).subtype).toBe('formula');
    // 往日补录不应用时段奶量、默认切辅食或自动填辅食
    const historical = createDefaultFeedingForm(undefined, slotDefaults, false);
    expect(historical.subtype).toBe('formula');
    expect(historical.amountMLText).toBe('120');
    expect(historical.solidFood).toBe('');
    expect(historical.milkHint).toBeUndefined();
  });

  it('将喂养记录 DTO 回填为受控字符串，缺失可选字段安全兜底', () => {
    const defaults = createSmartDefaults({ feeding: { last_milk_ml: 130, suggested_breast_side: 'right' } });
    const solid = createFeedingRecord({
      subtype: 'solid',
      amount_ml: null,
      breast_side: null,
      solid_food: '南瓜泥',
      solid_amount: '半碗',
      acceptance: 'like',
    });
    expect(feedingFormFromRecord(solid, defaults)).toEqual({
      subtype: 'solid',
      feedingMode: 'direct',
      breastSide: 'right',
      amountMLText: '130',
      breastMinText: '15',
      solidFood: '南瓜泥',
      solidAmount: '半碗',
      acceptance: 'like',
      firstTry: false,
      reaction: '',
    });
  });
});

describe('validateAndBuildFeedingSubmission', () => {
  const now = localDate(2026, 11, 23, 10, 0);
  const baseCtx = { dateStr: '2026-11-23', timeStr: '09:30', note: '  正常喝完  ', now };

  it('分别构建配方奶、瓶喂母乳、亲喂与辅食载荷，且隐藏子类型脏字段不干扰校验', () => {
    const base = createDefaultFeedingForm();

    const formula = validateAndBuildFeedingSubmission({ ...base, subtype: 'formula', amountMLText: '120' }, baseCtx);
    expect(formula).toEqual({
      ok: true,
      request: {
        category: 'feeding',
        id: undefined,
        payload: {
          subtype: 'formula',
          amount_ml: 120,
          recorded_at: localIso(2026, 11, 23, 9, 30),
          note: '正常喝完',
        },
      },
      toastTitle: '已记录一笔喂养',
    });

    const bottle = validateAndBuildFeedingSubmission(
      { ...base, subtype: 'breast', feedingMode: 'bottle', amountMLText: '100', breastMinText: '非法' },
      { ...baseCtx, editId: 12 },
    );
    expect(bottle).toMatchObject({
      ok: true,
      request: {
        category: 'feeding',
        id: 12,
        payload: { subtype: 'breast', feeding_mode: 'bottle', amount_ml: 100 },
      },
      toastTitle: '喂养记录已更新',
    });

    const direct = validateAndBuildFeedingSubmission(
      {
        ...base,
        subtype: 'breast',
        feedingMode: 'direct',
        breastSide: 'right',
        breastMinText: '20',
        amountMLText: '0',
      },
      baseCtx,
    );
    expect(direct).toMatchObject({
      ok: true,
      request: {
        payload: { subtype: 'breast', feeding_mode: 'direct', breast_side: 'right', duration_min: 20 },
      },
    });

    // 辅食留空份量与接受度时序列化为 null，且隐藏奶量非法不阻塞提交
    const solid = validateAndBuildFeedingSubmission(
      {
        ...base,
        subtype: 'solid',
        amountMLText: 'invalid',
        solidFood: ' 高铁米粉 ',
        solidAmount: '  ',
        acceptance: '',
      },
      baseCtx,
    );
    expect(solid).toMatchObject({
      ok: true,
      request: {
        payload: { subtype: 'solid', solid_food: '高铁米粉', solid_amount: null, acceptance: null },
      },
    });
  });

  it('拒绝非法时间、超过 5 分钟未来时间、空辅食内容、越界奶量与超长备注', () => {
    const base = createDefaultFeedingForm();
    expect(validateAndBuildFeedingSubmission(base, { ...baseCtx, dateStr: '' })).toEqual({
      ok: false,
      error: '请选择有效的喂养日期与时间',
    });
    expect(validateAndBuildFeedingSubmission(base, { ...baseCtx, timeStr: '10:06' })).toEqual({
      ok: false,
      error: '记录时间不能晚于当前时间',
    });
    expect(validateAndBuildFeedingSubmission({ ...base, subtype: 'solid', solidFood: '   ' }, baseCtx)).toEqual({
      ok: false,
      error: '请填写辅食内容',
    });
    expect(validateAndBuildFeedingSubmission({ ...base, subtype: 'formula', amountMLText: '0' }, baseCtx).ok).toBe(
      false,
    );
    expect(validateAndBuildFeedingSubmission(base, { ...baseCtx, note: 'a'.repeat(501) })).toEqual({
      ok: false,
      error: '备注最多 500 个字',
    });
  });
});
