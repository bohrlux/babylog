import { describe, expect, it } from 'vitest';
import {
  buildCalendarIcsOptions,
  buildClinicSuggestions,
  buildVaccineCalendarMonth,
  computeVaccineAttentionBadge,
  countVaccineFilters,
  filterVaccineDoses,
  formatDaysUntilLabel,
  formatDoseOrderLabel,
  formatDoseShortTitle,
  getAlertBadgeMeta,
  getSameDaySiteSuggestion,
  getSuggestedManufacturers,
  groupDosesByAgeStage,
  resolveCalendarExportTarget,
  resolvePreferredClinic,
  summarizeVaccineMetrics,
  type VaccineNextFocus,
} from '@/lib/vaccines';
import { createVaccineDose, createVaccineSummary } from '../helpers/fixtures';

describe('疫苗总览汇总与导航角标计算', () => {
  it('summarizeVaccineMetrics 汇总完成率、逾期与临期总数，空摘要全零兜底', () => {
    expect(summarizeVaccineMetrics(undefined)).toEqual({
      nipPercent: 0,
      optionalPercent: 0,
      overdueTotal: 0,
      dueSoonTotal: 0,
      attentionTotal: 0,
    });

    const metrics = summarizeVaccineMetrics(
      createVaccineSummary({
        nip_total: 22,
        nip_completed: 11,
        optional_total: 3,
        optional_completed: 1,
        overdue_count: 1,
        scheduled_overdue_count: 2,
        due_soon_count: 3,
        scheduled_soon_count: 1,
      }),
    );
    expect(metrics).toEqual({
      nipPercent: 50,
      optionalPercent: 33,
      overdueTotal: 3,
      dueSoonTotal: 4,
      attentionTotal: 7,
    });
  });

  it('computeVaccineAttentionBadge 避免产院待确认与逾期临期重复累加，仅存在逾期时标 urgent', () => {
    expect(computeVaccineAttentionBadge(undefined)).toEqual({ count: 0, urgent: false });

    // 产院待确认 2 剂与 attentionTotal=1 重叠时取最大值 2，无逾期则非紧急
    expect(
      computeVaccineAttentionBadge(
        createVaccineSummary({
          birth_confirm_pending: true,
          birth_pending_dose_ids: [1, 2],
          due_soon_count: 1,
        }),
      ),
    ).toEqual({ count: 2, urgent: false });

    // 常规 attentionTotal=4 大于产院待确认 2 剂时取 4，含预约逾期时标 urgent=true
    expect(
      computeVaccineAttentionBadge(
        createVaccineSummary({
          birth_confirm_pending: true,
          birth_pending_dose_ids: [1, 2],
          scheduled_overdue_count: 1,
          due_soon_count: 3,
        }),
      ),
    ).toEqual({ count: 4, urgent: true });
  });
});

