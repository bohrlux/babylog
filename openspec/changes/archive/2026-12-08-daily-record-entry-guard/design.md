# Design: Daily Record Entry Guard (日常记录防误提醒)

## Context

See `proposal.md` for motivation and scope, `GLOSSARY.md` for canonical terminology (`Entry Guard`), and `docs/adr/0004-entry-guard-write-endpoint-409-confirm-protocol.md` for the protocol decision.

Currently, Daily Record writes flow through five authenticated baby-scoped endpoints (`POST/PUT /records/{feeding,sleep,care,health}` and `POST /records/batch`), all enforcing strict `DisallowUnknownFields` JSON decoding and hard validation (`*records.ValidationError` → HTTP `400`). On the frontend, writes originate from `QuickRecordDrawer`, `BatchRecordDrawer`, and `useOneTapRecord` (Dashboard and `/health`). No server-side soft-warning mechanism exists yet.

## Goals / Non-Goals

**Goals:**
- Implement a single, deterministic server-side **Entry Guard** engine in `backend/internal/records` covering near-time duplicates, strict sleep overlaps, and numeric outliers for all four Daily Record categories (`feeding`, `sleep`, `care`, `health` [`temperature`, `medicine`]) strictly scoped to `:babyId`.
- Enforce Entry Guard inside write transactions across single `POST`, single `PUT` (excluding self + dirty-field scoping), and atomic `POST /batch` (including intra-batch duplicates), returning all warnings in one HTTP `409 Conflict` payload and allowing override via `?force=true`.
- Keep all record input DTOs pure (no protocol flags in JSON bodies) and preserve zero database schema migrations.
- Provide one shared frontend `EntryGuardDialog` (`AlertDialog`) and pure warning formatter reused by `QuickRecordDrawer`, `BatchRecordDrawer`, and `useOneTapRecord`.

**Non-Goals:**
- No cross-category conflict checks (e.g., feeding during sleep).
- No Entry Guard checks on `growth`, `teeth`, or `vaccine_doses`.
- No user-configurable window or threshold settings UI.
- No separate preflight check endpoint (rejected in ADR-0004) and no "jump to edit existing record" shortcut inside the confirmation dialog.

## Decisions

### 1. HTTP 409 Structured Protocol & `?force=true` Query Parameter
- **Decision**: Return HTTP `409 Conflict` with `code: "ENTRY_GUARD_WARNING"` from existing write endpoints when Entry Guard triggers without `?force=true` (see ADR-0004).
- **Alternatives considered**:
  - Separate `POST /records/check` preflight endpoint: rejected because it doubles RTT on normal saves/one-taps and introduces TOCTOU windows across dual-parent devices.
  - Body field `confirm_warnings: true`: rejected because strict `DisallowUnknownFields` decoding would pollute all five domain input DTOs (`FeedingInput`, `SleepInput`, `CareInput`, `HealthInput`, `BatchCreateInput`).
- **Query parsing**: `parseForceQuery(c)` uses `c.GetQuery("force")` per `CODING_STANDARDS.md`:
  - Omitted / `"false"` / `"0"` → `force = false`
  - `"true"` / `"1"` → `force = true`
  - Any other value (including empty `?force=`) → HTTP `400` (`"force 参数无效"`).
- **Precedence**: Hard validation (`400`), auth (`401`/`403`), and ownership/not-found (`404`) ALWAYS execute before Entry Guard (`409`). Passing `?force=true` bypasses Entry Guard only and never weakens HTTP `400` validation.
- **Response schema (HTTP `409`)**:
  ```json
  {
    "code": "ENTRY_GUARD_WARNING",
    "error": "检测到疑似重复或数值异常，请确认是否仍要保存",
    "warnings": [
      {
        "kind": "near_duplicate | sleep_overlap | numeric_outlier",
        "category": "feeding | sleep | care | health",
        "item_label": "配方奶 90 ml",
        "item_index": 0,
        "matches": [
          {
            "id": 42,
            "intra_batch": false,
            "recorded_at": "2026-12-08T06:10:00Z",
            "delta_min": -10,
            "started_at": "2026-12-08T05:00:00Z",
            "ended_at": "2026-12-08T06:30:00Z",
            "overlap_min": 30,
            "summary": "配方奶 90 ml"
          }
        ],
        "total_matches": 1,
        "metric": "amount_ml | breast_duration_min | sleep_duration_min | temperature_c",
        "direction": "low | high",
        "value": 900,
        "unit": "ml | min | c",
        "baseline_median": 120,
        "sample_count": 18,
        "threshold": 240
      }
    ]
  }
  ```
- **Timezone neutrality**: Backend stores and returns UTC RFC3339 timestamps (`recorded_at`, `started_at`, `ended_at`) and timezone-free Chinese item/match summaries (e.g., `配方奶 90 ml`, `白天小睡`). The frontend formats local clock strings in the browser timezone via `formatLocalTimeFromISO`.
- **Signed `delta_min` convention**: `round((existing - incoming).Minutes())` while window inclusion uses exact duration `|existing - incoming| <= 15 * time.Minute`. Negative `delta_min` renders as「`X 分钟前`」, `0` as「`同一时刻`」, positive as「`X 分钟后`」. Matches are sorted by ascending `|existing - incoming|` (tie-breaking by newest `id`), capped at 3 items in `matches` with full `total_matches`.

