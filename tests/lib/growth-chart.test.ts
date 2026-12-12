import { describe, expect, it } from 'vitest';
import { buildGrowthChartSeries } from '@/lib/growth-chart';
import { createHealthRecord, localIso } from '../helpers/fixtures';

describe('buildGrowthChartSeries WHO 生长曲线与自然日去重', () => {
  const babyFemale = {
    birth_date: '2026-07-15',
    gender: 'female' as const,
    birth_weight_kg: 3.3,
    birth_height_cm: 50.0,
  };

  it('无宝宝档案时仍返回默认综合 0–6 月龄 WHO 参考曲线且零实测点', () => {
    const series = buildGrowthChartSeries('weight', [], null);
    expect(series.genderLabel).toBe('综合');
    expect(series.measurementCount).toBe(0);
    expect(series.maxMonth).toBe(6);
    expect(series.latestBandStatus).toBeNull();
    expect(series.deltaFromPrev).toBeNull();
    expect(series.deltaFromBirth).toBeNull();
    // 综合参考线 0 月龄 P50 应等于男宝(3.3)与女宝(3.2)均值的 1 位小数近似（3.3）
    expect(series.points[0]).toMatchObject({ ageMonths: 0, whoP3: 2.5, whoP50: 3.3, whoP97: 4.3, value: null });
    for (const pt of series.points) {
      expect(pt.whoP3).toBeLessThan(pt.whoP50);
      expect(pt.whoP50).toBeLessThan(pt.whoP97);
      expect(pt.whoRange).toEqual([pt.whoP3, pt.whoP97]);
    }
  });

  it('按本地自然日 YYYY-MM-DD 去重（同日保留最新时间戳），相邻 1 天新生儿记录不被近似月龄合并覆盖', () => {
    const records = [
      // 出生当天手工测量应无条件覆盖出生体重基准点
      createHealthRecord({ id: 1, weight_kg: 3.45, recorded_at: localIso(2026, 7, 15, 20, 0) }),
      // 同日两条测量：晚间 21:00 覆盖上午 09:00
      createHealthRecord({ id: 2, weight_kg: 3.6, recorded_at: localIso(2026, 7, 16, 9, 0) }),
      createHealthRecord({ id: 3, weight_kg: 3.68, recorded_at: localIso(2026, 7, 16, 21, 0) }),
      // 相邻次日独立保留，不与 7/16 碰撞
      createHealthRecord({ id: 4, weight_kg: 3.75, recorded_at: localIso(2026, 7, 17, 10, 0) }),
      // 非 growth 子类型与早于出生日记录应被忽略
      createHealthRecord({ id: 5, subtype: 'temperature', weight_kg: 9.9, recorded_at: localIso(2026, 7, 18, 10, 0) }),
      createHealthRecord({ id: 6, weight_kg: 3.1, recorded_at: localIso(2026, 7, 14, 10, 0) }),
    ];

    const series = buildGrowthChartSeries('weight', records, babyFemale);
    const measured = series.points.filter((p) => p.value !== null);
    expect(measured.map((p) => ({ dateKey: p.dateKey, value: p.value, isBirth: p.isBirth }))).toEqual([
      { dateKey: '2026-07-15', value: 3.45, isBirth: false },
      { dateKey: '2026-07-16', value: 3.68, isBirth: false },
      { dateKey: '2026-07-17', value: 3.75, isBirth: false },
    ]);
    expect(series.measurementCount).toBe(3);
  });

  it('仅含出生基准点与单次实测时合并为 deltaFromBirth 且清空 deltaFromPrev；三次以上同时产出两项变化', () => {
    const oneMeasure = buildGrowthChartSeries(
      'weight',
      [createHealthRecord({ id: 10, weight_kg: 5.5, recorded_at: localIso(2026, 9, 15, 10, 0) })],
      babyFemale,
    );
    expect(oneMeasure.deltaFromPrev).toBeNull();
    expect(oneMeasure.deltaFromBirth).toEqual({
      formatted: '+2.2 kg',
      spanLabel: '历时 2 个月',
    });
    expect(oneMeasure.latestBandStatus).toBe('in_range');

    const twoMeasures = buildGrowthChartSeries(
      'weight',
      [
        createHealthRecord({ id: 10, weight_kg: 5.5, recorded_at: localIso(2026, 9, 15, 10, 0) }),
        createHealthRecord({ id: 11, weight_kg: 6.1, recorded_at: localIso(2026, 9, 25, 10, 0) }),
      ],
      babyFemale,
    );
    expect(twoMeasures.deltaFromPrev).toEqual({
      formatted: '+0.6 kg',
      spanLabel: '间隔 10 天',
    });
    expect(twoMeasures.deltaFromBirth).toEqual({
      formatted: '+2.8 kg',
      spanLabel: '历时 2.4 个月',
    });
  });

  it('统计超出 60 月龄记录数 beyondWhoCount、自动扩展展示上限并准确判定 below/above/in_range 与 Y 轴留白', () => {
    const records = [
      // 约 14 月龄（>12 且 <=18 -> maxMonth=18），体重 15.0 kg 明显高于 14 月龄女宝 P97
      createHealthRecord({ id: 20, weight_kg: 15.0, recorded_at: localIso(2027, 9, 15, 10, 0) }),
      // 超过 60 月龄（> 5 岁）不进入 WHO 曲线点，计入 beyondWhoCount
      createHealthRecord({ id: 21, weight_kg: 22.0, recorded_at: localIso(2032, 1, 15, 10, 0) }),
    ];

    const highSeries = buildGrowthChartSeries('weight', records, babyFemale);
    expect(highSeries.maxMonth).toBe(18);
    expect(highSeries.beyondWhoCount).toBe(1);
    expect(highSeries.latestBandStatus).toBe('above');
    expect(highSeries.yDomain[1]).toBeGreaterThanOrEqual(16);

    // 头围不使用出生体重/身高基准点，且实测值低于 P3 应标记为 below
    const lowHeadSeries = buildGrowthChartSeries(
      'head',
      [createHealthRecord({ id: 22, head_cm: 30.0, recorded_at: localIso(2026, 10, 15, 10, 0) })],
      { ...babyFemale, gender: 'male' },
    );
    expect(lowHeadSeries.genderLabel).toBe('男宝');
    expect(lowHeadSeries.measurementCount).toBe(1);
    expect(lowHeadSeries.latestBandStatus).toBe('below');
    expect(lowHeadSeries.yDomain[0]).toBeLessThanOrEqual(27);
  });
});
