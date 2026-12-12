# Design: Growth Milestones and Pediatric Checkups

1. **Migration (`00014_milestones_and_checkups.sql`)**: Add `growth_milestones` and `checkup_records` with `baby_id REFERENCES baby_profiles(id) ON DELETE CASCADE` and attribution columns.
2. **Backend (`growth` package & `httpapi/growth_handler.go`)**:
   - `Milestone` + `Checkup` embed `records.Attribution`, using `.Select(...)` on updates so nullable columns (`next_checkup_date`) clear cleanly.
   - `baby.AllowsAction` includes `"/milestones"` and `"/checkups"` for `recorder`+ writes.
   - `growthHandler.registerRoutes(babyGroup)` mounts `/milestones`, `/milestones/:id`, `/checkups`, `/checkups/:id`.
3. **Frontend (`src/lib/growth-extras.ts`, `src/components/growth/{milestones-section.tsx,checkups-section.tsx}`)**:
   - Renders both cards on `/growth`, passing `tz: true` on write endpoints for timezone-aware date validation.
