import { createThemeColorResolver, sanitizeExportFilename } from '@/lib/chart-export';
import type { Handoff } from '@/lib/handoff';
import { triggerBlobDownload } from '@/lib/http';
import {
  ACCEPTANCE_LABELS,
  BREAST_SIDE_LABELS,
  type CareRecord,
  DIAPER_KIND_LABELS,
  type FeedingRecord,
  type HealthRecord,
  STOOL_COLOR_LABELS,
  STOOL_CONSISTENCY_LABELS,
} from '@/lib/records';
import { formatDurationMin, formatLocalDateKey, formatLocalDateTimeShort } from '@/lib/time';

const MAX_TEXT_TIMELINE_ITEMS = 20;
const MAX_PNG_TIMELINE_ITEMS = 25;

/** 格式化喂养事件为交接摘要行。 */
export function formatHandoffFeedingLabel(r: FeedingRecord): string {
  if (r.subtype === 'solid') {
    return ['辅食', r.solid_food ?? '', r.solid_amount ?? '', r.acceptance ? ACCEPTANCE_LABELS[r.acceptance] : '']
      .filter(Boolean)
      .join(' ');
  }
  if (r.feeding_mode === 'direct') {
    return `亲喂 ${r.breast_side ? BREAST_SIDE_LABELS[r.breast_side] : ''} ${r.duration_min ?? 0}分钟`.trim();
  }
  return `${r.subtype === 'formula' ? '配方奶' : '瓶喂母乳'} ${r.amount_ml ?? 0}ml`;
}

/** 格式化用药事件为交接摘要行。 */
export function formatHandoffMedicineLabel(r: HealthRecord): string {
  return ['用药', r.medicine_name ?? '', r.medicine_dosage ?? ''].filter(Boolean).join(' ');
}

