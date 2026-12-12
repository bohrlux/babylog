import { Award, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { DeleteConfirmDialog } from '@/components/delete-confirm-dialog';
import { EntityDrawer } from '@/components/entity-drawer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChoiceCardButton, QuickChip } from '@/components/ui/choice-controls';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { useActiveBaby } from '@/lib/baby';
import {
  type GrowthMilestone,
  MILESTONE_CATEGORY_LABELS,
  MILESTONE_PRESETS,
  type MilestoneCategory,
  useCreateMilestoneMutation,
  useDeleteMilestoneMutation,
  useMilestonesQuery,
  useUpdateMilestoneMutation,
} from '@/lib/growth-extras';
import { formatLocalDateKey, formatLocalDateTimeShort, formatShortCnDate } from '@/lib/time';

type CategoryFilter = 'all' | MilestoneCategory;

const FILTER_OPTIONS: ReadonlyArray<{ value: CategoryFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'gross_motor', label: MILESTONE_CATEGORY_LABELS.gross_motor },
  { value: 'fine_motor', label: MILESTONE_CATEGORY_LABELS.fine_motor },
  { value: 'language', label: MILESTONE_CATEGORY_LABELS.language },
  { value: 'social', label: MILESTONE_CATEGORY_LABELS.social },
  { value: 'other', label: MILESTONE_CATEGORY_LABELS.other },
];

