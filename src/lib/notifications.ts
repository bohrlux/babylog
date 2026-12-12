import { babyApiRequest, useBabyMutation, useBabyQuery } from '@/lib/baby-api';

export type NotificationProvider = 'webhook' | 'bark' | 'ntfy' | 'wecom' | 'feishu';

export interface NotificationChannel {
  id: number;
  name: string;
  provider: NotificationProvider;
  target_url: string;
  has_secret: boolean;
  enabled: boolean;
  notify_reminders: boolean;
  notify_vaccines: boolean;
  feeding_alert_hours: number;
  timezone: string;
  last_status: string;
  last_error: string;
  last_sent_at: string;
  created_at: string;
  updated_at: string;
}

export interface NotificationChannelInput {
  name: string;
  provider: NotificationProvider;
  target_url: string;
  secret: string;
  clear_secret: boolean;
  enabled: boolean;
  notify_reminders: boolean;
  notify_vaccines: boolean;
  feeding_alert_hours: number;
  timezone: string;
}

interface NotificationTestResult {
  delivered: boolean;
  status_text: string;
  sent_at: string;
}

export const NOTIFICATION_PROVIDER_OPTIONS: ReadonlyArray<{
  readonly value: NotificationProvider;
  readonly label: string;
  readonly urlPlaceholder: string;
  readonly secretLabel: string;
}> = [
  {
    value: 'bark',
    label: 'Bark',
    urlPlaceholder: 'https://api.day.app/你的设备密钥',
    secretLabel: '可选 Bearer 密钥',
  },
  {
    value: 'ntfy',
    label: 'ntfy',
    urlPlaceholder: 'https://ntfy.sh/babylog-家庭主题',
    secretLabel: '可选访问令牌（Token）',
  },
  {
    value: 'wecom',
    label: '企业微信机器人',
    urlPlaceholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
    secretLabel: '无需密钥（地址已含 key）',
  },
  {
    value: 'feishu',
    label: '飞书机器人',
    urlPlaceholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
    secretLabel: '可选签名校验密钥（Secret）',
  },
  {
    value: 'webhook',
    label: '通用 Webhook',
    urlPlaceholder: 'https://your-server.example.com/webhook',
    secretLabel: '可选 Bearer 密钥',
  },
];

export const NOTIFICATION_PROVIDER_LABELS: Record<NotificationProvider, string> = {
  webhook: '通用 Webhook',
  bark: 'Bark',
  ntfy: 'ntfy',
  wecom: '企微机器人',
  feishu: '飞书机器人',
};

function notificationQueryKey(babyId: number | null) {
  return ['babies', babyId, 'notifications'] as const;
}

/** 查询当前宝宝的后台推送通道（仅建档者或管理者有权限访问）。 */
export function useNotificationChannelsQuery(enabled = true) {
  return useBabyQuery({
    queryKey: notificationQueryKey,
    queryFn: (babyId, signal) =>
      babyApiRequest<{ channels: NotificationChannel[] }>(babyId, '/notifications', { signal }),
    enabled,
  });
}

/** 创建新的后台推送通道。 */
export function useCreateNotificationChannelMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, input: NotificationChannelInput, client) => {
      const res = await babyApiRequest<{ channel: NotificationChannel }>(babyId, '/notifications', {
        method: 'POST',
        body: input,
      });
      await client.invalidateQueries({ queryKey: notificationQueryKey(babyId) });
      return res.channel;
    },
  });
}

/** 更新既有后台推送通道配置与三态密钥。 */
export function useUpdateNotificationChannelMutation() {
  return useBabyMutation({
    mutationFn: async (
      babyId,
      { id, input }: { readonly id: number; readonly input: NotificationChannelInput },
      client,
    ) => {
      const res = await babyApiRequest<{ channel: NotificationChannel }>(babyId, `/notifications/${id}`, {
        method: 'PUT',
        body: input,
      });
      await client.invalidateQueries({ queryKey: notificationQueryKey(babyId) });
      return res.channel;
    },
  });
}

/** 删除后台推送通道。 */
export function useDeleteNotificationChannelMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, id: number, client) => {
      await babyApiRequest<{ deleted: boolean }>(babyId, `/notifications/${id}`, {
        method: 'DELETE',
      });
      await client.invalidateQueries({ queryKey: notificationQueryKey(babyId) });
    },
  });
}

/** 触发指定通道的单次测试推送并刷新最近投递状态。 */
export function useTestNotificationChannelMutation() {
  return useBabyMutation({
    mutationFn: async (babyId, id: number, client) => {
      const res = await babyApiRequest<NotificationTestResult>(babyId, `/notifications/${id}/test`, {
        method: 'POST',
        body: {},
      });
      await client.invalidateQueries({ queryKey: notificationQueryKey(babyId) });
      return res;
    },
  });
}
