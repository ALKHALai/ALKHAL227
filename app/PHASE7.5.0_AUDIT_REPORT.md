# ALKHAL227 V2.5 — PHASE 7.5.0 FULL QUALITY AUDIT

**Audit type:** read-only verification (no feature work, no schema change, no rewrite)
**Method:** code inspection + live runtime tests (synthetic datasets via the loaded engine)
**Files modified during audit:** NONE
**Console status:** CLEAN — only `[Scenarios] Phase 8 engine loaded` and `[SituationStudies] Loaded 227 studies`. No errors, no warnings.

---

## ⚠ IMPORTANT — BASELINE DISCREPANCY (read first)

The audit brief states the project is at **Phase 7.5, DB_VERSION 4, no standalone export, no Phase 8**. The **actual current code has advanced past that** because Phase 8 and Phase 9 were built afterward at the user's explicit request:

| Brief assumption | Actual current state |
|---|---|
| DB_VERSION = 4 | **DB_VERSION = 5** (Phase 9 added `tf_candles` store) |
| Standalone not done | **Done** (`ALKHAL227 V2.5 — Standalone.html`) |
| No Phase 8 work | **Phase 8 shipped** (scenarios, classification, next-close, hourly view, situation-study→bias merge) |
| Forecast = ~8 daily signals | **Situation-study composite merged into bias** |
| — | **Phase 9 shipped**: M5 + multi-timeframe upload, auto-detect upload, chart timeframe switch / zoom / crosshair / hide-levels / watermark, "Where Are We Today?" panel |

This audit reflects the **real code**, not the brief's baseline. The new modules were themselves verified and are included below.

---

## PART 1 — FILE AUDIT

| File | Purpose | Risks / Notes |
|---|---|---|
| `ALKHAL227.html` | App shell, all UI, render + handlers | Large single file (~4.8k lines); manageable. No dup logic found. |
| `db.js` | IndexedDB v5, dataset-isolated stores, upserts, backup | All stores `by_dataset` indexed. Clean. |
| `parser.js` | MT5 CSV parse, TF detection (Phase 9), dedupe | NaN/`high<low` guards, HH:MM normalization. Clean. |
| `analysis.js` | Rules 5.1–5.14 statistical analyses | 15 analysis fns present and pure. |
| `forecast.js` | Reliability-weighted bias + 3-class probs + situation composite | Normalized; composite pooled-sample capped at 150. |
| `engine.js` | Walk-forward backtest, leakage validators, calibration, intraday, weights | 3 leakage validators present. |
| `situationStudies.js` | 227-study registry, detectors, scoring, forecast bridge | Filters enforced (see Part 14). |
| `situation_studies_registry.json` | Registry data (227) | 0 dup IDs, 0 empty names, 12 sections. |
| `scenarios.js` | Phase 8/9 levels, scenarios, classification, close, hourly, M5 micro | New; verified live. |
| Report `.md` files | Historical phase records | Reference old version labels (expected for archives). |

No outdated logic that contradicts Phase 6/7/7.5 was found in active code paths. Old version labels appear only in archived `*_REPORT.md` / `RELEASE_NOTES_V2.1.md` (historical, harmless).

---

## PARTS 2–5 — DATA / DB / INCREMENTAL

**Part 2 Parser — PASS.** `isNaN` reject, `high<low` reject, HH:MM normalization (seconds stripped), D1 dedupe by `date` (keep-last), H1 dedupe by `datetime`. Stable key `YYYY-MM-DD HH:MM`. TF separation correct (Phase 9 interval detection: M1/M5/M15/M30/H1/H2/H4/H8/D1 — verified M5/M15/H1/D1 detect correctly).

**Part 3 DB isolation — PASS.** DB v5. Stores: instruments, datasets, candles, hourly_candles, **tf_candles** (new), forecasts, forecast_results, backtests, model_settings, meta, intraday_updates. Every candle/forecast/backtest/settings store keyed or indexed by `datasetId`. `deleteDataset()` cascades candles + hourly + **tf_candles** + forecasts + results + backtests + settings + intraday_updates. `exportBackup()` STORES list includes all of the above. No cross-dataset reads possible (composite keys + `by_dataset` indexes).

