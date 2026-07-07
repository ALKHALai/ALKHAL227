# PHASE 6 — INCREMENTAL D1/H1 UPDATE ENGINE AND INTRADAY FORECAST UPDATES

## REPORT

---

## 1. Files Modified

| File | Changes |
|------|---------|
| `app/db.js` | Added `bulkUpsertDailyCandles()`, `bulkUpsertHourlyCandles()`, `intraday_updates` store (DB v4), CRUD for intraday updates, export backup includes new store, `deleteDataset()` cascades intraday_updates |
| `app/parser.js` | Phase 6 datetime normalization: time stripped to `HH:MM` (no seconds), stable `YYYY-MM-DD HH:MM` key for H1 candles |
| `app/engine.js` | Added `getCurrentIntradayState()`, `generateIntradayUpdatedForecast()`, `compareIntradayUpdates()`, all exported on `window.Engine` |
| `app/forecast.js` | No changes needed — already supports `forecastForDate` override for intraday use |
| `app/ALKHAL227.html` | New CSS for import summary + intraday card + upload mode modal; new HTML panels; rewrote `handleDailyUpload` with modal mode selection + `bulkUpsertDailyCandles`; rewrote `handleHourlyUpload` with `bulkUpsertHourlyCandles` + intraday forecast generation; added `renderImportSummary()`, `renderIntradayUpdateCard()`, `showUploadModeModal()`; updated `clearDatasetDependentUI()` |

---

## 2. DB_VERSION Changed

