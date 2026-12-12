import { describe, expect, it } from 'vitest';
import {
  applyBatchClinicChange,
  applyDetailClinicChange,
  applyDetailStatusChange,
  createBatchDoseDraft,
  createDoseDetailDraft,
  createInitialCustomRows,
  createRowsFromTemplate,
  getDefaultBirthDoseDate,
  MAX_AGE_MONTHS,
  MAX_EDITABLE_DOSES,
  nextDoseRowKey,
  reconcileBirthSelection,
  resolveAgeMonthsDueDate,
  selectBirthConfirmItems,
  validateAndBuildBatchUpdate,
  validateAndBuildBirthConfirmRequests,
  validateAndBuildCustomVaccine,
  validateAndBuildDoseUpdate,
  validateAndBuildTemplateAdd,
} from '@/components/vaccines/vaccine-codec';
import { createVaccineCatalogItem, createVaccineDose } from '../helpers/fixtures';

describe('模板排期与自定义多剂次疫苗编解码', () => {
  it('resolveAgeMonthsDueDate 执行自然月末钳位并拒绝非法月龄', () => {
    expect(resolveAgeMonthsDueDate('2026-01-31', '1')).toBe('2026-02-28');
    expect(resolveAgeMonthsDueDate('2026-01-31', '0')).toBe('2026-01-31');
    expect(resolveAgeMonthsDueDate('2026-01-31', String(MAX_AGE_MONTHS + 1))).toBeUndefined();
    expect(resolveAgeMonthsDueDate('2026-01-31', '2.5')).toBeUndefined();
    expect(resolveAgeMonthsDueDate(undefined, '2')).toBeUndefined();
  });

  it('validateAndBuildTemplateAdd 未偏离模板默认排期时省略 doses 字段，修改任一月龄或日期后携带定制 doses', () => {
    const tpl = createVaccineCatalogItem();
    const defaultRows = createRowsFromTemplate(tpl);
    expect(validateAndBuildTemplateAdd(tpl, defaultRows)).toEqual({
      ok: true,
      request: { templateCode: 'pcv13' },
      doseCount: 4,
    });

    const customized = defaultRows.map((r, idx) => (idx === 0 ? { ...r, plannedDate: '2026-09-20' } : r));
    expect(validateAndBuildTemplateAdd(tpl, customized)).toEqual({
      ok: true,
      request: {
        templateCode: 'pcv13',
        doses: [
          { age_months: 2, planned_date: '2026-09-20' },
          { age_months: 4, planned_date: null },
          { age_months: 6, planned_date: null },
          { age_months: 12, planned_date: null },
        ],
      },
      doseCount: 4,
    });

    // 空排期、超过 10 剂上限与非法月龄均被拦截
    expect(validateAndBuildTemplateAdd(tpl, [])).toEqual({ ok: false, error: '请至少保留 1 剂接种排期' });
    const tooMany = Array.from({ length: MAX_EDITABLE_DOSES + 1 }, () => ({
      key: nextDoseRowKey(),
      ageMonths: '6',
      plannedDate: '',
    }));
    expect(validateAndBuildTemplateAdd(tpl, tooMany).ok).toBe(false);
    expect(validateAndBuildTemplateAdd(tpl, [{ key: 'k1', ageMonths: '145', plannedDate: '' }]).ok).toBe(false);
  });

  it('validateAndBuildCustomVaccine 要求非空疫苗名称并规范化备注与排期', () => {
    const rows = createInitialCustomRows();
    expect(validateAndBuildCustomVaccine('   ', 'optional', rows, '')).toEqual({
      ok: false,
      error: '请填写疫苗名称',
    });
    expect(validateAndBuildCustomVaccine(' 肠道病毒 EV71 ', 'optional', rows, ' 建议 6 月龄起 ')).toEqual({
      ok: true,
      input: {
        vaccine_name: '肠道病毒 EV71',
        category: 'optional',
        note: '建议 6 月龄起',
        doses: [{ age_months: 6, planned_date: null }],
      },
    });
  });
});

