import { useNavigate } from '@tanstack/react-router';
import { AlertCircle, Baby } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { BabyProfileFormFields } from '@/components/baby/baby-profile-form-fields';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import {
  type BabyFormValidationErrors,
  type BabyProfileDraft,
  createBabyProfileDraft,
  MAX_BABIES_PER_USER,
  useActiveBaby,
  useCreateBabyMutation,
  validateBabyProfileForm,
} from '@/lib/baby';
import { formatLocalDateKey } from '@/lib/time';
import { useOverlayStore } from '@/stores/overlays';

interface AddBabyDialogProps {
  readonly open: boolean;
  readonly onOpenChangeComplete?: (open: boolean) => void;
}

/**
 * 全局新增宝宝档案弹窗：挂载在 AppShell 顶层并由 useOverlayStore 驱动，
 * 避免移动端侧边栏 Drawer 收起卸载子树时把已打开的弹窗一并卸载。
 */
export function AddBabyDialog({ open, onOpenChangeComplete }: AddBabyDialogProps) {
  const navigate = useNavigate();
  const closeOverlay = useOverlayStore((state) => state.close);
  const { babies } = useActiveBaby();
  const createBaby = useCreateBabyMutation();
  const currentCount = babies.length;
  const todayStr = formatLocalDateKey(new Date());

  const [draft, setDraft] = useState<BabyProfileDraft>(() => createBabyProfileDraft(null, todayStr));
  const [showOptional, setShowOptional] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<BabyFormValidationErrors>({});
  // 同步防重入锁：POST /api/babies 允许同户重名，防止 React 重渲染前连点创建重复宝宝档案。
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setDraft(createBabyProfileDraft(null, formatLocalDateKey(new Date())));
    setShowOptional(false);
    setSubmitError('');
    setFieldErrors({});
  }, [open]);

  const atLimit = currentCount >= MAX_BABIES_PER_USER;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLockRef.current || createBaby.isPending || atLimit) return;

    const { payload, errors } = validateBabyProfileForm({ ...draft, todayStr });
    if (!payload) {
      if (errors.birthWeight || errors.birthHeight) {
        setShowOptional(true);
      }
      setFieldErrors(errors);
      return;
    }

    submitLockRef.current = true;
    setSubmitError('');
    setFieldErrors({});
    try {
      const created = await createBaby.mutateAsync(payload);
      if (currentCount === 0) {
        toast.success(`欢迎 ${created.nickname}`, '宝宝档案已创建，现在可以开始记录日常了。', {
          timeout: 6000,
          action: {
            label: '前往首页',
            onClick: () => {
              void navigate({ to: '/dashboard' });
            },
          },
        });
      } else {
        toast.success(`已添加 ${created.nickname}`, '已自动切换至新宝宝档案。');
      }
      closeOverlay('add-baby');
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : '添加宝宝失败，请稍后重试。');
    } finally {
      submitLockRef.current = false;
    }
  }

  return (
    <Dialog
      open={open}
      pending={createBaby.isPending}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !createBaby.isPending) closeOverlay('add-baby');
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-xl bg-primary/12 text-primary">
              <Baby className="size-4.5" strokeWidth={1.8} />
            </span>
            <div>
              <DialogTitle>添加宝宝档案</DialogTitle>
              <DialogDescription>
                {currentCount >= MAX_BABIES_PER_USER - 2
                  ? `已添加 ${currentCount} / ${MAX_BABIES_PER_USER} 位宝宝`
                  : '填写基本信息即可开始记录，随时可在设置中修改'}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {atLimit ? (
          <Alert variant="destructive">
            <AlertCircle className="size-4" aria-hidden="true" />
            <AlertTitle>每个账号最多创建 {MAX_BABIES_PER_USER} 个宝宝档案</AlertTitle>
          </Alert>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
            <BabyProfileFormFields
              idPrefix="add-baby"
              draft={draft}
              errors={fieldErrors}
              todayStr={todayStr}
              disabled={createBaby.isPending}
              layout="stacked"
              genderStyle="chips"
              nicknameLabel="宝宝昵称 / 小名"
              nicknamePlaceholder="例如：小汤圆、二宝"
              fieldGroupClassName="gap-3.5"
              optionalCollapsible
              showOptional={showOptional}
              onToggleOptional={() => setShowOptional((v) => !v)}
              onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
              onClearError={(field) => setFieldErrors((prev) => ({ ...prev, [field]: undefined }))}
            />

            {submitError ? (
              <Alert variant="destructive">
                <AlertCircle className="size-4" aria-hidden="true" />
                <AlertTitle>{submitError}</AlertTitle>
              </Alert>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={createBaby.isPending}
                onClick={() => closeOverlay('add-baby')}
              >
                取消
              </Button>
              <Button type="submit" disabled={createBaby.isPending}>
                {createBaby.isPending ? <Spinner className="size-4" aria-hidden="true" role="presentation" /> : null}
                {createBaby.isPending ? '正在创建…' : '确认添加'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
