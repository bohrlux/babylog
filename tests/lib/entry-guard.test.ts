import { describe, expect, it } from 'vitest';
import {
  type EntryGuardWarning,
  extractEntryGuardWarnings,
  formatEntryGuardWarning,
  resolveEntryGuardDialogTitle,
} from '@/lib/entry-guard';
import { ApiError } from '@/lib/http';

describe('extractEntryGuardWarnings', () => {
  it('仅从 HTTP 409 且 code=ENTRY_GUARD_WARNING 中提取合法告警条目并过滤残缺项', () => {
    const err = new ApiError(409, '请确认', 'ENTRY_GUARD_WARNING', {
      warnings: [
        { kind: 'near_duplicate', category: 'feeding', item_label: '配方奶 120 ml' },
        { kind: 'unknown_kind', category: 'feeding', item_label: '无效类型' },
        { kind: 'sleep_overlap', category: 'invalid_cat', item_label: '无效分类' },
        { kind: 'numeric_outlier', category: 'health', item_label: '' },
        null,
      ],
    });

    const warnings = extractEntryGuardWarnings(err);
    expect(warnings).toEqual([{ kind: 'near_duplicate', category: 'feeding', item_label: '配方奶 120 ml' }]);
  });

  it('非 ApiError、非 409、错误码不匹配、空数组或非对象载荷均返回 null', () => {
    expect(extractEntryGuardWarnings(new Error('boom'))).toBeNull();
    expect(extractEntryGuardWarnings(new ApiError(400, '参数错', 'ENTRY_GUARD_WARNING', { warnings: [] }))).toBeNull();
    expect(
      extractEntryGuardWarnings(
        new ApiError(409, '冲突', 'OTHER_CODE', {
          warnings: [{ kind: 'near_duplicate', category: 'feeding', item_label: '配方奶' }],
        }),
      ),
    ).toBeNull();
    expect(extractEntryGuardWarnings(new ApiError(409, '空载荷', 'ENTRY_GUARD_WARNING', null))).toBeNull();
    expect(extractEntryGuardWarnings(new ApiError(409, '空数组', 'ENTRY_GUARD_WARNING', { warnings: [] }))).toBeNull();
  });
});

