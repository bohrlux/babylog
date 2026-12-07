import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { DeleteConfirmDialog } from '@/components/delete-confirm-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SegmentedControl } from '@/components/ui/choice-controls';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useActiveBaby } from '@/lib/baby';
import { apiRequest } from '@/lib/http';
import { babiesQueryKey } from '@/lib/query-client';
import { useAuthStore } from '@/stores/auth';

interface Invitation {
  id: number;
  baby_id: number;
  baby_name: string;
  target_name: string;
  role: string;
  expires_at: string;
}
interface Caregiver {
  user_id: number;
  username: string;
  role: string;
}
const roles = [
  { value: 'recorder', label: '可记录' },
  { value: 'viewer', label: '仅查看' },
  { value: 'manager', label: '管理' },
] as const;
const labels: Record<string, string> = { owner: '建档管理者', manager: '管理', recorder: '可记录', viewer: '仅查看' };

/** 收件箱为账号级入口，管理列表仅针对当前宝宝，不共享其他宝宝权限。 */
export function CaregiversSection() {
  const { activeBaby, selectBaby } = useActiveBaby();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const client = useQueryClient();
  const [username, setUsername] = useState(''),
    [role, setRole] = useState<'manager' | 'recorder' | 'viewer'>('recorder'),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const [remove, setRemove] = useState<{ babyId: number; member: Caregiver } | null>(null);
  const lock = useRef(false);
  const canManage = activeBaby?.access_role === 'owner' || activeBaby?.access_role === 'manager';
  const inbox = useQuery({
    queryKey: ['care-invitations', userId],
    queryFn: () => apiRequest<{ invitations: Invitation[] }>('/api/care-invitations'),
    enabled: userId !== null,
    refetchInterval: 30_000,
  });
  const members = useQuery({
    queryKey: ['babies', activeBaby?.id, 'caregivers'],
    queryFn: () => apiRequest<{ caregivers: Caregiver[] }>(`/api/babies/${activeBaby?.id}/caregivers`),
    enabled: !!activeBaby,
  });
  const sent = useQuery({
    queryKey: ['babies', activeBaby?.id, 'invitations'],
    queryFn: () => apiRequest<{ invitations: Invitation[] }>(`/api/babies/${activeBaby?.id}/invitations`),
    enabled: !!activeBaby && canManage,
  });
  async function action(work: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    try {
      await work();
      await Promise.all([
        client.invalidateQueries({ queryKey: ['care-invitations', userId] }),
        client.invalidateQueries({ queryKey: babiesQueryKey(userId) }),
        client.invalidateQueries({ queryKey: ['babies', activeBaby?.id] }),
      ]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '操作未完成');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>照护者与邀请</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted-foreground">
          邀请只针对选中的宝宝；对方需使用自己的账号登录并接受。邀请七天有效。
        </p>
        {message && <Alert>{message}</Alert>}
        {inbox.isError && (
          <Button variant="outline" onClick={() => void inbox.refetch()}>
            邀请加载失败，重试
          </Button>
        )}
        <div className="space-y-2">
          <p className="font-medium">收到的邀请</p>
          {inbox.data?.invitations.length === 0 && <p className="text-sm text-muted-foreground">暂无待处理邀请。</p>}
          {inbox.data?.invitations.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
              <span>
                {item.baby_name} · {labels[item.role]} · {new Date(item.expires_at).toLocaleDateString('zh-CN')}到期
              </span>
              <Button
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    const result = await apiRequest<{ state: string }>(`/api/care-invitations/${item.id}/accept`, {
                      method: 'POST',
                      body: {},
                    });
                    if (result.state === 'accepted') {
                      await client.invalidateQueries({ queryKey: babiesQueryKey(userId) });
                      selectBaby(item.baby_id);
                    }
                    setMessage(
                      result.state === 'revoked'
                        ? '这份邀请对应的权限已被撤回，请重新邀请。'
                        : '已接受，可切换到该宝宝。',
                    );
                  })
                }
              >
                接受邀请
              </Button>
            </div>
          ))}
        </div>
        {activeBaby && (
          <>
            <p className="font-medium">
              {activeBaby.nickname} · 我的权限：{labels[activeBaby.access_role]}
            </p>
            {members.isError && (
              <Button variant="outline" onClick={() => void members.refetch()}>
                照护者加载失败，重试
              </Button>
            )}
            {members.data?.caregivers.map((member) => (
              <div key={member.user_id} className="flex items-center justify-between gap-2">
                <span>
                  {member.username} · {labels[member.role]}
                </span>
                {canManage && member.role !== 'owner' && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setRemove({ babyId: activeBaby.id, member })}
                  >
                    移除
                  </Button>
                )}
              </div>
            ))}
            {canManage && (
              <>
                <form
                  className="space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void action(async () => {
                      await apiRequest(`/api/babies/${activeBaby.id}/invitations`, {
                        method: 'POST',
                        body: { username, role },
                      });
                      setUsername('');
                      setMessage('邀请已创建，请对方登录后在设置中接受。');
                    });
                  }}
                >
                  <fieldset disabled={busy} className="space-y-3">
                    <Field>
                      <FieldLabel htmlFor="caregiver-username">对方账号</FieldLabel>
                      <Input
                        id="caregiver-username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        maxLength={128}
                      />
                    </Field>
                    <SegmentedControl ariaLabel="照护权限" options={roles} value={role} onChange={setRole} />
                    <Button type="submit" disabled={busy || !username.trim()}>
                      邀请照护者
                    </Button>
                  </fieldset>
                </form>
                <p className="text-sm text-muted-foreground">
                  仅查看可查看及导出；可记录可维护照护记录、疫苗、提醒和计时；管理另可编辑档案和管理照护者。删除宝宝仅建档管理者可操作。
                </p>
                {sent.data?.invitations.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {item.target_name} · {labels[item.role]} · 待接受
                    </span>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void action(() =>
                          apiRequest(`/api/babies/${activeBaby.id}/invitations/${item.id}/cancel`, {
                            method: 'POST',
                            body: {},
                          }),
                        )
                      }
                    >
                      取消邀请
                    </Button>
                  </div>
                ))}
              </>
            )}
          </>
        )}
        <DeleteConfirmDialog
          open={remove !== null}
          onOpenChange={(open) => {
            if (!open) setRemove(null);
          }}
          pending={busy}
          title="移除此宝宝的照护权限？"
          description="移除后对方不能再查看或修改此宝宝，未同步内容也不能提交；既有记录会保留。"
          onConfirm={() =>
            action(async () => {
              if (!remove) return;
              await apiRequest(`/api/babies/${remove.babyId}/caregivers/${remove.member.user_id}`, {
                method: 'DELETE',
              });
              setRemove(null);
            })
          }
        />
      </CardContent>
    </Card>
  );
}
