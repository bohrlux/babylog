import { Milk, PencilIcon, PlusIcon, Snowflake, ThermometerSnowflake, Trash2Icon } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { DateTimeInputRow } from '@/components/date-time-input-row';
import { DeleteConfirmDialog } from '@/components/delete-confirm-dialog';
import { EntityDrawer } from '@/components/entity-drawer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceCardButton, QuickChip } from '@/components/ui/choice-controls';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { useActiveBaby } from '@/lib/baby';
import {
  MILK_STATUS_LABELS,
  MILK_STORAGE_LABELS,
  type MilkStashBag,
  type MilkStashFilterStatus,
  type MilkStashStorage,
  useConsumeMilkStashMutation,
  useCreateMilkStashMutation,
  useDeleteMilkStashMutation,
  useMilkStashQuery,
  useUpdateMilkStashMutation,
} from '@/lib/milk-stash';
import { parseStrictInt } from '@/lib/number';
import {
  combineLocalDateTimeToISO,
  formatLocalDateKey,
  formatLocalDateTimeShort,
  splitLocalDateTime,
} from '@/lib/time';

const STATUS_TABS: ReadonlyArray<{ value: MilkStashFilterStatus; label: string }> = [
  { value: 'active', label: '库存中（先吸先用）' },
  { value: 'consumed', label: '已消耗' },
  { value: 'all', label: '全部' },
];

function bagSideDetail(bag: MilkStashBag): string {
  if (bag.left_ml > 0 || bag.right_ml > 0) {
    return `左 ${bag.left_ml} ml + 右 ${bag.right_ml} ml`;
  }
  return '总奶量录入';
}