describe('formatEntryGuardWarning', () => {
  const fixedClock = (iso: string) => iso.slice(11, 16);

  it('格式化疑似重复告警：区分前/同/后方向、库内 vs 批内匹配、溢出脚注与空匹配兜底', () => {
    const dupWarning: EntryGuardWarning = {
      kind: 'near_duplicate',
      category: 'feeding',
      item_label: '配方奶 120 ml',
      item_index: 2,
      total_matches: 4,
      matches: [
        { id: 10, recorded_at: '2026-11-23T09:05:00Z', delta_min: -5, summary: '配方奶 110 ml' },
        { intra_batch: true, recorded_at: '2026-11-23T09:10:00Z', delta_min: 0, summary: '配方奶 120 ml' },
        { id: 11, recorded_at: '2026-11-23T09:18:00Z', delta_min: 8, summary: '配方奶 130 ml' },
      ],
    };

    const formatted = formatEntryGuardWarning(dupWarning, 0, fixedClock);
    expect(formatted.kindLabel).toBe('疑似重复');
    expect(formatted.lines.map((l) => l.text)).toEqual([
      '5 分钟前（09:05）已记录「配方奶 110 ml」',
      '同批次内 同一时刻（09:10） 已有「配方奶 120 ml」',
      '8 分钟后（09:18）已记录「配方奶 130 ml」',
    ]);
    expect(formatted.footerNote).toBe('前后 15 分钟内共找到 4 条类似记录（仅展示最近的 3 条）');

    const emptyMatches = formatEntryGuardWarning(
      { kind: 'near_duplicate', category: 'care', item_label: '换尿布' },
      1,
      fixedClock,
    );
    expect(emptyMatches.lines).toHaveLength(1);
    expect(emptyMatches.lines[0]?.text).toContain('前后 15 分钟内已有类似记录');
    expect(emptyMatches.footerNote).toBeUndefined();
  });

  it('格式化睡眠重叠告警：渲染起止钟点、重叠时长、超额脚注与空匹配兜底', () => {
    const overlapWarning: EntryGuardWarning = {
      kind: 'sleep_overlap',
      category: 'sleep',
      item_label: '白天小睡',
      total_matches: 3,
      matches: [
        {
          id: 21,
          started_at: '2026-11-23T13:00:00Z',
          ended_at: '2026-11-23T14:30:00Z',
          overlap_min: 75,
          summary: '白天小睡',
        },
      ],
    };

    const formatted = formatEntryGuardWarning(overlapWarning, 0, fixedClock);
    expect(formatted.kindLabel).toBe('时段重叠');
    expect(formatted.lines[0]?.text).toBe('与已有白天小睡 13:00–14:30 时段重叠（重叠 1 小时 15 分）');
    expect(formatted.footerNote).toBe('共与 3 条睡眠记录重叠（仅展示重叠最长的 1 条）');

    const fallback = formatEntryGuardWarning(
      { kind: 'sleep_overlap', category: 'sleep', item_label: '夜间整觉' },
      0,
      fixedClock,
    );
    expect(fallback.lines[0]?.text).toContain('与已有睡眠时间段重叠');
  });

  it('格式化数值离群告警：覆盖奶量/亲喂历史中位数基线与冷启动阈值、睡眠时长与体温高低界', () => {
    const milkWithBaseline = formatEntryGuardWarning(
      {
        kind: 'numeric_outlier',
        category: 'feeding',
        item_label: '配方奶',
        metric: 'amount_ml',
        direction: 'high',
        value: 260,
        unit: 'ml',
        baseline_median: 120,
        sample_count: 8,
        threshold: 240,
      },
      0,
      fixedClock,
    );
    expect(milkWithBaseline.kindLabel).toBe('数值核对');
    expect(milkWithBaseline.lines[0]?.text).toContain('260 ml');
    expect(milkWithBaseline.lines[0]?.text).toContain('最近 8 次常见奶量（中位数约 120 ml，提示参考 240 ml）');

    const milkLow = formatEntryGuardWarning(
      {
        kind: 'numeric_outlier',
        category: 'feeding',
        item_label: '配方奶',
        metric: 'amount_ml',
        direction: 'low',
        value: 5,
        unit: 'ml',
        threshold: 10,
      },
      0,
      fixedClock,
    );
    expect(milkLow.lines[0]?.text).toContain('5 ml 低于 10 ml');

    const milkColdHigh = formatEntryGuardWarning(
      {
        kind: 'numeric_outlier',
        category: 'feeding',
        item_label: '配方奶',
        metric: 'amount_ml',
        direction: 'high',
        value: 350,
        unit: 'ml',
        sample_count: 3,
      },
      0,
      fixedClock,
    );
    expect(milkColdHigh.lines[0]?.text).toContain('常规单次参考（300 ml）');

    const breastBaseline = formatEntryGuardWarning(
      {
        kind: 'numeric_outlier',
        category: 'feeding',
        item_label: '亲喂',
        metric: 'breast_duration_min',
        direction: 'high',
        value: 55,
        unit: 'min',
        baseline_median: 18,
        sample_count: 6,
        threshold: 45,
      },
      0,
      fixedClock,
    );
    expect(breastBaseline.lines[0]?.text).toContain('最近 6 次习惯时长（中位数约 18 分钟，提示参考 45 分钟）');

    const sleepHigh = formatEntryGuardWarning(
      {
        kind: 'numeric_outlier',
        category: 'sleep',
        item_label: '白天小睡',
        metric: 'sleep_duration_min',
        direction: 'high',
        value: 300,
        unit: 'min',
        threshold: 240,
      },
      0,
      fixedClock,
    );
    expect(sleepHigh.lines[0]?.text).toBe(
      '本次白天小睡长达 5 小时（超过常见 4 小时），请确认日期或上午/下午是否有误。',
    );

    const tempLow = formatEntryGuardWarning(
      {
        kind: 'numeric_outlier',
        category: 'health',
        item_label: '体温',
        metric: 'temperature_c',
        direction: 'low',
        value: 35.2,
        unit: 'c',
        threshold: 35.5,
      },
      0,
      fixedClock,
    );
    expect(tempLow.lines[0]?.text).toContain('35.2 ℃ 低于 35.5 ℃');

    const tempHigh = formatEntryGuardWarning(
      {
        kind: 'numeric_outlier',
        category: 'health',
        item_label: '体温',
        metric: 'temperature_c',
        direction: 'high',
        value: 41.0,
        unit: 'c',
        threshold: 40.5,
      },
      0,
      fixedClock,
    );
    expect(tempHigh.lines[0]?.text).toContain('41.0 ℃ 达到 40.5 ℃ 以上');

    const missingVal = formatEntryGuardWarning(
      { kind: 'numeric_outlier', category: 'health', item_label: '数值' },
      0,
      fixedClock,
    );
    expect(missingVal.lines[0]?.text).toContain('常见范围差异较大');
  });
});

describe('resolveEntryGuardDialogTitle', () => {
  it('按单一告警类型给出精准标题，多类混合时使用聚合核对标题', () => {
    const dup: EntryGuardWarning = { kind: 'near_duplicate', category: 'feeding', item_label: '奶' };
    const overlap: EntryGuardWarning = { kind: 'sleep_overlap', category: 'sleep', item_label: '睡' };
    const outlier: EntryGuardWarning = { kind: 'numeric_outlier', category: 'health', item_label: '温' };

    expect(resolveEntryGuardDialogTitle([dup])).toBe('附近已有类似记录');
    expect(resolveEntryGuardDialogTitle([overlap])).toBe('发现重叠的睡眠时段');
    expect(resolveEntryGuardDialogTitle([outlier])).toBe('请确认录入数值无误');
    expect(resolveEntryGuardDialogTitle([dup, outlier])).toBe('请核对以下录入提醒');
    expect(resolveEntryGuardDialogTitle([overlap, outlier])).toBe('请核对以下录入提醒');
  });
});
