import { afterEach, describe, expect, it, vi } from 'vitest';

const { downloadSpy } = vi.hoisted(() => ({
  downloadSpy: vi.fn<(blob: Blob, filename: string) => void>(),
}));

vi.mock('@/lib/http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/http')>();
  return {
    ...actual,
    triggerBlobDownload: downloadSpy,
  };
});

import { exportVaccineVisitIcs } from '@/lib/ics';

const utf8Encoder = new TextEncoder();

/** 按 RFC 5545 §3.1 还原折行（CRLF + 单空格），便于核对原始转义文本完整性。 */
function unfoldIcs(raw: string): string {
  return raw.replace(/\r\n /g, '');
}

afterEach(() => {
  downloadSpy.mockReset();
  vi.useRealTimers();
});

describe('exportVaccineVisitIcs RFC 5545 日历生成与约束', () => {
  it('带明确时刻日程生成浮动本地起止时间（跨午夜 +1h）、双闹钟与固定 UTC DTSTAMP', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-23T08:30:45.000Z'));

    exportVaccineVisitIcs({
      uidSeed: 'visit 2026/11/23#1',
      babyNickname: '小汤圆',
      date: '2026-11-23',
      time: '23:30',
      location: '城西社区医院, 2楼;接种室\\A',
      stageLabel: '4月龄',
      doses: [
        {
          short_name: '百白破',
          vaccine_name: '无细胞百白破疫苗',
          dose_number: 2,
          total_doses: 4,
          dose_tip: '间隔满 28 天',
          precautions_before: ['确认体温正常', '携带接种证'],
          risk_warning: '高热时暂缓接种',
        },
      ],
    });

    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const [blob, filename] = downloadSpy.mock.calls[0] ?? [];
    expect(filename).toBe('babylog-vaccine-2026-11-23.ics');
    expect(blob?.type).toBe('text/calendar;charset=utf-8');

    const raw = await blob.text();
    expect(raw.endsWith('\r\n')).toBe(true);
    // 校验每条物理行严格不超过 RFC 5545 规定的 75 UTF-8 字节上限
    for (const physicalLine of raw.slice(0, -2).split('\r\n')) {
      expect(utf8Encoder.encode(physicalLine).length).toBeLessThanOrEqual(75);
    }

    const unfolded = unfoldIcs(raw);
    expect(unfolded).toContain('UID:babylog-vaccine-visit-2026-11-23-1@babylog.local\r\n');
    expect(unfolded).toContain('DTSTAMP:20261123T083045Z\r\n');
    expect(unfolded).toContain('SUMMARY:小汤圆疫苗接种：无细胞百白破疫苗 第2剂\r\n');
    expect(unfolded).toContain('DTSTART:20261123T233000\r\n');
    expect(unfolded).toContain('DTEND:20261124T003000\r\n');
    // 特殊字符（反斜杠、逗号、分号）按 RFC 5545 规范转义
    expect(unfolded).toContain('LOCATION:城西社区医院\\, 2楼\\;接种室\\\\A\r\n');
    expect(unfolded).toContain('TRIGGER:-P1D\r\n');
    expect(unfolded).toContain('TRIGGER:-PT2H\r\n');
    expect(unfolded).not.toContain('TRIGGER;RELATED=START:PT8H');
    expect(unfolded).toContain('阶段：4月龄');
    expect(unfolded).toContain('现场留观 30 分钟');
  });

  it('无时刻或非法时刻生成全天排他 DATE 事件（跨年次日 DTEND）与当日 08:00 闹钟，并去重多剂提示', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));

    exportVaccineVisitIcs({
      uidSeed: 'allday-multi',
      date: '2026-12-31',
      time: '25:99',
      doses: [
        {
          short_name: '乙肝',
          vaccine_name: '乙肝疫苗',
          dose_number: 1,
          total_doses: 3,
          precautions_before: ['确认体温正常', '避免空腹'],
          risk_warning: '发热暂缓',
        },
        {
          short_name: '卡介苗',
          vaccine_name: '卡介苗',
          dose_number: 1,
          total_doses: 1,
          precautions_before: ['确认体温正常', '穿宽松衣物'],
          risk_warning: '发热暂缓',
        },
      ],
    });

    const [blob] = downloadSpy.mock.calls[0] ?? [];
    const raw = await blob.text();
    for (const physicalLine of raw.slice(0, -2).split('\r\n')) {
      expect(utf8Encoder.encode(physicalLine).length).toBeLessThanOrEqual(75);
      // 折行不得在多字节 UTF-8 字符中间截断导致替换字符 U+FFFD
      expect(physicalLine).not.toContain('\uFFFD');
    }

    const unfolded = unfoldIcs(raw);
    expect(unfolded).toContain('SUMMARY:宝宝疫苗接种：乙肝 第1剂、卡介苗\r\n');
    expect(unfolded).toContain('DTSTART;VALUE=DATE:20261231\r\n');
    expect(unfolded).toContain('DTEND;VALUE=DATE:20270101\r\n');
    expect(unfolded).toContain('TRIGGER:-P1D\r\n');
    expect(unfolded).toContain('TRIGGER;RELATED=START:PT8H\r\n');
    expect(unfolded).not.toContain('LOCATION:');

    // 重复的「确认体温正常」与「发热暂缓」须去重仅出现一次
    expect(unfolded.match(/确认体温正常/g)).toHaveLength(1);
    expect(unfolded.match(/发热暂缓/g)).toHaveLength(1);
    expect(unfolded).toContain('穿宽松衣物');
  });
});