describe('单剂详情草稿初始化、状态切换与全量覆写载荷校验', () => {
  it('createDoseDetailDraft 遵循实打日优先回填、口服自动预填部位与同苗厂家展开逻辑', () => {
    const oralDose = createVaccineDose({
      id: 10,
      template_code: 'rotavirus',
      route: '口服',
      status: 'pending',
      effective_date: '2026-11-20',
      site: '',
    });
    const siblingCompleted = createVaccineDose({
      id: 9,
      template_code: 'rotavirus',
      status: 'completed',
      vaccinated_at: '2026-09-20',
      manufacturer: '默沙东',
    });

    const draft = createDoseDetailDraft(oralDose, { allDoses: [siblingCompleted, oralDose], today: '2026-11-23' });
    expect(draft).toMatchObject({
      vaccinatedAt: '2026-11-20',
      site: '口服',
      detailsOpen: true,
      plannedDate: '',
    });

    // 未来预计日钳位回 today
    const futureDose = createVaccineDose({ id: 11, effective_date: '2026-12-10', route: '肌内注射' });
    expect(createDoseDetailDraft(futureDose, { allDoses: [futureDose], today: '2026-11-23' }).vaccinatedAt).toBe(
      '2026-11-23',
    );
  });

  it('状态切换自动预填首选门诊；清空或切回默认门诊时同步复位 pinAsDefault 防隐藏勾残留', () => {
    const dose = createVaccineDose({ id: 20, status: 'pending', clinic_name: '' });
    const initial = createDoseDetailDraft(dose, { allDoses: [dose], today: '2026-11-23' });

    const scheduled = applyDetailStatusChange(initial, 'scheduled', dose, {
      allDoses: [dose],
      defaultClinicName: '城西社区医院',
      recentClinics: ['妇幼保健院'],
    });
    expect(scheduled).toMatchObject({ status: 'scheduled', clinicName: '城西社区医院', clinicAutoFilled: true });

    // 手改新门诊并勾选设为默认，再改回默认门诊或清空时 pinAsDefault 必须自动复位为 false
    const pinned = { ...applyDetailClinicChange(scheduled, '儿童医院', '城西社区医院'), pinAsDefault: true };
    expect(pinned.clinicTouched).toBe(true);
    expect(pinned.clinicAutoFilled).toBe(false);
    expect(applyDetailClinicChange(pinned, '城西社区医院', '城西社区医院').pinAsDefault).toBe(false);
    expect(applyDetailClinicChange(pinned, '   ', '城西社区医院').pinAsDefault).toBe(false);
  });

  it('validateAndBuildDoseUpdate 按目标状态显式清空非当前态列，并仅在 pending && deletable 时校验并下发 age_months', () => {
    const deletableDose = createVaccineDose({ id: 30, deletable: true, age_months: 6 });
    const baseDraft = createDoseDetailDraft(deletableDose, { allDoses: [deletableDose], today: '2026-11-23' });

    // 1. 回退为 pending 态：清空预约、实打、门诊与绿本细节，并校验/下发 age_months
    const pendingRes = validateAndBuildDoseUpdate(
      {
        ...baseDraft,
        status: 'pending',
        ageMonths: '8',
        plannedDate: '2026-12-01',
        scheduledDate: '2026-11-25',
        clinicName: '妇幼保健院',
        pinAsDefault: true,
        vaccinatedAt: '2026-11-20',
        site: '左上臂',
        manufacturer: '辉瑞',
      },
      deletableDose,
      { birthDate: '2026-07-15', today: '2026-11-23' },
    );
    expect(pendingRes).toEqual({
      ok: true,
      toastTitle: '疫苗计划已更新',
      input: {
        status: 'pending',
        age_months: 8,
        planned_date: '2026-12-01',
        scheduled_date: null,
        scheduled_time: null,
        clinic_name: '',
        set_default_clinic: false,
        vaccinated_at: null,
        site: '',
        manufacturer: '',
        batch_no: '',
        reaction: '',
        note: '',
      },
    });

    // 2. completed 态不校验隐藏的非法 ageMonths，但严格校验接种日期 [birthDate, today]
    const completedRes = validateAndBuildDoseUpdate(
      {
        ...baseDraft,
        status: 'completed',
        ageMonths: 'invalid',
        vaccinatedAt: '2026-11-20',
        clinicName: ' 城西社区 ',
        pinAsDefault: true,
        site: ' 左上臂 ',
        manufacturer: ' 沃森 ',
      },
      deletableDose,
      { birthDate: '2026-07-15', today: '2026-11-23' },
    );
    expect(completedRes).toMatchObject({
      ok: true,
      toastTitle: '接种记录已保存',
      input: {
        status: 'completed',
        age_months: undefined,
        scheduled_date: null,
        clinic_name: '城西社区',
        set_default_clinic: true,
        vaccinated_at: '2026-11-20',
        site: '左上臂',
        manufacturer: '沃森',
      },
    });

    // 3. 越界接种日与空预约日拦截
    expect(
      validateAndBuildDoseUpdate({ ...baseDraft, status: 'completed', vaccinatedAt: '2026-07-14' }, deletableDose, {
        birthDate: '2026-07-15',
        today: '2026-11-23',
      }),
    ).toEqual({ ok: false, error: '实际接种日期不能早于宝宝出生日期' });
    expect(
      validateAndBuildDoseUpdate({ ...baseDraft, status: 'completed', vaccinatedAt: '2026-11-24' }, deletableDose, {
        birthDate: '2026-07-15',
        today: '2026-11-23',
      }),
    ).toEqual({ ok: false, error: '实际接种日期不能晚于今天' });
    expect(
      validateAndBuildDoseUpdate({ ...baseDraft, status: 'scheduled', scheduledDate: '' }, deletableDose, {
        birthDate: '2026-07-15',
        today: '2026-11-23',
      }),
    ).toEqual({ ok: false, error: '登记预约时请选择预约日期' });
  });
});