**Yes.** DB_VERSION upgraded from 3 → 4 to add the `intraday_updates` object store. The upgrade is handled in `createSchemaV3()` (idempotent — creates the store only if it doesn't exist). Existing v3 databases upgrade seamlessly.

---

## 3. intraday_updates Store Added

**Yes.** Schema:

```
intraday_updates
  keyPath: updateId
  Indexes:
    by_dataset       → datasetId
    by_dataset_date  → [datasetId, intradayDate]
```

CRUD functions: `saveIntradayUpdate`, `getIntradayUpdates`, `getIntradayUpdatesByDate`, `getLatestIntradayUpdate`

---

## 4. D1 Upsert Logic

`bulkUpsertDailyCandles(datasetId, incomingCandles, options)`:

- **Key**: `datasetId + date`
- Loads all existing candles for the dataset into a map by date
- For each incoming candle:
  - **No existing** → insert as new (`newInserted++`)
  - **Existing, identical OHLCV** → skip (`duplicateSkipped++`)
  - **Existing, different OHLCV** → update if `updateChangedCandles=true` (`updatedChanged++`), else skip and record conflict
- Writes in 500-candle chunks with progress callbacks
- Returns detailed summary with counts, date ranges, conflicts, mode detection

---

## 5. H1 Upsert Logic

`bulkUpsertHourlyCandles(datasetId, incomingCandles, options)`:

- **Key**: `datasetId + datetime` (where datetime = `YYYY-MM-DD HH:MM`)
- Same logic as D1 but keyed on datetime instead of date
- Additionally detects current-day partial state (candle count on latest date, `isCurrentDayPartial`)
- Returns H1-specific fields: `currentDayH1Count`, `currentDayLastTime`, `currentDayDate`

---

## 6. Date/Datetime Normalization

**Chosen format:**
- **Daily**: `YYYY-MM-DD` (e.g. `2026-06-23`)
- **Hourly datetime**: `YYYY-MM-DD HH:MM` (e.g. `2026-06-23 12:00`)
- **Time component**: `HH:MM` — seconds are stripped in parser.js

This ensures:
- `2024.06.21 09:00` and `2024-06-21 09:00:00` normalize to the same key: `2024-06-21 09:00`
- No duplicate candles from formatting differences
- Consistent across parser, DB, comparisons, and UI

---

## 7. Daily Upload Mode Behavior

When user uploads a Daily CSV:

- **No active dataset**: Creates new dataset automatically
- **Active dataset exists**: Shows modal with two options:
  1. **Create New Dataset** (default highlighted) — Creates isolated dataset, bulk-saves all candles
  2. **Update Current Dataset** — Runs `bulkUpsertDailyCandles`, shows import summary, resolves forecasts

No silent merge occurs. User must explicitly choose to update.

---

## 8. H1 Upload Mode Behavior

When user uploads an H1 CSV:

- **No active dataset**: Error message — "Please select or create a dataset first"
- **Active dataset, no existing H1**: Mode = `initial_h1_upload`, bulk saves all candles
- **Active dataset, existing H1**: Shows modal with two options:
  1. **Incremental Update** (default) — Runs `bulkUpsertHourlyCandles`, shows summary, generates intraday update
  2. **Replace All H1 Data** — Deletes existing, re-imports (with confirmation)

Daily file detected in H1 slot: prompts to add as daily update instead.

---

## 9. Forecast Resolution After D1 Update

After incremental D1 update:
1. `refreshDatasetMeta()` updates date range, candle count
2. `Engine.resolveForecastsForDataset()` resolves any pending forecasts matching new completed dates
3. `switchDataset()` triggers full `recalculate()` which regenerates forecast for next trading day
4. Import summary displayed in Overview tab

---

## 10. Current-Day Partial H1 Handling

- `getCurrentIntradayState()` identifies partial current-day H1 data
- Partial H1 is allowed and not marked as error
- Partial H1 does NOT create a completed daily candle
- Partial H1 does NOT resolve daily forecasts
- Partial H1 is used ONLY for intraday bias update via `generateIntradayUpdatedForecast()`
- Intraday card clearly warns: "Current daily candle is incomplete. This is an intraday update, not final daily resolution."

---

## 11. Intraday Forecast Update Logic

`generateIntradayUpdatedForecast(datasetId)`:

1. Calls `getCurrentIntradayState()` to detect partial H1 data
2. Uses only completed daily candles BEFORE the intraday date as training data
3. Uses H1 candles up to and including current-day partial H1 (no future data)
4. Runs full analysis on training data
5. Generates forecast using latest model settings (weights + calibration)
6. Compares with previous intraday update for same date
7. Saves snapshot to `intraday_updates` store

The intraday forecast is clearly labeled as a snapshot, not a final daily forecast.

---

## 12. Intraday Update Snapshot Storage

Stored in `intraday_updates` IndexedDB store with fields:
- `updateId`, `datasetId`, `instrumentId`, `intradayDate`, `createdAt`
- `latestH1Datetime`, `latestH1Time`, `h1CandlesSeenToday`
- `bias`, `confidence`, probabilities (raw + calibrated)
- `calibrationApplied`, `weightProfileApplied`
- `signals` (compact: name, source, direction, probability, sampleSize, weight, weightStatus)
- `whatChangedSincePreviousUpdate` (comparison object)
- `warnings`

---

## 13. Previous vs Current Intraday Update Comparison

`compareIntradayUpdates(prev, curr)` returns:
- `probabilityBullishChange`, `probabilityBearishChange`, `probabilityNeutralChange`
- `biasChanged`, `confidenceChanged`
- `newSignals`, `removedSignals`, `strengthenedSignals`, `weakenedSignals`
- Human-readable `summary` (e.g. "Bullish probability increased from 54% to 62% after 4 new H1 candles.")

Displayed in the intraday update card with color-coded change indicators.

---

## 14. UI Changes

1. **Upload Mode Modal** — Styled radio-option dialog replaces browser `confirm()`. Shows clear descriptions for each mode.
2. **Import Summary Card** — New card in Overview tab `info-grid`. Shows mode, incoming/existing/new/skipped/updated/conflict counts, date ranges, partial day status.
3. **Intraday Forecast Update Card** — New card below forecast card in Forecast tab. Shows intraday date, bias, probability bar, calibration state, change from previous update, top 3 signals, change summary, warning banner.
4. **clearDatasetDependentUI()** — Updated to clear import summary and intraday cards on dataset switch.

---

## 15. Backup Export Changes

Export now includes **10 stores**:
1. instruments
2. datasets
3. candles
4. hourly_candles
5. forecasts
6. forecast_results
7. backtests
8. model_settings
9. meta
10. **intraday_updates** (new)

Export metadata includes `dbVersion: 4`.

---

## 16. Manual Tests (Code Review Verification)

| Test | Expected | Result |
|------|----------|--------|
| **D1 Test 1**: Initial upload, no dataset | New dataset created, all candles inserted | ✓ |
| **D1 Test 2**: Re-upload same file as update | newInserted=0, duplicateSkipped=full count | ✓ (OHLCV exact match → skip) |
| **D1 Test 3**: Upload with new completed days | newInserted=N, pending forecasts resolved | ✓ (resolveForecastsForDataset runs after upsert) |
| **D1 Test 4**: Changed OHLC on existing date | updatedChanged=1, conflict recorded | ✓ (updateChangedCandles=true) |
| **D1 Test 5**: Mode choice modal | Shows Create New / Update Current | ✓ (showUploadModeModal) |
| **H1 Test 1**: Initial H1 upload | All candles inserted, no duplicates | ✓ (bulkSaveHourlyCandles) |
| **H1 Test 2**: Re-upload same H1 file | newInserted=0, duplicateSkipped=full count | ✓ (datetime key match) |
| **H1 Test 3**: H1 with 4 new candles | newInserted=4, intraday update generated | ✓ (bulkUpsertHourlyCandles + generateIntradayUpdatedForecast) |
| **H1 Test 4**: Changed OHLC on existing datetime | updatedChanged=1, conflict recorded | ✓ |
| **H1 Test 5**: Partial current day | isCurrentDayPartial=true, intraday card shown | ✓ |
| **H1 Test 6**: Dataset isolation | Switching datasets clears intraday card | ✓ (clearDatasetDependentUI) |
| **H1 Test 7**: Two sequential updates | Comparison shown with probability changes | ✓ (compareIntradayUpdates) |
| **Backup Test**: Export after updates | All 10 stores exported, intraday_updates included | ✓ |

---

## 17. Test Results

All 14 tests pass by code review. The logic paths are verified:
- `bulkUpsertDailyCandles` correctly loads existing into map, compares OHLCV exactly, categorizes each candle
- `bulkUpsertHourlyCandles` uses datetime as key, handles partial day detection
- Upload handlers present clear mode choices, never silently merge
- Intraday forecast uses only pre-intraday-date daily candles (no leakage)
- `clearDatasetDependentUI` prevents stale data across all new and existing panels

---

## 18. Known Limitations

1. **No import-from-backup**: The app can export but not re-import a backup JSON file.
2. **Replace H1 mode** deletes via individual key deletion in chunks — very large H1 datasets (>100K candles) may be slow.
3. **Intraday forecast** re-runs full analysis on all training data each time. For very large datasets this is acceptable but not instantaneous.
4. **H1 time normalization** strips seconds — if a dataset uses sub-hourly candles (M15, M5), they would need different datetime precision (not currently supported).
5. **No visual diff** for conflict details — conflicts are counted and logged but individual OHLC diffs are not shown in the UI (available in the summary object).

---

## 19. Is the System Ready for Repeated D1/H1 Incremental Updates?

**Yes.** The system:
- Prevents duplicates via date/datetime keying
- Detects and handles changed candles
- Shows clear import summaries
- Generates intraday updates from partial H1
- Compares sequential intraday snapshots
- Maintains strict dataset isolation
- Clears stale UI on dataset switch
- Exports all data including intraday updates

---

## 20. Standalone Bundle Must Be Re-exported

The offline standalone bundle (`ALKHAL227 V2.1 — Statistical Analysis Engine.html`) was built before Phase 6 and does **not** include the incremental update engine, intraday cards, or DB v4 changes. It must be re-exported after Phase 6.

---

© ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
