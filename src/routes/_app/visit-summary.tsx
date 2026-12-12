import { createFileRoute, Link } from '@tanstack/react-router';
import { AlertCircle, ArrowLeft, Baby, Copy, ImageDown, Pill, Printer, RotateCw, Thermometer } from 'lucide-react';
import { useRef, useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from 'recharts';
import { ChartCard, ChartTooltipCard, ChartTooltipRow } from '@/components/chart-card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { QuickChip } from '@/components/ui/choice-controls';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { useActiveBaby } from '@/lib/baby';
import { copyTextToClipboard } from '@/lib/handoff-share';
import { getTemperatureSeverity } from '@/lib/records';
import {
  formatBabyAge,
  formatDurationMin,
  formatLocalDateTimeShort,
  formatLocalTimeFromISO,
  formatShortCnDate,
} from '@/lib/time';
import { cn } from '@/lib/utils';
import {
  buildVisitSummaryShareText,
  exportVisitSummaryToPng,
  formatVisitWindowLabel,
  useVisitSummaryQuery,
  VISIT_WINDOW_OPTIONS,
  type VisitSummaryWindowHours,
} from '@/lib/visit-summary';

export const Route = createFileRoute('/_app/visit-summary')({
  component: VisitSummaryPage,
});

const tempChartConfig: ChartConfig = {
  temperature_c: {
    label: '体温 (℃)',
    color: 'var(--health)',
  },
};

function VisitSummaryPage() {
  const { activeBaby } = useActiveBaby();
  const [hours, setHours] = useState<VisitSummaryWindowHours>(72);
  const [exportingPng, setExportingPng] = useState(false);
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const exportLockRef = useRef(false);

  const summaryQuery = useVisitSummaryQuery(hours);
  const summary = summaryQuery.data;
  const ageInfo = activeBaby ? formatBabyAge(activeBaby.birth_date) : null;

  const tempChartData = (summary?.temperatures ?? []).map((item) => ({
    ...item,
    label: formatLocalTimeFromISO(item.recorded_at),
    fullTime: formatLocalDateTimeShort(item.recorded_at),
  }));

  async function handleCopyText() {
    if (!summary) return;
    const text = buildVisitSummaryShareText(summary, activeBaby);
    const copied = await copyTextToClipboard(text);
    if (copied) {
      toast.success('已复制就医速览文本', '可直接发送给医生或家人查看');
    } else {
      setFallbackText(text);
    }
  }

  async function handleExportPng() {
    if (!summary || exportLockRef.current) return;
    exportLockRef.current = true;
    setExportingPng(true);
    try {
      await exportVisitSummaryToPng(summary, activeBaby);
      toast.success('就医速览图片已保存');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '保存就医速览图片失败，请重试');
    } finally {
      exportLockRef.current = false;
      setExportingPng(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="print:hidden -ml-2"
              render={<Link to="/health" />}
              nativeButton={false}
            >
              <ArrowLeft className="size-4" />
              返回健康观察
            </Button>
            {ageInfo ? <Badge variant="secondary">{ageInfo.ageLabel}</Badge> : null}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{activeBaby?.nickname ?? '宝宝'} · 生病 / 就医速览</h1>
          <p className="text-xs text-muted-foreground">
            {summary
              ? `统计范围：${formatVisitWindowLabel(summary.window_hours)} · 更新于 ${formatLocalDateTimeShort(summary.generated_at)}`
              : '汇总发热体温、用药时间间隔、近 3 日摄入排泄与最新体重，方便就诊前快速出示'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button variant="outline" size="sm" disabled={!summary} onClick={() => void handleCopyText()}>
            <Copy className="size-4" />
            复制文本
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!summary || exportingPng}
            onClick={() => void handleExportPng()}
          >
            {exportingPng ? (
              <Spinner className="size-4" aria-hidden="true" role="presentation" />
            ) : (
              <ImageDown className="size-4" />
            )}
            {exportingPng ? '生成中…' : '保存图片'}
          </Button>
          <Button variant="outline" size="sm" disabled={!summary} onClick={() => window.print()}>
            <Printer className="size-4" />
            打印速览
          </Button>
        </div>
      </div>

      {/* 观察窗口切换 */}
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        {VISIT_WINDOW_OPTIONS.map((option) => (
          <QuickChip key={option.hours} active={hours === option.hours} onClick={() => setHours(option.hours)}>
            {option.label}
          </QuickChip>
        ))}
      </div>

      <Alert variant="default" className="border-warning/40 bg-warning-soft/25">
        <AlertCircle className="size-4 text-warning" strokeWidth={1.8} aria-hidden="true" />
        <AlertTitle>仅供就医前沟通参考，不替代医生诊疗</AlertTitle>
        <AlertDescription>
          用药间隔与体温统计仅依据家庭记录自动计算；具体退烧指征、剂量及再次给药时间请务必遵医嘱或核对药品说明书。
        </AlertDescription>
      </Alert>

      {summaryQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
        </div>
      ) : summaryQuery.isError ? (
        <Card className="border-destructive/40 bg-destructive-soft/25">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <span className="text-sm text-destructive-soft-foreground">
              {summaryQuery.error instanceof Error ? summaryQuery.error.message : '加载就医速览失败'}
            </span>
            <Button variant="outline" size="sm" onClick={() => void summaryQuery.refetch()}>
              <RotateCw className="size-3.5" />
              重新加载
            </Button>
          </CardContent>
        </Card>
      ) : summary ? (
        <>
          {/* 核心病程 KPI 栏 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Card>
              <CardHeader className="pb-1.5">
                <CardDescription>窗口最高体温</CardDescription>
              </CardHeader>
              <CardContent className="space-y-1">
                <p
                  className={cn(
                    'text-2xl font-semibold tabular-nums',
                    summary.peak_temp_c !== null && summary.peak_temp_c >= 37.3 && 'text-destructive',
                  )}
                >
                  {summary.peak_temp_c !== null ? `${summary.peak_temp_c.toFixed(1)} ℃` : '—'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {summary.peak_temp_at ? formatLocalDateTimeShort(summary.peak_temp_at) : '观察窗口内暂无测温'}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-1.5">
                <CardDescription>发热记录次数（≥ 37.3 ℃）</CardDescription>
              </CardHeader>
              <CardContent className="space-y-1">
                <p className="text-2xl font-semibold tabular-nums">{summary.fever_count} 次</p>
                <p className="text-xs text-muted-foreground tabular-nums">共测温 {summary.temperatures.length} 次</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-1.5">
                <CardDescription>当前核对体重</CardDescription>
              </CardHeader>
              <CardContent className="space-y-1">
                <p className="text-2xl font-semibold tabular-nums">
                  {summary.latest_weight_kg !== null ? `${summary.latest_weight_kg.toFixed(2)} kg` : '—'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {summary.latest_weight_at ? formatLocalDateTimeShort(summary.latest_weight_at) : '沿用出生体重档案'}
                </p>
              </CardContent>
            </Card>
          </div>

          {/* 体温变化趋势与测量明细 */}
          <ChartCard
            title="体温变化趋势"
            description={`${formatVisitWindowLabel(summary.window_hours)}体温折线（37.3℃ 参考虚线）`}
            status={{
              isLoading: false,
              isError: false,
            }}
            empty={{
              isEmpty: tempChartData.length === 0,
              title: '观察窗口内暂无体温记录',
              description: '在健康观察中记下体温后，这里会自动绘出波动趋势。',
            }}
          >
            <div className="space-y-4">
              <ChartContainer config={tempChartConfig} className="h-56 w-full">
                <LineChart data={tempChartData} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border/60" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} className="text-xs" />
                  <YAxis domain={[35.5, 41]} tickLine={false} axisLine={false} width={44} className="text-xs" />
                  <ReferenceLine y={37.3} stroke="var(--warning)" strokeDasharray="4 4" />
                  <ChartTooltip
                    content={({ active, payload }) => {
                      const row = payload?.[0]?.payload as (typeof tempChartData)[number] | undefined;
                      if (!active || !row) return null;
                      return (
                        <ChartTooltipCard title={row.fullTime}>
                          <ChartTooltipRow
                            label="体温"
                            value={`${row.temperature_c.toFixed(1)} ℃`}
                            swatchClass="bg-health"
                          />
                          {row.note ? <ChartTooltipRow label="备注" value={row.note} /> : null}
                        </ChartTooltipCard>
                      );
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="temperature_c"
                    stroke="var(--health)"
                    strokeWidth={2.2}
                    dot={{ r: 3.5 }}
                  />
                </LineChart>
              </ChartContainer>

              <div className="divide-y divide-border/70 rounded-xl border border-border/70">
                {summary.temperatures
                  .slice()
                  .reverse()
                  .map((item) => {
                    const sev = getTemperatureSeverity(item.temperature_c);
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm"
                      >
                        <div className="flex items-center gap-2">
                          <Thermometer className="size-4 text-health" />
                          <span className="font-semibold tabular-nums">{item.temperature_c.toFixed(1)} ℃</span>
                          <Badge variant={sev.level === 'normal' ? 'health' : sev.level}>{sev.label}</Badge>
                          {item.note ? <span className="text-xs text-muted-foreground">· {item.note}</span> : null}
                        </div>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatLocalDateTimeShort(item.recorded_at)}
                        </span>
                      </div>
                    );
                  })}
              </div>
            </div>
          </ChartCard>

          {/* 用药时间间隔与明细 */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Pill className="size-4 text-health" />
                用药与退烧药间隔参考
              </CardTitle>
              <CardDescription>按药品汇总最近一次给药距今时间与窗口累计次数（仅供参考）</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {summary.medicine_latest.length === 0 ? (
                <p className="text-sm text-muted-foreground">观察窗口内暂无用药记录。</p>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {summary.medicine_latest.map((item) => (
                      <div
                        key={item.medicine_name}
                        className="flex flex-col gap-1 rounded-xl border border-border/75 bg-muted/25 px-3.5 py-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{item.medicine_name}</span>
                          <Badge variant="health">窗口 {item.dose_count} 次</Badge>
                        </div>
                        <p className="text-sm font-medium text-primary tabular-nums">
                          距上次给药：{formatDurationMin(item.elapsed_min)}
                        </p>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          最近：{formatLocalDateTimeShort(item.last_taken_at)}
                          {item.last_dosage ? ` · 剂量 ${item.last_dosage}` : ''}
                        </p>
                      </div>
                    ))}
                  </div>

                  <div className="divide-y divide-border/70 rounded-xl border border-border/70">
                    {summary.medicines.map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">{item.medicine_name}</span>
                          {item.medicine_dosage ? <Badge variant="outline">{item.medicine_dosage}</Badge> : null}
                          {item.note ? <span className="text-xs text-muted-foreground">· {item.note}</span> : null}
                        </div>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatLocalDateTimeShort(item.recorded_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {/* 近 3 日摄入与排泄摘要 */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Baby className="size-4 text-primary" />近 3 日奶量、辅食与大小便摘要
              </CardTitle>
              <CardDescription>就诊时常需核对宝宝近期精神食欲及尿量变化</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {summary.daily_intake.map((day) => (
                <div
                  key={day.date}
                  className="flex flex-col gap-1.5 rounded-xl border border-border/75 bg-muted/20 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-foreground">{formatShortCnDate(day.date)}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{day.date}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                    <Badge variant="outline">奶量 {day.total_ml} ml</Badge>
                    <Badge variant="outline">亲喂 {day.direct_breast_count} 次</Badge>
                    <Badge variant="outline">辅食 {day.solid_count} 次</Badge>
                    <Badge variant="outline">嘘嘘 {day.pee_count} 次</Badge>
                    <Badge variant="outline">便便 {day.poop_count} 次</Badge>
                    {day.watery_poop_count > 0 ? (
                      <Badge variant="warning">水样便 {day.watery_poop_count} 次</Badge>
                    ) : null}
                    {day.abnormal_stool_count > 0 ? (
                      <Badge variant="destructive">异常便色 {day.abnormal_stool_count} 次</Badge>
                    ) : null}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      ) : null}

      <Dialog open={fallbackText !== null} onOpenChange={(open) => !open && setFallbackText(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>手动复制就医速览文本</DialogTitle>
            <DialogDescription>当前环境限制自动剪贴板写入，请全选下方文本复制。</DialogDescription>
          </DialogHeader>
          <pre className="max-h-72 overflow-y-auto rounded-xl border border-border bg-muted/35 p-3 text-xs leading-relaxed whitespace-pre-wrap text-foreground">
            {fallbackText}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}
