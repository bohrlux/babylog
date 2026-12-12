import type { BabyProfile } from '@/lib/baby';
import { babyApiRequest, useBabyQuery } from '@/lib/baby-api';
import { createThemeColorResolver, sanitizeExportFilename } from '@/lib/chart-export';
import { triggerBlobDownload } from '@/lib/http';
import {
  formatBabyAge,
  formatDurationMin,
  formatLocalDateKey,
  formatLocalDateTimeShort,
  formatShortCnDate,
} from '@/lib/time';

export type VisitSummaryWindowHours = 24 | 48 | 72 | 168;

interface VisitTemperatureItem {
  readonly id: number;
  readonly temperature_c: number;
  readonly recorded_at: string;
  readonly note: string;
}

interface VisitMedicineItem {
  readonly id: number;
  readonly medicine_name: string;
  readonly medicine_dosage: string | null;
  readonly recorded_at: string;
  readonly note: string;
}

interface VisitMedicineLatest {
  readonly medicine_name: string;
  readonly last_dosage: string | null;
  readonly last_taken_at: string;
  readonly elapsed_min: number;
  readonly dose_count: number;
}

interface VisitDailyIntake {
  readonly date: string;
  readonly total_ml: number;
  readonly direct_breast_count: number;
  readonly solid_count: number;
  readonly pee_count: number;
  readonly poop_count: number;
  readonly watery_poop_count: number;
  readonly abnormal_stool_count: number;
}

interface VisitSummary {
  readonly window_hours: number;
  readonly generated_at: string;
  readonly latest_weight_kg: number | null;
  readonly latest_weight_at: string | null;
  readonly peak_temp_c: number | null;
  readonly peak_temp_at: string | null;
  readonly fever_count: number;
  readonly temperatures: VisitTemperatureItem[];
  readonly medicines: VisitMedicineItem[];
  readonly medicine_latest: VisitMedicineLatest[];
  readonly daily_intake: VisitDailyIntake[];
}

export const VISIT_WINDOW_OPTIONS: ReadonlyArray<{
  readonly hours: VisitSummaryWindowHours;
  readonly label: string;
}> = [
  { hours: 24, label: '近 24 小时' },
  { hours: 48, label: '近 48 小时' },
  { hours: 72, label: '近 72 小时' },
  { hours: 168, label: '近 7 天' },
];

/** 查询宝宝就医速览聚合数据，供就诊前快速浏览、打印与分享导出。 */
export function useVisitSummaryQuery(hours: VisitSummaryWindowHours) {
  return useBabyQuery({
    queryKey: (babyId) => ['babies', babyId, 'health', 'visit-summary', hours],
    queryFn: (babyId, signal) =>
      babyApiRequest<VisitSummary>(babyId, '/health/visit-summary', {
        tz: true,
        query: { hours },
        signal,
      }),
    refetchInterval: 60_000,
  });
}

/** 格式化窗口小时数标签。 */
export function formatVisitWindowLabel(hours: number): string {
  return hours === 168 ? '近 7 天' : `近 ${hours} 小时`;
}

/** 生成适合医生/家人阅读的纯文本就诊摘要（附带非医疗建议声明）。 */
export function buildVisitSummaryShareText(summary: VisitSummary, baby: BabyProfile | null): string {
  const ageInfo = baby ? formatBabyAge(baby.birth_date) : null;
  const headerName = baby?.nickname ? `【${baby.nickname} 就医速览】` : '【宝宝就医速览】';
  const lines: string[] = [
    `${headerName}（${formatVisitWindowLabel(summary.window_hours)}）`,
    `生成时间：${formatLocalDateTimeShort(summary.generated_at)}${ageInfo ? ` · 月龄：${ageInfo.ageLabel}` : ''}`,
    summary.latest_weight_kg !== null
      ? `核对体重：${summary.latest_weight_kg.toFixed(2)} kg（${summary.latest_weight_at ? formatLocalDateTimeShort(summary.latest_weight_at) : '出生体重'}）`
      : '核对体重：暂无记录',
    summary.peak_temp_c !== null
      ? `最高体温：${summary.peak_temp_c.toFixed(1)} ℃（${summary.peak_temp_at ? formatLocalDateTimeShort(summary.peak_temp_at) : '--'}）· 发热次数：${summary.fever_count} 次`
      : '体温情况：观察窗口内暂无测温记录',
  ];

  if (summary.medicine_latest.length > 0) {
    lines.push('', '用药间隔汇总（仅供参考，请遵医嘱核对）：');
    for (const item of summary.medicine_latest) {
      const dosage = item.last_dosage ? ` · ${item.last_dosage}` : '';
      lines.push(
        `- ${item.medicine_name}${dosage}：距上次 ${formatDurationMin(item.elapsed_min)}（${formatLocalDateTimeShort(item.last_taken_at)}，窗口共 ${item.dose_count} 次）`,
      );
    }
  }

  lines.push('', '近 3 日摄入与排泄：');
  for (const day of summary.daily_intake) {
    const flags: string[] = [];
    if (day.watery_poop_count > 0) flags.push(`水样便 ${day.watery_poop_count} 次`);
    if (day.abnormal_stool_count > 0) flags.push(`异常便色 ${day.abnormal_stool_count} 次`);
    const flagPart = flags.length > 0 ? ` · 关注：${flags.join('，')}` : '';
    lines.push(
      `- ${formatShortCnDate(day.date)}：奶量 ${day.total_ml} ml · 亲喂 ${day.direct_breast_count} 次 · 辅食 ${day.solid_count} 次 · 嘘嘘 ${day.pee_count} 次 · 便便 ${day.poop_count} 次${flagPart}`,
    );
  }

  if (summary.temperatures.length > 0) {
    lines.push('', '体温明细（最近记录在后）：');
    for (const t of summary.temperatures.slice(-10)) {
      lines.push(
        `- ${formatLocalDateTimeShort(t.recorded_at)}：${t.temperature_c.toFixed(1)} ℃${t.note ? `（${t.note}）` : ''}`,
      );
    }
  }

  if (summary.medicines.length > 0) {
    lines.push('', '用药流水：');
    for (const m of summary.medicines.slice(0, 10)) {
      lines.push(
        `- ${formatLocalDateTimeShort(m.recorded_at)}：${m.medicine_name}${m.medicine_dosage ? ` · ${m.medicine_dosage}` : ''}${m.note ? `（${m.note}）` : ''}`,
      );
    }
  }

  lines.push('', '注：以上仅基于家庭记录整理，仅供参考，具体诊疗与用药请遵医嘱。');
  return lines.join('\n');
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const result: string[] = [];
  let line = '';
  for (const ch of text) {
    const next = line + ch;
    if (line && ctx.measureText(next).width > maxWidth) {
      result.push(line);
      line = ch;
    } else {
      line = next;
    }
  }
  if (line) result.push(line);
  return result;
}

