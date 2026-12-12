# Spec Delta

## ADDED Requirements

### Requirement: Contextual date and time picker positioning in vaccination drawers
The web application SHALL position empty vaccination schedule date pickers to the baby's age-derived target month (using month-end clamping matching backend rules) and scroll empty appointment time pickers to routine morning clinic hours (`09:00`) without pre-selecting a value.

#### Scenario: Position empty vaccine schedule date pickers by dose age months
- **WHEN** an authenticated User opens a dose row's empty optional planned-date picker in the optional template/custom vaccine schedule editor or adjusts `age_months` on an editable pending dose without a manual `planned_date` in the vaccine detail drawer
- **THEN** the calendar opens to the month computed from the active Baby Profile's `birth_date` plus that dose's `age_months` (clamping month-end dates consistently with backend schedule computation) and updates the pending dose's default due-date preview live instead of opening on today's month

#### Scenario: Scroll empty vaccine appointment time picker to routine clinic hours
- **WHEN** an authenticated User opens the optional appointment time picker in the single-dose or batch vaccine drawer while no appointment time is set
- **THEN** the time picker scrolls its hour/minute lists to center around `09:00` without pre-selecting a value, and choosing a minute first uses `09` as the initial hour rather than `00` or the current midnight clock
