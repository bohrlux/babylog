# Tasks

## 1. Shared Time Helpers & Empty-State Picker Anchoring

- [x] 1.1 Extend `src/lib/time.ts` with `addCalendarMonthsClamped`, `shiftLocalDateTimeByMinutes`, and fallback-date support in `resolveInitialCalendarMonth`, and verify month-end clamping, cross-midnight minute shifts, and `[min, max]` bounds via an out-of-repo `$TMPDIR` `pnpm verify:ts` script (see `test-plan.md`)
- [x] 1.2 Add optional `defaultMonth` to `src/components/ui/date-picker.tsx`, optional non-selecting `defaultScrollTime` (centering scroll + minute-first anchor hour + desktop initial-focus fallback) to `src/components/ui/time-picker.tsx`, and pass-through props to `src/components/date-time-input-row.tsx`, and verify `pnpm check` passes

## 2. Quick Record Anchoring, Relative Steppers & Daily List Entry

- [x] 2.1 Extend `src/stores/overlays.ts` (`QuickRecordIntent` optional `initialAnchor` and `openBatchRecord` optional `initialDateTime` with `resetBabyScoped`/`resetAll` cleanup) and update `src/components/quick-record/codecs/draft.ts` and `src/components/quick-record/codecs/sleep.ts` (`duplicate` timestamp anchoring across all four categories, `note` clearing, `isDuplicateMatchingSourceTime`, `createAnchoredSleepForm`, `applySmartDefaultsToDraft` anchor preservation, and `applySleepDateChange`), verifying all pure TS scenarios via an out-of-repo `$TMPDIR` `pnpm verify:ts` script (see `test-plan.md`)
- [x] 2.2 Update `src/components/quick-record/time-offset-picker.tsx` (adaptive today vs. historical/anchored `-1小时 / -15分 / +15分 / +1小时` steppers + header「设为现在」+ future-disabled `+` chips), `src/components/quick-record/sleep-fields.tsx` (wire `applySleepDateChange`), and `src/components/quick-record-drawer.tsx` (duplicate non-blocking same-time warning, expanded default picker & complete `resetKey`, and create-mode「批量补录」handoff carrying `dateStr`/`timeStr` or sleep `endDate`/`endTime`), and verify `pnpm check` passes
- [x] 2.3 Update `src/components/record-list-page.tsx` to revise the「再记一笔」tooltip to「基于该条时间与内容再记一笔」and add a compact per-day「记一笔」button on `RecordDayGroup` inheriting the active subtype filter and anchoring historical days to the latest loaded record's timestamp, and verify `pnpm check` passes

## 3. Batch Backfill & Vaccination Picker Anchoring

- [x] 3.1 Update `src/components/batch-record/batch-codec.ts`, `src/components/batch-record/batch-record-drawer.tsx`, and `src/components/batch-record/batch-time-section.tsx` to accept optional initial `{ dateStr, timeStr }` from `useOverlayStore` and pass `lastSubmittedTimeStr` as `timeDefaultScrollTime` after「保存并继续」, verifying `createInitialBatchDraft` via an out-of-repo `$TMPDIR` `pnpm verify:ts` script and `pnpm check`
- [x] 3.2 Update `src/components/vaccines/dose-schedule-editor.tsx`, `src/components/vaccines/vaccine-catalog-drawer.tsx`, `src/components/vaccines/vaccine-detail-drawer.tsx`, and `src/components/vaccines/vaccine-batch-drawer.tsx` to position empty planned-date pickers by `birth_date + ageMonths` (including live pending due-date preview when editing `ageMonths`) and scroll empty appointment time pickers to `09:00`, and verify `pnpm check` passes

## 4. End-to-End Verification

- [x] 4.1 Run `pnpm format && pnpm check && pnpm test && pnpm lint` (confirming existing backend tests and lint gates pass per `test-plan.md`) and complete out-of-repo headless visual verification (`390px` mobile + desktop, light & dark modes) covering day-group headers, duplicated historical Quick Record with same-time notice and relative steppers, sleep date linkage, Batch Backfill empty `TimePicker` scroll, and vaccine schedule/appointment pickers, cleaning up all `$TMPDIR` artifacts afterward

## Workflow follow-up

- Archive `contextual-datetime-anchoring` via `openspec archive` after review to sync `openspec/specs/dashboard-insights/spec.md` and `openspec/specs/vaccine-management/spec.md`.
- Run final `pnpm lint` (including `check-spec-refs` and `openspec validate --all --strict`) after archiving.
