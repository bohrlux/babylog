import { describe, expect, it } from 'vitest';
import { buildDashboardOneTapPresets } from '@/lib/dashboard';
import { createSmartDefaults } from '../helpers/fixtures';

describe('buildDashboardOneTapPresets 首页喂养一键直记复用预测值', () => {
  const recordedAt = '2026-12-11T13:00:00.000Z';

  it('保持 4 格宫格结构，并无缝复用时段奶量与中位亲喂时长', () => {
    const formulaDefaults = createSmartDefaults({
      feeding: {
        last_milk_subtype: 'formula',
        last_milk_ml: 120,
        suggested_milk_ml: 150,
      },
    });
    const formulaPresets = buildDashboardOneTapPresets(formulaDefaults, true);
    expect(formulaPresets).toHaveLength(4);
    expect(formulaPresets[0]?.hint).toBe('150 ml 配方奶');
    expect(formulaPresets[0]?.buildRequest(recordedAt)).toEqual({
      category: 'feeding',
      payload: { subtype: 'formula', amount_ml: 150, recorded_at: recordedAt, note: '' },
    });

    const directBreastDefaults = createSmartDefaults({
      feeding: {
        last_milk_subtype: 'breast',
        last_breast_mode: 'direct',
        suggested_breast_side: 'right',
        last_breast_duration_min: 3,
        suggested_breast_duration_min: 15,
      },
    });
    const breastPresets = buildDashboardOneTapPresets(directBreastDefaults, true);
    expect(breastPresets[0]?.hint).toBe('右侧 · 15 分钟');
    expect(breastPresets[0]?.buildRequest(recordedAt)).toEqual({
      category: 'feeding',
      payload: {
        subtype: 'breast',
        feeding_mode: 'direct',
        breast_side: 'right',
        duration_min: 15,
        recorded_at: recordedAt,
        note: '',
      },
    });
  });

  it('无历史或加载中时回退冷启动默认奶量且禁用首位喂养直记卡', () => {
    const loadingPresets = buildDashboardOneTapPresets(undefined, false);
    expect(loadingPresets).toHaveLength(4);
    expect(loadingPresets[0]?.disabled).toBe(true);
    expect(loadingPresets[0]?.hint).toBe('加载喂养习惯…');
  });
});
