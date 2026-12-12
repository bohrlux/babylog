## ADDED Requirements

### Requirement: Context-aware entry prediction UX in Quick Record drawer
The web application SHALL apply high-confidence Smart Defaults predictions in Quick Record live create mode (today) with subtle reason hints, inline clear actions for prefilled text fields, subtype-scoped predicted time chips alongside existing offsets, dynamic temperature and sleep chips, and smart default subtype selection while keeping default timestamps anchored to now and isolating historical-anchor, edit, and duplicate modes.

#### Scenario: Prefill high-confidence predictions with reason hint, inline clear, and predicted time chips in live create mode
- **WHEN** an authenticated User opens Quick Record in live create mode (today, without an explicit subtype or with a specific subtype) while high-confidence predictions exist for medicine, temperature, feeding, sleep, or custom care
- **THEN** the client selects any high-confidence default subtype only when no explicit subtype was passed, prefills high-confidence fields with a subtle Chinese reason hint (keeping low-confidence text fields empty and promoted in chips, and never prefilling stool consistency or color), renders an inline clear control on auto-filled text fields that dismisses the hint and stops re-prefilling on edit/clear, keeps the default record time anchored to `now` while showing up to 2 subtype-scoped predicted time chips beside the existing relative offsets (switching dynamically when changing category/subtype without overwriting form fields when time is edited manually), and renders dynamic temperature and sleep duration chips

#### Scenario: Respect explicit subtype entry points and isolate historical-anchor, edit, and duplicate modes
- **WHEN** an authenticated User opens Quick Record from an explicit-subtype entry point (such as a filtered tab, 48h post-vaccine temperature cue, or Command Palette), from a historical date group header (`initialAnchor` on a past date), or in `edit` / `duplicate` mode
- **THEN** explicit-subtype entry points always open on the requested subtype without override, historical date group backfill disables today-dependent auto-prefill, default subtype switching, and today's predicted time chips while retaining historical anchoring, relative steppers, generic numeric baselines, and sorted chips, and `edit` / `duplicate` modes preserve the source record fields untouched

### Requirement: Predicted medicine guidance on Health one-tap bar and Dashboard feeding reuse
The web dashboard SHALL highlight high-confidence due medicines with reason cues and demote already-taken medicines on the `/health` one-tap bar without hiding them, and SHALL reuse upgraded time-slot milk volume and median direct breastfeeding duration in the existing Dashboard feeding one-tap tile without altering the 4-tile layout.

#### Scenario: Highlight due alternating medicine and demote today-logged medicines on Health one-tap bar
- **WHEN** an authenticated User visits `/health` while a high-confidence due medicine (such as alternating `维生素 D3`) is predicted, and later after logging a medicine from that rotation group today
- **THEN** the `/health` one-tap bar initially places the predicted due medicine first with a highlighted `建议` indicator and brief reason hint, and once logged today keeps completed medicines clickable at the end with a muted `今日已记` tag rather than hiding them

#### Scenario: Reuse time-slot milk volume and median breast duration in Dashboard feeding one-tap tile
- **WHEN** an authenticated User views the Dashboard 4-tile one-tap section while Smart Defaults provide a time-slot `suggested_milk_ml` or median `suggested_breast_duration_min`
- **THEN** the existing first feeding one-tap tile seamlessly uses those upgraded feeding values (preserving the 4-tile layout and fallback behavior on empty history)
