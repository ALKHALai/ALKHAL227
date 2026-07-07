# ALKHAL227 — Phase 1 Implementation Report
### Foundation rebuild: dataset isolation, H1 analysis, real forecast validation

---

## 1. Executive summary
The forecasting engine was rebuilt to be **statistically disciplined, dataset-isolated, and honestly validated**. The app is still a fully local, browser-based (IndexedDB) frontend — no backend was added. Existing analyses, the chart, PDF export and the visual identity are preserved. New: strict Dataset Profiles, real H1 usage, IndexedDB-backed forecast records, true forecast resolution + accuracy metrics, leak-free 95/5 walk-forward backtesting, data-health checks, and signal-reliability weighting with a first-class NEUTRAL / NO-EDGE outcome.

## 2. Files modified
- **`db.js`** — full rewrite to schema v3 (dataset-isolated stores, migration, complete API).
- **`analysis.js`** — real H1 analysis (`calcDailyHighLowHours`), new `buildSessionStats`, session config; `runAllAnalyses` now consumes `hourlyByDate` + dataset identity.
- **`forecast.js`** — rewrite: structured output, reliability-weighted bias, `forecastForDate`, NEUTRAL, explanation/risk.
- **`engine.js`** — NEW module: resolution, accuracy metrics, walk-forward backtest, data health.
- **`ALKHAL227.html`** — dataset selector, dataset-aware upload/recalc flows, IndexedDB forecast storage, new UI cards + CSS.

## 3. New IndexedDB schema (DB v3)
`instruments` (keyPath `instrumentId`), `datasets` (`datasetId`, idx by instrument), `candles` (`[datasetId,date]`), `hourly_candles` (`[datasetId,datetime]`, idx by `[datasetId,date]`), `forecasts` (`forecastId`, idx by dataset & `[datasetId,forecastForDate]`), `forecast_results` (`resultId`), `backtests` (`backtestId`), `model_settings` (`datasetId`), `meta` (app-level active-dataset pointer).

## 4. Migration strategy (old data is safe)
On upgrade from v2→v3 the version-change transaction reads all legacy `candles`/`hourly_candles`/`instruments` into memory, drops the old stores, builds the v3 schema, then re-writes the data: one instrument record + one **"Legacy Dataset"** per old instrument, with every candle/hourly row re-keyed under that `datasetId`. It is idempotent (only runs on the version bump) and never deletes user data.

## 5. How Dataset Isolation works
Every candle, hourly candle, forecast, result, backtest and model-settings row carries a `datasetId`. All reads/writes go through that id. Uploading a new Daily CSV creates a **new dataset by default** (updating the active one is an explicit Cancel-path choice). The same instrument can hold many independent datasets; switching a dataset reloads its candles, analyses, forecast, accuracy and backtest. H1 belongs only to its dataset.

## 6. How H1 analysis was fixed
`recalculate` loads H1 by `datasetId`, builds `hourlyByDate`, and passes it into `runAllAnalyses`. H1 is now actually used: per valid day it identifies the hour/session that formed the daily high and low, flags incomplete days (vs a data-derived median candle count), and returns `highHourDistribution`, `lowHourDistribution`, `high/lowSessionDistribution`, `incompleteDays`, `validDays`, and a `summary`. `buildSessionStats` adds the Asia/London/NewYork foundation (break rates, directional carry-over, which session forms the daily high/low). With no H1 the app shows "No H1 data available for this dataset" and never crashes.

## 7. How forecast records are saved
`Forecast.generateForecast` returns a structured object (bias, confidence, 3 probabilities, agreePct, signal counts, scenarios, explanation, riskNotes, and signals carrying `name/direction/probability/sampleSize/weight/source/reason`). The live next-day forecast is written to the `forecasts` store (one per `forecastForDate`), linked to `datasetId`. `forecastForDate` is the next **trading** day after `basedOnDate` (weekend-skipping, timezone-safe) and is never equal to `basedOnDate`.

## 8. How forecast resolution works
`Engine.resolveForecastsForDataset(datasetId)` loads pending forecasts and that dataset's candles only. If a candle exists for `forecastForDate`, the actual outcome is computed (BULLISH/BEARISH/NEUTRAL within tolerance), compared to the bias, and the forecast is marked `resolved` with `correct`, `resolvedAt` and a `forecast_results` row (incl. Brier score). It never uses another dataset's candles. **NEUTRAL policy:** only BULLISH/BEARISH forecasts produce a hit/miss; NEUTRAL is tracked separately as "no-edge".

## 9. How accuracy metrics are calculated
`Engine.calculateAccuracyMetrics` returns totals, directional accuracy, bullish/bearish precision, per-confidence accuracy, accuracy by weekday, accuracy by signal source, a full confusion matrix, neutral counts, and average **3-class Brier score** (sum of squared differences between predicted `[pBull,pBear,pNeut]` and the one-hot actual).

## 10. How walk-forward 95/5 validation works
`Engine.runWalkForwardBacktest`: candles sorted ascending, first 95% train / last 5% test (no shuffle, `minTrainCandles` floor). For each test day the analysis + forecast use **only candles strictly before that day**, `forecastForDate` is forced to the test date, and the prediction is scored against the real candle. Saves train/test ranges, per-day predictions, and metrics (directional accuracy, precisions, per-confidence accuracy, avg Brier, accuracy by weekday/signal, best/worst signals).

## 11. How future-data leakage is prevented
Training data is `candles.slice(0, i)` — the test day and everything after are physically excluded from the analysis input. Resolution and backtests are dataset-scoped, so no cross-dataset or future candle can influence a historical forecast.

## 12. Manual tests performed (in-app, synthetic data)
Verified programmatically through the live app: (1)+(2) two Daily uploads → two independent datasets, counts 600 vs 300, no merge; (3) switching datasets changes candles/range/analyses/forecast/accuracy; (4) H1 stored to one dataset only (24 vs 0); (5) recalculation yields real H1 high/low hour + session results; (6) a forecast whose `forecastForDate` had a candle resolved correctly and updated accuracy + Brier; (7) 95/5 walk-forward produced train 522 / test 28 with no look-ahead; (8) invalid/mismatched OHLC flagged by Data Health without crashing. `forecastForDate ≠ basedOnDate` confirmed.

## 13. Known limitations
- The walk-forward backtest runs the **daily** analyses only (H1 not replayed per test day) — fast and leak-free, but H1 signals aren't yet backtested.
- Signal-weight **optimization** is foundational: weights are read from `model_settings.signalWeights` and the backtest reports best/worst signals, but automatic re-weighting is not yet applied.
- v2→v3 migration was validated by code review (the live store is already v3); back up data before first run if you have critical legacy data.
- NEUTRAL tolerance is a fixed relative threshold; not yet user-configurable.

## 14. Recommended next phase
1. Apply backtest-derived signal weights back into `model_settings` (close the learning loop).
2. Replay H1/session signals inside the walk-forward backtest.
3. Expose session config + thresholds in the UI; add a calibration (reliability) chart from Brier history.
4. Optional combined/multi-dataset analysis (explicitly out of scope this phase).
