import { Ruler, Sparkles, Syringe } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import {
  CARE_SUBTYPE_LABELS,
  FEEDING_SUBTYPE_LABELS,
  HEALTH_SUBTYPE_LABELS,
  SLEEP_SUBTYPE_LABELS,
} from '@/lib/categories';
import {
  type DailyLogAllDayItem,
  type DailyLogTimelineItem,
  type DailyLogVaccineEvent,
  formatSleepSpanDetail,
  shouldClampNote,
} from '@/lib/daily-log';
import {
  ACCEPTANCE_LABELS,
  BREAST_SIDE_LABELS,
  type CareRecord,
  DIAPER_KIND_LABELS,
  type FeedingRecord,
  getTemperatureSeverity,
  type HealthRecord,
  STOOL_COLOR_LABELS,
  STOOL_CONSISTENCY_LABELS,
} from '@/lib/records';
import { cn } from '@/lib/utils';
import { formatDoseOrderLabel, getAlertBadgeMeta } from '@/lib/vaccines';

type DotTone = 'feeding' | 'sleep' | 'care' | 'health' | 'info' | 'warning' | 'destructive';
type BadgeTone = 'feeding' | 'sleep' | 'care' | 'health' | 'info' | 'success' | 'warning' | 'destructive' | 'secondary';

const TIMELINE_DOT_CLASS: Record<DotTone, string> = {
  feeding: 'bg-feeding',
  sleep: 'bg-sleep',
  care: 'bg-care',
  health: 'bg-health',
  info: 'bg-info',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
};

function NoteBlock({
  trimmedNote,
  clamped,
  expanded,
}: {
  readonly trimmedNote: string;
  readonly clamped: boolean;
  readonly expanded: boolean;
}) {
  if (!trimmedNote) return null;
  if (!clamped) {
    return <p className="mt-1.5 text-xs leading-relaxed break-words text-muted-foreground">{trimmedNote}</p>;
  }

  return (
    <div className="mt-1.5">
      <p
        className={cn(
          'text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground',
          !expanded && 'line-clamp-2',
        )}
      >
        {trimmedNote}
      </p>
      <span className="mt-1 inline-flex items-center text-xs font-medium text-primary">
        {expanded ? '收起备注' : '展开全文'}
      </span>
    </div>
  );
}

