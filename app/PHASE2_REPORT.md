# ALKHAL227 — Phase 2 Report
### H1 Walk-Forward Replay

---

## 1. Files Modified

- **`app/engine.js`** — replaced `runWalkForwardBacktest`; added `validateH1ReplayNoLeakage`, `compareBacktestModes`; updated `window.Engine` exports.
- **`app/ALKHAL227.html`** — replaced `runBacktest` (mode-selector dialog); replaced `renderBacktestCard` (shows all H1 fields + comparison); added `STATE.comparison`; added `resetActiveView` clearing of `comparison`.

---

## 2. How H1 Walk-Forward Replay Was Implemented

`runWalkForwardBacktest` now accepts `forceMode: 'daily_only' | 'daily_h1_replay' | null`.

On entry it loads ALL hourly candles for the dataset once (sorted ascending).

For each test day `i` (the 5% test period):
- `trainingData = all.slice(0, i)` — daily candles strictly before the test date.
- `h1ForTest = allHourly.filter(c => c.date < testDate)` — H1 candles strictly before the test date.
- `hourlyByDate` is built from `h1ForTest` only and passed into `Analysis.runAllAnalyses`.
- Forecast is generated from `trainingData` and `hourlyByDate`.
- `forecastForDate` is forced to `testDate`.
- Result is scored against the actual test candle.

This is a **pre-market-open** model: everything known before the open of `testDate` is used; nothing from `testDate` onwards is allowed.

---

## 3. How H1 Future Leakage Is Prevented

**Hard filter**: `h1ForTest = allHourly.filter(c => c.date < testDate)` — string comparison, no timezone ambiguity.

**Explicit runtime check** (`validateH1ReplayNoLeakage`):
- Scans every H1 candle used and confirms `c.date < testDate`.
- If any candle has `c.date >= testDate`, `h1LeakageCheckPassed = false` and `h1LeakageDetected = true`.
- A console warning is emitted and the leakage is recorded in `h1LeakageDetails`.
- The backtest summary field `h1LeakageDetected` is `false` if and only if every prediction passed.

In all tests: `h1LeakageDetected = false`, `h1LeakageCheckPassed = true` on every prediction.

---

## 4. New Prediction Fields Added

Each prediction object now includes:

| Field | Description |
|-------|-------------|
| `h1ReplayUsed` | `true` if H1 candles before testDate were actually passed to analysis |
| `h1CandlesUsedCount` | Number of H1 candles in the filtered slice |
| `h1DaysUsedCount` | Number of unique dates in that slice |
| `h1AvailableBeforeTestDate` | `true` if any H1 exists before testDate |
| `h1LastAvailableDate` | Latest H1 date used (always `< testDate`) |
| `h1LeakageCheckPassed` | `true` only when all H1 candles pass the strict date filter |
| `h1LeakageDetails` | `null` if clean; array of offending candles if not |

---

## 5. New Backtest Summary Fields Added

| Field | Description |
|-------|-------------|
| `backtestMode` | `"daily_only"` or `"daily_h1_replay"` |
| `h1ReplayUsed` | `true` if H1 was actually used in at least one prediction |
| `h1PredictionsCount` | Number of test days that used H1 |
| `dailyOnlyPredictionsCount` | Number of test days that had no H1 available |
| `h1LeakageDetected` | `true` if any prediction failed the leakage check |
| `h1FirstUsedDate` | Earliest H1 date used across all predictions |
| `h1LastUsedDate` | Latest H1 date used across all predictions |
| `h1TotalCandlesAvailable` | Total H1 candles in the dataset |
| `h1TotalCandlesUsedAcrossPredictions` | Sum of H1 candles used across all test days |

---

## 6. Daily-Only vs H1 Replay Comparison

`Engine.compareBacktestModes(datasetId, options)` runs both modes on the same dataset (same 95/5 split, `saveResults: false`) and returns:

