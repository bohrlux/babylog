import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addCalendarMonthsClamped,
  combineLocalDateTimeToISO,
  formatBabyAge,
  formatDateGroupLabel,
  formatDurationMin,
  formatLocalDateKey,
  formatLocalDateTimeShort,
  formatLocalTimeFromISO,
  formatLocalTimeKey,
  formatShortCnDate,
  formatTimeSince,
  getBrowserTimeZone,
  getLocalDateKeyFromISO,
  guessSleepSubtype,
  isDateKeyWithinBounds,
  parseLocalDateKey,
  parseLocalTimeKey,
  resolveInitialCalendarMonth,
  shiftLocalDateTimeByMinutes,
  splitLocalDateTime,
} from '@/lib/time';
import { localDate, localIso } from '../helpers/fixtures';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('日期与时间键严格解析及格式化', () => {
  it('parseLocalDateKey 拒绝畸形格式与不存在的日历日期（如平年 2/29 与 2/31）', () => {
    const valid = parseLocalDateKey('2024-02-29');
    expect(valid).toBeDefined();
    expect(valid ? formatLocalDateKey(valid) : '').toBe('2024-02-29');

    for (const invalid of ['2026-02-29', '2026-02-31', '2026-13-01', '2026-00-10', '2026-1-5', 'bad']) {
      expect(parseLocalDateKey(invalid)).toBeUndefined();
    }
  });

  it('parseLocalTimeKey 与 formatLocalTimeKey 校验合法时钟区间并钳位越界输入', () => {
    expect(parseLocalTimeKey('00:00')).toEqual({ hour: 0, minute: 0 });
    expect(parseLocalTimeKey('23:59')).toEqual({ hour: 23, minute: 59 });
    for (const invalid of ['24:00', '12:60', '9:05', '-1:00', '12:00:00']) {
      expect(parseLocalTimeKey(invalid)).toBeUndefined();
    }

    expect(formatLocalTimeKey(-3, 75)).toBe('00:59');
    expect(formatLocalTimeKey(28.9, -2)).toBe('23:00');
    expect(formatLocalTimeKey(7.8, 5.2)).toBe('07:05');
  });

  it('isDateKeyWithinBounds 校验闭区间边界并拒绝非法日期键', () => {
    expect(isDateKeyWithinBounds('2026-07-15', '2026-07-15', '2026-11-23')).toBe(true);
    expect(isDateKeyWithinBounds('2026-11-23', '2026-07-15', '2026-11-23')).toBe(true);
    expect(isDateKeyWithinBounds('2026-07-14', '2026-07-15', '2026-11-23')).toBe(false);
    expect(isDateKeyWithinBounds('2026-11-24', '2026-07-15', '2026-11-23')).toBe(false);
    expect(isDateKeyWithinBounds('2026-02-30', '2026-01-01', '2026-12-31')).toBe(false);
  });
});