/** 吸奶记录与冷藏/冷冻母乳库存管理卡片，支持 FIFO 临期提醒与一键消耗联动瓶喂。 */
export function MilkStashSection() {
  const { activeBaby } = useActiveBaby();
  const canWrite = Boolean(activeBaby && activeBaby.access_role !== 'viewer');

  const [filter, setFilter] = useState<MilkStashFilterStatus>('active');
  const query = useMilkStashQuery(filter);
  const createMutation = useCreateMilkStashMutation();
  const updateMutation = useUpdateMilkStashMutation();
  const consumeMutation = useConsumeMilkStashMutation();
  const deleteMutation = useDeleteMilkStashMutation();

  // 吸奶录入/编辑抽屉状态
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingBag, setEditingBag] = useState<MilkStashBag | null>(null);
  const [dateStr, setDateStr] = useState(() => splitLocalDateTime(new Date()).date);
  const [timeStr, setTimeStr] = useState(() => splitLocalDateTime(new Date()).time);
  const [leftMLText, setLeftMLText] = useState('');
  const [rightMLText, setRightMLText] = useState('');
  const [amountMLText, setAmountMLText] = useState('120');
  const [storage, setStorage] = useState<MilkStashStorage>('fridge');
  const [status, setStatus] = useState<'in_stock' | 'thawed'>('in_stock');
  const [note, setNote] = useState('');

  // 一键消耗弹窗
  const [consumeBag, setConsumeBag] = useState<MilkStashBag | null>(null);
  const [logFeeding, setLogFeeding] = useState(true);
  const [consumeNote, setConsumeNote] = useState('');

  // 删除确认弹窗
  const [deleteBag, setDeleteBag] = useState<MilkStashBag | null>(null);

  function openCreateDrawer() {
    const now = splitLocalDateTime(new Date());
    setEditingBag(null);
    setDateStr(now.date);
    setTimeStr(now.time);
    setLeftMLText('');
    setRightMLText('');
    setAmountMLText('120');
    setStorage('fridge');
    setStatus('in_stock');
    setNote('');
    setDrawerOpen(true);
  }

  function openEditDrawer(bag: MilkStashBag) {
    const pumped = splitLocalDateTime(new Date(bag.pumped_at));
    setEditingBag(bag);
    setDateStr(pumped.date);
    setTimeStr(pumped.time);
    setLeftMLText(bag.left_ml > 0 ? String(bag.left_ml) : '');
    setRightMLText(bag.right_ml > 0 ? String(bag.right_ml) : '');
    setAmountMLText(String(bag.amount_ml));
    setStorage(bag.storage);
    setStatus(bag.status === 'thawed' ? 'thawed' : 'in_stock');
    setNote(bag.note);
    setDrawerOpen(true);
  }

  function syncSidesToTotal(nextLeft: string, nextRight: string) {
    const l = nextLeft.trim() === '' ? 0 : parseStrictInt(nextLeft);
    const r = nextRight.trim() === '' ? 0 : parseStrictInt(nextRight);
    if (l !== null && r !== null && l >= 0 && r >= 0 && l + r > 0) {
      setAmountMLText(String(l + r));
    }
  }

  async function handleSaveBag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const pumpedAt = combineLocalDateTimeToISO(dateStr, timeStr);
    if (!pumpedAt) {
      toast.error('请选择有效的吸奶日期与时间');
      return;
    }
    const leftML = leftMLText.trim() === '' ? 0 : (parseStrictInt(leftMLText) ?? -1);
    const rightML = rightMLText.trim() === '' ? 0 : (parseStrictInt(rightMLText) ?? -1);
    if (leftML < 0 || leftML > 500 || rightML < 0 || rightML > 500) {
      toast.error('单侧吸奶量应在 0 至 500 ml 之间');
      return;
    }
    const totalML = parseStrictInt(amountMLText) ?? leftML + rightML;
    if (totalML < 1 || totalML > 1000) {
      toast.error('吸奶总奶量应在 1 至 1000 ml 之间');
      return;
    }

    try {
      if (editingBag) {
        await updateMutation.mutateAsync({
          id: editingBag.id,
          input: {
            pumped_at: pumpedAt,
            left_ml: leftML,
            right_ml: rightML,
            amount_ml: totalML,
            storage,
            status,
            note: note.trim(),
          },
        });
        toast.success('母乳库存已更新');
      } else {
        await createMutation.mutateAsync({
          pumped_at: pumpedAt,
          left_ml: leftML,
          right_ml: rightML,
          amount_ml: totalML,
          storage,
          note: note.trim(),
        });
        toast.success(`已记录吸奶并入库 ${totalML} ml`);
      }
      setDrawerOpen(false);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '保存母乳库存失败');
    }
  }

  async function handleToggleThawed(bag: MilkStashBag) {
    if (!canWrite || bag.status === 'consumed' || updateMutation.isPending) return;
    const nextStatus = bag.status === 'thawed' ? 'in_stock' : 'thawed';
    try {
      await updateMutation.mutateAsync({
        id: bag.id,
        input: {
          pumped_at: bag.pumped_at,
          left_ml: bag.left_ml,
          right_ml: bag.right_ml,
          amount_ml: bag.amount_ml,
          storage: bag.storage,
          expires_at: bag.expires_at,
          status: nextStatus,
          note: bag.note,
        },
      });
      toast.success(nextStatus === 'thawed' ? '已标记为解冻中' : '已恢复为在库状态');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '更新状态失败');
    }
  }

  async function handleConfirmConsume() {
    if (!consumeBag || consumeMutation.isPending) return;
    try {
      const res = await consumeMutation.mutateAsync({
        id: consumeBag.id,
        input: {
          log_feeding: logFeeding,
          consumed_at: new Date().toISOString(),
          note: consumeNote.trim(),
        },
      });
      toast.success(
        res.feeding_record
          ? `已消耗 ${res.bag.amount_ml} ml 并记一笔瓶喂母乳`
          : `已标记消耗 ${res.bag.amount_ml} ml 母乳库存`,
      );
      setConsumeBag(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '消耗操作失败');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteBag || deleteMutation.isPending) return;
    try {
      await deleteMutation.mutateAsync(deleteBag.id);
      toast.success('母乳库存记录已删除');
      setDeleteBag(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '删除失败');
    }
  }

  const overview = query.data;
  const bags = overview?.bags ?? [];
  const drawerPending = createMutation.isPending || updateMutation.isPending;

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <CardTitle className="flex items-center gap-2 text-base">
                <Snowflake className="size-4 text-feeding" />
                吸奶与母乳库存台账
              </CardTitle>
              <CardDescription>按吸奶时间先吸先用（FIFO）排序，支持一键消耗并同步记瓶喂</CardDescription>
            </div>
            {canWrite ? (
              <Button size="sm" variant="outline" onClick={openCreateDrawer}>
                <PlusIcon className="size-3.5" />
                记一次吸奶
              </Button>
            ) : null}
          </div>

          {overview ? (
            <div className="grid grid-cols-2 gap-2 pt-2 sm:grid-cols-4">
              <div className="rounded-xl border border-border/75 bg-muted/20 px-3 py-2">
                <p className="text-xs text-muted-foreground">冷藏在库</p>
                <p className="text-base font-semibold tabular-nums">{overview.fridge_total_ml} ml</p>
              </div>
              <div className="rounded-xl border border-border/75 bg-muted/20 px-3 py-2">
                <p className="text-xs text-muted-foreground">冷冻库存</p>
                <p className="text-base font-semibold tabular-nums">{overview.freezer_total_ml} ml</p>
              </div>
              <div className="rounded-xl border border-border/75 bg-muted/20 px-3 py-2">
                <p className="text-xs text-muted-foreground">待消耗袋数</p>
                <p className="text-base font-semibold tabular-nums">{overview.in_stock_count} 袋</p>
              </div>
              <div className="rounded-xl border border-border/75 bg-muted/20 px-3 py-2">
                <p className="text-xs text-muted-foreground">临期提醒</p>
                <p
                  className={
                    overview.expiring_soon_count > 0
                      ? 'text-base font-semibold text-warning-soft-foreground tabular-nums'
                      : 'text-base font-semibold tabular-nums'
                  }
                >
                  {overview.expiring_soon_count} 袋
                </p>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5 pt-2">
            {STATUS_TABS.map((tab) => (
              <QuickChip key={tab.value} active={filter === tab.value} onClick={() => setFilter(tab.value)}>
                {tab.label}
              </QuickChip>
            ))}
          </div>
        </CardHeader>

        <CardContent className="space-y-2.5">
          {query.isLoading ? (
            <Skeleton className="h-24 rounded-xl" />
          ) : bags.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/80 bg-muted/15 px-3.5 py-4 text-center text-xs text-muted-foreground">
              {filter === 'consumed' ? '暂无已消耗母乳记录。' : '当前还没有在库母乳，点击「记一次吸奶」开始管理。'}
            </p>
          ) : (
            bags.map((bag) => (
              <div
                key={bag.id}
                className="flex flex-col gap-2 rounded-xl border border-border/75 bg-muted/20 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold tabular-nums">{bag.amount_ml} ml</span>
                    <Badge variant="outline">{MILK_STORAGE_LABELS[bag.storage]}</Badge>
                    <Badge
                      variant={
                        bag.status === 'thawed' ? 'warning' : bag.status === 'consumed' ? 'secondary' : 'feeding'
                      }
                    >
                      {MILK_STATUS_LABELS[bag.status]}
                    </Badge>
                    {bag.expired ? <Badge variant="destructive">已过参考期</Badge> : null}
                    {!bag.expired && bag.expiring_soon ? <Badge variant="warning">建议优先喝掉</Badge> : null}
                    {bag.feeding_record_id ? <Badge variant="success">已关联瓶喂记录</Badge> : null}
                  </div>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    吸奶 {formatLocalDateTimeShort(bag.pumped_at)} · {bagSideDetail(bag)} · 效期至{' '}
                    {formatLocalDateTimeShort(bag.expires_at)}
                    {bag.consumed_at ? ` · 消耗于 ${formatLocalDateTimeShort(bag.consumed_at)}` : ''}
                  </p>
                  {bag.note || bag.created_by || bag.updated_by ? (
                    <p className="text-xs text-muted-foreground">
                      {[
                        bag.note,
                        bag.updated_by
                          ? `更新：${bag.updated_by}（${formatLocalDateTimeShort(bag.updated_at)}）`
                          : bag.created_by
                            ? `记录：${bag.created_by}（${formatLocalDateTimeShort(bag.created_at)}）`
                            : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  ) : null}
                </div>

                {canWrite ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {bag.status !== 'consumed' ? (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={updateMutation.isPending}
                          onClick={() => void handleToggleThawed(bag)}
                        >
                          <ThermometerSnowflake className="size-3.5" />
                          {bag.status === 'thawed' ? '放回在库' : '标为解冻'}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => {
                            setConsumeBag(bag);
                            setLogFeeding(true);
                            setConsumeNote('');
                          }}
                        >
                          <Milk className="size-3.5" />
                          消耗喝掉
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="编辑母乳袋"
                          onClick={() => openEditDrawer(bag)}
                        >
                          <PencilIcon className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
                    <Button size="icon-sm" variant="ghost" aria-label="删除母乳袋" onClick={() => setDeleteBag(bag)}>
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* 新增/编辑吸奶入库抽屉 */}
      <EntityDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        pending={drawerPending}
        title={editingBag ? '编辑母乳库存' : '记录一次吸奶'}
        description="可填写左右两侧奶量自动汇总，也可直接填写总奶量"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button type="button" variant="outline" disabled={drawerPending} onClick={() => setDrawerOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="milk-stash-form" disabled={drawerPending}>
              {drawerPending ? <Spinner className="size-4" aria-hidden="true" role="presentation" /> : null}
              {drawerPending ? '保存中…' : '保存库存'}
            </Button>
          </div>
        }
      >
        <form id="milk-stash-form" onSubmit={handleSaveBag} className="space-y-4">
          <DateTimeInputRow
            dateId="stash-pumped-date"
            timeId="stash-pumped-time"
            dateLabel="吸奶日期"
            timeLabel="吸奶时间"
            dateAriaLabel="吸奶日期"
            timeAriaLabel="吸奶时间"
            dateValue={dateStr}
            timeValue={timeStr}
            maxDate={formatLocalDateKey(new Date())}
            disabled={drawerPending}
            onDateChange={setDateStr}
            onTimeChange={setTimeStr}
          />

          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="stash-left-ml">左侧奶量（ml，可选）</FieldLabel>
              <Input
                id="stash-left-ml"
                type="number"
                inputMode="numeric"
                min={0}
                max={500}
                value={leftMLText}
                disabled={drawerPending}
                placeholder="如 60"
                onChange={(e) => {
                  setLeftMLText(e.target.value);
                  syncSidesToTotal(e.target.value, rightMLText);
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="stash-right-ml">右侧奶量（ml，可选）</FieldLabel>
              <Input
                id="stash-right-ml"
                type="number"
                inputMode="numeric"
                min={0}
                max={500}
                value={rightMLText}
                disabled={drawerPending}
                placeholder="如 70"
                onChange={(e) => {
                  setRightMLText(e.target.value);
                  syncSidesToTotal(leftMLText, e.target.value);
                }}
              />
            </Field>
          </div>

          <Field>
            <FieldLabel htmlFor="stash-amount-ml">总奶量（ml）</FieldLabel>
            <Input
              id="stash-amount-ml"
              type="number"
              inputMode="numeric"
              min={1}
              max={1000}
              value={amountMLText}
              disabled={drawerPending}
              onChange={(e) => setAmountMLText(e.target.value)}
            />
          </Field>

          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">保存方式（自动推算参考有效期）</p>
            <div className="grid grid-cols-2 gap-2">
              {(['fridge', 'freezer'] as const).map((st) => (
                <ChoiceCardButton
                  key={st}
                  tone="feeding"
                  active={storage === st}
                  disabled={drawerPending}
                  onClick={() => setStorage(st)}
                >
                  {st === 'fridge' ? '冷藏（参考 4 天）' : '冷冻（参考 180 天）'}
                </ChoiceCardButton>
              ))}
            </div>
          </div>

          {editingBag ? (
            <div className="space-y-2">
              <p className="text-[13px] font-medium text-foreground">当前状态</p>
              <div className="grid grid-cols-2 gap-2">
                {(['in_stock', 'thawed'] as const).map((s) => (
                  <ChoiceCardButton
                    key={s}
                    tone="feeding"
                    active={status === s}
                    disabled={drawerPending}
                    onClick={() => setStatus(s)}
                  >
                    {MILK_STATUS_LABELS[s]}
                  </ChoiceCardButton>
                ))}
              </div>
            </div>
          ) : null}

          <Field>
            <FieldLabel htmlFor="stash-note">备注（可选）</FieldLabel>
            <Input
              id="stash-note"
              value={note}
              maxLength={500}
              disabled={drawerPending}
              placeholder="例如：上班背奶、温奶注意"
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </form>
      </EntityDrawer>

      {/* 一键消耗确认弹窗 */}
      <Dialog
        open={consumeBag !== null}
        pending={consumeMutation.isPending}
        onOpenChange={(open) => !open && setConsumeBag(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认消耗这袋母乳（{consumeBag?.amount_ml ?? 0} ml）？</DialogTitle>
            <DialogDescription>
              吸奶时间：{consumeBag ? formatLocalDateTimeShort(consumeBag.pumped_at) : '--'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <label htmlFor="consume-log-feeding" className="flex cursor-pointer items-center gap-2.5">
              <Checkbox
                id="consume-log-feeding"
                checked={logFeeding}
                disabled={consumeMutation.isPending}
                onCheckedChange={(checked) => setLogFeeding(checked === true)}
              />
              <span className="text-sm font-medium text-foreground">
                同时记一笔「瓶喂母乳 {consumeBag?.amount_ml ?? 0} ml」
              </span>
            </label>

            <Field>
              <FieldLabel htmlFor="consume-note">本次喂养备注（可选）</FieldLabel>
              <Input
                id="consume-note"
                value={consumeNote}
                disabled={consumeMutation.isPending}
                placeholder="如：全喝完、温热 40℃"
                onChange={(e) => setConsumeNote(e.target.value)}
              />
            </Field>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={consumeMutation.isPending}
                onClick={() => setConsumeBag(null)}
              >
                取消
              </Button>
              <Button type="button" disabled={consumeMutation.isPending} onClick={() => void handleConfirmConsume()}>
                {consumeMutation.isPending ? (
                  <Spinner className="size-4" aria-hidden="true" role="presentation" />
                ) : null}
                确认消耗
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <DeleteConfirmDialog
        open={deleteBag !== null}
        pending={deleteMutation.isPending}
        onOpenChange={(open) => !open && setDeleteBag(null)}
        title="确认删除这条母乳库存记录？"
        description={`将删除 ${deleteBag ? formatLocalDateTimeShort(deleteBag.pumped_at) : ''} 的 ${deleteBag?.amount_ml ?? 0} ml 库存记录，删除后不可恢复。`}
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
