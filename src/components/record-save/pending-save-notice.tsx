import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { invalidateBabyDomain } from '@/lib/baby-api';
import {
  clearPendingSave,
  getPendingSave,
  isSaveInFlight,
  recoverPendingSave,
  usePendingSaves,
} from '@/lib/pending-save';
import { useOverlayStore } from '@/stores/overlays';

const fieldLabels: Record<string, string> = {
  feedings: '喂养',
  cares: '护理',
  subtype: '类型',
  mode: '方式',
  side: '侧别',
  amount_ml: '奶量（毫升）',
  duration_min: '时长（分钟）',
  solid_food: '食物',
  solid_amount: '份量',
  acceptance: '接受情况',
  recorded_at: '记录时间',
  started_at: '开始时间',
  ended_at: '结束时间',
  note: '备注',
  diaper_kind: '尿布情况',
  stool_consistency: '便便形态',
  stool_color: '便便颜色',
  care_title: '护理事项',
  temperature_c: '体温（℃）',
  medicine_name: '药品',
  medicine_dosage: '剂量',
  weight_kg: '体重（千克）',
  height_cm: '身高（厘米）',
  head_cm: '头围（厘米）',
  tooth_note: '长牙情况',
};
const valueLabels: Record<string, string> = {
  formula: '配方奶',
  breast: '母乳',
  solid: '辅食',
  direct: '亲喂',
  bottle: '瓶喂',
  left: '左侧',
  right: '右侧',
  both: '两者',
  nap: '小睡',
  night: '夜间睡眠',
  diaper: '换尿布',
  bath: '洗澡',
  other: '其他',
  pee: '嘘嘘',
  poop: '便便',
  watery: '稀水',
  soft: '软便',
  formed: '成型',
  hard: '偏干',
  yellow: '黄色',
  green: '绿色',
  brown: '棕色',
  abnormal: '异常色',
  temperature: '体温',
  medicine: '用药',
  growth: '生长测量',
  teeth: '长牙',
  like: '爱吃',
  neutral: '一般',
  dislike: '抗拒',
};

function readableInput(value: unknown, field = ''): string {
  if (Array.isArray(value)) return value.map((item) => readableInput(item)).join('\n\n');
  if (value && typeof value === 'object')
    return Object.entries(value)
      .filter(([, v]) => v !== null && v !== '')
      .map(([key, v]) => `${fieldLabels[key] ?? '内容'}：${readableInput(v, key)}`)
      .join('\n');
  const text = String(value ?? '');
  return ['subtype', 'mode', 'side', 'acceptance', 'diaper_kind', 'stool_consistency', 'stool_color'].includes(field)
    ? (valueLabels[text] ?? text)
    : text;
}

/** 仅在当前宝宝权限已通过的业务布局展示；恢复动作始终由用户主动发起。 */
export function PendingSaveNotice({ babyId }: { babyId: number }) {
  usePendingSaves((state) => state.revision);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ id?: string; text: string }>({ text: '' });
  let pending: ReturnType<typeof getPendingSave> = null;
  let storageError = '';
  try {
    pending = getPendingSave(babyId);
  } catch (error) {
    storageError = error instanceof Error ? error.message : '无法读取保存信息';
  }
  const saving = !storageError && isSaveInFlight(babyId);
  const message = saving ? '正在保存，请稍候…' : !pending || feedback.id === pending.id ? feedback.text : '';
  function setMessage(text: string) {
    setFeedback({ id: pending?.id, text });
  }

  async function recover(retry: boolean) {
    if (busy) return;
    if (useOverlayStore.getState().active !== null) {
      setMessage('请先处理并关闭当前录入表单，再核对原提交。');
      return;
    }
    setBusy(true);
    try {
      const result = await recoverPendingSave(babyId, retry);
      setMessage(
        result === 'missing'
          ? '尚未查到保存结果。可点击重试原提交，系统会避免重复创建。'
          : result === 'removed'
            ? '原提交曾保存成功，但记录已被移除，未重新创建。'
            : '已确认保存成功。',
      );
      if (result !== 'missing') {
        invalidateBabyDomain(queryClient, babyId, 'records');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '核对失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  if (!pending && !message && !storageError) return null;
  return (
    <Alert className="mb-4 space-y-2">
      <p>
        {message ||
          storageError ||
          (pending?.rejected
            ? '上次提交已明确被拒绝，原输入仍保留。可修正后重新保存。'
            : '有一笔保存结果待确认。请先核对，避免重复记录。')}
      </p>
      {pending && (
        <>
          <p className="text-sm text-muted-foreground">
            提交内容保留在本标签页，刷新后仍可核对；退出后隐藏，原账号重新登录后可继续。共享设备使用后请主动清除提示。
          </p>
          <Collapsible>
            <CollapsibleTrigger>查看原提交内容</CollapsibleTrigger>
            <CollapsibleContent>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-sm">
                {readableInput(pending.payload)}
              </pre>
            </CollapsibleContent>
          </Collapsible>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || saving} onClick={() => void recover(false)}>
              核对保存结果
            </Button>
            {pending.recordId === undefined && (
              <Button size="sm" variant="outline" disabled={busy || saving} onClick={() => void recover(true)}>
                重试原提交
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy || saving}
              onClick={() => {
                if (
                  !window.confirm('请先人工检查记录。清除后无法继续核对这次提交，再次录入可能重复。确认已核对并清除？')
                )
                  return;
                try {
                  clearPendingSave(babyId);
                  setMessage('已清除本标签页的保存提示，服务器记录未改变。');
                } catch (error) {
                  setMessage(error instanceof Error ? error.message : '清除失败');
                }
              }}
            >
              已人工核对，清除提示
            </Button>
          </div>
        </>
      )}
    </Alert>
  );
}
