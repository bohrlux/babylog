# Tasks: Handoff Share Export

- [x] 1. Add OpenSpec change artifacts and sync `openspec/specs/care-handoff/spec.md`.
- [x] 2. Implement `src/lib/handoff-share.ts` (plain-text formatter, clipboard copy, 2x PNG card renderer) and shared helpers in `src/lib/chart-export.ts` / `src/lib/handoff.ts`.
- [x] 3. Add copy & PNG export buttons and fallback dialog to `src/routes/_app/handoff.tsx`; verify via temporary TS script, `tsc`, Biome, guardrails, and `vite build`.
