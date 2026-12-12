# Design: Handoff Share Export

Pure frontend feature reusing `/api/babies/:babyId/handoff` response data without backend schema or endpoint changes.
- `src/lib/handoff-share.ts` contains `buildHandoffShareText`, `copyTextToClipboard`, and `exportHandoffCardToPng`.
- `src/lib/chart-export.ts` exports `resolveThemeColor` and `sanitizeExportFilename` so Canvas theme resolution stays consistent with chart PNG export.
- Clipboard fallback: if `navigator.clipboard.writeText` and `execCommand('copy')` fail (e.g. non-HTTPS LAN without permission), `/handoff` opens a read-only selectable dialog so the caregiver can copy manually.
