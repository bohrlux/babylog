import { AlertTriangle } from 'lucide-react';
import { memo, useMemo } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { RECORD_CATEGORY_META } from '@/lib/categories';
import { type EntryGuardWarning, formatEntryGuardWarning, resolveEntryGuardDialogTitle } from '@/lib/entry-guard';
import { cn } from '@/lib/utils';

interface EntryGuardDialogProps {
  readonly open: boolean;
  readonly warnings: readonly EntryGuardWarning[];
  readonly pending?: boolean;
  readonly cancelLabel?: string;
  readonly confirmLabel?: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void | Promise<void>;
}

/**
 * 日常记录 Entry Guard 统一软确认弹窗：
 * 面向快记、批量补录与一键直记三端复用，一次汇总展示单次提交的全部疑似重复、睡眠重叠与数值离群提醒，
 * pending 期间锁定一切关闭动作，避免强提落库中途丢失状态反馈。
 */
export const EntryGuardDialog = memo(function EntryGuardDialog({
  open,
  warnings,
  pending = false,
  cancelLabel = '返回修改',
  confirmLabel = '仍要保存',
  onCancel,
  onConfirm,
}: EntryGuardDialogProps) {
  const formatted = useMemo(
    () => (warnings.length > 0 ? warnings.map((warning, index) => formatEntryGuardWarning(warning, index)) : []),
    [warnings],
  );
  const title = useMemo(() => resolveEntryGuardDialogTitle(warnings), [warnings]);

  return (
    <AlertDialog open={open} onOpenChange={(next) => (!next && !pending ? onCancel() : undefined)}>
      <AlertDialogContent className="max-w-md">
        <AlertDialogHeader>
          <div className="flex items-start gap-2.5">
            <span
              className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-warning-soft text-warning-soft-foreground"
              aria-hidden="true"
            >
              <AlertTriangle className="size-4" strokeWidth={1.8} />
            </span>
            <div className="min-w-0 space-y-1">
              <AlertDialogTitle>{title}</AlertDialogTitle>
              <AlertDialogDescription>
                如属于补喂、复测或确认无误的真实情况，可直接点击「{confirmLabel}」。
              </AlertDialogDescription>
            </div>
          </div>
        </AlertDialogHeader>

        {formatted.length > 0 ? (
          <ul className="flex max-h-[50dvh] flex-col gap-2.5 overflow-y-auto pr-0.5">
            {formatted.map((item) => {
              const meta = RECORD_CATEGORY_META[item.category];
              return (
                <li
                  key={item.key}
                  className="space-y-1.5 rounded-xl border border-warning/35 bg-warning-soft/35 p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary" className={cn('px-2 py-0.5 text-xs font-medium', meta.softClass)}>
                      {meta.shortLabel}
                    </Badge>
                    <Badge
                      variant="secondary"
                      className="bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-soft-foreground"
                    >
                      {item.kindLabel}
                    </Badge>
                    <span className="font-medium text-foreground tabular-nums">{item.itemLabel}</span>
                  </div>

                  <div className="space-y-1 text-[13px] leading-relaxed text-foreground/90 tabular-nums">
                    {item.lines.map((line) => (
                      <p key={line.key}>{line.text}</p>
                    ))}
                  </div>

                  {item.footerNote ? (
                    <p className="text-xs leading-relaxed text-muted-foreground tabular-nums">{item.footerNote}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={() => void onConfirm()}>
            {pending ? <Spinner className="size-3.5" aria-hidden="true" role="presentation" /> : null}
            {pending ? '保存中…' : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
});
