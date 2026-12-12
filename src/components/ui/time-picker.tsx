import { ClockIcon } from 'lucide-react';
import { memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { PickerShell } from '@/components/ui/picker-shell';
import { useIsMobile } from '@/hooks/use-mobile';
import { formatLocalTimeKey, parseLocalTimeKey } from '@/lib/time';
import { cn } from '@/lib/utils';

const HOUR_ITEMS = Array.from({ length: 24 }, (_, value) => ({
  value,
  label: String(value).padStart(2, '0'),
}));

const MINUTE_ITEMS = Array.from({ length: 60 }, (_, value) => ({
  value,
  label: String(value).padStart(2, '0'),
}));

const TIME_OPTION_BASE_CLASS =
  'flex shrink-0 cursor-pointer items-center justify-center rounded-lg text-sm tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50';
const TIME_OPTION_ACTIVE_CLASS = 'bg-primary font-semibold text-primary-foreground';
const TIME_OPTION_IDLE_CLASS = 'text-foreground hover:bg-accent hover:text-accent-foreground';

export interface TimePickerProps {
  readonly id?: string;
  /** 受控时间值，格式为 HH:mm；为空字符串时展示占位提示。 */
  readonly value: string;
  readonly onChange: (nextTime: string) => void;
  /** 值为空时打开面板的默认滚动锚点（HH:mm），仅滚到可视居中而不预选值；缺省时定位到当前本地时分。 */
  readonly defaultScrollTime?: string;
  readonly placeholder?: string;
  readonly size?: 'default' | 'sm';
  readonly clearable?: boolean;
  readonly showNowAction?: boolean;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly ariaLabel?: string;
  /** 移动端底部抽屉标题，缺省时回退到 ariaLabel 或「选择时间」。 */
  readonly drawerTitle?: string;
  readonly className?: string;
}

function readCurrentLocalTime(): { readonly hour: number; readonly minute: number } {
  const now = new Date();
  return { hour: now.getHours(), minute: now.getMinutes() };
}

function computeScrollOffset(container: HTMLDivElement | null): number | null {
  if (!container) return null;
  const targetBtn =
    container.querySelector<HTMLElement>('[data-active="true"]') ??
    container.querySelector<HTMLElement>('[data-scroll-target="true"]');
  if (!targetBtn) return null;
  return Math.max(0, targetBtn.offsetTop - container.clientHeight / 2 + targetBtn.clientHeight / 2);
}

interface TimePickerPanelProps {
  readonly isMobile: boolean;
  readonly open: boolean;
  readonly value: string;
  readonly parsed: { readonly hour: number; readonly minute: number } | undefined;
  readonly defaultScrollTime?: string;
  readonly openedFallbackTime: { readonly hour: number; readonly minute: number };
  readonly clearable: boolean;
  readonly showNowAction: boolean;
  readonly hourListRef: RefObject<HTMLDivElement | null>;
  readonly onChange: (nextTime: string) => void;
  readonly onClose: () => void;
  readonly onClear: () => void;
}

/** 仅在 Base UI Portal 实际挂载时渲染的双列时/分面板，避免关闭态下每次父组件重渲染重建 84 个按钮。 */
function TimePickerPanel({
  isMobile,
  open,
  value,
  parsed,
  defaultScrollTime,
  openedFallbackTime,
  clearable,
  showNowAction,
  hourListRef,
  onChange,
  onClose,
  onClear,
}: TimePickerPanelProps) {
  const minuteListRef = useRef<HTMLDivElement>(null);

  const scrollAnchor = useMemo(
    () => (defaultScrollTime ? parseLocalTimeKey(defaultScrollTime) : undefined) ?? openedFallbackTime,
    [defaultScrollTime, openedFallbackTime],
  );

  // 打开面板或跨断点切换容器时，先批量读取两列目标坐标再统一写入 scrollTop，避免读写交替引发强制同步回流。
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      const hourEl = hourListRef.current;
      const minuteEl = minuteListRef.current;
      const hourOffset = computeScrollOffset(hourEl);
      const minuteOffset = computeScrollOffset(minuteEl);
      if (hourEl && hourOffset !== null) hourEl.scrollTop = hourOffset;
      if (minuteEl && minuteOffset !== null) minuteEl.scrollTop = minuteOffset;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, isMobile, hourListRef]);

  function handleSelectHour(hour: number) {
    const wasEmpty = !parsed;
    const minute = parsed?.minute ?? 0;
    onChange(formatLocalTimeKey(hour, minute));
    if (wasEmpty) {
      window.requestAnimationFrame(() => {
        const minuteEl = minuteListRef.current;
        const offset = computeScrollOffset(minuteEl);
        if (minuteEl && offset !== null) minuteEl.scrollTop = offset;
      });
    }
  }

  function handleSelectMinute(minute: number) {
    const wasEmpty = !parsed;
    const hour = parsed?.hour ?? scrollAnchor.hour;
    onChange(formatLocalTimeKey(hour, minute));
    // 空值先选分钟时沿用上下文锚点小时并补滚小时列，确保自动选中的小时立即可见。
    if (wasEmpty) {
      window.requestAnimationFrame(() => {
        const hourEl = hourListRef.current;
        const offset = computeScrollOffset(hourEl);
        if (hourEl && offset !== null) hourEl.scrollTop = offset;
      });
    }
  }

  function handlePickNow() {
    const now = new Date();
    onChange(formatLocalTimeKey(now.getHours(), now.getMinutes()));
    onClose();
  }

  const rowHeightClass = isMobile ? 'h-10' : 'h-8';
  const columnListClass = isMobile
    ? 'relative flex h-56 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5'
    : 'relative flex h-52 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5';

  return (
    <div className={cn('flex flex-col gap-3', isMobile ? 'w-full max-w-[19.5rem]' : 'w-48')}>
      {/* 标注 data-base-ui-swipe-ignore，防止移动端滚动时/分滚轮被底部 Drawer 下滑关闭手势劫持 */}
      <div
        data-base-ui-swipe-ignore=""
        className="grid w-full grid-cols-2 divide-x divide-border/70 rounded-xl border border-border/75 bg-background/60"
      >
        <fieldset aria-label="小时" className="flex min-w-0 flex-col border-0 p-0">
          <div className="border-b border-border/60 py-1.5 text-center text-xs font-medium text-muted-foreground">
            时
          </div>
          <div ref={hourListRef} className={columnListClass}>
            {HOUR_ITEMS.map(({ value: hour, label }) => {
              const active = parsed?.hour === hour;
              const isScrollTarget = !parsed && scrollAnchor.hour === hour;
              return (
                <button
                  key={hour}
                  type="button"
                  data-active={active ? 'true' : undefined}
                  data-scroll-target={isScrollTarget ? 'true' : undefined}
                  aria-label={`${label} 时`}
                  aria-pressed={active}
                  onClick={() => handleSelectHour(hour)}
                  className={`${TIME_OPTION_BASE_CLASS} ${rowHeightClass} ${active ? TIME_OPTION_ACTIVE_CLASS : TIME_OPTION_IDLE_CLASS}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset aria-label="分钟" className="flex min-w-0 flex-col border-0 p-0">
          <div className="border-b border-border/60 py-1.5 text-center text-xs font-medium text-muted-foreground">
            分
          </div>
          <div ref={minuteListRef} className={columnListClass}>
            {MINUTE_ITEMS.map(({ value: minute, label }) => {
              const active = parsed?.minute === minute;
              const isScrollTarget = !parsed && scrollAnchor.minute === minute;
              return (
                <button
                  key={minute}
                  type="button"
                  data-active={active ? 'true' : undefined}
                  data-scroll-target={isScrollTarget ? 'true' : undefined}
                  aria-label={`${label} 分`}
                  aria-pressed={active}
                  onClick={() => handleSelectMinute(minute)}
                  className={`${TIME_OPTION_BASE_CLASS} ${rowHeightClass} ${active ? TIME_OPTION_ACTIVE_CLASS : TIME_OPTION_IDLE_CLASS}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </fieldset>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2.5">
        <div className="flex items-center gap-1.5">
          {showNowAction ? (
            <Button type="button" variant="secondary" size="sm" onClick={handlePickNow}>
              此刻
            </Button>
          ) : null}
          {clearable && value ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
              onClick={onClear}
            >
              清空
            </Button>
          ) : null}
        </div>
        <Button type="button" size="sm" onClick={onClose}>
          确定
        </Button>
      </div>
    </div>
  );
}

/**
 * 统一跨端时间选择器：
 * 全端统一 24 小时制等宽 HH:mm 展示与双列时/分选择，彻底消除 iOS 12 小时制文案差异与可选时间难清空问题；
 * 桌面端以 Popover 弹出，移动端以 @base-ui/react/drawer 底部抽屉呈现并自动参与嵌套抽屉堆栈。
 */
export const TimePicker = memo(function TimePicker({
  id,
  value,
  onChange,
  defaultScrollTime,
  placeholder = '选择时间',
  size = 'default',
  clearable = false,
  showNowAction = true,
  disabled = false,
  invalid = false,
  ariaLabel,
  drawerTitle,
  className,
}: TimePickerProps) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [openedFallbackTime, setOpenedFallbackTime] = useState(readCurrentLocalTime);
  const hourListRef = useRef<HTMLDivElement>(null);

  const parsed = useMemo(() => parseLocalTimeKey(value), [value]);
  const showInlineClear = clearable && Boolean(value) && !disabled;
  const displayText = parsed ? value : placeholder;

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setOpenedFallbackTime(readCurrentLocalTime());
    }
    setOpen(nextOpen);
  }, []);

  const handleClose = useCallback(() => setOpen(false), []);

  const handleClear = useCallback(() => {
    onChange('');
    setOpen(false);
  }, [onChange]);

  const resolvePopoverInitialFocus = useCallback(() => {
    return (
      hourListRef.current?.querySelector<HTMLElement>('[data-active="true"]') ??
      hourListRef.current?.querySelector<HTMLElement>('[data-scroll-target="true"]') ??
      true
    );
  }, []);

  return (
    <PickerShell
      id={id}
      isMobile={isMobile}
      open={open}
      onOpenChange={handleOpenChange}
      disabled={disabled}
      invalid={invalid}
      size={size}
      displayText={displayText}
      hasValue={Boolean(parsed)}
      ariaLabel={ariaLabel}
      drawerTitle={drawerTitle ?? ariaLabel ?? '选择时间'}
      closeAriaLabel="关闭时间选择"
      clearAriaLabel="清除时间"
      showInlineClear={showInlineClear}
      onClear={handleClear}
      trailingIcon={
        <ClockIcon
          aria-hidden="true"
          className={cn('shrink-0 text-muted-foreground', size === 'sm' ? 'size-3.5' : 'size-4')}
        />
      }
      popoverInitialFocus={resolvePopoverInitialFocus}
      focusMobileCloseButton
      className={className}
    >
      <TimePickerPanel
        isMobile={isMobile}
        open={open}
        value={value}
        parsed={parsed}
        defaultScrollTime={defaultScrollTime}
        openedFallbackTime={openedFallbackTime}
        clearable={clearable}
        showNowAction={showNowAction}
        hourListRef={hourListRef}
        onChange={onChange}
        onClose={handleClose}
        onClear={handleClear}
      />
    </PickerShell>
  );
});
