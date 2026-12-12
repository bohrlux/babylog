import { ArrowRight, CalendarClock, CheckCheck, MapPin, ShieldAlert, Syringe } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { InfoPopover } from '@/components/ui/info-popover';
import { Separator } from '@/components/ui/separator';
import { DefaultClinicBar } from '@/components/vaccines/default-clinic-bar';
import { VaccineBirthConfirmCard } from '@/components/vaccines/vaccine-birth-confirm-card';
import { VaccineCalendar } from '@/components/vaccines/vaccine-calendar';
import { formatShortCnDate } from '@/lib/time';
import { cn } from '@/lib/utils';
import {
  formatDaysUntilLabel,
  formatDoseShortTitle,
  getAlertBadgeMeta,
  summarizeVaccineMetrics,
  type VaccineDose,
  type VaccineOverviewResponse,
  type VaccineStatusFilter,
} from '@/lib/vaccines';

interface VaccineOverviewProps {
  readonly overview: VaccineOverviewResponse;
  readonly babyNickname?: string;
  readonly onOpenDose: (dose: VaccineDose) => void;
  readonly onOpenBatchScheduleFocus: (doseIds: number[], label: string, defaultDate: string) => void;
  readonly onOpenBatchCompleteFocus: (
    doseIds: number[],
    label: string,
    defaultDate: string,
    defaultClinic?: string,
  ) => void;
  readonly onSelectStatusFilter?: (filter: VaccineStatusFilter) => void;
}

