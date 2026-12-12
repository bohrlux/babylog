# Handoff Share Export

## Why

Grandparents, nannies, or temporary caregivers often coordinate via WeChat family groups without logging into BabyLog. Providing one-tap text summary copy and PNG card export lowers the handoff barrier to zero.

## What Changes

- Add WeChat-friendly plain-text handoff summary formatter and clipboard copy helper (with fallback manual-copy dialog when clipboard access is restricted).
- Add 2x resolution PNG handoff summary card exporter using current light/dark theme tokens.
- Expose "复制微信文本" and "保存交接图片" actions on `/handoff` for all roles with view access.

## Capabilities

### Modified Capabilities

- `care-handoff`: Add shareable plain-text copy and PNG card export actions to the handoff interface.

## Impact

- Frontend: `src/lib/handoff.ts`, `src/lib/chart-export.ts`, `src/lib/handoff-share.ts`, `src/routes/_app/handoff.tsx`.