describe('门诊推荐、同苗厂家与同日左右交替部位建议', () => {
  it('resolvePreferredClinic 与 buildClinicSuggestions 优先固定常去门诊并去重裁剪空白', () => {
    expect(resolvePreferredClinic('  城西社区卫生服务中心 ', ['妇幼保健院'])).toBe('城西社区卫生服务中心');
    expect(resolvePreferredClinic('  ', [' 妇幼保健院 ', '社区医院'])).toBe('妇幼保健院');
    expect(resolvePreferredClinic('', [])).toBe('');

    expect(buildClinicSuggestions(' 城西社区 ', ['', '妇幼保健院', '城西社区', ' 妇幼保健院 ', '儿童医院'])).toEqual([
      '城西社区',
      '妇幼保健院',
      '儿童医院',
    ]);
  });

  it('getSuggestedManufacturers 按最近接种日降序去重并限 3 个，正确区分模板疫苗与自定义疫苗', () => {
    const target = createVaccineDose({ id: 10, template_code: 'pcv13', vaccine_name: '13 价肺炎' });
    const allDoses = [
      target,
      createVaccineDose({ id: 1, template_code: 'pcv13', vaccinated_at: '2026-08-01', manufacturer: '辉瑞' }),
      createVaccineDose({ id: 2, template_code: 'pcv13', vaccinated_at: '2026-10-01', manufacturer: '沃森' }),
      createVaccineDose({ id: 3, template_code: 'pcv13', vaccinated_at: '2026-10-01', manufacturer: '民海' }),
      createVaccineDose({ id: 4, template_code: 'pcv13', vaccinated_at: '2026-09-01', manufacturer: '辉瑞' }),
      createVaccineDose({ id: 5, template_code: 'pcv13', vaccinated_at: '2026-07-01', manufacturer: '第四厂家' }),
      createVaccineDose({ id: 6, template_code: 'hepb', vaccinated_at: '2026-11-01', manufacturer: '其他模板厂家' }),
    ];

    // 同日 id 更大者优先（id=3 民海 排在 id=2 沃森 之前），然后是 9 月的辉瑞，满 3 个截断
    expect(getSuggestedManufacturers(target, allDoses)).toEqual(['民海', '沃森', '辉瑞']);

    const customTarget = createVaccineDose({ id: 20, template_code: null, vaccine_name: '自定义脑膜炎' });
    const customList = [
      customTarget,
      createVaccineDose({
        id: 21,
        template_code: null,
        vaccine_name: '自定义脑膜炎',
        vaccinated_at: '2026-09-01',
        manufacturer: '康希诺',
      }),
      createVaccineDose({
        id: 22,
        template_code: 'men',
        vaccine_name: '自定义脑膜炎',
        vaccinated_at: '2026-10-01',
        manufacturer: '有模板编码不混入',
      }),
    ];
    expect(getSuggestedManufacturers(customTarget, customList)).toEqual(['康希诺']);
  });

  it('getSameDaySiteSuggestion 推导同日左右交替注射部位，双侧已用或口服时不再推荐', () => {
    const doses = [
      createVaccineDose({ id: 1, status: 'completed', vaccinated_at: '2026-11-23', site: '左上臂' }),
      createVaccineDose({ id: 2, status: 'scheduled', vaccinated_at: '2026-11-23', site: '右上臂' }),
      createVaccineDose({ id: 3, status: 'completed', vaccinated_at: '2026-11-22', site: '右上臂' }),
    ];
    expect(getSameDaySiteSuggestion(99, '2026-11-23', doses)).toEqual({
      usedSites: ['左上臂'],
      recommendedSite: '右上臂',
    });

    const bothUsed = [
      ...doses,
      createVaccineDose({ id: 4, status: 'completed', vaccinated_at: '2026-11-23', site: '右上臂' }),
    ];
    expect(getSameDaySiteSuggestion(99, '2026-11-23', bothUsed)).toEqual({
      usedSites: ['右上臂', '左上臂'],
      recommendedSite: null,
    });
    expect(getSameDaySiteSuggestion(99, '', bothUsed)).toEqual({ usedSites: [], recommendedSite: null });
  });
});

