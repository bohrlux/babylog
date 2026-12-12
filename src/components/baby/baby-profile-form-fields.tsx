import { ChevronDown, ChevronUp } from 'lucide-react';
import { ChoiceCardButton, QuickChip } from '@/components/ui/choice-controls';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { InfoPopover } from '@/components/ui/info-popover';
import { Input } from '@/components/ui/input';
import {
  BABY_GENDER_LABELS,
  BABY_PROFILE_BOUNDS,
  type BabyFormValidationErrors,
  type BabyGender,
  type BabyProfileDraft,
} from '@/lib/baby';

const GENDER_CARD_OPTIONS: ReadonlyArray<{ value: BabyGender; label: string; hint: string }> = [
  { value: 'male', label: BABY_GENDER_LABELS.male, hint: '小王子' },
  { value: 'female', label: BABY_GENDER_LABELS.female, hint: '小公主' },
  { value: 'unknown', label: BABY_GENDER_LABELS.unknown, hint: '稍后再说' },
];

const GENDER_CHIP_OPTIONS: ReadonlyArray<BabyGender> = ['male', 'female', 'unknown'];
const FEEDING_WARN_PRESETS = [0, 3, 4, 5] as const;
const DIAPER_WARN_PRESETS = [0, 4, 6, 8] as const;

interface BabyProfileFormFieldsProps {
  readonly idPrefix: string;
  readonly draft: BabyProfileDraft;
  readonly errors: BabyFormValidationErrors;
  readonly todayStr: string;
  readonly disabled: boolean;
  readonly layout: 'stacked' | 'grid';
  readonly genderStyle: 'cards' | 'chips';
  readonly nicknameLabel: string;
  readonly nicknamePlaceholder?: string;
  readonly fieldGroupClassName?: string;
  /** 首次建档与新增弹窗支持折叠可选的出生体重/身高；设置页直接平铺展示。 */
  readonly optionalCollapsible?: boolean;
  readonly showOptional?: boolean;
  readonly onToggleOptional?: () => void;
  /** 仅设置页展示「常去接种门诊」输入。 */
  readonly showDefaultClinic?: boolean;
  /** 仅设置页展示「照护间隔温和提醒阈值」配置。 */
  readonly showCareThresholds?: boolean;
  readonly onChange: (patch: Partial<BabyProfileDraft>) => void;
  readonly onClearError: (field: keyof BabyFormValidationErrors) => void;
}

/**
 * 统一的宝宝档案字段组，收口昵称、出生日期、性别、出生体格与常去门诊输入及上下限约束，
 * 供首次建档页、新增宝宝弹窗与设置页复用。
 */
