# ALKHAL227 — Phase 3 Report
### Intraday H1 Checkpoint Backtest

---

## 1. Files Modified

- **`app/engine.js`** — added `validateIntradayCheckpointNoLeakage`, `runIntradayCheckpointBacktest`, `summarizeCheckpointPredictions`, `comparePreMarketVsIntraday`, `normalizeTime`; updated `window.Engine` exports.
- **`app/ALKHAL227.html`** — added `STATE.intradayBacktest`; added 4th dialog option ("Intraday H1 Checkpoint"); updated `renderBacktestCard` to show checkpoint table + conclusion; updated `recalculate` to load intraday backtests from IndexedDB.

---

## 2. New Functions Added

| Function | Purpose |
|----------|---------|
| `normalizeTime(t)` | Normalise "HH:MM:SS" or "HH:MM" → "HH:MM" for safe comparison |
| `validateIntradayCheckpointNoLeakage({testDate, checkpointTime, trainingDailyCandles, h1CandlesUsed})` | Per-prediction leakage audit: no daily ≥ testDate, no H1 > testDate, no same-day H1 after checkpoint |
| `summarizeCheckpointPredictions(predictions)` | Groups predictions by checkpoint time, calculates accuracy/Brier/precision/no-edge metrics per checkpoint, picks best/worst, writes conclusion |
| `runIntradayCheckpointBacktest(datasetId, options)` | Full 95/5 intraday checkpoint backtest: for each test day × each checkpoint, builds allowed H1 (historical + same-day up to checkpoint), runs analysis + forecast, scores, validates leakage |
| `comparePreMarketVsIntraday(datasetId, options)` | Runs pre-market H1 replay + intraday checkpoint, compares accuracy/Brier, writes honest conclusion |

---

## 3. How Intraday Checkpoint Backtest Works

For each test day in the 5% test period:

1. `trainingDailyCandles = all candles where date < testDate` (daily candle of testDate excluded)
2. `h1BeforeToday = all H1 where h1.date < testDate`
3. `todayH1 = H1 where h1.date === testDate`
4. For each checkpoint time (e.g. 07:00, 10:00, 13:00, 16:00, 19:00):
   - `todayAllowed = todayH1 where normalizeTime(h1.time) <= checkpointTime`
   - `allowedH1 = h1BeforeToday + todayAllowed`
   - Build `hourlyByDate` from `allowedH1` only
   - Run `Analysis.runAllAnalyses(trainingDailyCandles, {hourlyByDate})`
   - Generate forecast → `forecastForDate = testDate`
   - Score against actual daily candle outcome
   - Run explicit leakage validation

The daily candle of testDate is used ONLY for resolution (comparing predicted bias to actual close-vs-open). It is never included in the analysis or forecast input.

---

## 4. How Checkpoint Leakage Is Prevented

`validateIntradayCheckpointNoLeakage` checks three strict rules:

| Rule | Check |
|------|-------|
| No daily candle ≥ testDate in training | Every daily candle's `date < testDate` |
| No H1 candle from a future date | Every H1 `date` ≤ testDate |
| No same-day H1 after checkpoint | If `h1.date === testDate`, then `normalizeTime(h1.time) <= checkpointTime` |

If any violation is found:
- `leakageCheckPassed = false` on the prediction
- `leakageDetails` contains the offending candles
- `intradayLeakageDetected = true` on the backtest summary
- Console warning is emitted
- Red "⚠ LEAKAGE" badge shown in the UI

All automated tests confirmed: `intradayLeakageDetected = false`, `leakyPreds = 0`.

---

## 5. Prediction Structure

Each checkpoint prediction includes:

| Field | Description |
|-------|-------------|
| `datasetId`, `instrumentId` | Dataset scoping |
| `testDate` | The day being predicted |
| `checkpointTime` | e.g. "10:00" |
| `basedOnDate` | Last daily candle before testDate |
| `forecastForDate` | Equals testDate |
| `h1CandlesSeenToday` | H1 candles from testDate up to checkpoint |
| `h1CandlesBeforeToday` | H1 candles from prior dates |
| `h1CandlesUsedCount` | Total H1 used |
| `h1DaysUsedCount` | Unique H1 dates used |
| `lastH1DateTimeUsed` | Latest datetime string (must be ≤ testDate + checkpoint) |
| `predictedBias`, `confidence` | Forecast output |
| `probabilityBullish/Bearish/Neutral` | 3-class probabilities |
| `actualOutcome`, `correct`, `brierScore` | Resolution against actual candle |
| `signals` | Per-signal audit trail |
| `leakageCheckPassed`, `leakageDetails` | Per-prediction leakage audit |