describe('状态徽章、倒计时、筛选计数与月龄分组', () => {
  it('覆盖全部 7 种提醒态文案与基础格式化函数', () => {
    expect(getAlertBadgeMeta('completed')).toMatchObject({ label: '已接种', variant: 'success' });
    expect(getAlertBadgeMeta('scheduled_overdue')).toMatchObject({ label: '预约已过', variant: 'destructive' });
    expect(getAlertBadgeMeta('scheduled_soon')).toMatchObject({ label: '即将接种', variant: 'info' });
    expect(getAlertBadgeMeta('scheduled')).toMatchObject({ label: '已预约', variant: 'info' });
    expect(getAlertBadgeMeta('overdue')).toMatchObject({ label: '待补种/补录', variant: 'destructive' });
    expect(getAlertBadgeMeta('due_soon')).toMatchObject({ label: '近期可接种', variant: 'warning' });
    expect(getAlertBadgeMeta('upcoming')).toMatchObject({ label: '未到龄', variant: 'secondary' });

    expect(formatDaysUntilLabel(-3, 'completed')).toBe('已完成');
    expect(formatDaysUntilLabel(0, 'pending')).toBe('就在今天');
    expect(formatDaysUntilLabel(1, 'scheduled')).toBe('明天');
    expect(formatDaysUntilLabel(5, 'pending')).toBe('还有 5 天');
    expect(formatDaysUntilLabel(-2, 'scheduled')).toBe('预约已过 2 天');
    expect(formatDaysUntilLabel(-4, 'pending')).toBe('已过预计日 4 天');

    expect(formatDoseOrderLabel({ dose_number: 1, total_doses: 1 })).toBe('单剂全程');
    expect(formatDoseOrderLabel({ dose_number: 2, total_doses: 3 })).toBe('第 2 / 3 剂');
    expect(formatDoseShortTitle({ short_name: '卡介苗', dose_number: 1, total_doses: 1 })).toBe('卡介苗');
    expect(formatDoseShortTitle({ short_name: '乙肝', dose_number: 2, total_doses: 3 })).toBe('乙肝 第2剂');
  });

  it('filterVaccineDoses 与 countVaccineFilters 在状态与分类交叉筛选下计数严格一致', () => {
    const doses = [
      createVaccineDose({ id: 1, category: 'nip', status: 'completed', alert_state: 'completed' }),
      createVaccineDose({ id: 2, category: 'nip', status: 'pending', alert_state: 'overdue' }),
      createVaccineDose({ id: 3, category: 'optional', status: 'scheduled', alert_state: 'scheduled_soon' }),
      createVaccineDose({ id: 4, category: 'optional', status: 'pending', alert_state: 'upcoming' }),
    ];

    expect(filterVaccineDoses(doses, 'attention', 'all').map((d) => d.id)).toEqual([2, 3]);
    expect(filterVaccineDoses(doses, 'attention', 'optional').map((d) => d.id)).toEqual([3]);

    const counts = countVaccineFilters(doses, 'attention', 'optional');
    expect(counts.statusCounts).toEqual({
      all: 2,
      attention: 1,
      scheduled: 1,
      pending: 1,
      completed: 0,
    });
    expect(counts.categoryCounts).toEqual({
      all: 2,
      nip: 1,
      optional: 1,
    });
  });

  it('groupDosesByAgeStage 按月龄升序分组，earliestDate 优先从未完成剂次取最早且合并混杂标签', () => {
    const doses = [
      createVaccineDose({
        id: 1,
        age_months: 6,
        age_label: '6月龄',
        status: 'completed',
        effective_date: '2026-06-01',
      }),
      createVaccineDose({
        id: 2,
        age_months: 6,
        age_label: '6月龄起',
        status: 'pending',
        alert_state: 'due_soon',
        effective_date: '2026-06-15',
      }),
      createVaccineDose({
        id: 3,
        age_months: 24,
        age_label: '2周岁',
        status: 'completed',
        effective_date: '2028-07-15',
      }),
    ];

    const groups = groupDosesByAgeStage(doses);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      ageMonths: 6,
      ageLabel: '6月龄',
      completedCount: 1,
      totalCount: 2,
      allCompleted: false,
      hasAttention: true,
      pendingDoseIds: [2],
      // 已完成剂次日期 06-01 不得污染未完成剂次的批量默认日期 06-15
      earliestDate: '2026-06-15',
    });
    expect(groups[1]).toMatchObject({
      ageMonths: 24,
      ageLabel: '2周岁',
      allCompleted: true,
      pendingDoseIds: [],
      earliestDate: '2028-07-15',
    });
  });
});

