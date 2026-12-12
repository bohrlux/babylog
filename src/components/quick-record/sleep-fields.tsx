import { subMinutes } from 'date-fns';
import { DateTimeInputRow } from '@/components/date-time-input-row';
import {
  applySleepDateChange,
  computeSleepDurationMin,
  inferSleepSubtypeOnTimeEdit,
  type SleepFormState,
} from '@/components/quick-record/codecs/sleep';
import { AutoFillHintRow } from '@/components/quick-record/record-controls';
import { QuickChip, SegmentedControl } from '@/components/ui/choice-controls';
import { FieldGroup } from '@/components/ui/field';
import { SLEEP_SUBTYPE_OPTIONS } from '@/lib/categories';
import type { SleepSubtype } from '@/lib/records';
import { combineLocalDateTimeToISO, formatDurationMin, splitLocalDateTime } from '@/lib/time';

interface SleepFieldsProps {
  readonly state: SleepFormState;
  readonly maxDate: string;
  readonly durationMin: number;
  readonly durationPresets: readonly number[];
  readonly subtypeLocked: boolean;
  readonly disabled?: boolean;
  readonly onSubtypeSelect: (subtype: SleepSubtype) => void;
  readonly onChange: (patch: Partial<SleepFormState>) => void;
}

export function SleepFields({
  state,
  maxDate,
  durationMin,
  durationPresets,
  subtypeLocked,
  disabled = false,
  onSubtypeSelect,
  onChange,
}: SleepFieldsProps) {
  // 睡眠补录场景下家长通常是在「宝宝刚睡醒」时记录，因此快捷时长以醒来时间为锚点倒推入睡时间；
  // 快捷时长档位本身已按当前睡眠类型生成，点选档位保持当前类型不被硬编码钟点覆盖。
  function applyDuration(minutes: number) {
    const endISO = combineLocalDateTimeToISO(state.endDate, state.endTime);
    const endDate = endISO ? new Date(endISO) : new Date();
    const startDate = subMinutes(endDate, minutes);
    const startParts = splitLocalDateTime(startDate);
    onChange({
      startDate: startParts.date,
      startTime: startParts.time,
      durationHint: undefined,
    });
  }

  function setEndNow() {
    const now = new Date();
    const prevDur = durationMin > 0 ? Math.min(durationMin, 720) : 60;
    const endParts = splitLocalDateTime(now);
    const startDate = subMinutes(now, prevDur);
    const startParts = splitLocalDateTime(startDate);
    onChange({
      endDate: endParts.date,
      endTime: endParts.time,
      startDate: startParts.date,
      startTime: startParts.time,
      durationHint: undefined,
      subtype: inferSleepSubtypeOnTimeEdit(state.subtype, startDate, prevDur, subtypeLocked),
    });
  }

  return (
    <FieldGroup className="gap-4">
      <div className="space-y-2">
        <p className="text-[13px] font-medium text-foreground">睡眠类型</p>
        <SegmentedControl
          ariaLabel="睡眠类型"
          options={SLEEP_SUBTYPE_OPTIONS}
          value={state.subtype}
          disabled={disabled}
          onChange={onSubtypeSelect}
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] font-medium text-foreground">快捷时长</p>
          <button
            type="button"
            disabled={disabled}
            onClick={setEndNow}
            className="shrink-0 cursor-pointer text-xs font-medium text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50"
          >
            刚醒（设为现在）
          </button>
        </div>
        {state.durationHint ? <AutoFillHintRow text={state.durationHint} tone="muted" /> : null}
        <div className="flex flex-wrap gap-1.5">
          {durationPresets.map((minutes) => (
            <QuickChip
              key={minutes}
              tone="sleep"
              disabled={disabled}
              active={durationMin === minutes}
              onClick={() => applyDuration(minutes)}
            >
              {formatDurationMin(minutes)}
            </QuickChip>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-[13px] font-medium text-foreground">入睡时间</p>
        <DateTimeInputRow
          dateValue={state.startDate}
          timeValue={state.startTime}
          maxDate={maxDate}
          disabled={disabled}
          dateAriaLabel="入睡日期"
          timeAriaLabel="入睡时间"
          onDateChange={(nextDate) =>
            onChange({ ...applySleepDateChange(state, 'startDate', nextDate, maxDate), durationHint: undefined })
          }
          onTimeChange={(nextTime) => {
            const parsed = combineLocalDateTimeToISO(state.startDate, nextTime);
            const nextDurationMin = computeSleepDurationMin({ ...state, startTime: nextTime });
            onChange({
              startTime: nextTime,
              durationHint: undefined,
              ...(parsed
                ? {
                    subtype: inferSleepSubtypeOnTimeEdit(
                      state.subtype,
                      new Date(parsed),
                      nextDurationMin,
                      subtypeLocked,
                    ),
                  }
                : {}),
            });
          }}
        />
      </div>

      <div className="space-y-2">
        <p className="text-[13px] font-medium text-foreground">醒来时间</p>
        <DateTimeInputRow
          dateValue={state.endDate}
          timeValue={state.endTime}
          maxDate={maxDate}
          disabled={disabled}
          dateAriaLabel="醒来日期"
          timeAriaLabel="醒来时间"
          onDateChange={(nextDate) =>
            onChange({ ...applySleepDateChange(state, 'endDate', nextDate, maxDate), durationHint: undefined })
          }
          onTimeChange={(nextTime) => onChange({ endTime: nextTime, durationHint: undefined })}
        />
      </div>

      <div className="flex items-center justify-between rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5 text-[13px]">
        <span className="text-muted-foreground">本次时长</span>
        <span className="font-semibold text-foreground tabular-nums">
          {durationMin > 0 ? formatDurationMin(durationMin) : '请调整入睡与醒来时间'}
        </span>
      </div>
    </FieldGroup>
  );
}