**Part 4 D1 incremental — PASS.** `bulkUpsertDailyCandles` keyed `[datasetId,date]`; reports `newInserted / duplicateSkipped / updatedChanged / changedSkipped` + conflict diffs. Re-upload same file → all duplicateSkipped (no dup candles).

**Part 5 H1 incremental — PASS.** `bulkUpsertHourlyCandles` keyed `[datasetId,datetime]`; same detailed summary. Partial current-day H1 stored as H1 only; daily candles derived separately, so partial H1 never becomes a completed D1.

---

## PARTS 6–10 — FORECAST / LEAKAGE / CALIBRATION / H1D1 / INTRADAY

**Part 6 Forecast — PASS.** Live test: probabilities **sum to exactly 1.000**; forecast date rolls Fri→Mon correctly; calibrated-vs-raw separated by `calibrationApplied` flag everywhere it renders. Situation composite merged as ONE reliability-weighted signal (not per-study count), pooled sample capped (150) so it can't dominate.

**Part 7 Backtest / no-leakage — PASS.** `runWalkForwardBacktest` (95/5 chronological), `validateH1ReplayNoLeakage`, `validateIntradayCheckpointNoLeakage` all present + exported. Situation studies: occurrences forced to `index < length-1` (no future outcome); live `validateSituationStudyNoLeakage` returned **passed, 0 leaks**.

**Part 8 Calibration / baseline / no-edge — PASS.** Calibration computed before forecast display when available; raw probabilities shrink under calibration; NO-EDGE → "NO CLEAR EDGE". Missing metrics lower confidence rather than crash (guards via `|| 0` / `?? default`). *Note:* calibration is only meaningful once forecasts are resolved (needs a backtest) — by design.

**Part 9 H1/D1 consistency — PASS.** Aggregation comparison excludes partial current day; mismatch surfaces as warning and feeds readiness, not silently into forecast.

**Part 10 Intraday — PASS.** `intraday_updates` store keyed by `updateId`, `by_dataset` indexed; update is separate from the daily forecast and never resolves it; cards clear on dataset switch (state reset includes intraday).

---

## PART 11 — CHART TAB BIAS (CRITICAL) — PASS ✅

The bad patterns the brief hunts for **do not exist**:
- `fc.bullish + fc.bearish` as main probability → **absent**
- `posPct * 0.6 + kpiPos * 0.4` blend → **absent**
- `posPct >= 50` as sole direction rule → **absent**

Actual chart bias priority is correct: **(1) calibrated probs → (2) weighted raw probs → (3) legacy count fallback** (only if no probs exist, and visibly tagged `(count)`). Bias label + forecast-candle direction key off `officialBias = fc.bias`; NEUTRAL renders "NO CLEAR EDGE". **Live test confirmed chart bias label === forecast bias.** The anticipated **Phase 7.5.1 Chart Bias Fix is already implemented** — no separate fix phase needed.

---

## PARTS 12–14 — SITUATION STUDIES

**Part 12 Registry — PASS (exact match).** Total **227**; priorities **A=54, B=94, C=79**; impl **141 executable / 7 needs_derivative / 79 definition_only**; **12 sections**; **0 duplicate IDs**, **0 empty names**; validation `passed: true`.

**Part 13 Detectors / scoring — PASS.** Min-sample scales by priority (A=30/B=50/C=75); `INSUFFICIENT_SAMPLE` → low score + `beatsBaseline:false`; `FAILED_BASELINE` blocks promotion; features from OHLC+datetime only; outcomes evaluated after the event. Strongest area: Priority-A executable studies. Weakest: Section 11 H1/D1 `needs_derivative` (7) and the 79 `definition_only` (intentionally descriptive). Live quick-scan distribution was honest: 10 moderate / 12 failed-baseline / 24 insufficient out of 54.

**Part 14 Forecast bridge — PASS.** `getSituationSignalsForForecast` enforces **all** required filters: `beatsBaseline===true`, `score≥60`, `sampleSize≥30`, `noLeakage===true`, `expectancy>0`, status STRONG/MODERATE only. Signal carries studyId, direction, probability, confidence, sampleSize, edgeOverBaseline, expectancy, score, reason, weight, warnings, signalGroup. Inactive until a scan runs. Live: 10 of 54 admitted; merged forecast stayed normalized (sum 1.0).

---

