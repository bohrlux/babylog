# Design: Record Keyword Search and Custom Date Filter

1. **Backend**:
   - Extend `records.ListFilter` with `StartRaw`, `EndRaw`, `Query`, populated by `parseListFilter` from `start`, `end`, and `q`.
   - Validate `q` (`<= 80` runes), escape `\`, `%`, `_` into lowercase `%escaped%`, and apply parameterized `LOWER(COALESCE(col, '')) LIKE ? ESCAPE '\'` against static per-category column lists (`feeding`: `note`, `solid_food`, `solid_amount`; `sleep`: `note`; `care`: `note`, `care_title`; `health`: `note`, `medicine_name`, `medicine_dosage`, `tooth_note`).
   - Validate `start`/`end` (mutually exclusive with `range`, paired, `YYYY-MM-DD`, `end >= start`, `<= 366` days) and apply the same keyword + time bounds to both `queryPage` and `daily_summaries` backfill queries (`listPointRecords` and `ListSleep`).
2. **Frontend**:
   - Extend `ListParams` / `InfiniteListParams` in `src/lib/records.ts` with `start`, `end`, and `q`.
   - Add a 250ms debounced `Input` (`aria-label="搜索记录关键词"`) and a `自定义` range chip revealing start/end `DatePicker` controls in `RecordListPage`.
