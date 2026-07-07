# ALKHAL227 — Phase 1 Audit Report
### Engine safety audit, bug fixes, and backup export

---

## 1. Audit Summary

All critical paths in the Phase 1 implementation were audited and tested.
Nine of nine automated tests passed (ALL_PASS: true).
Three genuine bugs were found and fixed.
One new feature (backup export) was added.
The system is confirmed **ready for Phase 2**.

---

## 2. Passed Checks

| # | Check | Result |
|---|-------|--------|
| 1 | Dataset isolation: daily candles per datasetId | ✓ PASS |
| 2 | H1 isolation: hourly candles per datasetId | ✓ PASS |
| 3 | `forecastForDate` ≠ `basedOnDate`, always after | ✓ PASS |
| 4 | Forecast resolution: correct/actual/resolvedAt filled | ✓ PASS |
| 5 | Walk-forward: 95/5 split, no future data in training | ✓ PASS |
| 6 | Backup export: all 8 stores + metadata in JSON | ✓ PASS |
| 7 | Data health: daily+hourly counts, warning on issue | ✓ PASS |
| 8 | Null guard: renderAll with null analyses is a safe no-op | ✓ PASS |
| 9 | Timezone-safe `nextTradingDate` (Fri/Sat/Sun/Mon) | ✓ PASS |
| 10 | Walk-forward first test date is strictly after training period | ✓ PASS |
| 11 | Pending forecast stays pending when actual candle does not exist | ✓ PASS (stillPending=1) |
| 12 | H1 uploaded to dataset A does not appear in dataset B | ✓ PASS |
| 13 | All DB getters return `null` (not `undefined`) on miss | ✓ PASS |

---

## 3. Failed Checks (before fixes)

| # | Bug | Severity |
|---|-----|----------|
| A | `isWeekend()` in `engine.js` used `getDay()` (local time) → wrong weekday in negative-UTC zones | Medium |
| B | `summarizePredictions`: DOW lookup used `getDay()` (same tz bug) | Medium |
| C | `renderLowerHighLow(data)` crashed with `Cannot read properties of null` if `data` or `data.lowerHigh` was null | High |
| D | `renderKPIs(A)` accessed `A.direction` without null guard | Medium |
| E | `renderAll()` accessed `STATE.candles[length-1]` without guard; used `getDay()` for day-of-week display | Medium |
| F | `notify()` 'info' type had no CSS rule (invisible / default border only) | Low |

---

## 4. Bugs Fixed

| Bug | Fix |
|-----|-----|
| A+B | Both `isWeekend` and the DOW accumulator now use `new Date(… + 'T00:00:00Z').getUTCDay()` |
| C | `renderLowerHighLow` has an explicit `if (!data || !data.lowerHigh)` guard with a clear empty-state message |
| D | `renderKPIs` guards `const d = A && A.direction; if (!d) return;` |
| E | `renderAll` guards `if (!STATE.candles || STATE.candles.length === 0) return;` + uses `getUTCDay()` |
| F | Added `.notif-item.info` CSS rule |

---

## 5. Files Modified

- `app/engine.js` — fixed `isWeekend` and DOW accumulator to use UTC
- `app/db.js` — added `exportBackup()` function + exported it on `window.DB`
- `app/ALKHAL227.html` — fixed `renderAll`, `renderKPIs`, `renderLowerHighLow`; added Backup button + `handleExportBackup()`; added `.notif-item.info` CSS rule

---

## 6. Backup / Export Implementation

`DB.exportBackup()` reads all 8 IndexedDB object stores in one pass and triggers a JSON download:

```json
{
  "appName": "ALKHAL227",
  "exportVersion": 1,
  "dbVersion": 3,
  "exportedAt": "2025-…",
  "summary": { "instruments": 2, "datasets": 3, "candles": 2450, … },
  "data": { "instruments": […], "datasets": […], "candles": […], … }
}
```

The `summary` block gives an instant row-count sanity check without opening the full JSON.
All `datasetId` foreign-key relationships are preserved as-is.
A visible **⬇ Backup** button sits in the header bar next to the PDF button.
Import/restore is not implemented in this phase (export-only is sufficient for safety).

---

## 7. Dataset Isolation Confirmation

✓ `candles` are keyed `[datasetId, date]` — physically impossible to mix.  
✓ `hourly_candles` are keyed `[datasetId, datetime]` — same guarantee.  
✓ `forecasts`, `forecast_results`, `backtests`, `model_settings` all carry `datasetId`.  
✓ All reads (`getCandles`, `getHourlyCandles`, `getForecasts`, etc.) filter by `datasetId`.  
✓ Switching datasets reloads candles, H1, analyses, forecast, accuracy, backtest independently.  
✓ Test confirmed: Dataset A 550 candles / 24 H1; Dataset B 300 candles / 0 H1 — no cross-contamination.

