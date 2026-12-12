# Design: Pumping and Freezer Milk Stash

1. **Migration (`00013_milk_stash.sql`)**: Table `milk_stash_bags` with FK `baby_id -> baby_profiles(id) ON DELETE CASCADE` and nullable `feeding_record_id -> feeding_records(id) ON DELETE SET NULL`.
2. **Backend (`milkstash` + `records.CreateBottleBreastTx`)**:
   - `records.CreateBottleBreastTx(tx, ctx, babyID, amountML, recordedAt, note, now)` validates the bottle breast feeding payload and inserts it inside the caller's DB transaction with attribution preserved.
   - `milkstash.Store` provides `Overview`, `Create`, `Update`, `Consume`, and `Delete`. Active bags sort FIFO (`pumped_at ASC, id ASC`), consumed sort `consumed_at DESC, id DESC`. Default expiry is `+96h` (fridge) / `+180d` (freezer); expiring soon is `<24h` (fridge) or `<14d` (freezer) or already expired.
   - `baby.AllowsAction` adds `"/milk-stash"` to the `recorder`+ writable paths.
3. **Frontend (`src/lib/milk-stash.ts`, `src/components/feeding/milk-stash-section.tsx`)**:
   - Reuses `EntityDrawer`, `DateTimeInputRow`, `DeleteConfirmDialog`, `Dialog`, `ChoiceCardButton`, and `Checkbox`.
   - `useConsumeMilkStashMutation` invalidates both milk-stash queries and `invalidateBabyDomain(queryClient, babyId, 'records')`.
