import { BellRing, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { DeleteConfirmDialog } from '@/components/delete-confirm-dialog';
import { EntityDrawer } from '@/components/entity-drawer';
import { PasswordInput } from '@/components/password-input';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceCardButton } from '@/components/ui/choice-controls';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { useActiveBaby } from '@/lib/baby';
import {
  NOTIFICATION_PROVIDER_LABELS,
  NOTIFICATION_PROVIDER_OPTIONS,
  type NotificationChannel,
  type NotificationChannelInput,
  type NotificationProvider,
  useCreateNotificationChannelMutation,
  useDeleteNotificationChannelMutation,
  useNotificationChannelsQuery,
  useTestNotificationChannelMutation,
  useUpdateNotificationChannelMutation,
} from '@/lib/notifications';
import { formatLocalDateTimeShort, getBrowserTimeZone } from '@/lib/time';

interface ChannelDraft {
  readonly id?: number;
  readonly hasSecret: boolean;
  readonly name: string;
  readonly provider: NotificationProvider;
  readonly target_url: string;
  readonly secret: string;
  readonly clear_secret: boolean;
  readonly enabled: boolean;
  readonly notify_reminders: boolean;
  readonly notify_vaccines: boolean;
  readonly feeding_alert_hours: string;
  readonly timezone: string;
}

function createEmptyDraft(): ChannelDraft {
  return {
    hasSecret: false,
    name: '',
    provider: 'bark',
    target_url: '',
    secret: '',
    clear_secret: false,
    enabled: true,
    notify_reminders: true,
    notify_vaccines: true,
    feeding_alert_hours: '0',
    timezone: getBrowserTimeZone(),
  };
}

function draftFromChannel(ch: NotificationChannel): ChannelDraft {
  return {
    id: ch.id,
    hasSecret: ch.has_secret,
    name: ch.name,
    provider: ch.provider,
    target_url: ch.target_url,
    secret: '',
    clear_secret: false,
    enabled: ch.enabled,
    notify_reminders: ch.notify_reminders,
    notify_vaccines: ch.notify_vaccines,
    feeding_alert_hours: String(ch.feeding_alert_hours),
    timezone: ch.timezone,
  };
}

