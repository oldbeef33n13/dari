import type { ModelDisplayLabel } from '@local/dari-core';
import { formatValue, type Type } from './display-values.ts';
import { formatTime, temporal, type TimeFormat } from './time-display.ts';

export type FieldFormat = NonNullable<ModelDisplayLabel['format']>;

export function displayFormat(raw: Record<string, unknown>, key: string): FieldFormat | undefined {
  const formats = raw.displayFormats as Record<string, FieldFormat> | undefined;
  return formats && Object.hasOwn(formats, key) ? formats[key] : undefined;
}

export function numericFormat(rule: FieldFormat | undefined): rule is FieldFormat {
  return !!rule && !rule.timeEncoding &&
    (rule.suffix !== undefined || rule.multiplier !== undefined || rule.decimals !== undefined);
}

// 表格接收原始值，坐标轴和图表提示框接收已经换算的数值。
export function formattedNumber(input: number | string, rule: FieldFormat, digits?: number, scaled = false): string {
  const decimal = digits ?? rule.decimals;
  const options: Intl.NumberFormatOptions & { roundingMode?: 'trunc' } = { maximumFractionDigits: decimal ?? 20 };
  if (digits === undefined && decimal !== undefined) options.minimumFractionDigits = decimal;
  if (rule.truncate && digits === undefined) options.roundingMode = 'trunc';
  const suffix = rule.suffix?.trim() ?? '';
  const multiplier = scaled ? 1 : rule.multiplier ?? 1;
  // 交给 Intl 转成百分数，避免二进制乘法使 0.29 截断为 28%。
  const percent = multiplier === 100 && suffix === '%';
  if (percent) options.style = 'percent';
  const value = percent || multiplier === 1 ? input : Number(input) * multiplier;
  if (!Number.isFinite(Number(value))) return String(input);
  if (decimal === undefined && typeof value === 'number' && !Number.isInteger(value))
    options.maximumSignificantDigits = 15;
  // Node 24 的 Intl 直接接收十进制字符串，保留大整数与截断边界的精度。
  const render = new Intl.NumberFormat('en-US', options).format as (v: number | string) => string;
  const result = render(value);
  if (percent || !suffix) return result;
  return result + (suffix === '%' ? '' : ' ') + suffix;
}

export function formatField(type: Type, value: unknown, rule: FieldFormat | undefined, digits?: number, explicit?: TimeFormat): unknown {
  if (!rule || value == null) return formatValue(type, value, digits, explicit);
  if (rule.zeroIsNull && (value === 0 || value === '0')) return '—';
  if (rule.timeEncoding) {
    // to_datetime_utc 已将原始毫秒转为 ISO 时刻。仅对有明确编码的字段解码。
    const instant = typeof value === 'string' && /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/i.test(value)
      ? Date.parse(value)
      : rule.timeEncoding === 'EpochMillis' && /^-?\d+$/.test(String(value)) ? Number(value) : NaN;
    if (!Number.isFinite(instant) || !Number.isFinite(new Date(instant).valueOf())) return value;
    if (rule.zeroIsNull && instant === 0) return '—';
    return formatTime({ kind: 'scalar', name: 'EpochMillis' }, instant, {
      date_style: explicit?.date_style, time_zone: explicit?.time_zone ?? rule.timeZone,
    });
  }
  if (numericFormat(rule) && !temporal(type) && (typeof value === 'number' ||
    (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)))) {
    return formattedNumber(value, rule, digits);
  }
  return formatValue(type, value, digits, explicit);
}
