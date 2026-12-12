import { Baby, CheckCircle2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import {
  type BirthDoseSelectionEntry,
  getDefaultBirthDoseDate,
  reconcileBirthSelection,
  selectBirthConfirmItems,
  validateAndBuildBirthConfirmRequests,
} from '@/components/vaccines/vaccine-codec';
import { cn } from '@/lib/utils';
import { formatDoseShortTitle, useConfirmBirthDosesMutation, type VaccineDose } from '@/lib/vaccines';

interface VaccineBirthConfirmCardProps {
  readonly pendingBirthDoses: readonly VaccineDose[];
  readonly birthDate: string;
  readonly today: string;
}

/**
 * 产院出生疫苗一键确认卡片：
 * 内部收口勾选/日期对账、预校验、防重入锁与批量确认变更，切娃时由顶层路由作用域边界自动重置。
 */
export function VaccineBirthConfirmCard({ pendingBirthDoses, birthDate, today }: VaccineBirthConfirmCardProps) {
  const confirmBirthMutation = useConfirmBirthDosesMutation();
  const [dismissed, setDismissed] = useState(false);
  // 同步防重入锁：防止产院疫苗一键确认按钮在禁用态生效前被连续点击发出重复请求。
  const confirmLockRef = useRef(false);

  const [birthSelection, setBirthSelection] = useState<Record<number, BirthDoseSelectionEntry>>(() =>
    reconcileBirthSelection({}, pendingBirthDoses, birthDate, today, false),
  );

  const pendingBirthKey = pendingBirthDoses.map((d) => d.id).join(',');
  const pendingBirthDosesRef = useRef(pendingBirthDoses);
  useLayoutEffect(() => {
    pendingBirthDosesRef.current = pendingBirthDoses;
  });
  const prevBirthDateRef = useRef(birthDate);

  useEffect(() => {
    const birthDateChanged = prevBirthDateRef.current !== birthDate;
    prevBirthDateRef.current = birthDate;
    setBirthSelection((prev) =>
      reconcileBirthSelection(prev, pendingBirthDosesRef.current, birthDate, today, birthDateChanged),
    );
    // 仅在待确认剂次 ID 列表或出生日期变更时同步默认项，避免覆盖用户手调日期。
  }, [pendingBirthKey, birthDate, today]);

  if (dismissed || pendingBirthDoses.length === 0) {
    return null;
  }

  const selectedBirthItems = selectBirthConfirmItems(pendingBirthDoses, birthSelection, birthDate, today);
  const confirming = confirmBirthMutation.isPending;

  async function handleConfirm() {
    if (confirmLockRef.current || selectedBirthItems.length === 0) {
      return;
    }
    const result = validateAndBuildBirthConfirmRequests(selectedBirthItems, birthDate, today);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }

    confirmLockRef.current = true;
    try {
      const outcome = await confirmBirthMutation.mutateAsync(result.requests);
      if (outcome.failedCount === 0) {
        toast.success(`已确认 ${outcome.confirmedCount} 剂产院疫苗记录`);
      } else if (outcome.confirmedCount > 0) {
        toast.warning(
          `已确认 ${outcome.confirmedCount} 剂，另有 ${outcome.failedCount} 剂失败`,
          outcome.firstErrorMessage ?? '请稍后重试未确认剂次。',
        );
      } else {
        toast.error(outcome.firstErrorMessage ?? '确认失败，请稍后重试');
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '确认失败，请稍后重试');
    } finally {
      confirmLockRef.current = false;
    }
  }

  return (
    <section
      aria-label="产院出生疫苗确认"
      className="flex flex-col gap-2.5 rounded-2xl border border-primary/30 bg-accent/35 px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <Baby className="size-4" strokeWidth={1.8} />
          </span>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <p className="text-sm font-semibold text-foreground">产院出生疫苗确认</p>
            <p className="text-xs text-muted-foreground">核对出院小结/接种证后勾选（早产或暂缓可取消勾选）</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            className="h-8"
            disabled={confirming || selectedBirthItems.length === 0}
            onClick={() => void handleConfirm()}
          >
            {confirming ? (
              <Spinner className="size-3.5" aria-hidden="true" role="presentation" />
            ) : (
              <CheckCircle2 className="size-3.5" />
            )}
            {confirming
              ? '确认中…'
              : selectedBirthItems.length > 0
                ? `确认 ${selectedBirthItems.length} 剂已接种`
                : '确认已接种'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2.5 text-muted-foreground"
            disabled={confirming}
            onClick={() => setDismissed(true)}
          >
            稍后
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {pendingBirthDoses.map((dose) => {
          const entry = birthSelection[dose.id] ?? {
            checked: true,
            date: getDefaultBirthDoseDate(dose, birthDate, today),
          };
          const label = formatDoseShortTitle(dose);
          const defaultHint = dose.template_code === 'bcg' ? '次日' : '当天';
          const checkboxId = `birth-dose-${dose.id}`;
          return (
            <div
              key={dose.id}
              className={cn(
                'flex w-full items-center justify-between gap-2.5 rounded-xl border px-2.5 py-1.5 transition-[background-color,border-color,opacity,box-shadow] sm:w-auto sm:justify-start',
                entry.checked
                  ? 'border-border/80 bg-card shadow-2xs'
                  : 'border-dashed border-border/70 bg-card/45 opacity-65',
              )}
            >
              <label htmlFor={checkboxId} className="group flex min-w-0 cursor-pointer items-center gap-2 select-none">
                <Checkbox
                  id={checkboxId}
                  checked={entry.checked}
                  disabled={confirming}
                  onCheckedChange={(checked) =>
                    setBirthSelection((prev) => ({
                      ...prev,
                      [dose.id]: { ...(prev[dose.id] ?? entry), checked },
                    }))
                  }
                  className="group-hover:border-primary/65"
                />
                <span className="truncate text-[13px] font-medium text-foreground">{label}</span>
                <span className="shrink-0 rounded-md bg-muted/70 px-1.5 py-0.5 text-xs text-muted-foreground">
                  {defaultHint}
                </span>
              </label>
              <DatePicker
                size="sm"
                ariaLabel={`${label}实际接种日期`}
                drawerTitle={`${label}接种日期`}
                min={birthDate}
                max={today}
                disabled={!entry.checked || confirming}
                value={entry.date}
                onChange={(nextDate) =>
                  setBirthSelection((prev) => ({
                    ...prev,
                    [dose.id]: { ...(prev[dose.id] ?? entry), date: nextDate },
                  }))
                }
                className="w-36 shrink-0 sm:w-[8.75rem]"
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