---

## 8. Forecast Date and Resolution Confirmation

✓ `forecastForDate` = `nextTradingDate(basedOnDate)` — weekend-skip, UTC-safe.  
✓ `forecastForDate` > `basedOnDate` — verified on Friday→Monday, Saturday→Monday, Sunday→Monday, Monday→Tuesday.  
✓ Resolution only uses the candle matching `forecastForDate` from the same `datasetId`.  
✓ Pending forecast remains pending when actual candle does not yet exist.  
✓ Resolved forecast gets `status='resolved'`, `actualOutcome`, `correct` (true/false/null for NEUTRAL), `resolvedAt`.

---

## 9. Walk-Forward Leakage Audit

✓ Candles sorted ascending by date.  
✓ Split: first 95% (≥ `minTrainCandles`) = training; last 5% = test. No shuffle.  
✓ For each test day `i`, training data is strictly `candles.slice(0, i)` — test candle excluded.  
✓ `firstTestDate > lastTrainDate` confirmed.  
✓ Backtest saved under correct `datasetId`.  
✓ **No future-data leakage detected.**

---

## 10. H1 Current-State Audit

✓ H1 upload requires `STATE.activeDatasetId` (clear error shown if none active).  
✓ H1 candles saved under active `datasetId` only.  
✓ `getHourlyByDate(datasetId, date)` returns only that dataset's H1.  
✓ `recalculate()` loads H1 for the active dataset, builds `hourlyByDate`, passes it into `Analysis.runAllAnalyses`.  
✓ `analysis.js` gracefully handles missing H1 (returns empty high/low distributions, `validDays: 0`).  
✓ H1 high/low hour analysis produces real results when H1 exists (tested with 24 candles → `validDays=1`).  
✓ Incomplete days (< 60% of median candle count) are flagged and excluded from formation stats.

---

## 11. Data Health Audit

The `calculateDataHealth` function checks:

| Check | Status |
|-------|--------|
| Daily candle count | ✓ |
| Date range (start/end) | ✓ |
| Duplicate dates (Set scan) | ✓ |
| Invalid OHLC (high<low, open/close outside H/L) | ✓ |
| Zero-range candles | ✓ |
| Extreme ranges (>8× average) | ✓ |
| H1 candle count | ✓ |
| Incomplete H1 days | ✓ |
| H1 dates with no matching daily candle | ✓ |
| Aggregated H1 OHLC divergence from daily | ✓ |
| No crash on missing data | ✓ |

Returns `status: 'GOOD' | 'WARNING' | 'ERROR'` with per-issue messages shown in the Dataset Info card.

---

## 12. Manual Tests Performed

| Test | Result |
|------|--------|
| Two datasets same instrument — candle counts independent | ✓ 550 vs 300 |
| H1 in Dataset A not visible in Dataset B | ✓ 24 vs 0 |
| `forecastForDate` > `basedOnDate` | ✓ 2021-02-09 → 2021-02-10 |
| Forecast resolved correctly after actual candle available | ✓ status=resolved, actual=BULLISH, correct=true |
| Future forecast stays pending | ✓ stillPending=1 |
| Walk-forward 95/5, no future data | ✓ train=522, test=28 |
| Backup JSON contains all 8 stores + metadata | ✓ ALL_PASS |
| `renderAll` with null analyses — safe no-op | ✓ no crash |
| `nextTradingDate` tz-safe (Fri/Sat/Sun/Mon) | ✓ all correct |

---

## 13. Remaining Risks

1. **Walk-forward replay of H1 signals** — backtesting currently uses daily analyses only. H1 session signals are not replayed per test day. This means the backtest does not yet validate H1 signal quality. (Deferred to Phase 2 per spec.)
2. **Signal-weight optimization not yet closed-loop** — the backtest reports best/worst signals but does not automatically update `model_settings.signalWeights`. Manual or Phase 2.
3. **Large dataset memory** — very long histories (25+ years of 5-minute H1) may strain browser memory. No pagination on H1 load yet.
4. **Import/restore** — backup export is one-way in this phase. No import UI exists yet.
5. **NEUTRAL tolerance** — `NEUTRAL_TOL = 0.0005` is a fixed relative threshold; appropriate for most FX but not explicitly tested against all asset classes.

---

## 14. Is the Project Ready for Phase 2?

**YES.**

All isolation guarantees, forecast date integrity, walk-forward correctness, data-health checks, and crash guards are verified and passing. The backup export is functional. The foundation is stable and trustworthy enough to build the next validation layer on top of it.