describe('月历网格与 .ics 导出目标解析', () => {
  it('buildVaccineCalendarMonth 生成周一起始的整周网格并按日期与 ID 升序收集当月剂次', () => {
    // 2026-11-01 为周日（偏移 6），30 天共 36 格向上取整为 42 格（6 周）
    const doses = [
      createVaccineDose({ id: 9, effective_date: '2026-11-20' }),
      createVaccineDose({ id: 5, effective_date: '2026-11-10' }),
      createVaccineDose({ id: 3, effective_date: '2026-11-10' }),
      createVaccineDose({ id: 1, effective_date: '2026-10-31' }),
    ];

    const { cells, monthDoses } = buildVaccineCalendarMonth(2026, 10, doses, '2026-11-23');
    expect(cells.length % 7).toBe(0);
    expect(cells).toHaveLength(42);
    expect(cells[0]).toMatchObject({ dateKey: '2026-10-26', inCurrentMonth: false });
    expect(cells.find((c) => c.dateKey === '2026-11-23')).toMatchObject({ inCurrentMonth: true, isToday: true });
    expect(monthDoses.map((d) => d.id)).toEqual([3, 5, 9]);
  });

  it('resolveCalendarExportTarget 与 buildCalendarIcsOptions 遵守点选优先、当月最早次之与焦点兜底三级策略', () => {
    const completed = createVaccineDose({ id: 1, status: 'completed', effective_date: '2026-11-10' });
    const scheduled = createVaccineDose({
      id: 2,
      status: 'scheduled',
      effective_date: '2026-11-18',
      scheduled_time: '09:30',
      clinic_name: '妇幼保健院',
      age_label: '4月龄',
    });
    const pendingSameDay = createVaccineDose({
      id: 3,
      status: 'pending',
      effective_date: '2026-11-18',
      clinic_name: '',
      age_label: '4月龄',
    });
    const nextFocus: VaccineNextFocus = {
      kind: 'due_soon',
      target_date: '2026-12-05',
      days_until: 12,
      age_label: '5月龄',
      clinic_name: '',
      scheduled_time: '',
      dose_ids: [4],
    };
    const focusDose = createVaccineDose({ id: 4, status: 'pending', effective_date: '2026-12-05', age_label: '5月龄' });

    // 1. 显式点选当天全为已完成时返回 null，避免静默跨日导出
    expect(
      resolveCalendarExportTarget({
        selectedDateKey: '2026-11-10',
        selectedDayDoses: [completed],
        monthDoses: [completed, scheduled],
        nextFocus,
        allDoses: [completed, scheduled, focusDose],
      }),
    ).toBeNull();

    // 2. 未点选时自动选取当月最早一天的未完成剂次并合并同日多剂
    const monthTarget = resolveCalendarExportTarget({
      selectedDateKey: null,
      selectedDayDoses: [],
      monthDoses: [completed, scheduled, pendingSameDay],
      nextFocus,
      allDoses: [completed, scheduled, pendingSameDay, focusDose],
    });
    expect(monthTarget).toEqual({
      date: '2026-11-18',
      doses: [scheduled, pendingSameDay],
      isFallbackFocus: false,
    });
    if (monthTarget) {
      expect(buildCalendarIcsOptions(monthTarget, '默认社区医院', '小汤圆')).toEqual({
        uidSeed: 'cal-2026-11-18-2-3',
        babyNickname: '小汤圆',
        date: '2026-11-18',
        time: '09:30',
        location: '妇幼保健院',
        stageLabel: '4月龄',
        doses: [scheduled, pendingSameDay],
      });
    }

    // 3. 当月无未完成项时回退至 nextFocus 并标记 isFallbackFocus
    const fallbackTarget = resolveCalendarExportTarget({
      selectedDateKey: null,
      selectedDayDoses: [],
      monthDoses: [completed],
      nextFocus,
      allDoses: [completed, focusDose],
    });
    expect(fallbackTarget).toEqual({
      date: '2026-12-05',
      doses: [focusDose],
      isFallbackFocus: true,
    });
    if (fallbackTarget) {
      expect(buildCalendarIcsOptions(fallbackTarget, ' 城西社区医院 ')).toMatchObject({
        location: '城西社区医院',
        time: undefined,
      });
    }
  });
});
