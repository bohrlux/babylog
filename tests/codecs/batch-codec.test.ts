import { describe, expect, it } from 'vitest';
import {
  type BatchSessionEntry,
  buildBatchPreview,
  buildRelativeTimeChips,
  createInitialBatchDraft,
  resetBatchDraftForContinue,
  resolveLastSessionBreastSide,
  resolveSessionSuggestedBreastSide,
  shiftBatchDateStr,
  validateAndBuildBatchSubmission,
} from '@/components/batch-record/batch-codec';
import { localDate, localIso } from '../helpers/fixtures';

describe('批量补录草稿初始化、连续补录重置与日期推演', () => {
  const now = localDate(2026, 11, 23, 10, 30);

  it('createInitialBatchDraft 承接合法历史锚点，拒绝未来日期或当天未来时刻', () => {
    const hist = createInitialBatchDraft(now, { dateStr: '2026-11-21', timeStr: '08:15' });
    expect(hist.dateStr).toBe('2026-11-21');
    expect(hist.timeStr).toBe('08:15');

    // 当天但时刻晚于 now：保留日期，时刻回退 now
    const futureTimeToday = createInitialBatchDraft(now, { dateStr: '2026-11-23', timeStr: '12:00' });
    expect(futureTimeToday.dateStr).toBe('2026-11-23');
    expect(futureTimeToday.timeStr).toBe('10:30');

    // 未来日期整体忽略，回退 now
    const futureDate = createInitialBatchDraft(now, { dateStr: '2026-11-25', timeStr: '08:00' });
    expect(futureDate.dateStr).toBe('2026-11-23');
    expect(futureDate.timeStr).toBe('10:30');
  });

  it('resetBatchDraftForContinue 锁定当前补录日期并清空时间防误重提；shiftBatchDateStr 钳位至 maxDateStr', () => {
    const reset = resetBatchDraftForContinue('2026-11-20');
    expect(reset).toMatchObject({ dateStr: '2026-11-20', timeStr: '', hasPee: false, hasPoop: false, note: '' });

    expect(shiftBatchDateStr('2026-11-22', 1, '2026-11-23')).toBe('2026-11-23');
    expect(shiftBatchDateStr('2026-11-23', 2, '2026-11-23')).toBe('2026-11-23');
    expect(shiftBatchDateStr('2026-11-23', -3, '2026-11-23')).toBe('2026-11-20');
    expect(shiftBatchDateStr('bad-date', -1, '2026-11-23')).toBe('2026-11-22');
  });

  it('buildRelativeTimeChips 过滤晚于 now 的候选并在跨午夜时附带中文短日期前缀', () => {
    // 锚点 2026-11-22 23:00，now 为 2026-11-23 01:30：-3h/-2h/+2h 合法，+3h(02:00) 超出 now 被过滤
    const chips = buildRelativeTimeChips('2026-11-22', '23:00', localDate(2026, 11, 23, 1, 30));
    expect(chips).toEqual([
      { offsetHours: -3, label: '20:00 (-3h)', dateStr: '2026-11-22', timeStr: '20:00' },
      { offsetHours: -2, label: '21:00 (-2h)', dateStr: '2026-11-22', timeStr: '21:00' },
      { offsetHours: 2, label: '11月23日 01:00 (+2h)', dateStr: '2026-11-23', timeStr: '01:00' },
    ]);

    expect(buildRelativeTimeChips('', '10:00', now)).toEqual([]);
  });

  it('连续补录亲喂侧别派生与交替建议，撤销含亲喂批次后自动回退', () => {
    const entries: BatchSessionEntry[] = [
      { id: '2', dateStr: '2026-11-23', timeStr: '10:00', summaryLabel: '嘘嘘', usedBreastSide: null, targets: [] },
      { id: '1', dateStr: '2026-11-23', timeStr: '08:00', summaryLabel: '亲喂', usedBreastSide: 'left', targets: [] },
    ];
    const last = resolveLastSessionBreastSide(entries);
    expect(last).toBe('left');
    expect(resolveSessionSuggestedBreastSide(last, 'left')).toBe('right');
    expect(resolveSessionSuggestedBreastSide('right', 'right')).toBe('left');
    expect(resolveSessionSuggestedBreastSide(null, 'right')).toBe('right');
  });
});