describe('自然月偏移、日历默认定位与分钟偏移', () => {
  it('addCalendarMonthsClamped 正确处理月末钳位、闰年与跨年负偏移', () => {
    expect(addCalendarMonthsClamped('2026-01-31', 1)).toBe('2026-02-28');
    expect(addCalendarMonthsClamped('2024-01-31', 1)).toBe('2024-02-29');
    expect(addCalendarMonthsClamped('2026-03-31', -1)).toBe('2026-02-28');
    expect(addCalendarMonthsClamped('2026-11-15', 3)).toBe('2027-02-15');
    expect(addCalendarMonthsClamped('2026-01-31', 1.5)).toBeUndefined();
    expect(addCalendarMonthsClamped('2026-02-30', 1)).toBeUndefined();
  });

  it('resolveInitialCalendarMonth 按选中日 > 上下文回退日 > now 并收敛到 [min, max]', () => {
    const selected = localDate(2026, 8, 19);
    const now = localDate(2026, 11, 23);
    const fallback = localDate(2026, 9, 10);

    // 有选中日时优先定位到选中日所在月 1 号
    expect(formatLocalDateKey(resolveInitialCalendarMonth(selected, '2026-10-01', '2026-12-31', now))).toBe(
      '2026-08-01',
    );
    // 无选中日且锚点早于 min 时收敛到 min 所在月
    expect(formatLocalDateKey(resolveInitialCalendarMonth(undefined, '2026-10-05', '2026-12-31', now, fallback))).toBe(
      '2026-10-01',
    );
    // 无选中日且锚点晚于 max 时收敛到 max 所在月
    expect(formatLocalDateKey(resolveInitialCalendarMonth(undefined, '2026-01-01', '2026-10-20', now))).toBe(
      '2026-10-01',
    );
    // 锚点落在区间内时采用回退日所在月
    expect(formatLocalDateKey(resolveInitialCalendarMonth(undefined, '2026-01-01', '2026-12-31', now, fallback))).toBe(
      '2026-09-01',
    );
  });

  it('shiftLocalDateTimeByMinutes 自动处理跨午夜、跨年偏移并拒绝非法输入', () => {
    const nextDay = shiftLocalDateTimeByMinutes('2026-12-31', '23:45', 30);
    expect(nextDay).toEqual({
      date: '2027-01-01',
      time: '00:15',
      timestampMs: localDate(2027, 1, 1, 0, 15).getTime(),
    });

    const prevDay = shiftLocalDateTimeByMinutes('2026-03-01', '00:10', -25);
    expect(prevDay).toEqual({
      date: '2026-02-28',
      time: '23:45',
      timestampMs: localDate(2026, 2, 28, 23, 45).getTime(),
    });

    expect(shiftLocalDateTimeByMinutes('2026-02-30', '10:00', 15)).toBeNull();
    expect(shiftLocalDateTimeByMinutes('2026-11-23', '25:00', 15)).toBeNull();
    expect(shiftLocalDateTimeByMinutes('2026-11-23', '10:00', Number.NaN)).toBeNull();
  });
});

describe('本地日期时间往返互转与睡眠类型猜测', () => {
  it('combineLocalDateTimeToISO 与 getLocalDateKeyFromISO / formatLocalTimeFromISO 跨时区往返一致', () => {
    const iso = combineLocalDateTimeToISO('2026-11-23', '08:05');
    expect(iso).not.toBeNull();
    if (!iso) return;
    expect(getLocalDateKeyFromISO(iso)).toBe('2026-11-23');
    expect(formatLocalTimeFromISO(iso)).toBe('08:05');
    expect(splitLocalDateTime(new Date(iso))).toEqual({ date: '2026-11-23', time: '08:05' });

    expect(combineLocalDateTimeToISO('', '08:05')).toBeNull();
    expect(combineLocalDateTimeToISO('2026-11-23', '')).toBeNull();
    expect(combineLocalDateTimeToISO('bad-date', '99:99')).toBeNull();
    expect(getLocalDateKeyFromISO('not-iso')).toBe('');
    expect(formatLocalTimeFromISO('not-iso')).toBe('--:--');
  });

  it('guessSleepSubtype 按 20:00–05:59 为夜间整觉、06:00–19:59 为白天小睡划分边界', () => {
    expect(guessSleepSubtype(localDate(2026, 11, 23, 5, 59))).toBe('night');
    expect(guessSleepSubtype(localDate(2026, 11, 23, 6, 0))).toBe('nap');
    expect(guessSleepSubtype(localDate(2026, 11, 23, 19, 59))).toBe('nap');
    expect(guessSleepSubtype(localDate(2026, 11, 23, 20, 0))).toBe('night');
  });

  it('getBrowserTimeZone 返回非空 IANA 时区并在 Intl 异常时兜底 Asia/Shanghai', () => {
    expect(getBrowserTimeZone().length).toBeGreaterThan(0);

    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
      throw new Error('unsupported');
    });
    expect(getBrowserTimeZone()).toBe('Asia/Shanghai');
    spy.mockRestore();
  });
});

