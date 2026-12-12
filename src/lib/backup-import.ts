import { babyApiRequest, buildBabyApiPath, useBabyMutation } from '@/lib/baby-api';
import { apiFetchBlob, parseDownloadFilename, triggerBlobDownload } from '@/lib/http';
import type { CareInput, FeedingInput, HealthInput, SleepInput } from '@/lib/records';

export interface BabyJsonBundle {
  readonly format_version: number;
  readonly exported_at: string;
  readonly baby_nickname: string;
  readonly feedings: FeedingInput[];
  readonly sleeps: SleepInput[];
  readonly cares: CareInput[];
  readonly healths: HealthInput[];
}

interface ImportBabyJsonResult {
  readonly imported_feedings: number;
  readonly imported_sleeps: number;
  readonly imported_cares: number;
  readonly imported_healths: number;
  readonly skipped_duplicates: number;
}

/** 解析并校验本地上传的宝宝 JSON 导出包，失败时抛出中文校验错误。 */
export function parseBabyJsonBundleFile(rawText: string): BabyJsonBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('所选文件不是有效的 JSON 格式');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('备份文件结构无效');
  }
  const obj = parsed as Record<string, unknown>;
  const formatVersion = typeof obj.format_version === 'number' ? obj.format_version : 1;
  if (formatVersion !== 0 && formatVersion !== 1) {
    throw new Error('不支持的备份文件格式版本');
  }
  const feedings = Array.isArray(obj.feedings) ? (obj.feedings as FeedingInput[]) : [];
  const sleeps = Array.isArray(obj.sleeps) ? (obj.sleeps as SleepInput[]) : [];
  const cares = Array.isArray(obj.cares) ? (obj.cares as CareInput[]) : [];
  const healths = Array.isArray(obj.healths) ? (obj.healths as HealthInput[]) : [];
  const total = feedings.length + sleeps.length + cares.length + healths.length;
  if (total === 0) {
    throw new Error('所选备份文件中不包含可导入的记录');
  }

  return {
    format_version: formatVersion,
    exported_at: typeof obj.exported_at === 'string' ? obj.exported_at : '',
    baby_nickname: typeof obj.baby_nickname === 'string' ? obj.baby_nickname : '',
    feedings,
    sleeps,
    cares,
    healths,
  };
}

/** 管理员触发一致性 SQLite 快照并下载包含清单的 .zip 归档。 */
export async function downloadAdminBackupZip(): Promise<string> {
  const { blob, contentDisposition } = await apiFetchBlob('/api/admin/backups/download', { method: 'POST' });
  const filename = parseDownloadFilename(contentDisposition, 'babylog-backup.zip');
  triggerBlobDownload(blob, filename);
  return filename;
}

/** 导出当前宝宝全部四类照护记录的无损 JSON 数据包，用于跨设备迁移与备份。 */
export async function downloadBabyJsonExport(babyId: number): Promise<string> {
  const url = buildBabyApiPath(babyId, '/export/json');
  const { blob, contentDisposition } = await apiFetchBlob(url);
  const filename = parseDownloadFilename(contentDisposition, 'babylog-bundle.json');
  triggerBlobDownload(blob, filename);
  return filename;
}

/** 将校验后的 JSON 数据包原子导入目标宝宝档案（自动去重跳过重复记录）。 */
export function useImportBabyJsonMutation() {
  return useBabyMutation({
    mutationFn: (babyId, bundle: BabyJsonBundle) =>
      babyApiRequest<ImportBabyJsonResult>(babyId, '/import/json', {
        method: 'POST',
        body: bundle,
      }),
    invalidate: 'records',
  });
}