describe('buildBatchPreview 与 validateAndBuildBatchSubmission', () => {
  const now = localDate(2026, 11, 23, 12, 0);

  it('混合勾选亲喂 + 瓶喂母乳 + 配方奶 + 嘘嘘便便时合并为 3 条喂养 + 1 条 both 护理并共享备注', () => {
    const draft = {
      ...createInitialBatchDraft(now),
      dateStr: '2026-11-23',
      timeStr: '09:00',
      directBreastSide: 'left' as const,
      directBreastMinText: '15',
      bottleBreastMLText: '60',
      formulaMLText: '90',
      hasPee: true,
      hasPoop: true,
      stoolConsistency: 'soft' as const,
      stoolColor: 'yellow' as const,
      note: '  补录上午  ',
    };

    expect(buildBatchPreview(draft)).toEqual({
      count: 4,
      parts: ['亲喂(左 15 分钟)', '瓶喂母乳 60 ml', '配方奶 90 ml', '嘘嘘 + 便便'],
    });

    const res = validateAndBuildBatchSubmission(draft, now);
    expect(res).toEqual({
      ok: true,
      count: 4,
      usedBreastSide: 'left',
      summaryLabel: '亲喂(左 15 分钟) · 瓶喂母乳 60 ml · 配方奶 90 ml · 嘘嘘 + 便便',
      input: {
        feedings: [
          {
            subtype: 'breast',
            feeding_mode: 'direct',
            breast_side: 'left',
            duration_min: 15,
            recorded_at: localIso(2026, 11, 23, 9, 0),
            note: '补录上午',
          },
          {
            subtype: 'breast',
            feeding_mode: 'bottle',
            amount_ml: 60,
            recorded_at: localIso(2026, 11, 23, 9, 0),
            note: '补录上午',
          },
          {
            subtype: 'formula',
            amount_ml: 90,
            recorded_at: localIso(2026, 11, 23, 9, 0),
            note: '补录上午',
          },
        ],
        cares: [
          {
            subtype: 'diaper',
            diaper_kind: 'both',
            stool_consistency: 'soft',
            stool_color: 'yellow',
            recorded_at: localIso(2026, 11, 23, 9, 0),
            note: '补录上午',
          },
        ],
      },
    });
  });

  it('仅勾选嘘嘘时强制清空隐藏大便字段置 null；空白提交、缺时间、未来时间与非空越界项一律拦截', () => {
    const base = createInitialBatchDraft(now);

    const peeOnly = validateAndBuildBatchSubmission(
      { ...base, timeStr: '09:00', hasPee: true, hasPoop: false, stoolConsistency: 'watery', stoolColor: 'green' },
      now,
    );
    expect(peeOnly).toMatchObject({
      ok: true,
      count: 1,
      input: {
        feedings: [],
        cares: [{ diaper_kind: 'pee', stool_consistency: null, stool_color: null }],
      },
    });

    expect(validateAndBuildBatchSubmission({ ...base, dateStr: '' }, now)).toEqual({
      ok: false,
      error: '请选择记录日期',
    });
    expect(validateAndBuildBatchSubmission({ ...base, timeStr: '' }, now)).toEqual({
      ok: false,
      error: '请选择记录时间',
    });
    expect(validateAndBuildBatchSubmission({ ...base, timeStr: '12:06', hasPee: true }, now)).toEqual({
      ok: false,
      error: '记录时间不能晚于当前时间',
    });
    expect(validateAndBuildBatchSubmission({ ...base, timeStr: '09:00' }, now)).toEqual({
      ok: false,
      error: '请至少填写一项喂奶，或选择嘘嘘/便便',
    });
    expect(
      validateAndBuildBatchSubmission({ ...base, timeStr: '09:00', formulaMLText: '1001', hasPee: true }, now).ok,
    ).toBe(false);
    expect(
      validateAndBuildBatchSubmission(
        { ...base, timeStr: '09:00', directBreastSide: 'left', directBreastMinText: '' },
        now,
      ).ok,
    ).toBe(false);
  });
});
