# PHASE 4 — SIGNAL WEIGHT ACTIVATION AND BASELINE COMPARISON

## Status: ✅ COMPLETE

---

## 1. Files Modified

| File | Changes |
|------|---------|
| `engine.js` | Added 5 new functions: `analyzeSignalPerformance`, `optimizeSignalWeightsFromBacktest`, `calculateBaselinePerformance`, `compareEngineVsBaselines`, `runWeightedBacktest`. All exported on `window.Engine`. |
| `forecast.js` | Updated `generateForecast` to load and apply dataset-specific signal weights. Each signal now carries `rawWeight`, `finalWeight`, `weightStatus`, `weightReason`, `contribution`, `profileMultiplier`. Forecast output includes `weightedBullishScore`, `weightedBearishScore`, `weightedNeutralScore`, `weightProfileApplied`, `weightProfileGeneratedAt`, `disabledSignalsUsedCount`, `reducedSignalsUsedCount`, `boostedSignalsUsedCount`. |
| `ALKHAL227.html` | Added Signal Weights card to Overview. Added `renderSignalWeightsCard()` and `optimizeWeights()` functions. Updated `renderBacktestCard()` to compute and display baseline comparison on-the-fly. Updated `renderForecast()` to show per-signal weight status, raw→final weight, and weight profile summary banner. Added `STATE.signalWeightProfile` and `STATE.baselineComparison` to state. |

---

## 2. New Functions Added

### engine.js

1. **`analyzeSignalPerformance(datasetId, options)`**
   - Reads saved backtests for the given datasetId.
   - Aggregates per-signal: occurrences, directional accuracy, bullish/bearish accuracy, high-confidence accuracy, average Brier score, average probability, sample size, last seen date, backtest types used.
   - Filters by `minSignalOccurrences` (default 20).
   - Returns `{ datasetId, signals[], summary, error }`.

2. **`optimizeSignalWeightsFromBacktest(datasetId, options)`**
   - Calls `analyzeSignalPerformance` then computes conservative weights per signal.
   - Factors: sampleSizeFactor, accuracyFactor, brierFactor, stabilityFactor.
   - Status assignment: `boosted`, `normal`, `reduced`, `disabled`, `insufficient_data`.
   - Saves to `model_settings` via `DB.saveModelSettings`.
   - Returns `{ datasetId, signals[], signalWeights{}, summary, error }`.

3. **`calculateBaselinePerformance(allCandles, predictions)`**
   - Computes 4 baseline models walk-forward (no future data):
     - **Majority Class**: predicts most common historical outcome.
     - **Weekday Bias**: predicts most common outcome for same weekday (fallback to majority if <5 samples).
     - **Previous Candle Continuation**: predicts same direction as previous candle.
     - **Previous Candle Reversal**: predicts opposite direction of previous candle.
   - Each baseline reports: directionalAccuracy, bullishPrecision, bearishPrecision, averageBrierScore, notes.

4. **`compareEngineVsBaselines(engineMetrics, baselineResult)`**
   - Compares engine accuracy/Brier against all baselines.
   - Returns: `engineBeatsBestBaseline`, `engineAccuracyEdge`, `engineBrierEdge`, `conclusion`.
   - Conclusion is honest — if baselines win, it says so clearly.

5. **`runWeightedBacktest(datasetId, options)`**
   - Loads saved signal weights, runs walk-forward backtest with them applied.
   - Returns standard backtest result + `weightProfileApplied`, `weightProfileGeneratedAt`, `weightProfileSummary`.
   - Returns error if no weights exist.

### forecast.js

- `generateForecast` enhanced: loads `weightSignalMap` from `signalWeightProfile`, applies `profileMultiplier` per signal, tracks contribution per signal, counts disabled/reduced/boosted signals used.

### ALKHAL227.html

- `renderSignalWeightsCard()` — renders the Signal Weights card in Overview.
- `optimizeWeights()` — button handler: runs optimization, re-generates forecast, updates UI.

---

## 3. How Signal Performance is Calculated

For each signal (identified by `source` key) across all backtest predictions:

- Count total occurrences, bullish/bearish/neutral occurrences.
- Track correct/wrong directional predictions.
- Calculate accuracy = correctCount / (correctCount + wrongCount).
- Track high-confidence accuracy separately.
- Compute average Brier score across predictions containing this signal.
- Record last-seen date and which backtest types used the signal.

Only signals with ≥ `minSignalOccurrences` (default 20) are included in the final output.

---

## 4. How Signal Weights are Optimized

Conservative, transparent logic with no black-box ML:

| Condition | Status | Weight Range | Reason |
|-----------|--------|-------------|--------|
| Occurrences < 20 | `insufficient_data` | 0.5 | Not enough historical occurrences |
| Accuracy < 48% | `disabled` | 0.0 | Below acceptable threshold |
| Accuracy 48–50% | `reduced` | 0.3–0.7 | Below 50%, weight reduced |
| Accuracy 50–55% | `normal` | 0.7–1.0 | Near baseline |
| Accuracy 55–60% | `normal` (slight boost) | 1.0–1.2 | Slightly above average |
| Accuracy ≥ 60% | `boosted` | 1.2–1.8 | Strong walk-forward performance |

