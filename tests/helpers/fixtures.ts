import type { CareRecord, FeedingRecord, HealthRecord, SleepRecord, SmartDefaults } from '@/lib/records';
import type { VaccineCatalogItem, VaccineDose, VaccineOverviewResponse } from '@/lib/vaccines';

/** 构造本地时区指定日期时刻的 UTC ISO 字符串，确保测试在任意宿主机 TZ 下往返解析一致。 */
export function localIso(year: number, month: number, day: number, hour = 12, minute = 0): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

/** 构造本地时区指定日期时刻的 Date 实例。 */
export function localDate(year: number, month: number, day: number, hour = 12, minute = 0): Date {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/** 构造智能默认值夹具，支持按分类局部覆盖。 */
export function createSmartDefaults(overrides?: {
  feeding?: Partial<SmartDefaults['feeding']>;
  sleep?: Partial<SmartDefaults['sleep']>;
  health?: Partial<SmartDefaults['health']>;
  care?: Partial<SmartDefaults['care']>;
}): SmartDefaults {
  return {
    feeding: {
      last_milk_ml: 120,
      frequent_milk_ml: [120, 90, 150],
      last_feeding_subtype: 'formula',
      last_milk_subtype: 'formula',
      last_breast_mode: 'direct',
      last_breast_duration_min: 18,
      last_breast_side: 'left',
      suggested_breast_side: 'right',
      recent_solids: [{ food: '高铁米粉', amount: '3 勺' }],
      ...overrides?.feeding,
    },
    sleep: {
      suggested_nap_min: 50,
      suggested_night_min: 540,
      ...overrides?.sleep,
    },
    health: {
      last_temperature_c: 36.7,
      recent_medicines: [{ name: '维生素 D3', dosage: '400 IU' }],
      ...overrides?.health,
    },
    care: {
      recent_other_titles: ['抚触按摩', '剪指甲'],
      ...overrides?.care,
    },
  };
}

/** 构造喂养记录夹具。 */
export function createFeedingRecord(overrides: Partial<FeedingRecord> = {}): FeedingRecord {
  return {
    id: 1,
    subtype: 'formula',
    feeding_mode: null,
    breast_side: null,
    amount_ml: 120,
    duration_min: null,
    solid_food: null,
    solid_amount: null,
    acceptance: null,
    first_try: false,
    reaction: null,
    recorded_at: localIso(2026, 11, 23, 9, 30),
    note: '',
    created_by: null,
    updated_by: null,
    created_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
    ...overrides,
  };
}

/** 构造睡眠记录夹具。 */
export function createSleepRecord(overrides: Partial<SleepRecord> = {}): SleepRecord {
  return {
    id: 2,
    subtype: 'nap',
    started_at: localIso(2026, 11, 23, 13, 0),
    ended_at: localIso(2026, 11, 23, 14, 15),
    duration_min: 75,
    note: '',
    created_by: null,
    updated_by: null,
    created_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
    ...overrides,
  };
}

/** 构造日常护理记录夹具。 */
export function createCareRecord(overrides: Partial<CareRecord> = {}): CareRecord {
  return {
    id: 3,
    subtype: 'diaper',
    diaper_kind: 'pee',
    stool_consistency: null,
    stool_color: null,
    care_title: null,
    recorded_at: localIso(2026, 11, 23, 10, 0),
    note: '',
    created_by: null,
    updated_by: null,
    created_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
    ...overrides,
  };
}

/** 构造健康与生长记录夹具。 */
export function createHealthRecord(overrides: Partial<HealthRecord> = {}): HealthRecord {
  return {
    id: 4,
    subtype: 'growth',
    temperature_c: null,
    medicine_name: null,
    medicine_dosage: null,
    weight_kg: 7.5,
    height_cm: 66.5,
    head_cm: 42.0,
    tooth_note: null,
    recorded_at: localIso(2026, 11, 23, 11, 0),
    note: '',
    created_by: null,
    updated_by: null,
    created_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
    ...overrides,
  };
}

/** 构造疫苗剂次夹具。 */
export function createVaccineDose(overrides: Partial<VaccineDose> = {}): VaccineDose {
  return {
    id: 101,
    template_code: 'hepb',
    dose_number: 1,
    total_doses: 3,
    vaccine_name: '乙肝疫苗',
    category: 'nip',
    age_months: 0,
    age_label: '出生时',
    planned_date: null,
    status: 'pending',
    scheduled_date: null,
    scheduled_time: null,
    clinic_name: '',
    vaccinated_at: null,
    site: '',
    manufacturer: '',
    batch_no: '',
    reaction: '',
    note: '',
    short_name: '乙肝',
    default_due_date: '2026-07-15',
    effective_date: '2026-07-15',
    alert_state: 'upcoming',
    days_until: 30,
    deletable: false,
    prevents: '乙型病毒性肝炎',
    route: '肌内注射',
    dose_tip: '出生 24 小时内尽早接种',
    precautions_before: ['确认体温正常'],
    precautions_after: ['现场留观 30 分钟'],
    risk_warning: '',
    ...overrides,
  };
}

/** 构造疫苗总览摘要夹具。 */
export function createVaccineSummary(
  overrides: Partial<VaccineOverviewResponse['summary']> = {},
): VaccineOverviewResponse['summary'] {
  return {
    scheduled_count: 0,
    nip_total: 22,
    nip_completed: 6,
    optional_total: 0,
    optional_completed: 0,
    overdue_count: 0,
    due_soon_count: 0,
    scheduled_soon_count: 0,
    scheduled_overdue_count: 0,
    birth_confirm_pending: false,
    birth_pending_dose_ids: [],
    next_focus: null,
    ...overrides,
  };
}

/** 构造疫苗自费模板夹具。 */
export function createVaccineCatalogItem(overrides: Partial<VaccineCatalogItem> = {}): VaccineCatalogItem {
  return {
    code: 'pcv13',
    name: '13 价肺炎球菌多糖结合疫苗',
    prevents: '肺炎链球菌感染',
    route: '肌内注射',
    risk_warning: '按月龄程序接种',
    dose_count: 4,
    added: false,
    added_dose_count: 0,
    doses: [
      { dose_number: 1, age_months: 2, age_label: '2月龄', dose_tip: '基础第 1 剂' },
      { dose_number: 2, age_months: 4, age_label: '4月龄', dose_tip: '基础第 2 剂' },
      { dose_number: 3, age_months: 6, age_label: '6月龄', dose_tip: '基础第 3 剂' },
      { dose_number: 4, age_months: 12, age_label: '12月龄', dose_tip: '加强针' },
    ],
    ...overrides,
  };
}