/** 宝宝级后台推送通知设置区块：仅建档者与管理者可查看、配置与测试推送通道。 */
export function SettingsNotificationsSection() {
  const { activeBaby } = useActiveBaby();
  const canManage = activeBaby?.access_role === 'owner' || activeBaby?.access_role === 'manager';

  const channelsQuery = useNotificationChannelsQuery(Boolean(activeBaby) && canManage);
  const createMutation = useCreateNotificationChannelMutation();
  const updateMutation = useUpdateNotificationChannelMutation();
  const deleteMutation = useDeleteNotificationChannelMutation();
  const testMutation = useTestNotificationChannelMutation();

  const [draft, setDraft] = useState<ChannelDraft | null>(null);
  const [secretVisible, setSecretVisible] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleting, setDeleting] = useState<NotificationChannel | null>(null);
  const [testingId, setTestingId] = useState<number | null>(null);
  const actionLockRef = useRef(false);

  useEffect(() => {
    setDraft(null);
    setDeleting(null);
    setFormError('');
    setSecretVisible(false);
  }, [activeBaby?.id, canManage]);

  const saving = createMutation.isPending || updateMutation.isPending;

  function openCreate() {
    setFormError('');
    setSecretVisible(false);
    setDraft(createEmptyDraft());
  }

  function openEdit(ch: NotificationChannel) {
    setFormError('');
    setSecretVisible(false);
    setDraft(draftFromChannel(ch));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving || actionLockRef.current) return;

    const trimmedName = draft.name.trim();
    const trimmedURL = draft.target_url.trim();
    if (!trimmedName) {
      setFormError('请填写通道名称');
      return;
    }
    if (!trimmedURL) {
      setFormError('请填写推送地址');
      return;
    }
    if (!/^\d+$/.test(draft.feeding_alert_hours.trim())) {
      setFormError('喂养超时提醒小时数须为 0 至 24 的整数');
      return;
    }
    const feedingHours = Number(draft.feeding_alert_hours.trim());
    if (feedingHours < 0 || feedingHours > 24) {
      setFormError('喂养超时提醒小时数须在 0 至 24 之间');
      return;
    }

    const input: NotificationChannelInput = {
      name: trimmedName,
      provider: draft.provider,
      target_url: trimmedURL,
      secret: draft.secret.trim(),
      clear_secret: draft.clear_secret,
      enabled: draft.enabled,
      notify_reminders: draft.notify_reminders,
      notify_vaccines: draft.notify_vaccines,
      feeding_alert_hours: feedingHours,
      timezone: draft.timezone.trim() || getBrowserTimeZone(),
    };

    actionLockRef.current = true;
    setFormError('');
    try {
      if (draft.id) {
        await updateMutation.mutateAsync({ id: draft.id, input });
        toast.success('推送通道已更新');
      } else {
        await createMutation.mutateAsync(input);
        toast.success('推送通道已添加');
      }
      setDraft(null);
      setSecretVisible(false);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : '保存失败，请重试');
    } finally {
      actionLockRef.current = false;
    }
  }

  async function handleTestSend(ch: NotificationChannel) {
    if (testingId !== null || actionLockRef.current) return;
    actionLockRef.current = true;
    setTestingId(ch.id);
    try {
      const result = await testMutation.mutateAsync(ch.id);
      if (result.delivered) {
        toast.success(result.status_text, `发送于 ${formatLocalDateTimeShort(result.sent_at)}`);
      } else {
        toast.error('测试推送未送达', `${result.status_text}（${formatLocalDateTimeShort(result.sent_at)}）`);
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '测试推送请求失败');
    } finally {
      actionLockRef.current = false;
      setTestingId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deleting || deleteMutation.isPending || actionLockRef.current) return;
    actionLockRef.current = true;
    try {
      await deleteMutation.mutateAsync(deleting.id);
      toast.success('推送通道已删除');
      setDeleting(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '删除失败，请重试');
    } finally {
      actionLockRef.current = false;
    }
  }

  if (!activeBaby) {
    return null;
  }

  const providerMeta =
    NOTIFICATION_PROVIDER_OPTIONS.find((opt) => opt.value === (draft?.provider ?? 'bark')) ??
    NOTIFICATION_PROVIDER_OPTIONS[0];
  const channels = channelsQuery.data?.channels ?? [];

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <BellRing className="size-4 text-primary" strokeWidth={1.8} />
              <span>后台推送通知（{activeBaby.nickname}）</span>
            </CardTitle>
            <CardDescription>
              支持 Bark、ntfy、企业微信/飞书机器人与通用 Webhook，在关闭应用后接收提醒、疫苗和喂养间隔推送。
            </CardDescription>
          </div>
          {canManage ? (
            <Button size="sm" variant="outline" onClick={openCreate}>
              <Plus className="size-4" />
              添加推送通道
            </Button>
          ) : null}
        </CardHeader>

        <CardContent className="space-y-3">
          {!canManage ? (
            <p className="text-sm text-muted-foreground">
              仅宝宝建档者或管理者可查看与配置后台推送通道，避免暴露私人推送链接与密钥。
            </p>
          ) : channelsQuery.isLoading ? (
            <p className="text-sm text-muted-foreground">正在加载推送通道…</p>
          ) : channelsQuery.isError ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive-soft/20 px-3.5 py-3">
              <span className="text-sm text-destructive-soft-foreground">
                {channelsQuery.error instanceof Error ? channelsQuery.error.message : '加载推送通道失败'}
              </span>
              <Button size="sm" variant="outline" onClick={() => void channelsQuery.refetch()}>
                重试
              </Button>
            </div>
          ) : channels.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/80 bg-muted/20 px-4 py-5 text-sm text-muted-foreground">
              暂未配置后台推送通道。点击右上角「添加推送通道」，即可把照护提醒、疫苗临期和喂养超时推送到手机。
            </p>
          ) : (
            <div className="space-y-2.5">
              {channels.map((ch) => {
                const triggerParts: string[] = [];
                if (ch.notify_reminders) triggerParts.push('照护提醒');
                if (ch.notify_vaccines) triggerParts.push('疫苗关注');
                if (ch.feeding_alert_hours > 0) triggerParts.push(`超 ${ch.feeding_alert_hours}h 未喂奶`);
                const isTesting = testingId === ch.id;
                const statusBadge =
                  ch.last_status === 'success' ? '已送达' : ch.last_status === 'failed' ? '上次失败' : '尚未测试';
                return (
                  <div
                    key={ch.id}
                    className="flex flex-col gap-3 rounded-2xl border border-border/75 bg-background/80 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-foreground">{ch.name}</span>
                        <Badge variant="outline">{NOTIFICATION_PROVIDER_LABELS[ch.provider]}</Badge>
                        <Badge variant={ch.enabled ? 'secondary' : 'outline'}>{ch.enabled ? '已启用' : '已暂停'}</Badge>
                        {ch.has_secret ? <Badge variant="outline">已设密钥</Badge> : null}
                      </div>
                      <p className="truncate text-xs text-muted-foreground">{ch.target_url}</p>
                      <p className="text-xs text-muted-foreground">
                        触发项：{triggerParts.length > 0 ? triggerParts.join(' · ') : '仅手动测试'} · 时区 {ch.timezone}
                      </p>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        状态：{statusBadge}
                        {ch.last_sent_at ? `（${formatLocalDateTimeShort(ch.last_sent_at)}）` : ''}
                        {ch.last_error ? ` · ${ch.last_error}` : ''}
                        {' · '}更新于 {formatLocalDateTimeShort(ch.updated_at || ch.created_at)}
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={testingId !== null}
                        onClick={() => void handleTestSend(ch)}
                      >
                        {isTesting ? (
                          <Spinner className="size-3.5" aria-hidden="true" role="presentation" />
                        ) : (
                          <Send className="size-3.5" />
                        )}
                        {isTesting ? '发送中…' : '测试推送'}
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`编辑推送通道 ${ch.name}`}
                        onClick={() => openEdit(ch)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`删除推送通道 ${ch.name}`}
                        onClick={() => setDeleting(ch)}
                        className="text-muted-foreground hover:bg-destructive-soft/70 hover:text-destructive"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <EntityDrawer
        open={draft !== null}
        pending={saving}
        onOpenChange={(next) => {
          if (!next && !saving) {
            setDraft(null);
            setSecretVisible(false);
          }
        }}
        title={draft?.id ? '编辑推送通道' : '添加推送通道'}
        description="推送请求仅由你的家庭服务器直接发出，密钥仅保存在本地数据库且不向前端回显。"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={() => setDraft(null)}>
              取消
            </Button>
            <Button type="submit" form="notification-channel-form" disabled={saving}>
              {saving ? <Spinner className="size-4" aria-hidden="true" role="presentation" /> : null}
              {saving ? '保存中…' : '保存通道'}
            </Button>
          </div>
        }
      >
        {draft ? (
          <form id="notification-channel-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {formError ? <Alert variant="destructive">{formError}</Alert> : null}

            <Field>
              <FieldLabel htmlFor="notif-channel-name">通道名称</FieldLabel>
              <Input
                id="notif-channel-name"
                value={draft.name}
                disabled={saving}
                maxLength={60}
                placeholder="例如：爸爸的 Bark / 家庭飞书群"
                onChange={(e) => setDraft((prev) => (prev ? { ...prev, name: e.target.value } : null))}
              />
            </Field>

            <Field>
              <FieldLabel>推送方式</FieldLabel>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {NOTIFICATION_PROVIDER_OPTIONS.map((opt) => (
                  <ChoiceCardButton
                    key={opt.value}
                    active={draft.provider === opt.value}
                    disabled={saving}
                    onClick={() => setDraft((prev) => (prev ? { ...prev, provider: opt.value } : null))}
                  >
                    {opt.label}
                  </ChoiceCardButton>
                ))}
              </div>
            </Field>

            <Field>
              <FieldLabel htmlFor="notif-channel-url">推送地址（URL）</FieldLabel>
              <Input
                id="notif-channel-url"
                value={draft.target_url}
                disabled={saving}
                maxLength={512}
                placeholder={providerMeta.urlPlaceholder}
                onChange={(e) => setDraft((prev) => (prev ? { ...prev, target_url: e.target.value } : null))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="notif-channel-secret">
                {providerMeta.secretLabel}
                {draft.hasSecret && !draft.clear_secret ? '（已配置，留空保持不变）' : ''}
              </FieldLabel>
              <PasswordInput
                id="notif-channel-secret"
                value={draft.secret}
                disabled={saving || draft.clear_secret}
                maxLength={256}
                placeholder={draft.hasSecret ? '留空保留原密钥，或输入新密钥覆盖' : '可选'}
                toggleLabel="密钥"
                visible={secretVisible}
                onVisibleChange={setSecretVisible}
                onChange={(e) =>
                  setDraft((prev) => (prev ? { ...prev, secret: e.target.value, clear_secret: false } : null))
                }
              />
              {draft.id && draft.hasSecret ? (
                <label
                  htmlFor="notif-clear-secret"
                  className="mt-1.5 inline-flex items-center gap-2 text-xs text-muted-foreground"
                >
                  <Checkbox
                    id="notif-clear-secret"
                    checked={draft.clear_secret}
                    disabled={saving}
                    onCheckedChange={(checked) =>
                      setDraft((prev) =>
                        prev ? { ...prev, clear_secret: Boolean(checked), secret: checked ? '' : prev.secret } : null,
                      )
                    }
                  />
                  <span>清空已保存的密钥</span>
                </label>
              ) : null}
            </Field>

            <div className="space-y-2.5 rounded-xl border border-border/75 bg-muted/20 p-3">
              <label htmlFor="notif-enabled" className="flex items-center gap-2.5 text-sm">
                <Checkbox
                  id="notif-enabled"
                  checked={draft.enabled}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => (prev ? { ...prev, enabled: Boolean(checked) } : null))
                  }
                />
                <span>启用此推送通道</span>
              </label>
              <label htmlFor="notif-reminders" className="flex items-center gap-2.5 text-sm">
                <Checkbox
                  id="notif-reminders"
                  checked={draft.notify_reminders}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => (prev ? { ...prev, notify_reminders: Boolean(checked) } : null))
                  }
                />
                <span>照护提醒到期推送（用药 / 儿保 / 自定义）</span>
              </label>
              <label htmlFor="notif-vaccines" className="flex items-center gap-2.5 text-sm">
                <Checkbox
                  id="notif-vaccines"
                  checked={draft.notify_vaccines}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => (prev ? { ...prev, notify_vaccines: Boolean(checked) } : null))
                  }
                />
                <span>疫苗临期 / 逾期提醒（每天 09:00 后播报一次）</span>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="notif-feeding-hours">喂养超时提醒（小时，0 关闭）</FieldLabel>
                <Input
                  id="notif-feeding-hours"
                  inputMode="numeric"
                  value={draft.feeding_alert_hours}
                  disabled={saving}
                  onChange={(e) => setDraft((prev) => (prev ? { ...prev, feeding_alert_hours: e.target.value } : null))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="notif-timezone">所在时区</FieldLabel>
                <Input
                  id="notif-timezone"
                  value={draft.timezone}
                  disabled={saving}
                  onChange={(e) => setDraft((prev) => (prev ? { ...prev, timezone: e.target.value } : null))}
                />
              </Field>
            </div>
          </form>
        ) : null}
      </EntityDrawer>

      <DeleteConfirmDialog
        open={deleting !== null}
        pending={deleteMutation.isPending}
        onOpenChange={(next) => {
          if (!next && !deleteMutation.isPending) setDeleting(null);
        }}
        title="确认删除推送通道？"
        description={deleting ? `将删除「${deleting.name}」，之后不再向该通道发送后台提醒。` : ''}
        confirmLabel={deleteMutation.isPending ? '正在删除…' : '确认删除'}
        onConfirm={handleConfirmDelete}
      />
    </>
  );
}
