import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDailyLogSearch,
  buildPresetDateRange,
  buildWeekStripDates,
  computeInclusiveDaySpan,
  detectRangePreset,
  filterDayEvents,
  filterRangeDays,
  formatDailyBabyAge,
  formatDailyDateHeading,
  formatSleepSpanDetail,
  getMonthGridRange,
  parseDailyLogSearch,
  resolveDailyLogRouteState,
  shiftDateKey,
  shouldAutoExpandRangeDays,
  shouldClampNote,
  toggleDailyLogFilter,
} from '@/lib/daily-log';

type DailyLogDay = Parameters<typeof filterDayEvents>[0];
type DailyLogSleepSpan = Parameters<typeof formatSleepSpanDetail>[0];

function createDayFixture(date: string, overrides: Partial<DailyLogDay> = {}): DailyLogDay {
  return {
    date,
    summary: {
      feeding: { total_ml: 360, direct_breast_count: 1, direct_breast_min: 15, solid_count: 1, total_count: 4 },
      sleep: { total_min: 720, nap_count: 2, night_min: 540 },
      care: { total_count: 5, pee_count: 3, poop_count: 2, bath_count: 1, other_count: 0 },
      max_temp_c: 37.8,
      temp_count: 1,
      medicine_count: 1,
      growth_count: 1,
      vaccine_count: 2,
    },
    all_day_items: [
      {
        kind: 'growth',
        health: {
          id: 101,
          subtype: 'growth',
          temperature_c: null,
          medicine_name: null,
          medicine_dosage: null,
          weight_kg: 7.8,
          height_cm: 67.5,
          head_cm: null,
          tooth_note: null,
          recorded_at: `${date}T04:00:00Z`,
          note: '',
          created_by: null,
          updated_by: null,
          created_at: '2026-12-10T00:00:00Z',
          updated_at: '2026-12-10T00:00:00Z',
        },
      },
      {
        kind: 'vaccine',
        vaccine: {
          id: 201,
          vaccine_name: '五联疫苗',
          dose_number: 2,
          total_doses: 4,
          category: 'optional',
          status: 'completed',
          alert_state: 'completed',
          scheduled_time: null,
          clinic_name: '社区卫生服务中心',
          site: '左大腿',
          reaction: '',
          note: '',
        },
      },
    ],
    timeline: [
      {
        kind: 'feeding',
        time_hhmm: '07:30',
        feeding: {
          id: 1,
          subtype: 'formula',
          feeding_mode: null,
          breast_side: null,
          amount_ml: 120,
          duration_min: null,
          solid_food: null,
          solid_amount: null,
          acceptance: null,
          first_try: false,
          reaction: null,
          recorded_at: `${date}T00:00:00Z`,
          note: '',
          created_by: null,
          updated_by: null,
          created_at: '2026-12-10T00:00:00Z',
          updated_at: '2026-12-10T00:00:00Z',
        },
      },
      {
        kind: 'vaccine',
        time_hhmm: '09:30',
        vaccine: {
          id: 202,
          vaccine_name: '乙肝疫苗',
          dose_number: 3,
          total_doses: 3,
          category: 'nip',
          status: 'scheduled',
          alert_state: 'scheduled_soon',
          scheduled_time: '09:30',
          clinic_name: '妇幼保健院',
          site: '',
          reaction: '',
          note: '',
        },
      },
      {
        kind: 'health',
        time_hhmm: '14:00',
        health: {
          id: 301,
          subtype: 'temperature',
          temperature_c: 37.8,
          medicine_name: null,
          medicine_dosage: null,
          weight_kg: null,
          height_cm: null,
          head_cm: null,
          tooth_note: null,
          recorded_at: `${date}T06:00:00Z`,
          note: '午后略发热',
          created_by: null,
          updated_by: null,
          created_at: '2026-12-10T00:00:00Z',
          updated_at: '2026-12-10T00:00:00Z',
        },
      },
    ],
    ...overrides,
  };
}