### 2. Pure Rule Engine + Store Transaction Integration (`backend/internal/records/entry_guard.go`)
- Split Entry Guard into **pure evaluation functions** (unit-tested with zero DB/IO in `entry_guard_test.go`) and **thin Store query adapters** called inside the write transaction (`Create*`, `Update*`, `BatchCreate`):
  - **Near-time duplicate matrix (`±15m` inclusive)**:
    - `feeding`:
      - `formula` matches `formula`
      - `breast/bottle` matches `breast/bottle`
      - `breast/direct` matches `breast/direct` (all sides including `left`↔`right`, protecting Dashboard one-tap side auto-alternation from accidental double-taps)
      - `solid` matches `solid` only when normalized `solid_food` (`strings.ToLower(strings.TrimSpace(...))`) matches
      - All cross-mode pairs (`breast/direct`↔`formula`, `breast/direct`↔`breast/bottle`, `breast/bottle`↔`formula`, `solid`↔any milk) are exempt
    - `sleep`: strict overlap only (`new.started_at < old.ended_at && new.ended_at > old.started_at`, across both `nap` and `night`); `overlap_min = max(1, round((minEnd - maxStart).Minutes()))`; touching endpoints (`==`) and non-overlapping adjacent intervals are exempt
    - `care`:
      - `diaper`: matches iff `(aHasPee && bHasPee) || (aHasPoop && bHasPoop)` (`both` has both bits; pure `pee` ↔ pure `poop` is exempt)
      - `bath` matches `bath`
      - `other` matches `other` only when normalized `care_title` matches
    - `health`:
      - `temperature` matches `temperature` regardless of value delta
      - `medicine` matches `medicine` only when normalized `medicine_name` matches
      - `growth` and `teeth` are completely skipped by Entry Guard
  - **Numeric outlier engine**:
    - Median `M` helper: computed from up to the latest 30 relevant records of `:babyId` (excluding `excludeID` on edit); for even sample count `n`, use exact arithmetic median `(s[n/2-1] + s[n/2]) / 2.0`.
    - `amount_ml` (`formula` + `breast/bottle` pooled for `:babyId`, mirroring `SmartDefaults`):
      - `value < 10` → `low` outlier (`threshold: 10`)
      - `sample_count >= 5`: `limit = min(350, max(2*M, M+80))`; trigger `high` when `float64(value) > limit` (and always when `value > 350`)
      - `sample_count < 5`: trigger `high` when `value > 300` (`threshold: 300`)
    - `breast_duration_min` (`breast/direct`):
      - `sample_count >= 5`: `limit = max(2.5*M, 60)`; trigger `high` when `float64(value) > limit`
      - `sample_count < 5`: trigger `high` when `value > 60` (`threshold: 60`)
      - No low-bound warning (allows brief comfort feeds)
    - `sleep_duration_min`:
      - `nap`: `< 5` (`low`, `threshold: 5`) or `> 240` (`high`, `threshold: 240`)
      - `night`: `< 30` (`low`, `threshold: 30`) or `> 900` (`high`, `threshold: 900`)
    - `temperature_c`:
      - `< 35.5` (`low`, `threshold: 35.5`) or `>= 40.5` (`high`, `threshold: 40.5`); no historical baseline comparison so genuine fevers never false-positive.
  - **Edit (`PUT`) dirty-field scoping**:
    - Inside the update transaction, after loading `existing` (returning `ErrNotFound` on missing/foreign ID), compute two booleans comparing normalized `existing` vs `clean`:
      - `dupFieldsChanged`:
        - `feeding`: `recorded_at`, `subtype`, `feeding_mode`, `breast_side`, normalized `solid_food`
        - `sleep`: `started_at`, `ended_at`
        - `care`: `recorded_at`, `subtype`, `diaper_kind`, normalized `care_title`
        - `health`: `recorded_at`, `subtype`, normalized `medicine_name`
      - `outlierFieldsChanged`:
        - `feeding`: `subtype`, `feeding_mode`, `amount_ml`, `duration_min`
        - `sleep`: `subtype`, `started_at`, `ended_at` (or derived `duration_min`)
        - `care`: always `false`
        - `health`: `subtype`, `temperature_c`
    - Run each guard dimension only when its boolean is `true`, always passing `excludeID = existing.ID`.
  - **Batch (`POST /batch`) atomic & intra-batch evaluation**:
    - Validate all items first (`validateBatchCreate` → `400`).
    - When `!force`, evaluate every feeding and care item against persisted `:babyId` records AND evaluate intra-batch pairs `(i < j)` within `feedings` and within `cares` using the same duplicate predicate (attaching intra-batch match `{ intra_batch: true, recorded_at, delta_min, summary }` to item `j` and merging with any DB matches for that item, sorted by proximity, capped at 3).
    - Aggregate all warnings into a single `&EntryGuardError` so the entire transaction rolls back cleanly with zero inserts until confirmed with `?force=true`.
