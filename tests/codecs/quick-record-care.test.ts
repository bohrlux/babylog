import { describe, expect, it } from 'vitest';
import {
  careFormFromRecord,
  createDefaultCareForm,
  resolveCarePresets,
  validateAndBuildCareSubmission,
} from '@/components/quick-record/codecs/care';
import { createCareRecord, createSmartDefaults, localDate, localIso } from '../helpers/fixtures';

describe('resolveCarePresets、createDefaultCareForm 与 careFormFromRecord', () => {
  it('合并历史护理标题与默认建议时去重并截断至最多 6 项', () => {
    expect(resolveCarePresets(undefined)).toEqual(['剪指甲', '抚触按摩', '洗鼻子', '涂润肤露']);

    const defaults = createSmartDefaults({
      care: { recent_other_titles: ['滴维生素', '剪指甲', '晒太阳', '做排气操', '擦口水疹'] },
    });
    expect(resolveCarePresets(defaults)).toEqual(['滴维生素', '剪指甲', '晒太阳', '做排气操', '擦口水疹', '抚触按摩']);
  });

  it('初始化护理表单并支持 DTO 回填', () => {
    expect(createDefaultCareForm()).toEqual({
      subtype: 'diaper',
      diaperKind: 'pee',
      stoolConsistency: '',
      stoolColor: '',
      careTitle: '',
    });
    expect(createDefaultCareForm('bath').subtype).toBe('bath');
    expect(createDefaultCareForm('invalid').subtype).toBe('diaper');

    const record = createCareRecord({
      subtype: 'diaper',
      diaper_kind: 'both',
      stool_consistency: 'soft',
      stool_color: 'yellow',
    });
    expect(careFormFromRecord(record)).toEqual({
      subtype: 'diaper',
      diaperKind: 'both',
      stoolConsistency: 'soft',
      stoolColor: 'yellow',
      careTitle: '',
    });
  });

  it('实时新建消费洗澡/自定义护理预测与排序胶囊，绝不自动预填大便性状或颜色，往日补录隔离实时预测', () => {
    const careDefaults = createSmartDefaults({
      care: {
        suggested_subtype: 'other',
        predicted_other: { title: '剪指甲', confidence: 'high', reason: '约每 5 天一次 · 近期到期' },
        ranked_other_titles: ['剪指甲', '抚触按摩'],
      },
    });
    expect(resolveCarePresets(careDefaults)[0]).toBe('剪指甲');
    expect(createDefaultCareForm(undefined, careDefaults, true)).toEqual({
      subtype: 'other',
      diaperKind: 'pee',
      stoolConsistency: '',
      stoolColor: '',
      careTitle: '剪指甲',
      careAutoFillReason: '约每 5 天一次 · 近期到期',
    });
    // 显式指定 diaper 保持默认嘘嘘且大便字段为空
    expect(createDefaultCareForm('diaper', careDefaults, true)).toMatchObject({
      subtype: 'diaper',
      diaperKind: 'pee',
      stoolConsistency: '',
      stoolColor: '',
    });
    // 往日补录关闭实时预测
    expect(createDefaultCareForm(undefined, careDefaults, false)).toEqual({
      subtype: 'diaper',
      diaperKind: 'pee',
      stoolConsistency: '',
      stoolColor: '',
      careTitle: '',
    });
  });
});

describe('validateAndBuildCareSubmission', () => {
  const now = localDate(2026, 11, 23, 12, 0);
  const ctx = { dateStr: '2026-11-23', timeStr: '11:30', note: '  顺滑  ', now };

  it('仅嘘嘘时丢弃隐藏大便性状与颜色置 null，洗澡忽略空标题，其他护理裁剪标题', () => {
    const pee = validateAndBuildCareSubmission(
      { subtype: 'diaper', diaperKind: 'pee', stoolConsistency: 'hard', stoolColor: 'brown', careTitle: '' },
      ctx,
    );
    expect(pee).toEqual({
      ok: true,
      request: {
        category: 'care',
        id: undefined,
        payload: {
          subtype: 'diaper',
          diaper_kind: 'pee',
          stool_consistency: null,
          stool_color: null,
          recorded_at: localIso(2026, 11, 23, 11, 30),
          note: '顺滑',
        },
      },
      toastTitle: '已记录一笔护理',
    });

    const bath = validateAndBuildCareSubmission(
      { subtype: 'bath', diaperKind: 'pee', stoolConsistency: '', stoolColor: '', careTitle: '' },
      { ...ctx, editId: 9 },
    );
    expect(bath).toMatchObject({
      ok: true,
      request: { id: 9, payload: { subtype: 'bath' } },
      toastTitle: '护理记录已更新',
    });

    const other = validateAndBuildCareSubmission(
      { subtype: 'other', diaperKind: 'pee', stoolConsistency: '', stoolColor: '', careTitle: ' 排气操 ' },
      ctx,
    );
    expect(other).toMatchObject({
      ok: true,
      request: { payload: { subtype: 'other', care_title: '排气操' } },
    });
  });

  it('拒绝空其他护理标题、无效日期时间与未来时间戳', () => {
    expect(
      validateAndBuildCareSubmission(
        { subtype: 'other', diaperKind: 'pee', stoolConsistency: '', stoolColor: '', careTitle: '   ' },
        ctx,
      ),
    ).toEqual({ ok: false, error: '请填写护理内容' });

    expect(validateAndBuildCareSubmission(createDefaultCareForm(), { ...ctx, timeStr: '12:10' })).toEqual({
      ok: false,
      error: '记录时间不能晚于当前时间',
    });

    expect(validateAndBuildCareSubmission(createDefaultCareForm(), { ...ctx, dateStr: '' })).toEqual({
      ok: false,
      error: '请选择有效的护理日期与时间',
    });
  });
});
