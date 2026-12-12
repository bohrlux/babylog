## ADDED Requirements

### Requirement: Shareable handoff text copy and image export
The web application SHALL allow authorized caregivers (including viewer role) on `/handoff` to copy a formatted plain-text handoff summary (covering time window, feeding/diaper/medicine subtotals, active sleep, pending reminders, and recent confirmed timeline with attribution) and export the handoff summary as a high-resolution PNG image using the active theme.

#### Scenario: Copy formatted handoff text summary
- **WHEN** a caregiver views a loaded handoff window on `/handoff` and triggers plain-text copy
- **THEN** the client formats a readable summary containing the window bounds, subtotals, active sleep, pending reminders, and confirmed events with attribution (explicitly stating server-confirmed scope), copies it to the clipboard, or opens a manual-copy dialog if clipboard permission is blocked

#### Scenario: Export handoff summary card as PNG image
- **WHEN** a caregiver views a loaded handoff window on `/handoff` and triggers PNG export
- **THEN** the client renders a themed 2x PNG card containing the baby name, window summary, active sleep/reminders, and timeline rows and downloads the image file without mutating server records