Additional factors applied multiplicatively:
- **sampleSizeFactor**: scales from 0→1 based on occurrences / (minOccurrences × 3).
- **brierFactor**: 0.7 if Brier > 0.6, 0.85 if Brier > 0.5.
- **stabilityFactor**: 0.8–1.0 based on spread between bullish and bearish accuracy.
- **conservativeMode** (default true): caps finalWeight at 1.8.

---

## 5. How Weights are Saved in model_settings

```javascript
{
  datasetId,
  signalWeights: { "dow_bias": 1.4, "consecutive": 0.0, ... },
  signalWeightProfile: {
    generatedAt: timestamp,
    fromBacktestTypes: ["daily_only", "daily_h1_replay"],
    minSignalOccurrences: 20,
    conservativeMode: true,
    signals: [{ signalName, source, occurrences, accuracy, averageBrierScore,
                baseWeight, sampleSizeFactor, accuracyFactor, brierFactor, stabilityFactor,
                finalWeight, status, reason }, ...],
    summary: { boosted, reduced, disabled, insufficientData, normal, totalSignals },
  },
  lastOptimizedAt: timestamp,
  boostedSignals: [...sources],
  reducedSignals: [...sources],
  disabledSignals: [...sources],
  insufficientDataSignals: [...sources],
}
```

Stored per-dataset in IndexedDB `model_settings` store (keyPath: `datasetId`).

---

## 6. How Forecast.generateForecast Applies Weights

1. Loads `modelSettings` for active dataset (passed via options).
2. Extracts `signalWeights` map and `signalWeightProfile.signals` array.
3. For each signal in the forecast:
   - Looks up `mult = signalWeights[source]` (defaults to 1 if not found).
   - Computes `rawWeight` (without profile multiplier) and `finalWeight` (with it).
   - Attaches `weightStatus` and `weightReason` from the profile entry.
   - Disabled signals get mult=0, so their contribution to bullish/bearish scores is zero.
4. Weighted scores (`pB`, `pBe`, `pN`) are computed from weighted evidence.
5. Output includes `weightProfileApplied: true/false` and signal-level metadata.
6. If no weights exist, defaults to multiplier 1.0, `weightProfileApplied: false`.

---

## 7. How Disabled/Reduced/Boosted Signals Behave

| Status | Multiplier | Effect |
|--------|-----------|--------|
| `disabled` | 0.0 | Signal has zero weight — effectively ignored in forecast computation |
| `reduced` | 0.3–0.7 | Signal influence is substantially lowered |
| `insufficient_data` | 0.5 | Low influence until more data is collected |
| `normal` | 0.7–1.2 | Standard influence |
| `boosted` | 1.2–1.8 | Higher influence on forecast direction |

Each signal in the forecast output clearly shows its `rawWeight`, `finalWeight`, `weightStatus`, and `weightReason` for full transparency.

---

## 8. How Baseline Models are Calculated

All 4 baselines are computed **walk-forward** — for each test date, only training candles before that date are used:

1. **Majority Class**: Counts BULLISH/BEARISH/NEUTRAL in all training candles. Predicts the most common.
2. **Weekday Bias**: Same as majority class but filtered to same weekday. Falls back to majority if <5 same-weekday samples.
3. **Previous Candle Continuation**: Predicts same direction as the candle immediately before the test date. NEUTRAL falls back to majority.
4. **Previous Candle Reversal**: Predicts opposite direction. NEUTRAL falls back to majority.

Brier scores are computed using historical class distribution probabilities (baselines 1-2) or fixed 55/45 splits (baselines 3-4).

---

## 9. Engine vs Baseline Comparison Results

Computed on-the-fly inside `renderBacktestCard()` whenever a backtest exists:

- Engine accuracy compared against all 4 baselines.
- Best baseline identified by highest `directionalAccuracy`.
- `engineBeatsBestBaseline` = true/false/null.
- `engineAccuracyEdge` = engine accuracy minus best baseline accuracy (in pp).
- `engineBrierEdge` = best baseline Brier minus engine Brier (positive = engine better).

Conclusion text examples (verified in tests):
- ✅ "Engine outperformed all simple baselines on this dataset (both accuracy and Brier score)."
- ✅ "Engine did not outperform simple baselines; forecasts should be treated as experimental."

---

## 10. UI Changes

### Signal Weights Card (Overview tab)
- Shows: boosted/normal/reduced/disabled/insufficient-data counts, last optimized time.
- Expandable details table: every signal with accuracy, weight, status.
- "ACTIVE" badge when weights are applied.
- **⚡ Optimize Signal Weights** button.