/** 只读事件卡片容器：仅当存在需折行的长备注时响应整行点击就地展开/收起，其余记录保持静态只读容器。 */
function ExpandableRowSurface({
  note,
  className,
  renderContent,
}: {
  readonly note: string;
  readonly className: string;
  readonly renderContent: (noteBlock: ReactNode) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const trimmedNote = note.trim();
  const clamped = Boolean(trimmedNote) && shouldClampNote(trimmedNote);
  const noteBlock = <NoteBlock trimmedNote={trimmedNote} clamped={clamped} expanded={expanded} />;

  if (!clamped) {
    return <div className={className}>{renderContent(noteBlock)}</div>;
  }

  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={() => setExpanded((prev) => !prev)}
      className={cn(
        className,
        'w-full cursor-pointer text-left transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      )}
    >
      {renderContent(noteBlock)}
    </button>
  );
}

function describeVaccineDetails(vac: DailyLogVaccineEvent): string {
  const parts: string[] = [formatDoseOrderLabel(vac), vac.category === 'nip' ? '免疫规划' : '自费'];
  if (vac.scheduled_time && vac.status === 'scheduled') {
    parts.push(`预约 ${vac.scheduled_time}`);
  }
  if (vac.clinic_name) parts.push(vac.clinic_name);
  if (vac.site) parts.push(`部位：${vac.site}`);
  if (vac.reaction) parts.push(`反应：${vac.reaction}`);
  return parts.join(' · ');
}

function describeGrowthHealth(rec: HealthRecord): {
  readonly badge: string;
  readonly title: string;
  readonly isTeeth: boolean;
} {
  if (rec.subtype === 'teeth') {
    return {
      badge: HEALTH_SUBTYPE_LABELS.teeth,
      title: rec.tooth_note || '乳牙萌出记录',
      isTeeth: true,
    };
  }
  const metrics: string[] = [];
  if (rec.weight_kg !== null) metrics.push(`体重 ${rec.weight_kg} kg`);
  if (rec.height_cm !== null) metrics.push(`身高 ${rec.height_cm} cm`);
  if (rec.head_cm !== null) metrics.push(`头围 ${rec.head_cm} cm`);
  return {
    badge: HEALTH_SUBTYPE_LABELS.growth,
    title: metrics.join(' · ') || '体格生长记录',
    isTeeth: false,
  };
}

function describeFeeding(rec: FeedingRecord): {
  readonly badge: string;
  readonly title: string;
  readonly subtitle?: string;
} {
  if (rec.subtype === 'formula') {
    return { badge: FEEDING_SUBTYPE_LABELS.formula, title: `${rec.amount_ml ?? 0} ml` };
  }
  if (rec.subtype === 'breast') {
    if (rec.feeding_mode === 'bottle') {
      return { badge: '瓶喂母乳', title: `${rec.amount_ml ?? 0} ml` };
    }
    const side = rec.breast_side ? BREAST_SIDE_LABELS[rec.breast_side] : '';
    return {
      badge: '亲喂',
      title: side ? `${side} · ${rec.duration_min ?? 0} 分钟` : `${rec.duration_min ?? 0} 分钟`,
    };
  }
  const subParts: string[] = [];
  if (rec.solid_amount) subParts.push(`份量：${rec.solid_amount}`);
  if (rec.acceptance) subParts.push(`接受度：${ACCEPTANCE_LABELS[rec.acceptance]}`);
  return {
    badge: FEEDING_SUBTYPE_LABELS.solid,
    title: rec.solid_food ?? FEEDING_SUBTYPE_LABELS.solid,
    subtitle: subParts.length > 0 ? subParts.join(' · ') : undefined,
  };
}

function describeCare(rec: CareRecord): {
  readonly badge: string;
  readonly title: string;
  readonly subtitle?: string;
} {
  if (rec.subtype === 'diaper') {
    const title = rec.diaper_kind ? DIAPER_KIND_LABELS[rec.diaper_kind] : '换尿布';
    const detail: string[] = [];
    if (rec.stool_consistency) detail.push(`性状：${STOOL_CONSISTENCY_LABELS[rec.stool_consistency]}`);
    if (rec.stool_color) detail.push(`颜色：${STOOL_COLOR_LABELS[rec.stool_color]}`);
    return {
      badge: CARE_SUBTYPE_LABELS.diaper,
      title,
      subtitle: detail.length > 0 ? detail.join(' · ') : undefined,
    };
  }
  if (rec.subtype === 'bath') {
    return { badge: CARE_SUBTYPE_LABELS.bath, title: CARE_SUBTYPE_LABELS.bath };
  }
  return { badge: CARE_SUBTYPE_LABELS.other, title: rec.care_title ?? '日常护理' };
}

function describeClinicalHealth(rec: HealthRecord): {
  readonly badge: string;
  readonly badgeVariant: BadgeTone;
  readonly dotTone: DotTone;
  readonly title: string;
  readonly subtitle?: string;
} {
  if (rec.subtype === 'temperature' && rec.temperature_c !== null) {
    const severity = getTemperatureSeverity(rec.temperature_c);
    const tone: DotTone = severity.level === 'normal' ? 'health' : severity.level;
    return {
      badge: severity.level === 'normal' ? HEALTH_SUBTYPE_LABELS.temperature : severity.label,
      badgeVariant: tone,
      dotTone: tone,
      title: `${rec.temperature_c.toFixed(1)} ℃`,
    };
  }
  return {
    badge: HEALTH_SUBTYPE_LABELS.medicine,
    badgeVariant: 'health',
    dotTone: 'health',
    title: rec.medicine_name ?? '用药记录',
    subtitle: rec.medicine_dosage ? `剂量：${rec.medicine_dosage}` : undefined,
  };
}

/** 条件展示的「当日事项」区（生长测量、长牙、已完成疫苗及未设具体时刻的已预约疫苗）。 */
export const AllDayEventsStrip = memo(function AllDayEventsStrip({
  items,
}: {
  readonly items: readonly DailyLogAllDayItem[];
}) {
  if (items.length === 0) return null;

  return (
    <section aria-label="当日事项" className="space-y-2">
      <h3 className="px-0.5 text-xs font-semibold text-muted-foreground">当日事项</h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {items.map((item) => {
          if (item.kind === 'vaccine' && item.vaccine) {
            const vac = item.vaccine;
            const statusMeta = getAlertBadgeMeta(vac.alert_state);
            return (
              <article key={`allday-vaccine-${vac.id}`}>
                <ExpandableRowSurface
                  note={vac.note}
                  className="flex items-start gap-2.5 rounded-xl border border-border/80 bg-card px-3.5 py-2.5 shadow-2xs"
                  renderContent={(noteBlock) => (
                    <>
                      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-info-soft text-info-soft-foreground">
                        <Syringe className="size-3.5" aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                          <span className="text-sm font-semibold text-foreground">{vac.vaccine_name}</span>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                          {describeVaccineDetails(vac)}
                        </p>
                        {noteBlock}
                      </div>
                    </>
                  )}
                />
              </article>
            );
          }

          if (item.health) {
            const info = describeGrowthHealth(item.health);
            return (
              <article key={`allday-${item.kind}-${item.health.id}`}>
                <ExpandableRowSurface
                  note={item.health.note}
                  className="flex items-start gap-2.5 rounded-xl border border-border/80 bg-card px-3.5 py-2.5 shadow-2xs"
                  renderContent={(noteBlock) => (
                    <>
                      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-secondary text-secondary-foreground">
                        {info.isTeeth ? (
                          <Sparkles className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Ruler className="size-3.5" aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary">{info.badge}</Badge>
                          <span className="text-sm font-semibold text-foreground tabular-nums">{info.title}</span>
                        </div>
                        {noteBlock}
                      </div>
                    </>
                  )}
                />
              </article>
            );
          }

          return null;
        })}
      </div>
    </section>
  );
});

/** 连续统一时间轴（严格只读，按时刻串联四类日常记录与带时刻预约疫苗）。 */
export const TimelineEventList = memo(function TimelineEventList({
  items,
}: {
  readonly items: readonly DailyLogTimelineItem[];
}) {
  if (items.length === 0) return null;

  return (
    <section aria-label="当日时间轴" className="space-y-2">
      <div className="relative space-y-2 pl-5 before:pointer-events-none before:absolute before:top-4 before:bottom-4 before:left-[0.4375rem] before:w-px before:bg-border/80">
        {items.map((item) => {
          let key = `${item.kind}-${item.time_hhmm}`;
          let timeDisplay = item.time_hhmm;
          let dotTone: DotTone = 'feeding';
          let badgeVariant: BadgeTone = 'feeding';
          let badgeLabel = '';
          let title = '';
          let subtitle: string | undefined;
          let note = '';

          if (item.kind === 'feeding' && item.feeding) {
            key = `feeding-${item.feeding.id}`;
            dotTone = 'feeding';
            badgeVariant = 'feeding';
            const info = describeFeeding(item.feeding);
            badgeLabel = info.badge;
            title = info.title;
            subtitle = info.subtitle;
            note = item.feeding.note;
          } else if (item.kind === 'sleep' && item.sleep) {
            key = `sleep-${item.sleep.record.id}-${item.sleep.starts_prev ? 'prev' : 'start'}`;
            dotTone = 'sleep';
            badgeVariant = 'sleep';
            badgeLabel = SLEEP_SUBTYPE_LABELS[item.sleep.record.subtype];
            const info = formatSleepSpanDetail(item.sleep);
            timeDisplay = info.timeDisplay;
            title = info.title;
            subtitle = info.subtitle;
            note = item.sleep.record.note;
          } else if (item.kind === 'care' && item.care) {
            key = `care-${item.care.id}`;
            dotTone = 'care';
            badgeVariant = 'care';
            const info = describeCare(item.care);
            badgeLabel = info.badge;
            title = info.title;
            subtitle = info.subtitle;
            note = item.care.note;
          } else if (item.kind === 'health' && item.health) {
            key = `health-${item.health.id}`;
            const info = describeClinicalHealth(item.health);
            dotTone = info.dotTone;
            badgeVariant = info.badgeVariant;
            badgeLabel = info.badge;
            title = info.title;
            subtitle = info.subtitle;
            note = item.health.note;
          } else if (item.kind === 'vaccine' && item.vaccine) {
            key = `vaccine-${item.vaccine.id}`;
            const statusMeta = getAlertBadgeMeta(item.vaccine.alert_state);
            dotTone = item.vaccine.alert_state === 'scheduled_overdue' ? 'destructive' : 'info';
            badgeVariant = statusMeta.variant;
            badgeLabel = statusMeta.label;
            title = item.vaccine.vaccine_name;
            subtitle = describeVaccineDetails(item.vaccine);
            note = item.vaccine.note;
          } else {
            return null;
          }

          return (
            <article key={key} className="relative">
              <span
                aria-hidden="true"
                className={cn(
                  'absolute top-4 -left-[1.03125rem] size-2.5 rounded-full ring-3 ring-background',
                  TIMELINE_DOT_CLASS[dotTone],
                )}
              />
              <ExpandableRowSurface
                note={note}
                className="rounded-xl border border-border/80 bg-card px-3.5 py-2.5 shadow-2xs"
                renderContent={(noteBlock) => (
                  <div className="flex items-start gap-2.5 sm:gap-3">
                    <span className="w-11 shrink-0 pt-0.5 text-xs font-semibold text-muted-foreground tabular-nums">
                      {timeDisplay}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={badgeVariant}>{badgeLabel}</Badge>
                        <span className="text-sm font-semibold text-foreground tabular-nums">{title}</span>
                      </div>
                      {subtitle ? (
                        <p className="mt-1 text-xs leading-relaxed text-muted-foreground tabular-nums">{subtitle}</p>
                      ) : null}
                      {noteBlock}
                    </div>
                  </div>
                )}
              />
            </article>
          );
        })}
      </div>
    </section>
  );
});
