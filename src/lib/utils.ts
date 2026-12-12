import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// 对齐 Tailwind CSS v4 语义：未带 `/line-height` 修饰符的字号类不覆盖前置 `leading-*`
// （tailwind-merge 3.7.2+ 默认保留旧版兼容冲突，此处显式启用 v4 行为以保留组件默认行高）。
const twMerge = extendTailwindMerge({
  override: {
    conflictingClassGroups: {
      'font-size': [],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'B';
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}
