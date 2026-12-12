## ADDED Requirements

### Requirement: Unified Entry Guard confirmation dialog across daily record entry surfaces
The web application SHALL intercept HTTP 409 `ENTRY_GUARD_WARNING` responses across Quick Record (create, duplicate, and edit), Batch Backfill, and Dashboard/Health one-tap actions, presenting all warnings in a single confirmation `AlertDialog` with local timestamps, direction, overlap, and baseline context before retrying with `force=true`.

#### Scenario: Confirm or cancel suspected duplicate and outlier warnings in Quick Record and Batch Backfill
- **WHEN** an authenticated User submits a record in Quick Record (create, duplicate, or edit mode) or Batch Backfill (`保存并继续`, `保存并关闭`, or `⌘/Ctrl+Enter`) and the server responds with HTTP 409 `ENTRY_GUARD_WARNING`
- **THEN** the client keeps the drawer open with draft preserved, displays a unified `AlertDialog` listing every warning (with local time, `X 分钟前 / 同一时刻 / X 分钟后` direction, up to 3 closest matches plus total count, sleep overlap minutes, and outlier baseline context), returns to editing on「返回修改」, or retries with `?force=true` on「仍要保存」to complete the original submit flow while preserving Quick Record's duplicate-source-time banner and Batch Backfill's session-duplicate-time banner

#### Scenario: Confirm or cancel Entry Guard warnings on Dashboard and Health one-tap actions
- **WHEN** an authenticated User triggers a Dashboard one-tap tile (adaptive feeding, pee, poop, or bath) or a `/health` one-tap medicine preset and the server responds with HTTP 409 `ENTRY_GUARD_WARNING`
- **THEN** the client opens the unified confirmation `AlertDialog` without persisting or showing a success toast, cancels cleanly without mutation on「取消」, or retries the exact snapshotted request with `?force=true` on「仍要保存」and shows the standard undoable success toast upon persistence
