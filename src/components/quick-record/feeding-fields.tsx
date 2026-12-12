import type { FeedingFormState } from '@/components/quick-record/codecs/feeding';
import { MilkAmountControl } from '@/components/quick-record/milk-amount-control';
import { AutoFillHintRow, NumberStepperCard } from '@/components/quick-record/record-controls';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceCardButton, QuickChip, SegmentedControl } from '@/components/ui/choice-controls';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { FEEDING_SUBTYPE_OPTIONS } from '@/lib/categories';
import { parseStrictInt } from '@/lib/number';
import { BREAST_DURATION_PRESETS, FEEDING_BOUNDS } from '@/lib/record-codecs';
import {
  ACCEPTANCE_LABELS,
  BREAST_SIDE_LABELS,
  type BreastSide,
  SOLID_REACTION_LABELS,
  type SolidFoodPreset,
} from '@/lib/records';

const BREAST_MODE_OPTIONS = [
  { value: 'direct', label: '亲喂' },
  { value: 'bottle', label: '瓶喂母乳' },
] as const;

const SOLID_AMOUNT_PRESETS = ['几口', '半碗', '一碗'] as const;

interface FeedingFieldsProps {
  readonly state: FeedingFormState;
  readonly frequentMilk: readonly number[];
  readonly solidPresets: readonly SolidFoodPreset[];
  readonly lastBreastSide: BreastSide | null;
  readonly suggestedBreastSide: BreastSide;
  readonly disabled?: boolean;
  readonly onChange: (patch: Partial<FeedingFormState>) => void;
}