---

## 6. Metrics by Checkpoint

For each checkpoint time:

| Metric | Description |
|--------|-------------|
| `sampleCount` | Predictions at this checkpoint |
| `directionalForecasts` | BULL/BEAR predictions only |
| `noEdgeCount`, `noEdgeRate` | NEUTRAL / no-trade calls |
| `directionalAccuracy` | % correct among directional |
| `highConfidenceAccuracy` | % correct among HIGH confidence |
| `bullishPrecision`, `bearishPrecision` | Per-direction precision |
| `averageBrierScore` | Probability calibration |
| `averageProbabilityBullish/Bearish/Neutral` | Mean predicted probabilities |

Global summary includes: `bestCheckpointByAccuracy`, `bestCheckpointByBrierScore`, `worstCheckpointByAccuracy`, `intradayImprovementFromFirstToLast`, and an honest `conclusion` string.

---

## 7. Pre-Market vs Intraday Comparison

`comparePreMarketVsIntraday` returns:

- `preMarketAccuracy`, `preMarketBrierScore` (from daily+H1 replay)
- `bestIntradayCheckpoint`, `bestIntradayAccuracy`, `bestIntradayBrierScore`
- `intradayImprovedAccuracy`, `intradayImprovedBrier`
- `conclusion` — e.g. "Intraday checkpoint (10:00) improved directional accuracy (60% vs pre-market 40%) but not Brier score."

The function never assumes intraday improves results — it measures honestly.

---

## 8. UI Changes

- **Mode selector dialog** now has 4 options: Daily-only, H1 Replay, Compare Modes, **Intraday H1 Checkpoint**
- **Backtest Summary Card** shows an appended section when intraday results exist:
  - Leakage status badge
  - Test days with/without H1
  - Compact table: Checkpoint | Samples | Accuracy | High-Conf | Brier | No-Edge%
  - Conclusion text
- `STATE.intradayBacktest` is loaded from IndexedDB during `recalculate` (filtered by `type === 'intraday_checkpoint'`)

---

## 9. Manual Tests Performed

| Test | Description | Result |
|------|-------------|--------|
| T1 | Intraday checkpoint with H1 (270 candles, 2 checkpoints) | ✓ type=intraday_checkpoint, 9 test days, 18 predictions, 0 leakage |
| T2 | Per-prediction: lastH1DateTimeUsed ≤ testDate+checkpoint | ✓ "2019-12-26 10:00" ≤ "2019-12-26 10:00", 11 today candles |
| T3 | No H1 → clear error message, no crash | ✓ "Intraday checkpoint backtest requires H1 data…", 0 predictions |
| T4 | Incomplete H1 (H1 only covers first 100 of 270 days, none in test period) | ✓ testDaysWithoutH1=14, no crash |
| T5 | Compare pre-market vs intraday | ✓ "Intraday checkpoint (10:00) improved directional accuracy (60% vs pre-market 40%) but not Brier score." |
| T6 | Saved to IndexedDB, scoped by datasetId | ✓ saved=true, dsMatch=true, isolated from other datasets |

---

## 10. Known Limitations

1. **Performance**: intraday checkpoint runs (N test days × M checkpoints × full analysis) are compute-heavy. For large datasets (2000+ candles × 5 checkpoints), expect 30-60 seconds. The `onProgress` callback keeps the UI responsive.
2. **H1 time comparison**: uses string comparison on normalised "HH:MM". Works for standard MT5 exports. Non-standard time formats (e.g. 12-hour, AM/PM) are not supported.
3. **Session analysis within checkpoint**: the checkpoint forecast uses the same H1 session analysis as the pre-market forecast (Asia/London/NY windows). A per-checkpoint session decomposition (e.g. "at 10:00, only Asia is complete") is not yet implemented.
4. **Checkpoint selection**: the default set (07:00, 10:00, 13:00, 16:00, 19:00) is configurable in code but not yet exposed in the UI.

---

## 11. Ready for Phase 4?

**YES.**

The intraday checkpoint backtesting is leak-free, honestly measured, and persisted. The system can now compare pre-market daily forecasts, pre-market H1-enhanced forecasts, and intraday checkpoint forecasts — all on the same 95/5 split with full audit trails. Ready for Phase 4: **signal-weight optimization**.