- **Store API compatibility**: Pass `WriteOptions{Force bool}` to `CreateFeeding`/`UpdateFeeding`/etc. and `BatchCreate` (internal to repo; all callers live in `records_handler.go` and `store_test.go`).

### 3. Frontend Client, Pure Formatter & Unified `EntryGuardDialog`
- **`src/lib/http.ts`**: Extend `ApiError` with optional `readonly payload?: unknown` (populated with parsed JSON `data` in `throwHttpError`), keeping `http.ts` domain-agnostic.
- **`src/lib/records.ts` & `src/lib/entry-guard.ts`**:
  - Define typed `EntryGuardWarning`, `EntryGuardMatch`, and `extractEntryGuardWarnings(cause: unknown): EntryGuardWarning[] | null`.
  - Extend `SaveRecordRequest` and `BatchCreateRecordsInput` mutation calls to accept optional `force?: boolean`, serialized as query parameter `{ force: force ? 'true' : undefined }` via `babyApiRequest`.
  - Add pure warning formatting helpers in `src/lib/entry-guard.ts` (formatting relative direction `X 分钟前 / 同一时刻 / X 分钟后`, local clock via `formatLocalTimeFromISO`, sleep range & overlap minutes, and outlier descriptions with median/guardrail phrasing) — verifiable via `$TMPDIR` with `pnpm verify:ts`.
- **`src/components/entry-guard/entry-guard-dialog.tsx`**:
  - Shared `AlertDialog` component accepting `{ open, warnings, pending, cancelLabel, confirmLabel, onCancel, onConfirm }`.
  - Locks dismissal (`onOpenChange` ignores close while `pending`), disables buttons and shows `<Spinner aria-hidden="true" role="presentation" />` during forced retry, uses wrapping mobile-friendly layout (375px/390px safe, no `truncate` on critical warning copy), and renders `data-slot="alert-dialog-content"` so `hasNestedOverlay()` automatically blocks drawer/global shortcuts while open.
- **Surface wiring**:
  - **`QuickRecordDrawer`**: On `409 ENTRY_GUARD_WARNING`, store `{ request, built, warnings }` in local `pendingGuard` state; keep drawer open & draft intact; lock drawer close while `pendingGuard` or `saveMutation.isPending`; reset `pendingGuard` on close or baby switch; on「仍要保存」, re-submit `{ ...request, force: true }`. Keep existing `isDuplicateMatchingSourceTime` banner unchanged.
  - **`BatchRecordDrawer`**: On `409 ENTRY_GUARD_WARNING`, store `{ mode, built, warnings }` in `pendingGuard`; lock drawer close while `pendingGuard` or `isBusy`; reset on close/baby switch; on「仍要保存」, re-submit `{ ...built.input, force: true }` and execute the exact original `mode` (`continue` vs `close`). Keep existing `isDuplicateSessionTime` banner unchanged.
  - **`createOneTapRecordRunner` & `useOneTapRecord`**: Add optional `confirmWarnings?: (warnings: readonly EntryGuardWarning[]) => Promise<boolean>` port to `createOneTapRecordRunner`! When `ports.save(request)` throws `ENTRY_GUARD_WARNING`, await `ports.confirmWarnings(warnings)` while holding the runner lock so concurrent one-tap clicks are blocked; if `false`, silently abort without toast; if `true`, call `ports.save({ ...request, force: true })` with the original `recordedAt` snapshot and show the normal undoable success toast. `useOneTapRecord` manages the dialog state (resetting and resolving `false` on unmount or `activeBabyId` change) and exposes `guardDialog` (or renders `<EntryGuardDialog />` alongside Dashboard and Health pages).

## Risks / Trade-offs

- **[Risk] Double-tap on One-Tap while confirmation dialog opens** → **Mitigation**: `createOneTapRecordRunner` keeps its synchronous `locked` flag held until the user confirms or cancels the `AlertDialog` (and releases in `finally`), preventing overlapping one-tap requests.
- **[Risk] Stale confirmation dialog after switching babies or closing drawer** → **Mitigation**: `pendingGuard` resets whenever drawer `open` becomes `false` or `activeBabyId` changes, and `useOneTapRecord` cancels pending confirmation on `activeBabyId` change/unmount.
- **[Risk] Existing integration tests inserting multiple similar records within 15 minutes** → **Mitigation**: Audit `backend/internal/integration/` and `scenario_test.go` during implementation; tests intentionally creating rapid similar fixtures either space timestamps realistically or pass `?force=true` when simulating confirmed entries, ensuring no accidental false breakage while verifying Entry Guard behavior explicitly.
- **[Risk] Historical outliers biasing the 30-record median** → **Mitigation**: Using the **median** (rather than mean) over up to 30 recent records is naturally robust against occasional forced-save outliers, matching `SmartDefaults`'s existing design in `defaults.go`.
