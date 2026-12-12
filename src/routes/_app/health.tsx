import { createFileRoute, Link } from '@tanstack/react-router';
import { FileHeart, Pill, Sparkles, Zap } from 'lucide-react';
import { EntryGuardDialog } from '@/components/entry-guard/entry-guard-dialog';
import { buildHealthOneTapMedicines } from '@/components/quick-record/codecs/health';
import { RecordListPage, type RecordRowDescriptor } from '@/components/record-list-page';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useOneTapRecord } from '@/hooks/use-one-tap-record';
import { CLINICAL_HEALTH_SUBTYPE_OPTIONS, HEALTH_SUBTYPE_LABELS, RECORD_CATEGORY_META } from '@/lib/categories';
import type { OneTapRecordAction } from '@/lib/one-tap-record';
import {
  getTemperatureSeverity,
  type HealthDailySummary,
  type HealthRecord,
  type MedicinePreset,
  useSmartDefaultsQuery,
} from '@/lib/records';
import { formatLocalDateTimeShort, formatLocalTimeFromISO, getLocalDateKeyFromISO } from '@/lib/time';
import { cn } from '@/lib/utils';

export const Route = createFileRoute('/_app/health')({
  component: HealthPage,
});

const META = RECORD_CATEGORY_META.health;
const SUBTYPE_TABS = [{ value: 'all', label: '全部' }, ...CLINICAL_HEALTH_SUBTYPE_OPTIONS] as const;

function getHealthDateKey(rec: HealthRecord): string {
  return getLocalDateKeyFromISO(rec.recorded_at);
}

function formatHealthSummary(sum?: HealthDailySummary): string {
  if (!sum) return '';
  const parts: string[] = [];
  if (sum.latest_temp_c !== null) parts.push(`最近体温 ${sum.latest_temp_c.toFixed(1)} ℃`);
  if (sum.medicine_count > 0) parts.push(`${HEALTH_SUBTYPE_LABELS.medicine} ${sum.medicine_count} 次`);
  parts.push(`共 ${sum.total_count} 次`);
  return parts.join(' · ');
}

function describeHealth(rec: HealthRecord): RecordRowDescriptor {
  const timeLabel = formatLocalTimeFromISO(rec.recorded_at);
  if (rec.subtype === 'temperature' && rec.temperature_c !== null) {
    const severity = getTemperatureSeverity(rec.temperature_c);
    return {
      timeLabel,
      badge: severity.level === 'normal' ? HEALTH_SUBTYPE_LABELS.temperature : severity.label,
      badgeVariant: severity.level === 'normal' ? 'health' : severity.level,
      title: `${rec.temperature_c.toFixed(1)} ℃`,
    };
  }
  return {
    timeLabel,
    badge: HEALTH_SUBTYPE_LABELS.medicine,
    badgeVariant: 'health',
    title: rec.medicine_name ?? '用药记录',
    subtitle: rec.medicine_dosage ? `剂量：${rec.medicine_dosage}` : undefined,
  };
}

function buildMedicineOneTapAction(med: MedicinePreset): OneTapRecordAction<string> {
  return {
    key: med.name,
    toastTitle: `已记录 · ${med.name}${med.dosage ? `（${med.dosage}）` : ''}`,
    undoToastTitle: '已撤销刚才的用药记录',
    undoErrorFallback: '请在下方列表中手动删除。',
    buildRequest: (recordedAt) => ({
      category: 'health',
      payload: {
        subtype: 'medicine',
        medicine_name: med.name,
        medicine_dosage: med.dosage || null,
        recorded_at: recordedAt,
        note: '',
      },
    }),
  };
}

function HealthPage() {
  const defaultsQuery = useSmartDefaultsQuery();
  const { busyKey: busyMedName, trigger: triggerOneTap, guardDialogProps } = useOneTapRecord();

  const oneTapSection = buildHealthOneTapMedicines(defaultsQuery.data);

  return (
    <div className="flex flex-col gap-4">
      {oneTapSection.items.length > 0 ? (
        <section
          aria-label="常用补剂与用药一键直记"
          className="flex flex-col gap-2.5 rounded-2xl border border-health/30 bg-card px-4 py-3 shadow-2xs sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
              <Zap className="size-3.5 shrink-0 text-health" aria-hidden="true" />
              <span>常用用药 / 补剂一键直记</span>
            </span>
            {oneTapSection.suggestionReason ? (
              <span className="inline-flex items-center gap-1 font-medium text-health-soft-foreground">
                <Sparkles className="size-3 shrink-0 text-health" aria-hidden="true" />
                <span>{oneTapSection.suggestionReason}</span>
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {oneTapSection.items.map(({ preset: med, isSuggested, badgeLabel, isDoneToday }) => {
              const busy = busyMedName === med.name;
              return (
                <button
                  key={med.name}
                  type="button"
                  disabled={busyMedName !== null}
                  onClick={() => void triggerOneTap(buildMedicineOneTapAction(med))}
                  className={cn(
                    'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 sm:h-7',
                    isSuggested
                      ? 'border-health bg-health-soft text-health-soft-foreground shadow-2xs hover:bg-health-soft/90'
                      : isDoneToday
                        ? 'border-border/80 bg-muted/45 text-muted-foreground hover:border-health/45 hover:text-foreground'
                        : 'border-health/40 bg-health-soft/55 text-health-soft-foreground hover:border-health/75 hover:bg-health-soft',
                  )}
                >
                  {busy ? (
                    <Spinner className="size-3" aria-hidden="true" role="presentation" />
                  ) : isSuggested ? (
                    <Sparkles className="size-3 shrink-0 text-health" aria-hidden="true" />
                  ) : (
                    <Pill className="size-3 shrink-0" aria-hidden="true" />
                  )}
                  <span>
                    {med.name}
                    {med.dosage ? ` · ${med.dosage}` : ''}
                  </span>
                  {badgeLabel ? (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-xs leading-none',
                        isSuggested
                          ? 'bg-health/15 font-semibold text-health-soft-foreground'
                          : 'bg-background/70 text-muted-foreground',
                      )}
                    >
                      {badgeLabel}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      <RecordListPage
        category="health"
        title={META.pageTitle}
        icon={META.icon}
        badgeClassName={META.softClass}
        createButtonLabel={META.createLabel}
        secondaryHeaderAction={
          <Button type="button" variant="outline" size="sm" render={<Link to="/visit-summary" />} nativeButton={false}>
            <FileHeart className="size-4" />
            就医速览
          </Button>
        }
        defaultRange="30d"
        allSubtypeFilter="temperature,medicine"
        subtypeTabs={SUBTYPE_TABS}
        loadErrorFallback="无法加载健康记录"
        emptyTitle="当前范围内还没有健康记录"
        emptyDescription="把体温变化、退烧或维 D 用药时间记在一起，随时查看。"
        deleteDialogTitle="确认删除这条健康记录？"
        deleteSuccessToast="健康记录已删除"
        getDateKey={getHealthDateKey}
        formatDailySummary={formatHealthSummary}
        describeRow={describeHealth}
        formatDeleteDescription={(rec) => {
          const info = describeHealth(rec);
          return `将删除 ${formatLocalDateTimeShort(rec.recorded_at)} 的「${info.badge} · ${info.title}」，删除后不可恢复。`;
        }}
      />

      <EntryGuardDialog {...guardDialogProps} />
    </div>
  );
}
