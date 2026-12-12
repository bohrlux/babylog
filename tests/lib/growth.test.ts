import { describe, expect, it } from 'vitest';
import {
  buildGrowthMetricTiles,
  formatGrowthMetricDate,
  formatTeethSummaryText,
  type GrowthSummary,
} from '@/lib/growth';
import { localIso } from '../helpers/fixtures';

describe('formatGrowthMetricDate', () => {
  it('同时兼容 YYYY-MM-DD 出生日期与 ISO 记录时间戳，跨年展示年份', () => {
    expect(formatGrowthMetricDate(null, '2026-11-23')).toBe('');
    expect(formatGrowthMetricDate('2026-07-15', '2026-11-23')).toBe('7月15日');
    expect(formatGrowthMetricDate('2025-12-30', '2026-11-23')).toBe('2025年12月30日');
    expect(formatGrowthMetricDate(localIso(2026, 11, 20, 14, 30), '2026-11-23')).toBe('11月20日');
    expect(formatGrowthMetricDate('invalid-iso', '2026-11-23')).toBe('');
  });
});

describe('buildGrowthMetricTiles', () => {
  it('冷启动或空数据时返回三项占位磁贴且无出生前缀', () => {
    const tiles = buildGrowthMetricTiles(undefined, '2026-11-23');
    expect(tiles).toHaveLength(3);
    expect(tiles.map((t) => [t.key, t.value, t.compactDate, t.detailDate, t.isBirth])).toEqual([
      ['weight', '—', '未记录', '暂未记录', false],
      ['height', '—', '未记录', '暂未记录', false],
      ['head', '—', '未记录', '暂未记录', false],
    ]);
  });

  it('区分出生体格兜底与手工测量记录，并独立拼装各项单位与日期', () => {
    const summary: GrowthSummary = {
      latest_weight_kg: 3.35,
      weight_recorded_at: '2026-07-15',
      weight_is_birth: true,
      latest_height_cm: 65.4,
      height_recorded_at: localIso(2026, 11, 20, 9, 0),
      height_is_birth: false,
      latest_head_cm: 41.2,
      head_recorded_at: localIso(2026, 11, 18, 16, 0),
      teeth_count: 2,
      latest_tooth_note: '下中切牙（第 2 颗）',
      latest_tooth_at: localIso(2026, 11, 15, 10, 0),
    };

    const tiles = buildGrowthMetricTiles(summary, '2026-11-23');
    expect(tiles[0]).toMatchObject({
      key: 'weight',
      value: '3.35 kg',
      isBirth: true,
      compactDate: '7月15日',
      detailDate: '出生记录 · 7月15日',
    });
    expect(tiles[1]).toMatchObject({
      key: 'height',
      value: '65.4 cm',
      isBirth: false,
      compactDate: '11月20日',
      detailDate: '11月20日',
    });
    expect(tiles[2]).toMatchObject({
      key: 'head',
      value: '41.2 cm',
      isBirth: false,
      compactDate: '11月18日',
      detailDate: '11月18日',
    });
  });
});

describe('formatTeethSummaryText', () => {
  it('无出牙记录时回落 emptyFallback，有记录时拼装可选前缀与萌出日期', () => {
    expect(formatTeethSummaryText(undefined, '2026-11-23', '尚无出牙记录')).toBe('尚无出牙记录');

    const withDate: GrowthSummary = {
      latest_weight_kg: null,
      weight_recorded_at: null,
      weight_is_birth: false,
      latest_height_cm: null,
      height_recorded_at: null,
      height_is_birth: false,
      latest_head_cm: null,
      head_recorded_at: null,
      teeth_count: 1,
      latest_tooth_note: '下中切牙（第 1 颗）',
      latest_tooth_at: localIso(2026, 11, 10, 12, 0),
    };
    expect(formatTeethSummaryText(withDate, '2026-11-23', '无', '最近：')).toBe('最近：下中切牙（第 1 颗） · 11月10日');

    const withoutDate: GrowthSummary = { ...withDate, latest_tooth_at: null };
    expect(formatTeethSummaryText(withoutDate, '2026-11-23', '无')).toBe('下中切牙（第 1 颗）');
  });
});