describe('批量预约/已接种三级门诊预填与三态空值省略语义', () => {
  it('遵守三级门诊预填优先级并在 complete 动作下钳位未来默认日期至 today', () => {
    const d1 = createVaccineDose({ id: 1, clinic_name: '妇幼保健院' });
    const d2 = createVaccineDose({ id: 2, clinic_name: '妇幼保健院' });
    const d3 = createVaccineDose({ id: 3, clinic_name: '' });
    const d4 = createVaccineDose({ id: 4, clinic_name: '' });

    // 1. 全部共用同一既有门诊 -> 直接沿用
    const shared = createBatchDoseDraft(
      { action: 'complete', doseIds: [1, 2], stageLabel: '2月龄', defaultDate: '2026-12-01' },
      { allDoses: [d1, d2, d3, d4], today: '2026-11-23', defaultClinicName: '默认社区', recentClinics: [] },
    );
    expect(shared).toMatchObject({
      date: '2026-11-23',
      clinicName: '妇幼保健院',
      clinicAutoFilled: false,
      preserveExistingClinicsHint: false,
    });

    // 2. 部分/混杂既有门诊 -> 留空并展示保留提示（遵守后端 *string 留空不覆写）
    const mixed = createBatchDoseDraft(
      { action: 'schedule', doseIds: [1, 3], stageLabel: '2月龄', defaultDate: '2026-12-01' },
      { allDoses: [d1, d2, d3, d4], today: '2026-11-23', defaultClinicName: '默认社区', recentClinics: [] },
    );
    expect(mixed).toMatchObject({
      date: '2026-12-01',
      clinicName: '',
      clinicAutoFilled: false,
      preserveExistingClinicsHint: true,
    });

    // 3. 目标剂次均无门诊 -> 自动预填默认门诊
    const emptyClinics = createBatchDoseDraft(
      { action: 'schedule', doseIds: [3, 4], stageLabel: '4月龄', defaultDate: '2026-12-05' },
      { allDoses: [d1, d2, d3, d4], today: '2026-11-23', defaultClinicName: '默认社区', recentClinics: [] },
    );
    expect(emptyClinics).toMatchObject({
      clinicName: '默认社区',
      clinicAutoFilled: true,
      preserveExistingClinicsHint: false,
    });

    // 清空或切回默认门诊同步复位 pinAsDefault
    const pinned = { ...applyBatchClinicChange(emptyClinics, '新医院', '默认社区'), pinAsDefault: true };
    expect(applyBatchClinicChange(pinned, '', '默认社区').pinAsDefault).toBe(false);
  });

  it('validateAndBuildBatchUpdate 对留空 clinicName/note 省略字段（undefined）以保留各剂既有值', () => {
    const intent = { action: 'complete' as const, doseIds: [1, 2], stageLabel: '2月龄', defaultDate: '2026-11-20' };
    const omitted = validateAndBuildBatchUpdate(
      {
        date: '2026-11-20',
        time: '',
        clinicName: '   ',
        clinicAutoFilled: false,
        preserveExistingClinicsHint: true,
        pinAsDefault: true,
        note: '  ',
      },
      intent,
      { birthDate: '2026-07-15', today: '2026-11-23' },
    );
    expect(omitted).toEqual({
      ok: true,
      toastTitle: '已标记 2 剂疫苗为已接种',
      input: {
        action: 'complete',
        dose_ids: [1, 2],
        vaccinated_at: '2026-11-20',
      },
    });
    if (omitted.ok) {
      expect('clinic_name' in omitted.input).toBe(false);
      expect('set_default_clinic' in omitted.input).toBe(false);
      expect('note' in omitted.input).toBe(false);
    }

    // 填写门诊与备注时精确裁剪下发
    const scheduleIntent = {
      action: 'schedule' as const,
      doseIds: [3],
      stageLabel: '4月龄',
      defaultDate: '2026-12-05',
    };
    const filled = validateAndBuildBatchUpdate(
      {
        date: '2026-12-05',
        time: ' 09:30 ',
        clinicName: ' 妇幼保健院 ',
        clinicAutoFilled: false,
        preserveExistingClinicsHint: false,
        pinAsDefault: true,
        note: ' 带接种本 ',
      },
      scheduleIntent,
      { birthDate: '2026-07-15', today: '2026-11-23' },
    );
    expect(filled).toEqual({
      ok: true,
      toastTitle: '已合并预约 1 剂疫苗',
      input: {
        action: 'schedule',
        dose_ids: [3],
        scheduled_date: '2026-12-05',
        scheduled_time: '09:30',
        clinic_name: '妇幼保健院',
        set_default_clinic: true,
        note: '带接种本',
      },
    });
  });
});

