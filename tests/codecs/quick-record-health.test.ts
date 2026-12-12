import { describe, expect, it } from 'vitest';
import {
  buildHealthOneTapMedicines,
  createDefaultHealthForm,
  HEALTH_BOUNDS,
  healthFormFromRecord,
  resolveHealthPresets,
  resolveTemperaturePresets,
  validateAndBuildHealthSubmission,
} from '@/components/quick-record/codecs/health';
import { createHealthRecord, createSmartDefaults, localDate, localIso } from '../helpers/fixtures';

describe('resolveHealthPresets、resolveTemperaturePresets、createDefaultHealthForm 与 healthFormFromRecord', () => {
  it('优先使用排序后的药品历史，空历史回退默认维生素建议', () => {
    expect(resolveHealthPresets(undefined)).toEqual([
      { name: '维生素 D3', dosage: '1 粒' },
      { name: '维生素 AD', dosage: '1 粒' },
    ]);
    const defaults = createSmartDefaults({ health: { recent_medicines: [{ name: '益生菌', dosage: '1 袋' }] } });
    expect(resolveHealthPresets(defaults)).toEqual([{ name: '益生菌', dosage: '1 袋' }]);

    const rankedDefaults = createSmartDefaults({
      health: {
        recent_medicines: [{ name: '维生素 AD', dosage: '1 粒' }],
        ranked_medicines: [
          { name: '维生素 D3', dosage: '2 粒' },
          { name: '维生素 AD', dosage: '1 粒', taken_today: true, group_done_today: true },
        ],
      },
    });
    expect(resolveHealthPresets(rankedDefaults)[0]?.name).toBe('维生素 D3');
  });

  it('动态体温胶囊优先使用后端预测档位，空历史回退默认 5 档', () => {
    expect(resolveTemperaturePresets(undefined)).toEqual([36.5, 36.8, 37.3, 38.0, 38.5]);
    const feverDefaults = createSmartDefaults({
      health: {
        last_temperature_c: 38.6,
        temperature: {
          value_c: 38.6,
          mode: 'fever',
          reason: '发烧观测中 · 参考上次体温',
          presets: [37.3, 38.0, 38.5, 38.6, 38.9],
          normal_baseline_c: 36.5,
        },
      },
    });
    expect(resolveTemperaturePresets(feverDefaults, true)).toEqual([37.3, 38.0, 38.5, 38.6, 38.9]);
    // 往日补录在当日发烧态下隔离发烧档位与今日高热值，回退正常中位数与标准 5 档
    expect(resolveTemperaturePresets(feverDefaults, false)).toEqual([36.5, 36.8, 37.3, 38.0, 38.5]);
    expect(createDefaultHealthForm(undefined, feverDefaults, false).temperatureText).toBe('36.5');

    const feverNoNormalDefaults = createSmartDefaults({
      health: {
        last_temperature_c: 38.6,
        temperature: {
          value_c: 38.6,
          mode: 'fever',
          reason: '发烧观测中 · 参考上次体温',
          presets: [37.3, 38.0, 38.5, 38.6, 38.9],
        },
      },
    });
    expect(createDefaultHealthForm(undefined, feverNoNormalDefaults, false).temperatureText).toBe('36.6');
  });

  it('实时新建启用高置信交替用药预填、常态/发烧体温与默认子类型；低置信留空；往日补录隔离今日预填', () => {
    const dueDefaults = createSmartDefaults({
      health: {
        last_temperature_c: 38.8,
        suggested_subtype: 'medicine',
        temperature: {
          value_c: 36.5,
          mode: 'normal',
          reason: '参考近期正常体温',
          presets: [36.5, 36.8, 37.3, 38.0, 38.5],
        },
        predicted_medicine: {
          name: '维生素 D3',
          dosage: '1 粒',
          confidence: 'high',
          reason: '上次用 维生素 AD · 今日轮到',
          pattern: 'cross_day_cycle',
        },
      },
    });

    // 未指定子类型实时新建：切至 medicine，预填 D3 与理由，体温采用正常中位数 36.5
    expect(createDefaultHealthForm(undefined, dueDefaults, true)).toEqual({
      subtype: 'medicine',
      temperatureText: '36.5',
      medicineName: '维生素 D3',
      medicineDosage: '1 粒',
      temperatureHint: '参考近期正常体温',
      temperatureMode: 'normal',
      medicineAutoFillReason: '上次用 维生素 AD · 今日轮到',
    });

    // 显式指定 temperature 入口绝不被 suggested_subtype 覆盖
    expect(createDefaultHealthForm('temperature', dueDefaults, true).subtype).toBe('temperature');

    // 低置信药品不自动填入输入框
    const lowDefaults = createSmartDefaults({
      health: {
        predicted_medicine: {
          name: '益生菌',
          dosage: '1 袋',
          confidence: 'low',
          reason: '近期常用',
          pattern: 'time_slot',
        },
      },
    });
    expect(createDefaultHealthForm('medicine', lowDefaults, true)).toMatchObject({
      medicineName: '',
      medicineDosage: '',
    });

    // 往日补录关闭今日实时预测：不切子类型、不预填今日 D3，保留正常体温基线 36.5
    expect(createDefaultHealthForm(undefined, dueDefaults, false)).toEqual({
      subtype: 'temperature',
      temperatureText: '36.5',
      medicineName: '',
      medicineDosage: '',
    });
  });

  it('构建健康页一键用药条：待服高置信药置顶高亮带理由，今日已记/同组已完成项降权标注且保留可点', () => {
    const due = buildHealthOneTapMedicines(
      createSmartDefaults({
        health: {
          predicted_medicine: {
            name: '维生素 D3',
            dosage: '1 粒',
            confidence: 'high',
            reason: '上次用 维生素 AD · 今日轮到',
            pattern: 'cross_day_cycle',
          },
          ranked_medicines: [
            { name: '维生素 D3', dosage: '1 粒' },
            { name: '维生素 AD', dosage: '1 粒' },
            { name: '益生菌', dosage: '1 袋' },
          ],
        },
      }),
    );
    expect(due.suggestionReason).toBe('上次用 维生素 AD · 今日轮到');
    expect(due.items[0]).toMatchObject({ isSuggested: true, badgeLabel: '今日轮到', isDoneToday: false });

    const completed = buildHealthOneTapMedicines(
      createSmartDefaults({
        health: {
          ranked_medicines: [
            { name: '益生菌', dosage: '1 袋' },
            { name: '维生素 D3', dosage: '1 粒', taken_today: true, group_done_today: true },
            { name: '维生素 AD', dosage: '1 粒', group_done_today: true },
          ],
        },
      }),
    );
    expect(completed.suggestionReason).toBeUndefined();
    expect(completed.items).toHaveLength(3);
    expect(completed.items[0]).toMatchObject({ isSuggested: false, isDoneToday: false });
    expect(completed.items[1]).toMatchObject({ isSuggested: false, badgeLabel: '今日已记', isDoneToday: true });
    expect(completed.items[2]).toMatchObject({ isSuggested: false, badgeLabel: '今日已记', isDoneToday: true });

    // 日内短间隔退烧药交替（同日均 taken_today=true）：轮到下一药必须高亮并带「交替建议」与理由，不能误降权为「今日已记」
    const intraday = buildHealthOneTapMedicines(
      createSmartDefaults({
        health: {
          predicted_medicine: {
            name: '对乙酰氨基酚',
            dosage: '3 ml',
            confidence: 'high',
            reason: '近 24h 交替用药 · 上次用 布洛芬',
            pattern: 'intraday_alternation',
          },
          ranked_medicines: [
            { name: '对乙酰氨基酚', dosage: '3 ml', taken_today: true },
            { name: '布洛芬', dosage: '2.5 ml', taken_today: true },
          ],
        },
      }),
    );
    expect(intraday.suggestionReason).toBe('近 24h 交替用药 · 上次用 布洛芬');
    expect(intraday.items[0]).toMatchObject({
      isSuggested: true,
      badgeLabel: '交替建议',
      isDoneToday: false,
    });
    expect(intraday.items[1]).toMatchObject({
      isSuggested: false,
      badgeLabel: '今日已记',
      isDoneToday: true,
    });
  });

  it('体温格式化保留 1 位小数并正确回填用药记录', () => {
    const defaults = createSmartDefaults({ health: { last_temperature_c: 37 } });
    expect(createDefaultHealthForm('medicine', defaults)).toEqual({
      subtype: 'medicine',
      temperatureText: '37.0',
      medicineName: '',
      medicineDosage: '',
    });

    const medRec = createHealthRecord({
      subtype: 'medicine',
      temperature_c: null,
      medicine_name: '维生素 D3',
      medicine_dosage: '1 粒',
    });
    expect(healthFormFromRecord(medRec, defaults)).toEqual({
      subtype: 'medicine',
      temperatureText: '37.0',
      medicineName: '维生素 D3',
      medicineDosage: '1 粒',
    });
  });
});