describe('育儿文案与相对时间格式化', () => {
  it('formatBabyAge 覆盖出生当天、不足月、整月、月龄加天数、周岁与非法出生日', () => {
    expect(formatBabyAge('2026-11-23', localDate(2026, 11, 23, 18, 0))).toEqual({
      daysLabel: '出生第 1 天',
      ageLabel: '今天刚报到',
    });
    expect(formatBabyAge('2026-11-10', localDate(2026, 11, 23, 12, 0))).toEqual({
      daysLabel: '第 14 天',
      ageLabel: '13 天',
    });
    expect(formatBabyAge('2026-08-23', localDate(2026, 11, 23, 12, 0))).toEqual({
      daysLabel: '第 93 天',
      ageLabel: '满 3 个月',
    });
    expect(formatBabyAge('2026-07-15', localDate(2026, 11, 23, 12, 0))).toEqual({
      daysLabel: '第 132 天',
      ageLabel: '4 个月零 8 天',
    });
    expect(formatBabyAge('2025-11-23', localDate(2026, 11, 23, 12, 0))).toEqual({
      daysLabel: '第 366 天',
      ageLabel: '1 周岁',
    });
    expect(formatBabyAge('2025-07-15', localDate(2026, 11, 23, 12, 0))).toEqual({
      daysLabel: '第 497 天',
      ageLabel: '1 岁 4 个月',
    });
    expect(formatBabyAge('invalid', localDate(2026, 11, 23))).toEqual({ daysLabel: '', ageLabel: '' });
  });

  it('formatTimeSince 与 formatDurationMin 覆盖各时间阶梯及边界值', () => {
    const now = new Date('2026-11-23T10:00:00.000Z');
    expect(formatTimeSince(null, now)).toBe('暂无记录');
    expect(formatTimeSince('bad', now)).toBe('暂无记录');
    expect(formatTimeSince('2026-11-23T10:05:00.000Z', now)).toBe('刚刚');
    expect(formatTimeSince('2026-11-23T09:59:30.000Z', now)).toBe('刚刚');
    expect(formatTimeSince('2026-11-23T09:15:00.000Z', now)).toBe('45 分钟前');
    expect(formatTimeSince('2026-11-23T08:00:00.000Z', now)).toBe('2 小时前');
    expect(formatTimeSince('2026-11-23T07:30:00.000Z', now)).toBe('2 小时 30 分前');
    expect(formatTimeSince('2026-11-20T09:00:00.000Z', now)).toBe('3 天前');

    expect(formatDurationMin(-5)).toBe('0 分钟');
    expect(formatDurationMin(0)).toBe('0 分钟');
    expect(formatDurationMin(45)).toBe('45 分钟');
    expect(formatDurationMin(60)).toBe('1 小时');
    expect(formatDurationMin(135)).toBe('2 小时 15 分');
  });

  it('formatDateGroupLabel、formatLocalDateTimeShort 与 formatShortCnDate 在固定时钟下无宿主机日期依赖', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDate(2026, 11, 23, 10, 0));

    expect(formatDateGroupLabel('2026-11-23')).toBe('今天 · 11月23日');
    expect(formatDateGroupLabel('2026-11-22')).toBe('昨天 · 11月22日');
    expect(formatDateGroupLabel('2026-11-20')).toBe('11月20日 星期五');
    expect(formatDateGroupLabel('bad-key')).toBe('bad-key');

    expect(formatLocalDateTimeShort(localIso(2026, 11, 23, 9, 30))).toBe('今天 09:30');
    expect(formatLocalDateTimeShort(localIso(2026, 11, 22, 22, 15))).toBe('昨天 22:15');
    expect(formatLocalDateTimeShort(localIso(2026, 11, 20, 8, 5))).toBe('11月20日 08:05');
    expect(formatLocalDateTimeShort('bad-iso')).toBe('--:--');

    expect(formatShortCnDate('2026-11-20', '2026-11-23')).toBe('11月20日');
    expect(formatShortCnDate('2025-12-31', '2026-11-23')).toBe('2025年12月31日');
    expect(formatShortCnDate('2026-07-15')).toBe('7月15日');
    expect(formatShortCnDate('invalid')).toBe('invalid');
  });
});