export function FeedingFields({
  state,
  frequentMilk,
  solidPresets,
  lastBreastSide,
  suggestedBreastSide,
  disabled = false,
  onChange,
}: FeedingFieldsProps) {
  const currentMin = parseStrictInt(state.breastMinText) ?? 0;

  return (
    <FieldGroup className="gap-4">
      <div className="space-y-2">
        <p className="text-[13px] font-medium text-foreground">喂养类型</p>
        <SegmentedControl
          ariaLabel="喂养类型"
          options={FEEDING_SUBTYPE_OPTIONS}
          value={state.subtype}
          disabled={disabled}
          onChange={(subtype) => onChange({ subtype })}
        />
      </div>

      {state.subtype === 'breast' ? (
        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">喂养方式</p>
            <div className="grid grid-cols-2 gap-2">
              {BREAST_MODE_OPTIONS.map((item) => (
                <ChoiceCardButton
                  key={item.value}
                  tone="feeding"
                  disabled={disabled}
                  active={state.feedingMode === item.value}
                  onClick={() => onChange({ feedingMode: item.value })}
                >
                  {item.label}
                </ChoiceCardButton>
              ))}
            </div>
          </div>

          {state.feedingMode === 'direct' ? (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-medium text-foreground">亲喂侧别</p>
                  {lastBreastSide ? (
                    <span className="text-xs text-primary">
                      上次：{BREAST_SIDE_LABELS[lastBreastSide]} · 建议{BREAST_SIDE_LABELS[suggestedBreastSide]}
                    </span>
                  ) : null}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {(['left', 'right', 'both'] as const).map((side) => (
                    <ChoiceCardButton
                      key={side}
                      tone="feeding"
                      disabled={disabled}
                      active={state.breastSide === side}
                      onClick={() => onChange({ breastSide: side })}
                    >
                      {BREAST_SIDE_LABELS[side]}
                    </ChoiceCardButton>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                <p className="text-[13px] font-medium text-foreground">亲喂时长</p>
                <NumberStepperCard
                  valueText={state.breastMinText}
                  unit="分钟"
                  placeholder="15"
                  inputAriaLabel="亲喂时长分钟数"
                  min={FEEDING_BOUNDS.breastMin}
                  max={FEEDING_BOUNDS.breastMax}
                  step={FEEDING_BOUNDS.breastStep}
                  defaultValue={FEEDING_BOUNDS.breastDefault}
                  disabled={disabled}
                  onChange={(breastMinText) => onChange({ breastMinText })}
                />
                <div className="flex flex-wrap gap-1.5">
                  {BREAST_DURATION_PRESETS.map((m) => (
                    <QuickChip
                      key={m}
                      tone="feeding"
                      disabled={disabled}
                      active={currentMin === m}
                      onClick={() => onChange({ breastMinText: String(m) })}
                    >
                      {m} 分钟
                    </QuickChip>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-2">
              {state.milkHint ? <AutoFillHintRow text={state.milkHint} tone="muted" /> : null}
              <MilkAmountControl
                valueText={state.amountMLText}
                disabled={disabled}
                onChange={(nextText) => onChange({ amountMLText: nextText, milkHint: undefined })}
                presets={frequentMilk}
              />
            </div>
          )}
        </div>
      ) : null}

      {state.subtype === 'formula' ? (
        <div className="space-y-2">
          {state.milkHint ? <AutoFillHintRow text={state.milkHint} tone="muted" /> : null}
          <MilkAmountControl
            valueText={state.amountMLText}
            disabled={disabled}
            onChange={(nextText) => onChange({ amountMLText: nextText, milkHint: undefined })}
            presets={frequentMilk}
          />
        </div>
      ) : null}

      {state.subtype === 'solid' ? (
        <div className="space-y-4">
          <Field>
            <FieldLabel htmlFor="solid-food-input">辅食内容</FieldLabel>
            {state.solidAutoFillReason && state.solidFood.trim() ? (
              <AutoFillHintRow
                text={`已按习惯预填 · ${state.solidAutoFillReason}`}
                disabled={disabled}
                clearAriaLabel="清空自动填入的辅食与份量"
                onClear={() => onChange({ solidFood: '', solidAmount: '', solidAutoFillReason: undefined })}
              />
            ) : null}
            <Input
              id="solid-food-input"
              value={state.solidFood}
              disabled={disabled}
              placeholder="例如：高铁米粉、南瓜泥"
              onChange={(event) => {
                const nextFood = event.target.value;
                // 手动输入仅在份量留空且精确命中历史辅食时自动补全，避免覆盖家长刚手填的份量。
                const matched = !state.solidAmount.trim()
                  ? solidPresets.find((item) => item.food === nextFood.trim() && item.amount)
                  : undefined;
                onChange({
                  solidFood: nextFood,
                  solidAutoFillReason: undefined,
                  ...(matched ? { solidAmount: matched.amount } : {}),
                });
              }}
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {solidPresets.map((item) => (
                <QuickChip
                  key={item.food}
                  tone="feeding"
                  disabled={disabled}
                  active={state.solidFood === item.food}
                  onClick={() =>
                    // 主/副联动胶囊切换时同步覆写或清空份量，防止残留上一个辅食的旧份量。
                    onChange({
                      solidFood: item.food,
                      solidAmount: item.amount,
                      solidAutoFillReason: undefined,
                    })
                  }
                >
                  {item.food}
                  {item.amount ? ` · ${item.amount}` : ''}
                </QuickChip>
              ))}
            </div>
          </Field>

          <Field>
            <FieldLabel htmlFor="solid-amount-input">份量（可选）</FieldLabel>
            <Input
              id="solid-amount-input"
              value={state.solidAmount}
              disabled={disabled}
              placeholder="例如：半碗、30 g"
              onChange={(event) => onChange({ solidAmount: event.target.value, solidAutoFillReason: undefined })}
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {SOLID_AMOUNT_PRESETS.map((amt) => (
                <QuickChip
                  key={amt}
                  tone="feeding"
                  disabled={disabled}
                  active={state.solidAmount === amt}
                  onClick={() => onChange({ solidAmount: amt, solidAutoFillReason: undefined })}
                >
                  {amt}
                </QuickChip>
              ))}
            </div>
          </Field>

          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">宝宝接受度（可选）</p>
            <div className="grid grid-cols-3 gap-2">
              {(['like', 'neutral', 'dislike'] as const).map((acc) => (
                <ChoiceCardButton
                  key={acc}
                  tone="feeding"
                  disabled={disabled}
                  active={state.acceptance === acc}
                  onClick={() => onChange({ acceptance: state.acceptance === acc ? '' : acc })}
                >
                  {ACCEPTANCE_LABELS[acc]}
                </ChoiceCardButton>
              ))}
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-border/75 bg-muted/25 p-3">
            <label htmlFor="solid-first-try" className="flex cursor-pointer items-center gap-2.5">
              <Checkbox
                id="solid-first-try"
                checked={state.firstTry}
                onCheckedChange={(checked) => onChange({ firstTry: checked === true })}
              />
              <span className="text-sm font-medium text-foreground">首次尝试该新食材（开启 3 天排敏观察）</span>
            </label>

            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">排敏反应观察（可选）</p>
              <div className="grid grid-cols-3 gap-2">
                {(['none', 'watch', 'allergic'] as const).map((rx) => (
                  <ChoiceCardButton
                    key={rx}
                    tone="feeding"
                    active={state.reaction === rx}
                    onClick={() => onChange({ reaction: state.reaction === rx ? '' : rx })}
                  >
                    {SOLID_REACTION_LABELS[rx]}
                  </ChoiceCardButton>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </FieldGroup>
  );
}
