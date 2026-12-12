## MODIFIED Requirements

### Requirement: Unified Health and Growth navigation and Growth workspace
The web application SHALL organize navigation into four flat sidebar groups (`成长概览`: `/dashboard`, `/daily`, `/insights`; `日常照护`: `/feeding`, `/sleep`, `/care`; `健康与成长`: `/health`, `/vaccines`, `/growth`; `设置`: `/settings`, admin-only `/admin/users`), place `看板 / 日志 / [+] / 喂养 / 睡眠` in the mobile bottom tab bar (keeping `/care` in the drawer and dashboard), keep `/health` focused on temperature and medicine, and provide `/growth` with overview, WHO curve, and `all` list.

#### Scenario: View separated Health and Growth pages
- **WHEN** an authenticated User navigates `/daily`, `/insights`, `/health`, and `/growth` and inspects the desktop sidebar groups and mobile bottom tab bar
- **THEN** `/daily` (`每日日志`) and `/insights` appear under `成长概览`, the mobile bottom tab bar exposes `看板 / 日志 / [+] / 喂养 / 睡眠` with `/care` remaining in the mobile drawer and dashboard, `/health` filters and displays only `temperature` and `medicine` records (`全部 / 体温 / 用药`), `/growth` displays a top overview card with latest measurements and growth delta hints above the exportable WHO curve and reverse-chronological list of `growth` and `teeth` records defaulting to `all`, and `/admin/users` appears only when `user.role === "admin"`

### Requirement: Dashboard vaccine alerts, Health Observation KPI, and Growth & Immunity cards
The web dashboard SHALL display a time-aware Hero card with Baby Profile summary, a conditional non-dismissible vaccine alert banner above the 2×2/4-column one-tap tiles (adapting feeding to recent habit), four KPI cards (`今日喂养`, `今日睡眠`, `今日护理`, `健康观察`) with a `查看今日日志` link to `/daily` plus an independent 48h post-vaccination temperature cue bar, a 7/30-day trend card linking to `/insights`, and symmetric vaccine and growth cards.

#### Scenario: Surface Hero card, persistent vaccine alert banner, and symmetric Growth & Immunity cards
- **WHEN** an authenticated administrator opens `/dashboard` while the baby has urgent booked appointments (`scheduled_overdue`, `scheduled_soon`), unconfirmed birth-hospital vaccines, or `overdue`/`due_soon` doses
- **THEN** `/dashboard` displays the time-aware Hero card with Baby Profile link to `/growth`, renders a non-dismissible wrapping alert banner below the Hero card (prioritizing urgent booked appointments over birth confirmation) linking to `/vaccines`, renders 2×2/4-column one-tap tiles and KPI cards in `喂养 / 睡眠 / 护理 / 健康观察` order with a `查看今日日志` shortcut linking to `/daily` in the Today Overview header above the care trend card (supporting `近 7 天 / 近 30 天` quick toggle and linking to `/insights`), and displays symmetric `疫苗接种计划` and `最新生长发育` cards below the charts

#### Scenario: Prioritize Health Observation KPI and independent post-vaccination 48h temperature cue
- **WHEN** the baby has a temperature recorded within the last 48 hours, or has today's medicine without a recent 48-hour temperature, or completed a vaccine dose within the last 48 hours
- **THEN** the `健康观察` KPI card prioritizes recent 48-hour temperature first (alerting on fever within 48 hours) and today's medicine count/name second while showing older temperatures neutrally, and when a vaccine was completed within 48 hours displays a standalone wrapping temperature observation bar (independent of `/api/babies/:babyId/dashboard/summary` error state) with a one-tap action opening the Quick Record drawer to `health` (`temperature`)