/** 发育里程碑卡片与记录抽屉：支持常见月龄里程碑快选与分类回顾。 */
export function MilestonesSection() {
  const { activeBaby } = useActiveBaby();
  const canWrite = Boolean(activeBaby && activeBaby.access_role !== 'viewer');
  const todayStr = formatLocalDateKey(new Date());

  const [filter, setFilter] = useState<CategoryFilter>('all');
  const query = useMilestonesQuery();
  const createMutation = useCreateMilestoneMutation();
  const updateMutation = useUpdateMilestoneMutation();
  const deleteMutation = useDeleteMilestoneMutation();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<GrowthMilestone | null>(null);
  const [category, setCategory] = useState<MilestoneCategory>('gross_motor');
  const [title, setTitle] = useState('');
  const [achievedDate, setAchievedDate] = useState(todayStr);
  const [note, setNote] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<GrowthMilestone | null>(null);

  function openCreate() {
    setEditingItem(null);
    setCategory('gross_motor');
    setTitle('');
    setAchievedDate(todayStr);
    setNote('');
    setDrawerOpen(true);
  }

  function openEdit(item: GrowthMilestone) {
    setEditingItem(item);
    setCategory(item.category);
    setTitle(item.title);
    setAchievedDate(item.achieved_date);
    setNote(item.note);
    setDrawerOpen(true);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim()) {
      toast.error('请填写里程碑名称');
      return;
    }
    try {
      const payload = {
        category,
        title: title.trim(),
        achieved_date: achievedDate,
        note: note.trim(),
      };
      if (editingItem) {
        await updateMutation.mutateAsync({ id: editingItem.id, input: payload });
        toast.success('成长里程碑已更新');
      } else {
        await createMutation.mutateAsync(payload);
        toast.success('已记下一个成长里程碑');
      }
      setDrawerOpen(false);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '保存里程碑失败');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleteMutation.isPending) return;
    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      toast.success('成长里程碑已删除');
      setDeleteTarget(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '删除失败');
    }
  }

  const allItems = query.data ?? [];
  const filtered = filter === 'all' ? allItems : allItems.filter((it) => it.category === filter);
  const pending = createMutation.isPending || updateMutation.isPending;

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <CardTitle className="flex items-center gap-2 text-base">
                <Award className="size-4 text-health" />
                成长里程碑
              </CardTitle>
              <CardDescription>记录抬头、翻身、独坐、开口等珍贵成长瞬间</CardDescription>
            </div>
            {canWrite ? (
              <Button size="sm" variant="outline" onClick={openCreate}>
                <PlusIcon className="size-3.5" />
                记一笔里程碑
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-2">
            {FILTER_OPTIONS.map((opt) => (
              <QuickChip key={opt.value} active={filter === opt.value} onClick={() => setFilter(opt.value)}>
                {opt.label}
              </QuickChip>
            ))}
          </div>
        </CardHeader>

        <CardContent className="space-y-2.5">
          {query.isLoading ? (
            <Skeleton className="h-24 rounded-xl" />
          ) : filtered.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/80 bg-muted/15 px-3.5 py-4 text-center text-xs text-muted-foreground">
              暂无成长里程碑记录，可点击上方按钮随时记下宝宝的新本领。
            </p>
          ) : (
            filtered.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-1.5 rounded-xl border border-border/75 bg-muted/20 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">{item.title}</span>
                    <Badge variant="health">{MILESTONE_CATEGORY_LABELS[item.category]}</Badge>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {formatShortCnDate(item.achieved_date)}（{item.achieved_date}）
                    </span>
                  </div>
                  {item.note || item.created_by || item.updated_by ? (
                    <p className="text-xs text-muted-foreground">
                      {[
                        item.note,
                        item.updated_by
                          ? `更新：${item.updated_by}（${formatLocalDateTimeShort(item.updated_at)}）`
                          : item.created_by
                            ? `记录：${item.created_by}（${formatLocalDateTimeShort(item.created_at)}）`
                            : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  ) : null}
                </div>

                {canWrite ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="icon-sm" variant="ghost" aria-label="编辑里程碑" onClick={() => openEdit(item)}>
                      <PencilIcon className="size-3.5" />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="删除里程碑"
                      onClick={() => setDeleteTarget(item)}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <EntityDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        pending={pending}
        title={editingItem ? '编辑成长里程碑' : '记录成长里程碑'}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button type="button" variant="outline" disabled={pending} onClick={() => setDrawerOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="milestone-form" disabled={pending}>
              {pending ? <Spinner className="size-4" aria-hidden="true" role="presentation" /> : null}
              {pending ? '保存中…' : '保存里程碑'}
            </Button>
          </div>
        }
      >
        <form id="milestone-form" onSubmit={handleSave} className="space-y-4">
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">常见里程碑快捷填入</p>
            <div className="flex flex-wrap gap-1.5">
              {MILESTONE_PRESETS.map((preset) => (
                <QuickChip
                  key={preset.title}
                  active={title === preset.title && category === preset.category}
                  disabled={pending}
                  onClick={() => {
                    setCategory(preset.category);
                    setTitle(preset.title);
                  }}
                >
                  {preset.title}
                </QuickChip>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">发展维度</p>
            <div className="grid grid-cols-3 gap-2">
              {(['gross_motor', 'fine_motor', 'language', 'social', 'other'] as const).map((cat) => (
                <ChoiceCardButton
                  key={cat}
                  active={category === cat}
                  disabled={pending}
                  onClick={() => setCategory(cat)}
                >
                  {MILESTONE_CATEGORY_LABELS[cat]}
                </ChoiceCardButton>
              ))}
            </div>
          </div>

          <Field>
            <FieldLabel htmlFor="milestone-title">里程碑名称</FieldLabel>
            <Input
              id="milestone-title"
              value={title}
              maxLength={80}
              disabled={pending}
              placeholder="如：第一次翻身、叫妈妈"
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="milestone-date">达成日期</FieldLabel>
            <DatePicker
              id="milestone-date"
              value={achievedDate}
              max={todayStr}
              disabled={pending}
              ariaLabel="达成日期"
              drawerTitle="里程碑达成日期"
              onChange={setAchievedDate}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="milestone-note">记录细节（可选）</FieldLabel>
            <Input
              id="milestone-note"
              value={note}
              maxLength={500}
              disabled={pending}
              placeholder="如：在爬行垫上连着翻了两次"
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </form>
      </EntityDrawer>

      <DeleteConfirmDialog
        open={deleteTarget !== null}
        pending={deleteMutation.isPending}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="确认删除这条成长里程碑？"
        description={`将删除「${deleteTarget?.title ?? ''}」，删除后不可恢复。`}
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