/** 格式化换尿布事件为交接摘要行。 */
export function formatHandoffDiaperLabel(r: CareRecord): string {
  return [
    '换尿布',
    r.diaper_kind ? DIAPER_KIND_LABELS[r.diaper_kind] : '',
    r.stool_consistency ? STOOL_CONSISTENCY_LABELS[r.stool_consistency] : '',
    r.stool_color ? STOOL_COLOR_LABELS[r.stool_color] : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

interface HandoffTimelineItem {
  readonly key: string;
  readonly at: string;
  readonly label: string;
  readonly actor: string;
  readonly note: string;
}

function summarizeHandoffStats(data: Handoff) {
  let milkML = 0;
  let directCount = 0;
  let directMin = 0;
  let solidCount = 0;
  for (const f of data.records.feedings) {
    if (f.subtype === 'solid') {
      solidCount++;
    } else if (f.feeding_mode === 'direct') {
      directCount++;
      directMin += f.duration_min ?? 0;
    } else {
      milkML += f.amount_ml ?? 0;
    }
  }

  let peeCount = 0;
  let poopCount = 0;
  for (const d of data.records.diapers) {
    if (d.diaper_kind === 'pee' || d.diaper_kind === 'both') peeCount++;
    if (d.diaper_kind === 'poop' || d.diaper_kind === 'both') poopCount++;
  }

  const timeline: HandoffTimelineItem[] = [
    ...data.records.feedings.map((r) => ({
      key: `feeding-${r.id}`,
      at: r.recorded_at,
      label: formatHandoffFeedingLabel(r),
      actor: r.created_by ?? '历史家庭记录',
      note: r.note,
    })),
    ...data.records.medicines.map((r) => ({
      key: `health-${r.id}`,
      at: r.recorded_at,
      label: formatHandoffMedicineLabel(r),
      actor: r.created_by ?? '历史家庭记录',
      note: r.note,
    })),
    ...data.records.diapers.map((r) => ({
      key: `care-${r.id}`,
      at: r.recorded_at,
      label: formatHandoffDiaperLabel(r),
      actor: r.created_by ?? '历史家庭记录',
      note: r.note,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));

  return {
    feedingCount: data.records.feedings.length,
    milkML,
    directCount,
    directMin,
    solidCount,
    diaperCount: data.records.diapers.length,
    peeCount,
    poopCount,
    medicineCount: data.records.medicines.length,
    timeline,
  };
}

function buildMetricSummaryLines(stats: ReturnType<typeof summarizeHandoffStats>): string[] {
  const feedingParts = [`共 ${stats.feedingCount} 次`];
  if (stats.milkML > 0) feedingParts.push(`奶量 ${stats.milkML} ml`);
  if (stats.directCount > 0) feedingParts.push(`亲喂 ${stats.directCount} 次 (${formatDurationMin(stats.directMin)})`);
  if (stats.solidCount > 0) feedingParts.push(`辅食 ${stats.solidCount} 次`);

  const diaperParts = [`共 ${stats.diaperCount} 次`];
  if (stats.diaperCount > 0) diaperParts.push(`嘘嘘 ${stats.peeCount} / 便便 ${stats.poopCount}`);

  return [
    `• 喂养：${feedingParts.join('，')}`,
    `• 换尿布：${diaperParts.join('，')}`,
    `• 已确认用药：${stats.medicineCount} 次`,
  ];
}

interface HandoffShareParams {
  readonly babyNickname: string;
  readonly ageLabel?: string;
  readonly data: Handoff;
  readonly timeZone: string;
  readonly now?: Date;
}

/**
 * 将交接摘要格式化为适合微信群发送的纯文本消息（仅含服务端已确认记录）。
 */
export function buildHandoffShareText(params: HandoffShareParams): string {
  const { babyNickname, ageLabel, data, timeZone } = params;
  const stats = summarizeHandoffStats(data);
  const titleName = babyNickname ? `${babyNickname}${ageLabel ? `（${ageLabel}）` : ''}` : '宝宝';
  const lines: string[] = [
    `【BabyLog 照护交接 · ${titleName}】`,
    `时间范围：${formatLocalDateTimeShort(data.records.started_at)} 至 ${formatLocalDateTimeShort(data.records.updated_at)}（${timeZone}）`,
    '',
    '📊 窗口内汇总',
    ...buildMetricSummaryLines(stats),
    '',
    '🌙 当前睡眠状态',
    data.sleep
      ? `• 正在${data.sleep.subtype === 'nap' ? '小睡' : '夜间睡眠'}（${formatLocalDateTimeShort(data.sleep.started_at)} 开始，尚未结束）`
      : '• 当前未在睡眠计时中',
  ];

  lines.push('', '⏰ 待办与未来 24 小时');
  if (data.pending.length === 0) {
    lines.push('• 暂无近期未完成待办');
  } else {
    for (const item of data.pending) {
      lines.push(
        `• ${item.title}（${formatLocalDateTimeShort(item.scheduled_at)} · ${item.overdue ? '已逾期' : '待处理'}）`,
      );
    }
  }

  lines.push('', `📝 已确认记录明细（${stats.timeline.length} 条）`);
  if (stats.timeline.length === 0) {
    lines.push('• 此时间范围内暂无喂养、用药或换尿布记录');
  } else {
    const shown = stats.timeline.slice(0, MAX_TEXT_TIMELINE_ITEMS);
    for (const item of shown) {
      const notePart = item.note ? `｜备注：${item.note}` : '';
      lines.push(`• ${formatLocalDateTimeShort(item.at)} ${item.label}（${item.actor}）${notePart}`);
    }
    if (stats.timeline.length > MAX_TEXT_TIMELINE_ITEMS) {
      lines.push(`… 其余 ${stats.timeline.length - MAX_TEXT_TIMELINE_ITEMS} 条请在 BabyLog 查看`);
    }
  }

  lines.push('', '—— 仅含已同步至家庭服务的确认记录');
  return lines.join('\n');
}

/**
 * 复制文本至系统剪贴板；非 HTTPS 局域网环境自动降级为隐藏 textarea 选择复制。
 * 返回 true 表示复制成功，false 表示浏览器限制剪贴板权限需弹出手动复制框。
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退至 execCommand 方案
    }
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return ok;
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const candidate = current + ch;
    if (current && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

/**
 * 将交接摘要绘制为带当前亮/暗主题配色的 2x 高清 PNG 卡片并下载。
 */
export async function exportHandoffCardToPng(params: HandoffShareParams): Promise<void> {
  const { babyNickname, ageLabel, data, timeZone, now = new Date() } = params;
  const stats = summarizeHandoffStats(data);
  const resolveThemeColor = createThemeColorResolver();

  const cardBg = resolveThemeColor('--card', '#ffffff');
  const mutedBg = resolveThemeColor('--muted', '#f3f4f6');
  const borderColor = resolveThemeColor('--border', '#e5e7eb');
  const fgColor = resolveThemeColor('--foreground', '#1f2937');
  const mutedFgColor = resolveThemeColor('--muted-foreground', '#6b7280');
  const primaryColor = resolveThemeColor('--primary', '#247568');
  const fontFamily =
    window.getComputedStyle(document.body).fontFamily ||
    '"Geist Variable", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  const width = 680;
  const padX = 28;
  const contentWidth = width - padX * 2;
  const probe = document.createElement('canvas').getContext('2d');
  if (!probe) throw new Error('浏览器暂不支持生成图片');

  interface DrawLine {
    readonly text: string;
    readonly kind: 'section' | 'body' | 'muted';
  }
  const bodyLines: DrawLine[] = [];
  const pushWrapped = (text: string, kind: DrawLine['kind'], font: string) => {
    probe.font = font;
    for (const part of wrapCanvasText(probe, text, contentWidth - 20)) {
      bodyLines.push({ text: part, kind });
    }
  };

  bodyLines.push({ text: '窗口内汇总', kind: 'section' });
  for (const line of buildMetricSummaryLines(stats)) {
    pushWrapped(line, 'body', `400 13px ${fontFamily}`);
  }

  bodyLines.push({ text: '当前睡眠与近期提醒', kind: 'section' });
  pushWrapped(
    data.sleep
      ? `• 正在${data.sleep.subtype === 'nap' ? '小睡' : '夜间睡眠'}（${formatLocalDateTimeShort(data.sleep.started_at)} 开始）`
      : '• 当前未在睡眠计时中',
    'body',
    `400 13px ${fontFamily}`,
  );
  if (data.pending.length === 0) {
    pushWrapped('• 未来 24 小时暂无未完成待办', 'muted', `400 13px ${fontFamily}`);
  } else {
    for (const item of data.pending.slice(0, 6)) {
      pushWrapped(
        `• 待办：${item.title}（${formatLocalDateTimeShort(item.scheduled_at)} · ${item.overdue ? '已逾期' : '待处理'}）`,
        'body',
        `400 13px ${fontFamily}`,
      );
    }
  }

  bodyLines.push({ text: `已确认照护记录（${stats.timeline.length} 条）`, kind: 'section' });
  if (stats.timeline.length === 0) {
    pushWrapped('• 此时间范围内暂无喂养、用药或换尿布记录', 'muted', `400 13px ${fontFamily}`);
  } else {
    for (const item of stats.timeline.slice(0, MAX_PNG_TIMELINE_ITEMS)) {
      const noteText = item.note ? ` · ${item.note}` : '';
      pushWrapped(
        `• ${formatLocalDateTimeShort(item.at)}  ${item.label}（${item.actor}）${noteText}`,
        'body',
        `400 13px ${fontFamily}`,
      );
    }
    if (stats.timeline.length > MAX_PNG_TIMELINE_ITEMS) {
      pushWrapped(
        `… 其余 ${stats.timeline.length - MAX_PNG_TIMELINE_ITEMS} 条记录请在 BabyLog 查看`,
        'muted',
        `400 13px ${fontFamily}`,
      );
    }
  }

  const headerHeight = 92;
  const footerHeight = 44;
  let totalLinesHeight = 16;
  for (const line of bodyLines) {
    totalLinesHeight += line.kind === 'section' ? 30 : 21;
  }
  const height = headerHeight + totalLinesHeight + footerHeight;
  const scale = 2;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器暂不支持生成图片');
  ctx.scale(scale, scale);

  ctx.fillStyle = cardBg;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);

  ctx.fillStyle = mutedBg;
  ctx.fillRect(1, 1, width - 2, headerHeight - 8);

  const titleName = babyNickname ? `${babyNickname}${ageLabel ? ` · ${ageLabel}` : ''}` : '宝宝';
  ctx.fillStyle = primaryColor;
  ctx.font = `600 18px ${fontFamily}`;
  ctx.fillText(`BabyLog 照护交接 · ${titleName}`, padX, 38, contentWidth);

  ctx.fillStyle = mutedFgColor;
  ctx.font = `400 12px ${fontFamily}`;
  ctx.fillText(
    `${formatLocalDateTimeShort(data.records.started_at)} 至 ${formatLocalDateTimeShort(data.records.updated_at)}（${timeZone}）`,
    padX,
    64,
    contentWidth,
  );

  let y = headerHeight + 12;
  for (const line of bodyLines) {
    if (line.kind === 'section') {
      y += 26;
      ctx.fillStyle = primaryColor;
      ctx.font = `600 14px ${fontFamily}`;
      ctx.fillText(line.text, padX, y, contentWidth);
      y += 4;
    } else {
      y += 21;
      ctx.fillStyle = line.kind === 'muted' ? mutedFgColor : fgColor;
      ctx.font = `400 13px ${fontFamily}`;
      ctx.fillText(line.text, padX + 6, y, contentWidth - 6);
    }
  }

  const todayStr = formatLocalDateKey(now);
  ctx.fillStyle = mutedFgColor;
  ctx.font = `400 11px ${fontFamily}`;
  ctx.fillText(`仅含已同步确认记录 · BabyLog 导出于 ${todayStr}`, padX, height - 16, contentWidth);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('导出交接图片失败，请稍后重试'));
    }, 'image/png');
  });

  triggerBlobDownload(blob, `${sanitizeExportFilename(`${babyNickname || 'baby'}-照护交接`)}-${todayStr}.png`);
}
