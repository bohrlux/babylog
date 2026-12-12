import { describe, expect, it } from 'vitest';
import { parseOptionalStrictNumber, parseStrictInt, stepNumericText } from '@/lib/number';

describe('parseStrictInt', () => {
  it('解析前后带空白的非负整数与零', () => {
    expect(parseStrictInt('0')).toBe(0);
    expect(parseStrictInt(' 120 ')).toBe(120);
    expect(parseStrictInt('007')).toBe(7);
  });

  it('拒绝空串、负数、小数、尾随字符、科学计数法与超出安全整数上限的值', () => {
    for (const raw of ['', '   ', '-5', '+10', '12.5', '12ml', '1e3', '9007199254740992']) {
      expect(parseStrictInt(raw)).toBeNull();
    }
  });
});

describe('parseOptionalStrictNumber', () => {
  it('空串或纯空白返回 null，合法整数与小数返回有限数值', () => {
    expect(parseOptionalStrictNumber('')).toBeNull();
    expect(parseOptionalStrictNumber('   ')).toBeNull();
    expect(parseOptionalStrictNumber('36.6')).toBe(36.6);
    expect(parseOptionalStrictNumber(' 0.35 ')).toBe(0.35);
    expect(parseOptionalStrictNumber('-1.5')).toBe(-1.5);
  });

  it('非法格式与非有限数值统一返回 invalid', () => {
    for (const raw of ['abc', '36.6℃', 'NaN', 'Infinity', '-Infinity', '12..3']) {
      expect(parseOptionalStrictNumber(raw)).toBe('invalid');
    }
  });
});

describe('stepNumericText 步进单调性与边界钳位', () => {
  const milkOpts = {
    min: 1,
    stepMin: 10,
    max: 1000,
    step: 10,
    defaultValue: 90,
    precision: 0,
  } as const;

  it('空串或非数值时以 defaultValue 为基准执行微调', () => {
    expect(stepNumericText({ ...milkOpts, valueText: '', direction: 1 })).toBe('100');
    expect(stepNumericText({ ...milkOpts, valueText: '   ', direction: -1 })).toBe('80');
    expect(stepNumericText({ ...milkOpts, valueText: 'abc', direction: -1 })).toBe('80');
  });

  it('有限越界输入先收敛到 [min, max] 再步进，不跳回默认值', () => {
    expect(stepNumericText({ ...milkOpts, valueText: '2000', direction: -1 })).toBe('990');
    expect(stepNumericText({ ...milkOpts, valueText: '2000', direction: 1 })).toBe('1000');
    expect(stepNumericText({ ...milkOpts, valueText: '-50', direction: 1 })).toBe('11');
    expect(stepNumericText({ ...milkOpts, valueText: '0', direction: -1 })).toBe('1');
  });

  it('min < stepMin 时满足严格单调性：从 >= stepMin 减法停在 stepMin，从 < stepMin 减法永不反向增大', () => {
    // 常规整十档位向下步进止步于 stepMin=10
    expect(stepNumericText({ ...milkOpts, valueText: '15', direction: -1 })).toBe('10');
    expect(stepNumericText({ ...milkOpts, valueText: '10', direction: -1 })).toBe('10');

    // 手输小于 stepMin 的小奶量时，点减号必须继续递减至 min=1，绝不反向涨到 10
    for (let current = 9; current >= 1; current -= 1) {
      const next = Number(stepNumericText({ ...milkOpts, valueText: String(current), direction: -1 }));
      expect(next).toBeLessThanOrEqual(current);
      expect(next).toBe(1);
    }

    // 从小奶量点加号按实际步长严格递增
    expect(stepNumericText({ ...milkOpts, valueText: '5', direction: 1 })).toBe('15');
  });

  it('小数精度步进消除浮点误差并按 precision 定长格式化', () => {
    const tempOpts = {
      min: 34.0,
      max: 43.0,
      step: 0.1,
      defaultValue: 36.6,
      precision: 1,
    } as const;

    // 36.6 + 0.1 / 0.2 在 IEEE 754 易出现长尾小数，需精确格式化为 1 位小数
    expect(stepNumericText({ ...tempOpts, valueText: '36.6', direction: 1 })).toBe('36.7');
    expect(stepNumericText({ ...tempOpts, valueText: '36.7', direction: 1 })).toBe('36.8');
    expect(stepNumericText({ ...tempOpts, valueText: '34.0', direction: -1 })).toBe('34.0');
    expect(stepNumericText({ ...tempOpts, valueText: '43.0', direction: 1 })).toBe('43.0');
    expect(stepNumericText({ ...tempOpts, valueText: '', direction: 1 })).toBe('36.7');
  });
});
