# dashboard-insights Specification Delta

## ADDED Requirements

### Requirement: Gentle overdue KPI threshold cue on web dashboard
The web dashboard SHALL evaluate configured `feeding_warn_hours` and `diaper_warn_hours` (1–24h) against `last_feeding_at` and `last_diaper_at`, softly applying warning styling and a gentle reminder subtext on the `今日喂养` and `今日护理` KPI cards when elapsed time reaches the threshold within 48 hours, and allowing managers/owners to configure thresholds in `/settings`.

#### Scenario: Highlight feeding or diaper KPI card gently when threshold is exceeded
- **WHEN** a Baby Profile configures `feeding_warn_hours: 4` or `diaper_warn_hours: 6` and the elapsed time since the latest feeding or diaper is between that threshold and 48 hours
- **THEN** `/dashboard` applies gentle warning styling and an overdue subtext hint on the corresponding KPI card without intrusive alerts or alarms