describe('产院出生两针批量确认对账与前置预校验', () => {
  const hepb = createVaccineDose({ id: 1, template_code: 'hepb', short_name: '乙肝' });
  const bcg = createVaccineDose({ id: 2, template_code: 'bcg', short_name: '卡介苗' });

  it('卡介苗默认取出生次日并在出生当天钳位至出生日；后台刷新保留手调日期除非出生日变更', () => {
    expect(getDefaultBirthDoseDate(hepb, '2026-07-15', '2026-07-20')).toBe('2026-07-15');
    expect(getDefaultBirthDoseDate(bcg, '2026-07-15', '2026-07-20')).toBe('2026-07-16');
    // 出生当天不能超过 today
    expect(getDefaultBirthDoseDate(bcg, '2026-07-15', '2026-07-15')).toBe('2026-07-15');

    const prev = {
      1: { checked: false, date: '2026-07-15' },
      2: { checked: true, date: '2026-07-18' },
    };
    // 出生日未变 -> 保留手调日期 07-18 与取消勾选态
    const kept = reconcileBirthSelection(prev, [hepb, bcg], '2026-07-15', '2026-07-20', false);
    expect(kept).toEqual({
      1: { checked: false, date: '2026-07-15' },
      2: { checked: true, date: '2026-07-18' },
    });

    // 宝宝出生日更正为 07-14 -> 刷新默认日期但仍保留勾选态
    const refreshed = reconcileBirthSelection(prev, [hepb, bcg], '2026-07-14', '2026-07-20', true);
    expect(refreshed).toEqual({
      1: { checked: false, date: '2026-07-14' },
      2: { checked: true, date: '2026-07-15' },
    });
  });

  it('串行提交前统一预校验全部勾选剂次日期，避免首剂落库后次剂越界导致半成功', () => {
    const selection = {
      1: { checked: true, date: '2026-07-15' },
      2: { checked: true, date: '2026-07-25' },
    };
    const items = selectBirthConfirmItems([hepb, bcg], selection, '2026-07-15', '2026-07-20');
    expect(validateAndBuildBirthConfirmRequests(items, '2026-07-15', '2026-07-20')).toEqual({
      ok: false,
      error: '「卡介苗」的接种日期需在出生日期至今天之间',
    });

    const validItems = selectBirthConfirmItems(
      [hepb, bcg],
      { 1: { checked: true, date: '2026-07-15' }, 2: { checked: false, date: '2026-07-16' } },
      '2026-07-15',
      '2026-07-20',
    );
    const built = validateAndBuildBirthConfirmRequests(validItems, '2026-07-15', '2026-07-20');
    expect(built).toMatchObject({
      ok: true,
      requests: [{ id: 1, input: { status: 'completed', vaccinated_at: '2026-07-15', scheduled_date: null } }],
    });
  });
});
