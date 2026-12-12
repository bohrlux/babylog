/** 严格解析非负整数字符串，拒绝空值、小数与带尾随非数字字符的输入。 */
export function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) ? num : null;
}

/** 严格解析有限实数字符串，空字符串返回 null，非法格式返回 'invalid'。 */
export function parseOptionalStrictNumber(raw: string): number | null | 'invalid' {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : 'invalid';
}

interface NumericStepOptions {
  readonly valueText: string;
  readonly direction: -1 | 1;
  readonly min: number;
  /** 可选步进按钮下限（如奶量允许手输 1 ml，但 -10 步进保持停在 10 ml 整十档位）。 */
  readonly stepMin?: number;
  readonly max: number;
  readonly step: number;
  readonly defaultValue: number;
  readonly precision?: number;
}

/**
 * 计算数值步进按钮点击后的受控字符串结果：
 * - 有限越界输入先收敛到 [min, max] 再微调，仅空串或非数值回退 defaultValue；
 * - 当 min < stepMin 时，仅从 >= stepMin 向下步进才停在 stepMin，保证手输小值点减号单调不反向增大。
 */
export function stepNumericText({
  valueText,
  direction,
  min,
  stepMin,
  max,
  step,
  defaultValue,
  precision = 0,
}: NumericStepOptions): string {
  const effectiveMin = stepMin ?? min;
  const trimmed = valueText.trim();
  const parsed = trimmed ? Number(trimmed) : Number.NaN;
  const base = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : defaultValue;
  const factor = 10 ** precision;
  const rounded = Math.round((base + direction * step) * factor) / factor;
  const lowerBound = direction === -1 && base >= effectiveMin ? effectiveMin : min;
  const clamped = Math.max(lowerBound, Math.min(max, rounded));
  return precision > 0 ? clamped.toFixed(precision) : String(Math.round(clamped));
}