describe('validateAndBuildHealthSubmission', () => {
  const now = localDate(2026, 11, 23, 15, 0);
  const ctx = { dateStr: '2026-11-23', timeStr: '14:30', note: '', now };

  it('接受闭区间 [34.0, 43.0] ℃ 体温与有效用药载荷，隐藏字段不互相干扰', () => {
    const minTemp = validateAndBuildHealthSubmission(
      { subtype: 'temperature', temperatureText: String(HEALTH_BOUNDS.tempMin), medicineName: '', medicineDosage: '' },
      ctx,
    );
    expect(minTemp).toEqual({
      ok: true,
      request: {
        category: 'health',
        id: undefined,
        payload: {
          subtype: 'temperature',
          temperature_c: 34.0,
          recorded_at: localIso(2026, 11, 23, 14, 30),
          note: '',
        },
      },
      toastTitle: '已记录一笔健康数据',
    });

    const maxTemp = validateAndBuildHealthSubmission(
      { subtype: 'temperature', temperatureText: '43.0', medicineName: '', medicineDosage: '' },
      { ...ctx, editId: 18 },
    );
    expect(maxTemp).toMatchObject({ ok: true, request: { id: 18 }, toastTitle: '健康记录已更新' });

    // 用药模式下留空剂量转 null，且非法隐藏体温不阻塞提交
    const med = validateAndBuildHealthSubmission(
      { subtype: 'medicine', temperatureText: 'abc', medicineName: ' 益生菌 ', medicineDosage: '   ' },
      ctx,
    );
    expect(med).toMatchObject({
      ok: true,
      request: { payload: { subtype: 'medicine', medicine_name: '益生菌', medicine_dosage: null } },
    });
  });

  it('拒绝越界或非数值体温、空药名与未来时间', () => {
    for (const badTemp of ['', '33.9', '43.1', '36.6℃']) {
      const res = validateAndBuildHealthSubmission(
        { subtype: 'temperature', temperatureText: badTemp, medicineName: '', medicineDosage: '' },
        ctx,
      );
      expect(res.ok).toBe(false);
    }

    expect(
      validateAndBuildHealthSubmission(
        { subtype: 'medicine', temperatureText: '36.6', medicineName: '  ', medicineDosage: '1 粒' },
        ctx,
      ),
    ).toEqual({ ok: false, error: '请填写药品或营养剂名称' });

    expect(
      validateAndBuildHealthSubmission(
        { subtype: 'temperature', temperatureText: '36.6', medicineName: '', medicineDosage: '' },
        { ...ctx, timeStr: '15:06' },
      ),
    ).toEqual({ ok: false, error: '记录时间不能晚于当前时间' });
  });
});