describe('daily-log URL 状态解析、新生儿预设钳位与日期边界', () => {
  const todayKey = '2026-12-12';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 10, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('单日模式处理默认今天、历史日期、未来预约日、非法格式与出生前日期重置', () => {
    expect(resolveDailyLogRouteState(parseDailyLogSearch({}), '2026-07-15', todayKey)).toEqual({
      mode: 'day',
      date: todayKey,
    });

    expect(resolveDailyLogRouteState(parseDailyLogSearch({ date: '2026-12-10' }), '2026-07-15', todayKey)).toEqual({
      mode: 'day',
      date: '2026-12-10',
    });

    // 允许放行未来已预约日期
    expect(resolveDailyLogRouteState(parseDailyLogSearch({ date: '2026-12-25' }), '2026-07-15', todayKey)).toEqual({
      mode: 'day',
      date: '2026-12-25',
    });

    // 切娃后 URL 日期早于新宝宝出生日期时安全重置至今天
    expect(resolveDailyLogRouteState(parseDailyLogSearch({ date: '2026-06-01' }), '2026-07-15', todayKey)).toEqual({
      mode: 'day',
      date: todayKey,
    });

    // 非法日期（2 月 30 日）自动回退至今天
    expect(resolveDailyLogRouteState(parseDailyLogSearch({ date: '2026-02-30' }), '2026-07-15', todayKey)).toEqual({
      mode: 'day',
      date: todayKey,
    });

    expect(buildDailyLogSearch({ mode: 'day', date: todayKey }, todayKey)).toEqual({});
    expect(buildDailyLogSearch({ mode: 'day', date: '2026-12-10' }, todayKey)).toEqual({ date: '2026-12-10' });
  });

  it('时间段模式支持 90 天上限校验、新生儿预设向出生日钳位及越界回退', () => {
    // 出生仅 5 天的新生儿，近 7/14/30 天起点自动钳位到 birth_date
    expect(buildPresetDateRange(7, todayKey, '2026-12-08')).toEqual({ start: '2026-12-08', end: '2026-12-12' });
    expect(buildPresetDateRange(30, todayKey, '2026-07-15')).toEqual({ start: '2026-11-13', end: '2026-12-12' });
    expect(detectRangePreset('2026-12-08', '2026-12-12', todayKey, '2026-12-08')).toBe('7');
    expect(detectRangePreset('2026-11-01', '2026-11-10', todayKey, '2026-07-15')).toBe('custom');

    // URL 传入恰好 90 天放行，91 天或倒置回退至默认近 7 天
    expect(computeInclusiveDaySpan('2026-09-14', '2026-12-12')).toBe(90);
    expect(computeInclusiveDaySpan('2026-12-12', '2026-12-10')).toBeNull();
    expect(
      resolveDailyLogRouteState(
        parseDailyLogSearch({ mode: 'range', from: '2026-09-14', to: '2026-12-12' }),
        '2026-07-15',
        todayKey,
      ),
    ).toEqual({ mode: 'range', start: '2026-09-14', end: '2026-12-12' });
    expect(
      resolveDailyLogRouteState(
        parseDailyLogSearch({ mode: 'range', from: '2026-09-13', to: '2026-12-12' }),
        '2026-07-15',
        todayKey,
      ),
    ).toEqual({ mode: 'range', start: '2026-12-06', end: '2026-12-12' });

    // 起点早于出生日但终点合法时自动向出生日收紧起点；畸形起点即使字典序早于出生日也必须回退默认近 7 天
    expect(
      resolveDailyLogRouteState(parseDailyLogSearch({ from: '2026-12-01', to: '2026-12-12' }), '2026-12-08', todayKey),
    ).toEqual({ mode: 'range', start: '2026-12-08', end: '2026-12-12' });
    expect(
      resolveDailyLogRouteState(
        parseDailyLogSearch({ mode: 'range', from: '2026-02-30', to: '2026-12-12' }),
        '2026-10-01',
        todayKey,
      ),
    ).toEqual({ mode: 'range', start: '2026-12-06', end: '2026-12-12' });

    expect(buildDailyLogSearch({ mode: 'range', start: '2026-12-06', end: '2026-12-12' }, todayKey)).toEqual({
      mode: 'range',
      from: '2026-12-06',
      to: '2026-12-12',
    });
  });

  it('7 天周一至周日周历条与 42 天月历查询区间边界准确', () => {
    // 2026-12-12 为周六，本周一为 2026-12-07，本周日为 2026-12-13
    const strip = buildWeekStripDates('2026-12-12', todayKey, '2026-12-09');
    expect(strip).toHaveLength(7);
    expect(strip[0]).toMatchObject({ dateKey: '2026-12-07', weekdayShort: '一', disabled: true });
    expect(strip[2]).toMatchObject({ dateKey: '2026-12-09', disabled: false });
    expect(strip[5]).toMatchObject({ dateKey: '2026-12-12', isToday: true, isSelected: true, disabled: false });
    expect(strip[6]).toMatchObject({ dateKey: '2026-12-13', weekdayShort: '日', disabled: false });

    const grid = getMonthGridRange(new Date(2026, 11, 1));
    expect(grid).toEqual({ start: '2026-11-30', end: '2027-01-03' });
    expect(shiftDateKey('2026-12-01', -1)).toBe('2026-11-30');
    expect(formatDailyDateHeading('2026-12-12', todayKey)).toContain('今天 · 12月12日');
    expect(formatDailyDateHeading('2026-12-11', todayKey)).toContain('昨天 · 12月11日');
    expect(formatDailyBabyAge('2026-12-10', '2026-12-10', todayKey)).toBe('出生当天');
    expect(formatDailyBabyAge('2026-12-12', '2026-12-12', todayKey)).toBe('出生第 1 天');
    expect(formatDailyBabyAge('2026-12-10', '2026-12-09', todayKey)).toBe('');
  });
});