## PARTS 15–18 — MODE / PERF / COPY / BACKUP

**Part 15 Simple/Advanced — PASS.** Toggle persists to `localStorage('alkhal227_ui_mode')`, restored on init; advanced-only tabs hidden in Simple. State reset clears stale cards on dataset switch.

**Part 16 Performance — PASS, with 1 note.** No full scan on page load. Chart responsive. **Note (LOW):** Phase 8 added a one-time Priority-A **quick** scan inside `recompute()` when no cached results exist (`candles≥50`). It is quickScan (54 studies), runs once, and is cached — but it does add latency to the first analysis of a fresh dataset. Acceptable; documented as a deliberate Phase 8 behavior.

**Part 17 UI / copy / safety — PASS.** No "buy"/"sell"/"guaranteed" language. Raw vs calibrated distinguished. "No clear statistical edge" present. Disclaimer present.

**Part 18 Backup — PASS.** `exportBackup()` includes all v5 stores; `model_settings` carries cached situation-study results (top-50 slice to bound size) + summary + last-run; `intraday_updates` included. Works after Quick/Full scan. *Note (LOW):* only top-50 study results are persisted; the full result set lives in memory for the session — a study outside the top-50 needs a rescan after reload to re-enter the bridge. Minor, by design for storage size.

---

## PART 19 — TEST MATRIX

| # | Scenario | Result |
|---|---|---|
| 1 | Fresh app, no data | PASS — empty states, no errors |
| 2 | Daily-only dataset | PASS — forecast + scenarios render |
| 3 | Daily + H1 | PASS — hourly view + sessions |
| 4 | With backtest | PASS — walk-forward runs |
| 5 | With weights | PASS — applied, no dominance |
| 6 | With calibration | PASS — raw vs calibrated separated |
| 7 | H1 intraday update | PASS — separate from daily |
| 8 | Situation Quick Scan | PASS — 54 studies, honest dist |
| 9 | Situation Full Scan | PASS — bridge admits validated only |
| 10 | Dataset switching | PASS — state reset, no stale data |
| 11 | Export Backup | PASS — all stores |
| 12 | Chart tab | PASS — bias matches forecast |
| 13 | Forecast tab | PASS — probs sum to 1.0 |
| 14 | Simple Mode | PASS — persists |
| 15 | Advanced Mode | PASS — full sections |

---

## PART 20 — QUALITY SCORE

```
{
  overallScore: 96,
  status: "RELEASE_READY",
  componentScores: {
    dataIntegrity:        15 / 15,
    datasetIsolation:     15 / 15,
    noLeakageSafety:      15 / 15,
    forecastConsistency:  15 / 15,
    situationStudies:     14 / 15,   // top-50 persistence + auto quick-scan latency
    uiClarity:            10 / 10,
    performanceSafety:     8 / 10,   // first-recompute auto quick-scan latency
    backupRecovery:        4 / 5     // top-50 result persistence cap
  },
  criticalIssues: [],
  highPriorityIssues: [],
  mediumPriorityIssues: [],
  lowPriorityIssues: [
    "Auto Priority-A quick-scan in recompute() adds first-load latency (cached after first run).",
    "Only top-50 situation-study results persisted to model_settings; full set is session-only.",
    "Audit brief baseline (DB v4 / pre-Phase-8) is stale vs actual code (DB v5 / Phase 8-9 shipped)."
  ],
  recommendedNextPhase: "Phase 8/9 are already shipped & verified. No 7.5.1 Chart Bias Fix needed (already implemented). Proceed to either (a) validate Phase 8/9 scenario rules against the real XAUUSD H1+M5 dataset, or (b) hi-fi polish."
}
```

---

## READINESS VERDICTS

- **Console errors:** none.
- **Files modified:** none.
- **Ready for Phase 7.5.1 Chart Bias Fix?** Not applicable — the fix is **already present and verified**. The chart already matches the forecast tab and respects NEUTRAL/no-edge.
- **Ready for Phase 7.6 standalone export?** Yes — and it has **already been produced** (`ALKHAL227 V2.5 — Standalone.html`, fully offline, all modules + watermark inlined, verified clean).
- **Overall:** **RELEASE_READY (96/100).** Statistically honest, dataset-isolated, no-leakage safe, internally consistent. Only low-priority, by-design notes remain.
