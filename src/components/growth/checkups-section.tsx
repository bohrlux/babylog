import { CalendarCheck2, PencilIcon, PlusIcon, Stethoscope, Trash2Icon } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { DeleteConfirmDialog } from '@/components/delete-confirm-dialog';
import { EntityDrawer } from '@/components/entity-drawer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { useActiveBaby } from '@/lib/baby';
import {
  type PediatricCheckup,
  useCheckupsQuery,
  useCreateCheckupMutation,
  useDeleteCheckupMutation,
  useUpdateCheckupMutation,
} from '@/lib/growth-extras';
import { formatLocalDateKey, formatLocalDateTimeShort, formatShortCnDate } from '@/lib/time';

/** 儿保体检档案卡片：集中沉淀医院门诊、医生、血红蛋白、维生素 D 医嘱与下次复查日期。 */
export function CheckupsSection() {
  const { activeBaby } = useActiveBaby();
  const canWrite = Boolean(activeBaby && activeBaby.access_role !== 'viewer');
  const todayStr = formatLocalDateKey(new Date());

  const query = useCheckupsQuery();
  const createMutation = useCreateCheckupMutation();
  const updateMutation = useUpdateCheckupMutation();
  const deleteMutation = useDeleteCheckupMutation();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<PediatricCheckup | null>(null);
  const [checkupDate, setCheckupDate] = useState(todayStr);
  const [clinicName, setClinicName] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [hemoglobin, setHemoglobin] = useState('');
  const [vitaminDNote, setVitaminDNote] = useState('');
  const [summary, setSummary] = useState('');
  const [nextCheckupDate, setNextCheckupDate] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<PediatricCheckup | null>(null);

  function openCreate() {
    setEditingItem(null);
    setCheckupDate(todayStr);
    setClinicName(activeBaby?.default_clinic_name ?? '');
    setDoctorName('');
    setHemoglobin('');
    setVitaminDNote('');
    setSummary('');
    setNextCheckupDate('');
    setDrawerOpen(true);
  }

  function openEdit(item: PediatricCheckup) {
    setEditingItem(item);
    setCheckupDate(item.checkup_date);
    setClinicName(item.clinic_name);
    setDoctorName(item.doctor_name);
    setHemoglobin(item.hemoglobin);
    setVitaminDNote(item.vitamin_d_note);
    setSummary(item.summary);
    setNextCheckupDate(item.next_checkup_date ?? '');
    setDrawerOpen(true);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const payload = {
        checkup_date: checkupDate,
        clinic_name: clinicName.trim(),
        doctor_name: doctorName.trim(),
        hemoglobin: hemoglobin.trim(),
        vitamin_d_note: vitaminDNote.trim(),
        summary: summary.trim(),
        next_checkup_date: nextCheckupDate.trim() || null,
      };
      if (editingItem) {
        await updateMutation.mutateAsync({ id: editingItem.id, input: payload });
        toast.success('儿保体检档案已更新');
      } else {
        await createMutation.mutateAsync(payload);
        toast.success('已保存一条儿保体检档案');
      }
      setDrawerOpen(false);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '保存儿保档案失败');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleteMutation.isPending) return;
    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      toast.success('儿保体检档案已删除');
      setDeleteTarget(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '删除失败');
    }
  }

  const items = query.data ?? [];
  const nextUpcoming = items.find((item) => item.next_checkup_date && item.next_checkup_date >= todayStr);
  const pending = createMutation.isPending || updateMutation.isPending;

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <CardTitle className="flex items-center gap-2 text-base">
                <Stethoscope className="size-4 text-health" />
                儿保体检档案
              </CardTitle>
              <CardDescription>整理体检医院、血红蛋白、维生素 D 剂量及医生嘱托</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {nextUpcoming?.next_checkup_date ? (
                <Badge variant="info" className="gap-1">
                  <CalendarCheck2 className="size-3" />
                  下次复查：{formatShortCnDate(nextUpcoming.next_checkup_date)}
                </Badge>
              ) : null}
              {canWrite ? (
                <Button size="sm" variant="outline" onClick={openCreate}>
                  <PlusIcon className="size-3.5" />
                  记一笔儿保
                </Button>
              ) : null}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-2.5">
          {query.isLoading ? (
            <Skeleton className="h-24 rounded-xl" />
          ) : items.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/80 bg-muted/15 px-3.5 py-4 text-center text-xs text-muted-foreground">
              暂无儿保体检档案，每次社区或医院儿保后可记录医嘱与复查日期。
            </p>
          ) : (
            items.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-1.5 rounded-xl border border-border/75 bg-muted/20 px-3.5 py-3 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground tabular-nums">
                      {formatShortCnDate(item.checkup_date)}（{item.checkup_date}）
                    </span>
                    {item.clinic_name ? <Badge variant="outline">{item.clinic_name}</Badge> : null}
                    {item.doctor_name ? <Badge variant="secondary">{item.doctor_name}</Badge> : null}
                    {item.next_checkup_date ? <Badge variant="info">复查 {item.next_checkup_date}</Badge> : null}
                  </div>
                  {item.hemoglobin || item.vitamin_d_note ? (
                    <p className="text-xs text-foreground/90">
                      {[
                        item.hemoglobin ? `血红蛋白：${item.hemoglobin}` : '',
                        item.vitamin_d_note ? `维生素 D：${item.vitamin_d_note}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  ) : null}
                  {item.summary ? <p className="text-xs text-muted-foreground">{item.summary}</p> : null}
                  {item.created_by || item.updated_by ? (
                    <p className="text-xs text-muted-foreground">
                      {item.updated_by
                        ? `更新：${item.updated_by}（${formatLocalDateTimeShort(item.updated_at)}）`
                        : `记录：${item.created_by}（${formatLocalDateTimeShort(item.created_at)}）`}
                    </p>
                  ) : null}
                </div>

                {canWrite ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="icon-sm" variant="ghost" aria-label="编辑儿保档案" onClick={() => openEdit(item)}>
                      <PencilIcon className="size-3.5" />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="删除儿保档案"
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
        title={editingItem ? '编辑儿保体检档案' : '记录儿保体检档案'}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button type="button" variant="outline" disabled={pending} onClick={() => setDrawerOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="checkup-form" disabled={pending}>
              {pending ? <Spinner className="size-4" aria-hidden="true" role="presentation" /> : null}
              {pending ? '保存中…' : '保存档案'}
            </Button>
          </div>
        }
      >
        <form id="checkup-form" onSubmit={handleSave} className="space-y-4">
          <Field>
            <FieldLabel htmlFor="checkup-date">体检日期</FieldLabel>
            <DatePicker
              id="checkup-date"
              value={checkupDate}
              max={todayStr}
              disabled={pending}
              ariaLabel="体检日期"
              drawerTitle="儿保体检日期"
              onChange={setCheckupDate}
            />
          </Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="checkup-clinic">体检医院/社区中心</FieldLabel>
              <Input
                id="checkup-clinic"
                value={clinicName}
                maxLength={80}
                disabled={pending}
                placeholder="如：区妇幼保健院"
                onChange={(e) => setClinicName(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="checkup-doctor">医生（可选）</FieldLabel>
              <Input
                id="checkup-doctor"
                value={doctorName}
                maxLength={40}
                disabled={pending}
                placeholder="如：王医生"
                onChange={(e) => setDoctorName(e.target.value)}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="checkup-hb">血红蛋白（可选）</FieldLabel>
              <Input
                id="checkup-hb"
                value={hemoglobin}
                maxLength={40}
                disabled={pending}
                placeholder="如：118 g/L"
                onChange={(e) => setHemoglobin(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="checkup-vitd">维生素 D / 补剂医嘱（可选）</FieldLabel>
              <Input
                id="checkup-vitd"
                value={vitaminDNote}
                maxLength={120}
                disabled={pending}
                placeholder="如：每日 400 IU"
                onChange={(e) => setVitaminDNote(e.target.value)}
              />
            </Field>
          </div>

          <Field>
            <FieldLabel htmlFor="checkup-summary">医生评估与嘱托</FieldLabel>
            <Input
              id="checkup-summary"
              value={summary}
              maxLength={500}
              disabled={pending}
              placeholder="如：大运动发育达标，可逐步添加高铁辅食"
              onChange={(e) => setSummary(e.target.value)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="checkup-next-date">下次儿保复查日期（可选）</FieldLabel>
            <DatePicker
              id="checkup-next-date"
              value={nextCheckupDate}
              clearable
              disabled={pending}
              ariaLabel="下次儿保复查日期"
              drawerTitle="下次儿保复查日期"
              onChange={setNextCheckupDate}
            />
          </Field>
        </form>
      </EntityDrawer>

      <DeleteConfirmDialog
        open={deleteTarget !== null}
        pending={deleteMutation.isPending}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="确认删除这条儿保体检档案？"
        description={`将删除 ${deleteTarget?.checkup_date ?? ''} 的体检记录，删除后不可恢复。`}
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
