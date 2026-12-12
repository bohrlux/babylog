import { DatabaseBackup, Download, FileJson, Upload } from 'lucide-react';
import { type ChangeEvent, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { useActiveBaby } from '@/lib/baby';
import {
  type BabyJsonBundle,
  downloadAdminBackupZip,
  downloadBabyJsonExport,
  parseBabyJsonBundleFile,
  useImportBabyJsonMutation,
} from '@/lib/backup-import';
import { formatLocalDateTimeShort } from '@/lib/time';
import { useAuthStore } from '@/stores/auth';

/** 设置页数据迁移与系统快照备份区块。 */
export function SettingsBackupDataSection() {
  const isAdmin = useAuthStore((state) => state.user?.role === 'admin');
  const { activeBaby } = useActiveBaby();
  const canManage = activeBaby?.access_role === 'owner' || activeBaby?.access_role === 'manager';

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [downloadingSnapshot, setDownloadingSnapshot] = useState(false);
  const [downloadingJson, setDownloadingJson] = useState(false);
  const [pendingBundle, setPendingBundle] = useState<BabyJsonBundle | null>(null);

  const importMutation = useImportBabyJsonMutation();

  async function handleDownloadSnapshot() {
    if (downloadingSnapshot) return;
    setDownloadingSnapshot(true);
    try {
      const filename = await downloadAdminBackupZip();
      toast.success('系统快照备份已下载', filename);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '快照备份下载失败');
    } finally {
      setDownloadingSnapshot(false);
    }
  }

  async function handleDownloadJson() {
    if (!activeBaby || downloadingJson) return;
    setDownloadingJson(true);
    try {
      const filename = await downloadBabyJsonExport(activeBaby.id);
      toast.success('宝宝数据 JSON 已导出', filename);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'JSON 导出失败');
    } finally {
      setDownloadingJson(false);
    }
  }

  async function handleFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error('导入文件不能超过 2 MB');
      return;
    }
    try {
      const text = await file.text();
      const bundle = parseBabyJsonBundleFile(text);
      setPendingBundle(bundle);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '读取导入文件失败');
    }
  }

  async function handleConfirmImport() {
    if (!pendingBundle || importMutation.isPending) return;
    try {
      const res = await importMutation.mutateAsync(pendingBundle);
      const importedTotal = res.imported_feedings + res.imported_sleeps + res.imported_cares + res.imported_healths;
      toast.success(
        `已导入 ${importedTotal} 条记录（跳过重复 ${res.skipped_duplicates} 条）`,
        `喂养 ${res.imported_feedings} · 睡眠 ${res.imported_sleeps} · 护理 ${res.imported_cares} · 健康 ${res.imported_healths}`,
      );
      setPendingBundle(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '导入数据失败，已自动回滚');
    }
  }

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-xl bg-primary/12 text-primary">
              <DatabaseBackup className="size-4.5" strokeWidth={1.8} />
            </span>
            <div>
              <CardTitle>数据迁移与系统备份</CardTitle>
              <CardDescription>支持按宝宝导出/导入 JSON 迁移数据包；管理员可随时下载完整数据库快照</CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {activeBaby ? (
            <div className="flex flex-col gap-3 rounded-2xl border border-border/75 bg-muted/20 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <FileJson className="size-4 text-primary" />
                  <span className="text-sm font-medium text-foreground">「{activeBaby.nickname}」无损 JSON 迁移</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  导出全部喂养、睡眠、护理与健康/生长记录；支持由管理员或管理者导入恢复并自动跳过重复项。
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={downloadingJson}
                  onClick={() => void handleDownloadJson()}
                >
                  {downloadingJson ? (
                    <Spinner className="size-3.5" aria-hidden="true" role="presentation" />
                  ) : (
                    <Download className="size-3.5" />
                  )}
                  导出 JSON
                </Button>
                {canManage ? (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="application/json,.json"
                      aria-label="选择宝宝 JSON 导入文件"
                      className="sr-only"
                      onChange={(e) => void handleFileSelected(e)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={importMutation.isPending}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload className="size-3.5" />
                      导入 JSON
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          {isAdmin ? (
            <div className="flex flex-col gap-3 rounded-2xl border border-border/75 bg-muted/20 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">整库一致性快照下载（.zip）</span>
                  <Badge variant="secondary">管理员</Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  使用 SQLite 在线快照生成含完整性校验摘要的压缩包（支持与 CLI 定时自动备份协同使用）。
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={downloadingSnapshot}
                onClick={() => void handleDownloadSnapshot()}
              >
                {downloadingSnapshot ? (
                  <Spinner className="size-3.5" aria-hidden="true" role="presentation" />
                ) : (
                  <Download className="size-3.5" />
                )}
                {downloadingSnapshot ? '打包中…' : '下载整库快照'}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Dialog
        open={pendingBundle !== null}
        pending={importMutation.isPending}
        onOpenChange={(open) => !open && setPendingBundle(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认导入数据至「{activeBaby?.nickname ?? ''}」？</DialogTitle>
            <DialogDescription>单事务原子校验并自动跳过已存在的完全重复记录，失败时整体回滚。</DialogDescription>
          </DialogHeader>

          {pendingBundle ? (
            <div className="space-y-4 text-sm">
              <div className="space-y-1.5 rounded-xl border border-border/75 bg-muted/25 p-3 text-xs text-muted-foreground">
                <p>
                  来源档案：{pendingBundle.baby_nickname || '未标注'} · 格式版本 v{pendingBundle.format_version}
                </p>
                {pendingBundle.exported_at ? (
                  <p>导出时间：{formatLocalDateTimeShort(pendingBundle.exported_at)}</p>
                ) : null}
                <p className="font-medium text-foreground tabular-nums">
                  喂养 {pendingBundle.feedings.length} 条 · 睡眠 {pendingBundle.sleeps.length} 条 · 护理{' '}
                  {pendingBundle.cares.length} 条 · 健康/生长 {pendingBundle.healths.length} 条
                </p>
              </div>

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={importMutation.isPending}
                  onClick={() => setPendingBundle(null)}
                >
                  取消
                </Button>
                <Button type="button" disabled={importMutation.isPending} onClick={() => void handleConfirmImport()}>
                  {importMutation.isPending ? (
                    <Spinner className="size-4" aria-hidden="true" role="presentation" />
                  ) : null}
                  {importMutation.isPending ? '导入中…' : '确认导入'}
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