/** 将当前就医速览渲染为 2x 高清长图卡片并触发 PNG 下载。 */
export async function exportVisitSummaryToPng(summary: VisitSummary, baby: BabyProfile | null): Promise<void> {
  const resolveColor = createThemeColorResolver();
  const bg = resolveColor('--background', '#faf9f7');
  const cardBg = resolveColor('--card', '#ffffff');
  const border = resolveColor('--border', '#e5e7eb');
  const fg = resolveColor('--foreground', '#1f2937');
  const mutedFg = resolveColor('--muted-foreground', '#6b7280');
  const primary = resolveColor('--primary', '#d97757');
  const healthColor = resolveColor('--health', '#e11d48');
  const warningColor = resolveColor('--warning', '#d97706');
  const fontFamily =
    window.getComputedStyle(document.body).fontFamily ||
    '"Geist Variable", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  const width = 760;
  const paddingX = 28;
  const contentWidth = width - paddingX * 2;
  const scale = 2;

  const probeCanvas = document.createElement('canvas');
  const pctx = probeCanvas.getContext('2d');
  if (!pctx) throw new Error('当前浏览器不支持导出图片');
  pctx.font = `400 13px ${fontFamily}`;

  interface SectionRow {
    readonly title: string;
    readonly detailLines: string[];
    readonly accent?: string;
  }

  const medRows: SectionRow[] = summary.medicine_latest.map((m) => ({
    title: `${m.medicine_name}${m.last_dosage ? ` · ${m.last_dosage}` : ''}`,
    detailLines: wrapTextLines(
      pctx,
      `距上次 ${formatDurationMin(m.elapsed_min)}（${formatLocalDateTimeShort(m.last_taken_at)} · 共 ${m.dose_count} 次）`,
      contentWidth - 32,
    ),
    accent: primary,
  }));

  const tempRows: SectionRow[] = summary.temperatures
    .slice(-10)
    .reverse()
    .map((t) => ({
      title: `${t.temperature_c.toFixed(1)} ℃ · ${formatLocalDateTimeShort(t.recorded_at)}`,
      detailLines: t.note ? wrapTextLines(pctx, `备注：${t.note}`, contentWidth - 32) : [],
      accent: t.temperature_c >= 37.3 ? healthColor : mutedFg,
    }));

  const intakeRows: SectionRow[] = summary.daily_intake.map((d) => {
    const alerts: string[] = [];
    if (d.watery_poop_count > 0) alerts.push(`水样便 ${d.watery_poop_count} 次`);
    if (d.abnormal_stool_count > 0) alerts.push(`异常便色 ${d.abnormal_stool_count} 次`);
    const text = `奶量 ${d.total_ml} ml · 亲喂 ${d.direct_breast_count} 次 · 辅食 ${d.solid_count} 次 · 嘘嘘 ${d.pee_count} · 便便 ${d.poop_count}${alerts.length > 0 ? ` · ${alerts.join('、')}` : ''}`;
    return {
      title: formatShortCnDate(d.date),
      detailLines: wrapTextLines(pctx, text, contentWidth - 32),
    };
  });

  const calcRowsHeight = (rows: SectionRow[]) =>
    rows.length === 0 ? 44 : rows.reduce((acc, r) => acc + 26 + Math.max(0, r.detailLines.length) * 18 + 10, 0);

  const height =
    170 + // 头部 + 概览卡
    44 +
    calcRowsHeight(medRows) +
    44 +
    calcRowsHeight(intakeRows) +
    44 +
    calcRowsHeight(tempRows) +
    64; // 底部免责声明

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化导出画布');
  ctx.scale(scale, scale);

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 头部标题栏
  const babyName = baby?.nickname || '宝宝';
  const ageInfo = baby ? formatBabyAge(baby.birth_date) : null;
  ctx.fillStyle = fg;
  ctx.font = `600 22px ${fontFamily}`;
  ctx.fillText(`${babyName} · 就医速览（${formatVisitWindowLabel(summary.window_hours)}）`, paddingX, 42);

  ctx.fillStyle = mutedFg;
  ctx.font = `400 13px ${fontFamily}`;
  ctx.fillText(
    `生成于 ${formatLocalDateTimeShort(summary.generated_at)}${ageInfo ? ` · 月龄 ${ageInfo.ageLabel}` : ''}`,
    paddingX,
    66,
  );

  // 3 格核心概览卡
  const kpiY = 84;
  const kpiGap = 12;
  const kpiW = (contentWidth - kpiGap * 2) / 3;
  const kpis = [
    {
      label: '窗口最高体温',
      value: summary.peak_temp_c !== null ? `${summary.peak_temp_c.toFixed(1)} ℃` : '—',
      sub: summary.peak_temp_at ? formatLocalDateTimeShort(summary.peak_temp_at) : '暂无测温',
      color: summary.peak_temp_c !== null && summary.peak_temp_c >= 37.3 ? healthColor : fg,
    },
    {
      label: '发热次数（≥37.3℃）',
      value: `${summary.fever_count} 次`,
      sub: `共记录 ${summary.temperatures.length} 次测温`,
      color: summary.fever_count > 0 ? warningColor : fg,
    },
    {
      label: '核对体重',
      value: summary.latest_weight_kg !== null ? `${summary.latest_weight_kg.toFixed(2)} kg` : '—',
      sub: summary.latest_weight_at ? formatLocalDateTimeShort(summary.latest_weight_at) : '出生体重',
      color: fg,
    },
  ];
  kpis.forEach((k, idx) => {
    const x = paddingX + idx * (kpiW + kpiGap);
    drawRoundedRect(ctx, x, kpiY, kpiW, 74, 14, cardBg, border);
    ctx.fillStyle = mutedFg;
    ctx.font = `500 12px ${fontFamily}`;
    ctx.fillText(k.label, x + 14, kpiY + 22);
    ctx.fillStyle = k.color;
    ctx.font = `600 19px ${fontFamily}`;
    ctx.fillText(k.value, x + 14, kpiY + 46);
    ctx.fillStyle = mutedFg;
    ctx.font = `400 11px ${fontFamily}`;
    ctx.fillText(k.sub, x + 14, kpiY + 64);
  });

  let y = 178;
  const drawSection = (title: string, rows: SectionRow[], emptyText: string) => {
    ctx.fillStyle = fg;
    ctx.font = `600 15px ${fontFamily}`;
    ctx.fillText(title, paddingX, y + 18);
    y += 28;
    const bodyH = calcRowsHeight(rows);
    drawRoundedRect(ctx, paddingX, y, contentWidth, bodyH, 14, cardBg, border);
    if (rows.length === 0) {
      ctx.fillStyle = mutedFg;
      ctx.font = `400 13px ${fontFamily}`;
      ctx.fillText(emptyText, paddingX + 16, y + 27);
      y += bodyH + 16;
      return;
    }
    let ry = y + 22;
    for (const row of rows) {
      ctx.fillStyle = row.accent ?? fg;
      ctx.font = `600 13px ${fontFamily}`;
      ctx.fillText(row.title, paddingX + 16, ry);
      ry += 18;
      ctx.fillStyle = mutedFg;
      ctx.font = `400 12px ${fontFamily}`;
      for (const line of row.detailLines) {
        ctx.fillText(line, paddingX + 16, ry);
        ry += 18;
      }
      ry += 10;
    }
    y += bodyH + 16;
  };

  drawSection('近期用药间隔（仅供参考）', medRows, '观察窗口内暂无用药记录');
  drawSection('近 3 日摄入与大小便', intakeRows, '近 3 日暂无喂养与尿布记录');
  drawSection('最近体温明细（最多展示近 10 条）', tempRows, '观察窗口内暂无测温记录');

  ctx.fillStyle = mutedFg;
  ctx.font = `400 12px ${fontFamily}`;
  ctx.fillText('注：本卡片仅基于家庭照护记录整理，不替代医生诊断与用药医嘱。', paddingX, y + 16);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('生成就医速览图片失败');
  const filename = `${sanitizeExportFilename(`${babyName}-就医速览-${formatLocalDateKey(new Date())}`)}.png`;
  triggerBlobDownload(blob, filename);
}