describe('daily-log 6 分类多选筛选、排序、多天折叠与跨夜睡眠文案', () => {
  it('多选筛选胶囊支持全部互斥、取消归位及全选自动收敛为全部', () => {
    expect(toggleDailyLogFilter([], 'feeding')).toEqual(['feeding']);
    expect(toggleDailyLogFilter(['feeding'], 'health')).toEqual(['feeding', 'health']);
    expect(toggleDailyLogFilter(['feeding', 'health'], 'feeding')).toEqual(['health']);
    expect(toggleDailyLogFilter(['health'], 'health')).toEqual([]);
    expect(toggleDailyLogFilter(['feeding', 'health'], 'all')).toEqual([]);
    expect(toggleDailyLogFilter(['feeding', 'sleep', 'care', 'health'], 'growth_vaccine')).toEqual([]);
  });

  it('单日筛选保留完整当日汇总，成长与疫苗同时命中全天事项与带时刻预约疫苗，且支持正/倒序', () => {
    const day = createDayFixture('2026-12-10');

    const ascAll = filterDayEvents(day, [], 'asc');
    expect(ascAll.allDayItems).toHaveLength(2);
    expect(ascAll.timeline.map((item) => item.time_hhmm)).toEqual(['07:30', '09:30', '14:00']);

    const descAll = filterDayEvents(day, [], 'desc');
    expect(descAll.timeline.map((item) => item.time_hhmm)).toEqual(['14:00', '09:30', '07:30']);

    const growthVac = filterDayEvents(day, ['growth_vaccine'], 'asc');
    expect(growthVac.allDayItems).toHaveLength(2);
    expect(growthVac.timeline).toHaveLength(1);
    expect(growthVac.timeline[0]?.kind).toBe('vaccine');
    // 顶部当日汇总维持全天完整口径不被清零
    expect(growthVac.day.summary.feeding.total_ml).toBe(360);

    const feedingAndHealth = filterDayEvents(day, ['feeding', 'health'], 'asc');
    expect(feedingAndHealth.allDayItems).toHaveLength(0);
    expect(feedingAndHealth.timeline.map((item) => item.kind)).toEqual(['feeding', 'health']);
  });

  it('时间段模式启用分类筛选时自动隐藏零命中日期，并准确判定多天自动展开阈值', () => {
    const dayWithHealth = createDayFixture('2026-12-10');
    const dayFeedingOnly = createDayFixture('2026-12-09', {
      all_day_items: [],
      timeline: dayWithHealth.timeline.slice(0, 1),
    });

    const filtered = filterRangeDays([dayWithHealth, dayFeedingOnly], ['health'], 'asc');
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.day.date).toBe('2026-12-10');

    expect(shouldAutoExpandRangeDays(3, 50)).toBe(true);
    expect(shouldAutoExpandRangeDays(7, 20)).toBe(true);
    expect(shouldAutoExpandRangeDays(7, 21)).toBe(false);
    expect(shouldAutoExpandRangeDays(30, 80)).toBe(false);
  });

  it('跨夜睡眠文案清晰标明前日延续/次日结束及当日分段与总时长，长备注判定准确', () => {
    // 构造本地日期时间 ISO，确保在 TZ=UTC 与 TZ=Asia/Shanghai 下钟点一致
    const startISO = new Date(2026, 11, 10, 21, 30, 0).toISOString();
    const endISO = new Date(2026, 11, 11, 6, 30, 0).toISOString();
    const baseRecord = {
      id: 1,
      subtype: 'night' as const,
      started_at: startISO,
      ended_at: endISO,
      duration_min: 540,
      note: '',
      created_by: null,
      updated_by: null,
      created_at: '2026-12-10T00:00:00Z',
      updated_at: '2026-12-10T00:00:00Z',
    };

    const prevDaySpan: DailyLogSleepSpan = {
      record: baseRecord,
      day_minutes: 150,
      starts_prev: false,
      ends_next: true,
    };
    expect(formatSleepSpanDetail(prevDaySpan)).toEqual({
      timeDisplay: '21:30',
      title: '当日 2 小时 30 分',
      subtitle: '21:30 → 次日 06:30 · 共 9 小时',
    });

    const nextDaySpan: DailyLogSleepSpan = {
      record: baseRecord,
      day_minutes: 390,
      starts_prev: true,
      ends_next: false,
    };
    expect(formatSleepSpanDetail(nextDaySpan)).toEqual({
      timeDisplay: '延续',
      title: '当日 6 小时 30 分',
      subtitle: '延续前日 21:30 → 06:30 · 共 9 小时',
    });

    const sameDaySpan: DailyLogSleepSpan = {
      record: {
        ...baseRecord,
        subtype: 'nap',
        started_at: new Date(2026, 11, 10, 9, 0, 0).toISOString(),
        ended_at: new Date(2026, 11, 10, 10, 30, 0).toISOString(),
        duration_min: 90,
      },
      day_minutes: 90,
      starts_prev: false,
      ends_next: false,
    };
    expect(formatSleepSpanDetail(sameDaySpan)).toEqual({
      timeDisplay: '09:00',
      title: '1 小时 30 分',
      subtitle: '09:00 → 10:30',
    });

    expect(shouldClampNote('喝完拍嗝顺利')).toBe(false);
    expect(shouldClampNote('第一行备注\n第二行补充说明')).toBe(true);
    expect(shouldClampNote('字'.repeat(48))).toBe(false);
    expect(shouldClampNote('字'.repeat(49))).toBe(true);
  });
});