/** 疫苗页首屏总览区：精简风险声明、产院疫苗确认，以及「直观接种日历 + 下次接种与进度」双栏视图。 */
export function VaccineOverview({
  overview,
  babyNickname,
  onOpenDose,
  onOpenBatchScheduleFocus,
  onOpenBatchCompleteFocus,
  onSelectStatusFilter,
}: VaccineOverviewProps) {
  const { summary, doses, today } = overview;
  const focus = summary.next_focus;
  const { nipPercent, optionalPercent, dueSoonTotal, overdueTotal } = summarizeVaccineMetrics(summary);

  const focusDoses = focus ? doses.filter((d) => focus.dose_ids.includes(d.id)) : [];
  const leadFocusDose = focusDoses[0] ?? null;
  const pendingBirthDoses = summary.birth_confirm_pending
    ? doses.filter((d) => summary.birth_pending_dose_ids.includes(d.id))
    : [];

  return (
    <div className="flex flex-col gap-3.5">
      {/* 精简常驻风险提示条：保持免责声明可见，同时将完整声明与通用接种须知收敛至点击式帮助浮层 */}
      <div
        role="note"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/75 bg-muted/35 px-3.5 py-2 text-xs text-muted-foreground"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2 sm:items-center">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-warning-soft-foreground sm:mt-0" aria-hidden="true" />
          <span className="leading-relaxed">排期仅供参考，接种前请以纸质《预防接种证》及接种医生医嘱为准。</span>
        </div>
        <InfoPopover
          title="疫苗接种通用须知"
          label="接种须知"
          triggerVariant="pill"
          tone="warning"
          align="end"
          triggerClassName="h-6 px-2"
        >
          <div className="space-y-3">
            <p className="rounded-xl border border-warning/25 bg-warning-soft/55 px-3 py-2 text-warning-soft-foreground">
              {overview.disclaimer}
            </p>
            <div className="space-y-1">
              <p className="font-medium text-foreground">接种前准备</p>
              <ul className="list-disc space-y-1 pl-4">
                <li>携带纸质《预防接种证》，给宝宝穿宽松易穿脱的衣物。</li>
                <li>发热、急性疾病或严重腹泻期应提前告知医生并遵医嘱暂缓。</li>
                <li>主动告知既往过敏史、上次接种反应及近期用药情况。</li>
              </ul>
            </div>
            <div className="space-y-1">
              <p className="font-medium text-foreground">接种后观察</p>
              <ul className="list-disc space-y-1 pl-4">
                <li>现场留观满 30 分钟无异常再离开，当日避免揉搓针眼或久泡。</li>
                <li>48 小时内留意精神、食欲与体温，持续高热或明显不适请及时就医。</li>
              </ul>
            </div>
          </div>
        </InfoPopover>
      </div>

      <VaccineBirthConfirmCard pendingBirthDoses={pendingBirthDoses} birthDate={overview.birth_date} today={today} />

      {/* 首屏双栏：左 3/5 直观接种日历（含统一导出入口），右 2/5 下次接种与进度合并卡 */}
      <div className="grid grid-cols-1 items-stretch gap-4 @4xl/main:grid-cols-5">
        <div className="@4xl/main:col-span-3">
          <VaccineCalendar
            doses={doses}
            today={today}
            defaultClinicName={overview.default_clinic_name}
            nextFocus={focus}
            babyNickname={babyNickname}
            onSelectDose={onOpenDose}
          />
        </div>

        <Card className="flex h-full flex-col justify-between @4xl/main:col-span-2">
          <div>
            <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <CalendarClock className="size-4 text-health" />
                下次接种
              </CardTitle>
              {focus ? (
                <Badge variant={getAlertBadgeMeta(focus.kind).variant}>{getAlertBadgeMeta(focus.kind).label}</Badge>
              ) : (
                <Badge variant="success">全部完成</Badge>
              )}
            </CardHeader>

            <CardContent className="space-y-3">
              {focus ? (
                <>
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <span className="text-xl font-semibold tracking-tight text-foreground tabular-nums">
                      {formatShortCnDate(focus.target_date, today)}
                      {focus.scheduled_time ? ` ${focus.scheduled_time}` : ''}
                    </span>
                    <span className="text-sm font-medium text-primary tabular-nums">
                      {formatDaysUntilLabel(
                        focus.days_until,
                        focus.kind.startsWith('scheduled') ? 'scheduled' : 'pending',
                      )}
                    </span>
                    <Badge variant="outline" className="font-normal">
                      {focus.age_label}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {focusDoses.map((dose) => (
                      <button
                        key={dose.id}
                        type="button"
                        onClick={() => onOpenDose(dose)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-secondary/60 px-3 py-1 text-[13px] font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-accent"
                      >
                        <Syringe className="size-3.5 text-health" />
                        <span>{formatDoseShortTitle(dose)}</span>
                      </button>
                    ))}
                  </div>

                  {focus.clinic_name ? (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <MapPin className="size-3.5 shrink-0 text-primary" />
                      <span>{focus.clinic_name}</span>
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {focus.dose_ids.length > 1 && focus.kind.startsWith('scheduled') ? (
                      <>
                        <Button
                          size="sm"
                          onClick={() =>
                            onOpenBatchCompleteFocus(
                              focus.dose_ids,
                              `${focus.age_label}同期疫苗`,
                              focus.target_date <= today ? focus.target_date : today,
                              focus.clinic_name || undefined,
                            )
                          }
                        >
                          <CheckCheck className="size-3.5" />
                          一键已接种（{focus.dose_ids.length} 剂）
                        </Button>
                        {leadFocusDose ? (
                          <Button size="sm" variant="outline" onClick={() => onOpenDose(leadFocusDose)}>
                            查看详情
                          </Button>
                        ) : null}
                      </>
                    ) : focus.dose_ids.length > 1 && !focus.kind.startsWith('scheduled') ? (
                      <Button
                        size="sm"
                        onClick={() =>
                          onOpenBatchScheduleFocus(focus.dose_ids, `${focus.age_label}同期疫苗`, focus.target_date)
                        }
                      >
                        合并预约
                      </Button>
                    ) : leadFocusDose ? (
                      <Button size="sm" onClick={() => onOpenDose(leadFocusDose)}>
                        {leadFocusDose.status === 'scheduled' ? '查看 / 打卡' : '登记 / 详情'}
                        <ArrowRight className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </>
              ) : (
                <p className="text-sm text-success-soft-foreground">当前计划疫苗已全部接种完成。</p>
              )}
            </CardContent>
          </div>

          <CardContent className="space-y-3.5 pt-0">
            <Separator />

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[13px]">
                <span className="font-medium text-foreground">免费规划进度</span>
                <span className="font-semibold text-foreground tabular-nums">
                  {summary.nip_completed} / {summary.nip_total} 剂（{nipPercent}%）
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-300"
                  style={{ width: `${nipPercent}%` }}
                />
              </div>
            </div>

            {summary.optional_total > 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="font-medium text-foreground">自费 / 自选进度</span>
                  <span className="font-semibold text-foreground tabular-nums">
                    {summary.optional_completed} / {summary.optional_total} 剂（{optionalPercent}%）
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-health transition-[width] duration-300"
                    style={{ width: `${optionalPercent}%` }}
                  />
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={summary.scheduled_count === 0}
                onClick={() => onSelectStatusFilter?.('scheduled')}
                aria-label={`筛选已预约疫苗（${summary.scheduled_count} 剂）`}
                className="cursor-pointer rounded-xl border border-border/70 bg-muted/35 px-2 py-2 text-center transition-colors outline-none hover:border-info/50 hover:bg-info-soft/35 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-75 disabled:hover:border-border/70 disabled:hover:bg-muted/35"
              >
                <p className="text-base font-semibold text-info-soft-foreground tabular-nums">
                  {summary.scheduled_count}
                </p>
                <p className="text-xs text-muted-foreground">已预约</p>
              </button>
              <button
                type="button"
                disabled={dueSoonTotal === 0}
                onClick={() => onSelectStatusFilter?.('attention')}
                aria-label={`筛选待关注疫苗（含 ${dueSoonTotal} 剂近期）`}
                className="cursor-pointer rounded-xl border border-border/70 bg-muted/35 px-2 py-2 text-center transition-colors outline-none hover:border-warning/55 hover:bg-warning-soft/35 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-75 disabled:hover:border-border/70 disabled:hover:bg-muted/35"
              >
                <p className="text-base font-semibold text-warning-soft-foreground tabular-nums">{dueSoonTotal}</p>
                <p className="text-xs text-muted-foreground">近期</p>
              </button>
              <button
                type="button"
                disabled={overdueTotal === 0}
                onClick={() => onSelectStatusFilter?.('attention')}
                aria-label={`筛选待关注疫苗（含 ${overdueTotal} 剂待补种）`}
                className="cursor-pointer rounded-xl border border-border/70 bg-muted/35 px-2 py-2 text-center transition-colors outline-none hover:border-destructive/50 hover:bg-destructive-soft/35 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-75 disabled:hover:border-border/70 disabled:hover:bg-muted/35"
              >
                <p
                  className={cn(
                    'text-base font-semibold tabular-nums',
                    overdueTotal > 0 ? 'text-destructive' : 'text-muted-foreground',
                  )}
                >
                  {overdueTotal}
                </p>
                <p className="text-xs text-muted-foreground">待补种</p>
              </button>
            </div>

            <DefaultClinicBar
              defaultClinicName={overview.default_clinic_name}
              recentClinics={overview.recent_clinics}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