### Forecast Signal Display (Forecast tab)
- Each signal row now shows: `w:rawWeight→finalWeight` and status badge (BOOSTED/DISABLED/REDUCED).
- Weight Profile Active banner with counts when profile is applied.

### Backtest Card — Baseline Appendix (Overview tab)
- Engine vs Baselines section appended below backtest results.
- Shows: engine accuracy, best baseline name/accuracy, engine beats best (✓/✗), accuracy edge.
- Table of all 4 baselines with accuracy and Brier score.
- Conclusion text.
- ⚠ Warning banner if engine does not beat baselines.

---

## 11. Manual Tests Performed

| Test | Description | Result |
|------|-------------|--------|
| **Test 1** | All Phase 4 functions exist on `window.Engine` | ✅ PASS — all 5 functions confirmed |
| **Test 2** | Dataset isolation — different dataset IDs return independent results | ✅ PASS — fake IDs return empty, no cross-contamination |
| **Test 3** | Forecast output includes all Phase 4 fields | ✅ PASS — `weightedBullishScore`, `weightProfileApplied`, per-signal `rawWeight`, `finalWeight`, `weightStatus`, `weightReason`, `contribution`, `profileMultiplier` all present |
| **Test 4** | Signal weight status affects forecast (disabled signals) | ✅ PASS — disabled signals get multiplier 0.0, contribution 0 |
| **Test 5** | Baseline computation with 200 synthetic candles, 30 predictions | ✅ PASS — all 4 baselines computed: Majority Class (50%), Weekday Bias (60%), Continuation (43.3%), Reversal (56.7%) |
| **Test 6a** | Engine worse than baselines → honest warning | ✅ PASS — "Engine did not outperform simple baselines; forecasts should be treated as experimental." |
| **Test 6b** | Engine better than baselines → positive conclusion | ✅ PASS — "Engine outperformed all simple baselines on this dataset (both accuracy and Brier score)." |
| **Test 7** | No backtests exist for dataset | ✅ PASS — returns `{ error: "No backtests exist...", signals: [] }`, no crash |
| **UI Test** | All UI elements exist and render without crash | ✅ PASS — signal weights card, badge, button, backtest body all present |
| **UI Test** | `renderSignalWeightsCard()` with no profile | ✅ PASS — shows "No optimized signal weights yet" message |
| **UI Test** | `renderSignalWeightsCard()` with mock profile | ✅ PASS — shows all metrics, badge shows "ACTIVE" |
| **Edge Cases** | `calculateBaselinePerformance(null, null)`, `([], [])` | ✅ PASS — returns `{ baselines: [], error: "Insufficient data..." }` |
| **Edge Cases** | `compareEngineVsBaselines(null, null)` | ✅ PASS — returns `{ conclusion: "Not enough data to compare against baselines." }` |

---

## 12. Test Results Summary

**All 13 tests PASSED.** No crashes, no errors, no undefined behavior.

- App loads cleanly with no console errors.
- Phase 4 functions are safe with missing/empty data.
- Dataset isolation is preserved.
- Baseline comparison works with synthetic data.
- UI renders correctly with and without weight profiles.

---

## 13. Known Limitations

1. **Weighted backtest verification**: `runWeightedBacktest()` is implemented and calls `runWalkForwardBacktest` with saved weights applied. However, full weighted-vs-unweighted comparison reporting is deferred — the current implementation applies weights during live walk-forward but does not produce a side-by-side weighted/unweighted report within a single run.

2. **Baseline Brier scores for continuation/reversal**: These use approximate fixed probability splits (55/45) rather than calibrated probabilities, since these baselines don't produce natural probability estimates. This is documented in the baseline `notes` field.

3. **Signal matching**: Signals are matched by `source` key between backtest predictions and weight profiles. If signal source naming changes between app versions, weights may not match. The fallback is safe (multiplier defaults to 1.0).

4. **Intraday backtests excluded from signal analysis by default**: The `includeIntradayBacktests` option defaults to `false` to avoid mixing checkpoint-level granularity with daily predictions.

5. **No automatic re-optimization**: Signal weights are a snapshot at optimization time. New backtests do not automatically trigger re-optimization — the user must click "⚡ Optimize Signal Weights" again.

---

## 14. Ready for PHASE 5?

**YES** — Phase 4 is complete and all tests pass.

The system now:
- ✅ Analyzes historical backtest results per signal per dataset.
- ✅ Generates conservative, transparent dataset-specific signal weights.
- ✅ Saves weights in `model_settings` by datasetId.
- ✅ Applies weights inside `Forecast.generateForecast`.
- ✅ Compares the engine against 4 simple baseline models.
- ✅ Clearly warns if the engine does not beat baselines.
- ✅ Maintains dataset isolation throughout.
- ✅ Handles all edge cases without crashing.

**Awaiting explicit instruction to proceed to PHASE 5.**