export function BabyProfileFormFields({
  idPrefix,
  draft,
  errors,
  todayStr,
  disabled,
  layout,
  genderStyle,
  nicknameLabel,
  nicknamePlaceholder,
  fieldGroupClassName,
  optionalCollapsible = false,
  showOptional = true,
  onToggleOptional,
  showDefaultClinic = false,
  showCareThresholds = false,
  onChange,
  onClearError,
}: BabyProfileFormFieldsProps) {
  const isGrid = layout === 'grid';
  const showOptionalSuffix = !optionalCollapsible;

  const birthWeightField = (
    <Field invalid={Boolean(errors.birthWeight)}>
      <FieldLabel htmlFor={`${idPrefix}-weight`}>
        {showOptionalSuffix ? '出生体重（kg，可选）' : '出生体重（kg）'}
      </FieldLabel>
      <Input
        id={`${idPrefix}-weight`}
        type="number"
        step="0.01"
        min={String(BABY_PROFILE_BOUNDS.birthWeightMin)}
        max={String(BABY_PROFILE_BOUNDS.birthWeightMax)}
        inputMode="decimal"
        disabled={disabled}
        placeholder="如 3.35"
        className="tabular-nums"
        aria-invalid={Boolean(errors.birthWeight)}
        value={draft.birthWeight}
        onChange={(event) => {
          onChange({ birthWeight: event.target.value });
          if (errors.birthWeight) onClearError('birthWeight');
        }}
      />
      <FieldError>{errors.birthWeight}</FieldError>
    </Field>
  );

  const birthHeightField = (
    <Field invalid={Boolean(errors.birthHeight)}>
      <FieldLabel htmlFor={`${idPrefix}-height`}>
        {showOptionalSuffix ? '出生身高（cm，可选）' : '出生身高（cm）'}
      </FieldLabel>
      <Input
        id={`${idPrefix}-height`}
        type="number"
        step="0.1"
        min={String(BABY_PROFILE_BOUNDS.birthHeightMin)}
        max={String(BABY_PROFILE_BOUNDS.birthHeightMax)}
        inputMode="decimal"
        disabled={disabled}
        placeholder="如 50.0"
        className="tabular-nums"
        aria-invalid={Boolean(errors.birthHeight)}
        value={draft.birthHeight}
        onChange={(event) => {
          onChange({ birthHeight: event.target.value });
          if (errors.birthHeight) onClearError('birthHeight');
        }}
      />
      <FieldError>{errors.birthHeight}</FieldError>
    </Field>
  );

  return (
    <FieldGroup className={fieldGroupClassName ?? (isGrid ? 'grid grid-cols-1 gap-4 sm:grid-cols-2' : 'gap-4')}>
      <Field invalid={Boolean(errors.nickname)}>
        <FieldLabel htmlFor={`${idPrefix}-nickname`}>{nicknameLabel}</FieldLabel>
        <Input
          id={`${idPrefix}-nickname`}
          value={draft.nickname}
          maxLength={BABY_PROFILE_BOUNDS.nicknameMaxLength}
          disabled={disabled}
          placeholder={nicknamePlaceholder}
          aria-invalid={Boolean(errors.nickname)}
          onChange={(event) => {
            onChange({ nickname: event.target.value });
            if (errors.nickname) onClearError('nickname');
          }}
        />
        <FieldError>{errors.nickname}</FieldError>
      </Field>

      <Field invalid={Boolean(errors.birthDate)}>
        <FieldLabel htmlFor={`${idPrefix}-birth-date`}>出生日期</FieldLabel>
        <DatePicker
          id={`${idPrefix}-birth-date`}
          captionLayout="dropdown"
          max={todayStr}
          value={draft.birthDate}
          disabled={disabled}
          invalid={Boolean(errors.birthDate)}
          ariaLabel="出生日期"
          drawerTitle="宝宝出生日期"
          onChange={(nextDate) => {
            onChange({ birthDate: nextDate });
            if (errors.birthDate) onClearError('birthDate');
          }}
        />
        <FieldError>{errors.birthDate}</FieldError>
      </Field>

      <div className={isGrid ? 'space-y-2 sm:col-span-2' : 'space-y-2'}>
        <p className="text-[13px] font-medium text-foreground">{genderStyle === 'cards' ? '宝宝性别' : '性别'}</p>
        {genderStyle === 'cards' ? (
          <div className="grid grid-cols-3 gap-2.5">
            {GENDER_CARD_OPTIONS.map((option) => (
              <ChoiceCardButton
                key={option.value}
                active={draft.gender === option.value}
                disabled={disabled}
                onClick={() => onChange({ gender: option.value })}
                className="h-auto flex-col gap-0.5 py-2.5 text-center"
              >
                <span className="text-sm font-medium">{option.label}</span>
                <span className="text-xs font-normal text-muted-foreground">{option.hint}</span>
              </ChoiceCardButton>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {GENDER_CHIP_OPTIONS.map((g) => (
              <QuickChip
                key={g}
                variant="outline"
                active={draft.gender === g}
                disabled={disabled}
                onClick={() => onChange({ gender: g })}
                className={isGrid ? 'h-9 px-4 text-sm sm:h-9' : 'h-9 px-3.5 text-sm'}
              >
                {BABY_GENDER_LABELS[g]}
              </QuickChip>
            ))}
          </div>
        )}
      </div>

      {optionalCollapsible ? (
        <div className={isGrid ? 'sm:col-span-2' : undefined}>
          <button
            type="button"
            disabled={disabled}
            aria-expanded={showOptional}
            onClick={onToggleOptional}
            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          >
            {showOptional ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            补充出生体重与身高（可选）
          </button>

          {showOptional ? (
            <div className="mt-3 grid grid-cols-2 gap-3">
              {birthWeightField}
              {birthHeightField}
            </div>
          ) : null}
        </div>
      ) : (
        <>
          {birthWeightField}
          {birthHeightField}
        </>
      )}

      {showDefaultClinic ? (
        <Field invalid={Boolean(errors.defaultClinicName)} className={isGrid ? 'sm:col-span-2' : undefined}>
          <div className="flex items-center gap-1">
            <FieldLabel htmlFor={`${idPrefix}-default-clinic`}>常去接种门诊（可选）</FieldLabel>
            <InfoPopover title="常去接种门诊说明" ariaLabel="查看常去接种门诊说明">
              <p>
                设置后，在疫苗预约登记、打卡记录以及导出手机日历时会自动带出该门诊；也可随时在疫苗页行内修改或清空。
              </p>
            </InfoPopover>
          </div>
          <Input
            id={`${idPrefix}-default-clinic`}
            value={draft.defaultClinicName ?? ''}
            maxLength={BABY_PROFILE_BOUNDS.clinicMaxLength}
            disabled={disabled}
            placeholder="如 XX 街道社区卫生服务中心"
            aria-invalid={Boolean(errors.defaultClinicName)}
            onChange={(event) => {
              onChange({ defaultClinicName: event.target.value });
              if (errors.defaultClinicName) onClearError('defaultClinicName');
            }}
          />
          <FieldError>{errors.defaultClinicName}</FieldError>
        </Field>
      ) : null}

      {showCareThresholds ? (
        <>
          <Field invalid={Boolean(errors.feedingWarnHours)}>
            <FieldLabel htmlFor={`${idPrefix}-feeding-warn`}>喂养间隔温和提醒（小时，0 关闭）</FieldLabel>
            <Input
              id={`${idPrefix}-feeding-warn`}
              type="number"
              step="1"
              min="0"
              max={String(BABY_PROFILE_BOUNDS.careWarnMaxHours)}
              inputMode="numeric"
              disabled={disabled}
              value={draft.feedingWarnHours ?? '0'}
              className="tabular-nums"
              aria-invalid={Boolean(errors.feedingWarnHours)}
              onChange={(event) => {
                onChange({ feedingWarnHours: event.target.value });
                if (errors.feedingWarnHours) onClearError('feedingWarnHours');
              }}
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {FEEDING_WARN_PRESETS.map((h) => (
                <QuickChip
                  key={h}
                  variant="outline"
                  active={(draft.feedingWarnHours ?? '0') === String(h)}
                  disabled={disabled}
                  onClick={() => {
                    onChange({ feedingWarnHours: String(h) });
                    if (errors.feedingWarnHours) onClearError('feedingWarnHours');
                  }}
                >
                  {h === 0 ? '关闭' : `${h} 小时`}
                </QuickChip>
              ))}
            </div>
            <FieldError>{errors.feedingWarnHours}</FieldError>
          </Field>

          <Field invalid={Boolean(errors.diaperWarnHours)}>
            <FieldLabel htmlFor={`${idPrefix}-diaper-warn`}>换尿布间隔温和提醒（小时，0 关闭）</FieldLabel>
            <Input
              id={`${idPrefix}-diaper-warn`}
              type="number"
              step="1"
              min="0"
              max={String(BABY_PROFILE_BOUNDS.careWarnMaxHours)}
              inputMode="numeric"
              disabled={disabled}
              value={draft.diaperWarnHours ?? '0'}
              className="tabular-nums"
              aria-invalid={Boolean(errors.diaperWarnHours)}
              onChange={(event) => {
                onChange({ diaperWarnHours: event.target.value });
                if (errors.diaperWarnHours) onClearError('diaperWarnHours');
              }}
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {DIAPER_WARN_PRESETS.map((h) => (
                <QuickChip
                  key={h}
                  variant="outline"
                  active={(draft.diaperWarnHours ?? '0') === String(h)}
                  disabled={disabled}
                  onClick={() => {
                    onChange({ diaperWarnHours: String(h) });
                    if (errors.diaperWarnHours) onClearError('diaperWarnHours');
                  }}
                >
                  {h === 0 ? '关闭' : `${h} 小时`}
                </QuickChip>
              ))}
            </div>
            <FieldError>{errors.diaperWarnHours}</FieldError>
          </Field>
        </>
      ) : null}
    </FieldGroup>
  );
}
