import { useNavigate } from '@tanstack/react-router';
import { AlertCircle, Baby, PlusIcon, RotateCcw, SaveIcon, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { BabyProfileFormFields } from '@/components/baby/baby-profile-form-fields';
import { DeleteConfirmDialog } from '@/components/delete-confirm-dialog';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { QuickChip } from '@/components/ui/choice-controls';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import {
  type BabyFormValidationErrors,
  type BabyProfileDraft,
  createBabyProfileDraft,
  isBabyProfileDraftDirty,
  MAX_BABIES_PER_USER,
  useActiveBaby,
  useDeleteBabyMutation,
  useUpdateBabyMutation,
  validateBabyProfileForm,
} from '@/lib/baby';
import { formatBabyAge, formatLocalDateKey } from '@/lib/time';
import { useOverlayStore } from '@/stores/overlays';

/**
 * 设置页宝宝档案管理区块：承载多宝宝切换、未保存修改拦截、档案编辑保存与硬删除二次确认。
 */
export function SettingsBabySection() {
  const navigate = useNavigate();
  const { babies, activeBaby: baby, selectBaby } = useActiveBaby();
  const canManage = baby?.access_role === 'owner' || baby?.access_role === 'manager';
  const openAddBaby = useOverlayStore((state) => state.openAddBaby);
  const updateBaby = useUpdateBabyMutation();
  const deleteBaby = useDeleteBabyMutation();

  const todayStr = formatLocalDateKey(new Date());
  const [draft, setDraft] = useState<BabyProfileDraft>(() => createBabyProfileDraft(baby, todayStr));
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<BabyFormValidationErrors>({});

  // 切娃未保存确认 & 删除宝宝确认弹窗（保留来源与目标快照，避免退场动画文案闪烁）
  const [switchConfirmOpen, setSwitchConfirmOpen] = useState(false);
  const [pendingSwitchBaby, setPendingSwitchBaby] = useState<{
    id: number;
    nickname: string;
    fromNickname: string;
  } | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; nickname: string } | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [deleteError, setDeleteError] = useState('');

  const serverBabyKey = baby ? `${baby.id}:${baby.updated_at}` : null;
  const isDirty = Boolean(baby && hydratedKey === serverBabyKey && isBabyProfileDraftDirty(draft, baby));

  // 仅在切换宝宝或服务端档案版本更新（serverBabyKey 变化）时同步表单，避免把字段改回原值时误清校验提示。
  useEffect(() => {
    if (!baby || !serverBabyKey) {
      setHydratedKey(null);
      return;
    }
    if (hydratedKey === serverBabyKey) return;
    setDraft(createBabyProfileDraft(baby));
    setHydratedKey(serverBabyKey);
    setFieldErrors({});
  }, [baby, serverBabyKey, hydratedKey]);

  function handleResetBabyDraft() {
    if (!baby) return;
    setDraft(createBabyProfileDraft(baby));
    setFieldErrors({});
  }

  async function handleSaveBaby(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!baby || !canManage || updateBaby.isPending) return;

    const { payload, errors } = validateBabyProfileForm({ ...draft, todayStr });
    if (!payload) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    try {
      const updated = await updateBaby.mutateAsync({ babyId: baby.id, input: payload });
      setDraft(createBabyProfileDraft(updated));
      toast.success('宝宝档案已更新');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '保存失败，请稍后重试');
    }
  }

  function handleOpenDeleteDialog() {
    if (!baby) return;
    setDeleteTarget({ id: baby.id, nickname: baby.nickname });
    setDeleteConfirmInput('');
    setDeleteError('');
    setDeleteDialogOpen(true);
  }

  async function handleConfirmDeleteBaby(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deleteTarget || deleteBaby.isPending) return;
    if (deleteConfirmInput !== deleteTarget.nickname) return;

    const isLastBaby = babies.length <= 1;
    const deletedNickname = deleteTarget.nickname;
    setDeleteError('');
    try {
      await deleteBaby.mutateAsync(deleteTarget.id);
      setDeleteDialogOpen(false);
      setDeleteConfirmInput('');
      toast.success(`已永久删除「${deletedNickname}」的档案`);
      if (isLastBaby) {
        await navigate({ to: '/onboarding', replace: true });
      }
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : '删除失败，请稍后重试。');
    }
  }

  const ageInfo = baby ? formatBabyAge(baby.birth_date) : null;
  const atBabyLimit = babies.length >= MAX_BABIES_PER_USER;

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="flex size-8 items-center justify-center rounded-xl bg-primary/12 text-primary">
                <Baby className="size-4.5" strokeWidth={1.8} />
              </span>
              <div className="flex items-center gap-2">
                <CardTitle>宝宝档案</CardTitle>
                {babies.length > 1 ? (
                  <Badge variant="secondary" className="font-normal tabular-nums">
                    {babies.length} 位宝宝
                  </Badge>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {ageInfo ? (
                <Badge variant="secondary" className="hidden font-normal sm:inline-flex">
                  {ageInfo.daysLabel} · {ageInfo.ageLabel}
                </Badge>
              ) : null}
              <Button type="button" variant="outline" size="sm" disabled={atBabyLimit} onClick={() => openAddBaby()}>
                <PlusIcon className="size-3.5" />
                {atBabyLimit ? '已达上限' : '添加宝宝'}
              </Button>
            </div>
          </div>

          {babies.length > 1 ? (
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {babies.map((item) => {
                const selected = item.id === baby?.id;
                return (
                  <QuickChip
                    key={item.id}
                    variant="outline"
                    active={selected}
                    disabled={updateBaby.isPending}
                    onClick={() => {
                      if (selected) return;
                      if (isDirty) {
                        setPendingSwitchBaby({
                          id: item.id,
                          nickname: item.nickname,
                          fromNickname: baby?.nickname ?? '',
                        });
                        setSwitchConfirmOpen(true);
                        return;
                      }
                      selectBaby(item.id);
                    }}
                    className="h-8 gap-1.5 px-3 text-xs"
                  >
                    <span>{item.nickname}</span>
                  </QuickChip>
                );
              })}
            </div>
          ) : null}
        </CardHeader>

        <CardContent>
          {baby ? (
            <form onSubmit={handleSaveBaby} noValidate className="space-y-4">
              <BabyProfileFormFields
                idPrefix="settings-baby"
                draft={draft}
                errors={fieldErrors}
                todayStr={todayStr}
                disabled={updateBaby.isPending || !canManage}
                layout="grid"
                genderStyle="chips"
                nicknameLabel="宝宝昵称"
                showDefaultClinic
                showCareThresholds
                onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
                onClearError={(field) => setFieldErrors((prev) => ({ ...prev, [field]: undefined }))}
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-h-5">
                  {isDirty ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning-soft-foreground">
                      <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
                      有未保存的档案修改
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  {isDirty ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={updateBaby.isPending}
                      onClick={handleResetBabyDraft}
                    >
                      <RotateCcw className="size-3.5" />
                      还原
                    </Button>
                  ) : null}
                  <Button type="submit" disabled={updateBaby.isPending || !canManage}>
                    {updateBaby.isPending ? (
                      <Spinner className="size-4" aria-hidden="true" role="presentation" />
                    ) : (
                      <SaveIcon className="size-4" />
                    )}
                    {updateBaby.isPending ? '保存中…' : '保存档案'}
                  </Button>
                </div>
              </div>

              {baby.access_role === 'owner' && (
                <>
                  <Separator className="my-2" />
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/25 bg-destructive-soft/35 p-4">
                    <div className="space-y-0.5">
                      <p className="text-sm font-medium text-foreground">删除「{baby.nickname}」的档案</p>
                      <p className="text-xs text-muted-foreground">
                        将永久删除该宝宝的全部喂养、睡眠、护理、健康、生长与疫苗记录，无法恢复。
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={updateBaby.isPending}
                      onClick={handleOpenDeleteDialog}
                    >
                      <Trash2 className="size-3.5" />
                      删除宝宝档案
                    </Button>
                  </div>
                </>
              )}
            </form>
          ) : (
            <div className="flex flex-col items-start justify-between gap-3 rounded-2xl border border-dashed border-border/80 bg-muted/25 p-5 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">当前账号尚未创建宝宝档案</p>
                <p className="text-xs text-muted-foreground">创建宝宝档案后即可开始记录喂养、睡眠、成长与疫苗接种。</p>
              </div>
              <Button type="button" onClick={() => openAddBaby()}>
                <PlusIcon className="size-4" />
                创建宝宝档案
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <DeleteConfirmDialog
        open={switchConfirmOpen}
        onOpenChange={setSwitchConfirmOpen}
        title="放弃当前未保存的修改？"
        description={`你对「${pendingSwitchBaby?.fromNickname ?? ''}」的修改尚未保存，切换至「${pendingSwitchBaby?.nickname ?? ''}」后将丢失这些修改。`}
        confirmLabel="放弃并切换"
        destructive={false}
        onConfirm={() => {
          if (pendingSwitchBaby) {
            selectBaby(pendingSwitchBaby.id);
          }
          setSwitchConfirmOpen(false);
        }}
      />

      {/* 硬删除宝宝档案：要求准确输入宝宝昵称后方可确认 */}
      <Dialog open={deleteDialogOpen} pending={deleteBaby.isPending} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>永久删除「{deleteTarget?.nickname ?? ''}」？</DialogTitle>
            <DialogDescription>
              此操作将永久删除该宝宝的档案以及全部喂养、睡眠、护理、健康、生长与疫苗接种记录，无法撤回。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleConfirmDeleteBaby} noValidate className="flex flex-col gap-4">
            <Field>
              <FieldLabel htmlFor="delete-baby-confirm-input">
                请输入宝宝昵称 <span className="font-semibold text-foreground">{deleteTarget?.nickname ?? ''}</span>{' '}
                以确认删除
              </FieldLabel>
              <Input
                id="delete-baby-confirm-input"
                value={deleteConfirmInput}
                disabled={deleteBaby.isPending}
                placeholder={deleteTarget?.nickname ?? ''}
                autoComplete="off"
                onChange={(event) => {
                  setDeleteConfirmInput(event.target.value);
                  setDeleteError('');
                }}
              />
            </Field>

            {deleteError ? (
              <Alert variant="destructive">
                <AlertCircle className="size-4" aria-hidden="true" />
                <AlertTitle>{deleteError}</AlertTitle>
              </Alert>
            ) : null}

            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={deleteBaby.isPending}
                onClick={() => setDeleteDialogOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={deleteBaby.isPending || !deleteTarget || deleteConfirmInput !== deleteTarget.nickname}
              >
                {deleteBaby.isPending ? (
                  <Spinner className="size-4" aria-hidden="true" role="presentation" />
                ) : (
                  <Trash2 className="size-4" />
                )}
                {deleteBaby.isPending ? '正在删除…' : '永久删除'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