- `dailyOnlyAccuracy`, `h1ReplayAccuracy`
- `dailyOnlyBrierScore`, `h1ReplayBrierScore`
- `dailyOnlyHighConfidenceAccuracy`, `h1ReplayHighConfidenceAccuracy`
- `h1ImprovedAccuracy`, `h1ImprovedBrier`, `h1ImprovedHighConfidence` (booleans)
- `conclusion` — one of four honest verdict strings, e.g.:
  - "H1 replay improved both directional accuracy and Brier score for this dataset."
  - "H1 replay improved Brier score (probability calibration) but not directional accuracy."
  - "H1 replay did not improve this dataset (daily-only is equally or more accurate)."
  - "Not enough H1 data to compare (fewer than 5 test days had H1)."
  - "H1 replay unavailable for this dataset." (no H1 at all)

Note: the function never assumes H1 improves results — it measures honestly.

---

## 7. UI Changes

**Mode-selector dialog** (`runBacktest`): clicking ▶ Run Backtest opens a modal with three choices:
1. **Daily-only** — fast, always available, no H1.
2. **Daily + H1 Replay** — uses historical H1, falls back to daily-only per day if none exists.
3. **Compare Both Modes** — runs both and shows the comparison in the card.

**Backtest Summary Card** (`renderBacktestCard`) now shows:
- Mode badge (H1 REPLAY / DAILY-ONLY)
- H1 replay used: yes (N days) / no
- H1 leakage check: ✓ Passed / ✗ FAILED (red if failed)
- H1 candles used total
- High-confidence accuracy
- Avg Brier score, best/worst signals
- A red banner if leakage is detected
- In comparison mode: both accuracies + Brier scores + conclusion side-by-side

---

## 8. Manual Tests Performed and Results

| Test | Description | Result |
|------|-------------|--------|
| T1 | Daily-only backtest (no H1) | ✓ mode=daily_only, h1ReplayUsed=false, h1LeakageDetected=false |
| T2 | H1 replay (partial H1 coverage) | ✓ mode=daily_h1_replay, h1ReplayUsed=true, 0 leaky predictions |
| T3 | Per-prediction: h1LastAvailable < testDate on every prediction | ✓ h1LastAvailable=2020-02-25 < testDate=2021-01-05; noBadLastDate=true |
| T4 | compareBacktestModes — both metrics present + conclusion | ✓ both accuracies present, leakOk=true |
| T5 | Mixed incomplete H1 (200 full days + 10 partial days) | ✓ incompleteHourlyDays=10, no crash, no leakage |
| T5b | All-uniform partial H1 — no crash | ✓ testCount=28, leak=false |
| T6 | `validateH1ReplayNoLeakage` standalone | ✓ clean H1 passes; leaky H1 fails with details |

All 7 test assertions passed (`ALL_PASS_T5: true` after T5 correction for proper mixed data).

---

## 9. Known Limitations

1. **H1 signal quality not yet per-signal-source weighted**: the walk-forward backtest now correctly replays H1 into analyses, but the signal-weight optimization (using backtest accuracy per source to adjust weights) is still deferred to Phase 3.
2. **Memory**: for very large H1 datasets (e.g., 25 years × 24 × 5 assets), loading all hourly candles into memory once per backtest call could be slow. A date-range indexed fetch would improve performance.
3. **Comparison mode saves the H1 replay run only**: the daily-only run inside `compareBacktestModes` is not saved to IndexedDB (both are `saveResults: false`); only the subsequent explicit H1 run is saved.
4. **H1 coverage gap**: if H1 data only covers part of the training period (e.g., the last 2 years of a 10-year dataset), the first N test days will have fewer H1 days available — this is expected and correctly reflected in `h1DaysUsedCount` per prediction.

---

## 10. Ready for Phase 3?

**YES.**

The walk-forward backtest is now fully H1-aware and leak-free. Every test-day prediction reports its own H1 audit trail. The comparison function provides honest measurement of whether H1 actually improves a given dataset. The system is ready for Phase 3: **signal-weight optimization** (using per-signal backtest accuracy to tune `model_settings.signalWeights`).
