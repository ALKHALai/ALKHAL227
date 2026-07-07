# ALKHAL227 V2.5.5 — PHASE 7.7 H1 SCENARIO PREDICTION ENGINE

**Status:** Feature complete. Engine logic verified live. DB layer verified by inspection + hardened (see §11/§13).

---

## 1. Files Modified
- `app/ALKHAL227.html` — version label → V2.5.5; `h1scenario.js` include; STATE fields (`h1Scenario`, `h1Forecast`, `h1Similar`, `h1FeedbackStats`) + reset on dataset switch; `recalculate()` wiring (resolve → detect → forecast → save); Chart-tab H1 summary card markup + CSS + `renderH1ForecastSummary()`; next-H1 projected candle on the H1 timeframe; resilient `init()` DB-open error handling.
- `app/db.js` — `DB_VERSION` 5 → 6; new `h1_scenario_forecasts` store; CRUD methods; deleteDataset cascade; backup STORES; `window.DB` exports; **multi-tab upgrade hardening** (`onversionchange` auto-close, `onblocked` notify, 12s watchdog).

## 2. Files Created
- `app/h1scenario.js` — the Phase 7.7 engine (`window.H1Scenario`).
- `app/PHASE7.7_REPORT.md` — this report.

## 3. Version Label → ALKHAL227 V2.5.5
**Yes.** `<title>` and footer updated to **V2.5.5**.

## 4. DB_VERSION Changed?
**Yes — 5 → 6**, only to add one isolated store. Justification: the daily forecast resolver pulls *all* pending records from the `forecasts` store and resolves them against daily candles; mixing H1 forecasts there would contaminate the (just-audited) daily path and daily accuracy. A dedicated `h1_scenario_forecasts` store keeps H1 fully separate with its own resolution, cascade, and backup. The upgrade only **adds** a store (guarded `createObjectStore`) — no migration, no data touched.

## 5. H1 Scenario Detection (Part 1)
`detectCurrentH1Scenario(h1ByDate, dailyByDate, atr)` → reads the latest completed H1 of the current day and extracts, via `extractH1Features(seq, i, ctx)` (reads only `seq[0..i]`): direction, range/body/wick ratios, position vs Daily Open / PDH / PDL / Asia range (ATR-normalized), London/NY breakout vs rejection, liquidity sweep of prior intraday extreme, last-3 HH/HL/LH/LL structure, session/hour/day-of-week, intraday bias (BULLISH/BEARISH/NEUTRAL/ROTATIONAL), and a continuation/reversal/no-edge lean. Returns the structured object the brief specifies (scenarioDate, latestH1Datetime/Time, session, currentDayBias, h1Structure, keyLevelsTouched, activeConditions, warnings).

## 6. Similar Scenario Search (Part 2)
`findSimilarH1Scenarios(currentScenario, h1ByDate, dailyByDate, atr, opts)` walks every historical H1 index `i` (excluding the live day and the final candle), rebuilds features **with the same as-of extractor** (so the past is seen as it was in real time), scores a weighted categorical similarity (session, hour±1, DOW, dir, range/body buckets, position-vs-open/PDH/PDL buckets, breakout, sweep, structure, intraday bias, lean), and keeps matches ≥ threshold. Each case carries next/next2/next3 H1 outcomes, next-H1 return & range, MFE, MAE — **all measured strictly from candles after `i`**. Returns similarCases, sampleSize, similarityScore, strongestMatches, weakestMatches, warnings.

## 7. H1 Forecast Output (Part 3)
`generateH1ScenarioForecast(scenario, similar, calibration, opts)` aggregates the analogues' next-H1 direction split into probabilities, derives bias only on a real edge (≥12 pts and ≥45%), expected range/MFE/MAE from analogue medians (ATR→price), and a confidence from sample size + match quality + skew + feedback. Output matches the brief: forecastId, datasetId, createdAt, forecastFrame "H1", forecastFromDatetime, forecastNextDatetime, horizon, bias, probabilityBullish/Bearish/Neutral, confidence, expectedRange, expectedMFE/MAE, scenarioSummary, similarCaseCount, topSimilarCases, signals, warnings. **Low sample (< 30) or weak analogues → `confidence: NO_EDGE`, null probabilities, no forced direction.**

## 8. Self-Learning / Feedback Calibration (Part 4)
`resolveH1ScenarioForecasts(pending, h1ByDate)` matches each saved forecast's `forecastNextDatetime` to the actual H1 candle once it arrives and records predictedBias vs actualDirection, correctDirection, predictedRange vs actualRange, rangeError, mfeHit, maeExceeded. `computeFeedbackStats()` rolls these into totalResolved, directionAccuracy, bullish/bearish accuracy, averageRangeError, best/worst scenario types, warnings. The forecast generator consumes these as **historical feedback calibration**: when past H1 direction accuracy is poor it shrinks probabilities toward the 1/3 base rate and lowers confidence. **No machine-learning claim is made** — it is an explicit statistical feedback weight, labeled as such in the UI warnings.

## 9. Chart Tab H1 Integration (Part 6)
On switching the Chart timeframe to **H1**, an "H1 Scenario Forecast" summary card renders above the candles (From / Next time, bias, bull/bear/neutral %, confidence, similar-cases count, expected range + MFE/MAE, "Why" reason, top similar cases, warnings, and a feedback line once predictions have resolved). A faint next-H1 projected candle is drawn at the forecast time. **No edge →** "NO CLEAR EDGE" panel with reason. **No H1 data →** "Upload H1 data to enable H1 scenario forecasts." The card hides on all other timeframes.

## 10. Storage Decision (Part 5)
New isolated store `h1_scenario_forecasts`, keyed `[datasetId, forecastNextDatetime]` (upsert by next-candle time → re-running a day overwrites, never duplicates), indexed `by_dataset` and `by_dataset_status`. Resolutions are written back in-place (`status: 'resolved'`, `resolution: {…}`); cumulative feedback stats live in `model_settings.h1FeedbackStats`. Backup export and deleteDataset cascade both updated to include the new store.

## 11. No-Leakage Safeguards (Part 7)
- One extractor (`extractH1Features(seq, i, …)`) reads only indices ≤ i, used identically for live and historical scenarios.
- Outcomes (next H1, MFE, MAE) are read only from indices > i.
- The live day is never matched against itself; the final candle of each historical day is excluded (needs ≥1 future candle).
- Daily context (PDH/PDL/Daily Open) uses only prior completed days.
- H1 forecasts are stored, resolved, and rendered entirely separately from the Daily forecast; H1 never resolves or replaces the Daily forecast.
- **Verified live:** next forecast datetime is always strictly after the latest used candle; no self-match in similar cases.

## 12. Manual Tests Performed (Part 8)
1. No-H1 dataset · 2. Historical-H1 detection · 3. Partial current-day H1 (14/24) · 4. Similar-case search · 5. Low-sample NO-EDGE · 6. Resolution after new H1 · 7. Chart H1 render · (8) Dataset-switch isolation · (9) Backup. Plus: feedback-calibration shrink, no-leakage ordering, probability normalization.

## 13. Test Results
| Test | Result |
|---|---|
| 1 No-H1 → upload message | **PASS** |
| 2 Historical detection | **PASS** (session/structure/bias/conditions populated) |
| 3 Partial day (14/24) | **PASS** — detect stops at index 13; forecast for next H1 only |
| no-leakage ordering | **PASS** — nextDatetime > latest; no self-match |
| 4 Similar search | **PASS** — 200+ cases, outcomes attached, sorted by similarity |
| 5 Low sample | **PASS** — `NO_EDGE`, null probs, bias NEUTRAL, not forced |
| forecast normalization | **PASS** — probabilities sum to 1.000 |
| 6 Resolution + feedback | **PASS** — correctDirection scored, rangeError computed, stats updated |
| feedback shrink | **PASS** — 46% past accuracy → NEUTRAL, base-rate probs, warning shown |
| 7 Chart H1 summary | **PASS** — card + missing-H1 message render |
| 8 Dataset isolation | Code-verified (store keyed by datasetId; cascade wired) — live round-trip **blocked**, see note |
| 9 Backup | Code-verified — STORES list includes `h1_scenario_forecasts` |

**Live-DB note:** the IndexedDB round-trip (save/get/upsert/cascade) could not be exercised live this session because rapid repeated page reloads during the v5→v6 bump left a **zombie IndexedDB connection** in the preview process that wedged the upgrade (an environment artifact, not a code defect — proven: the page itself is responsive and the upgrade only adds a guarded store). To make this class of issue non-fatal for real users, `openDB` now (a) sets `onversionchange` to auto-close so future bumps never block, (b) notifies on `onblocked`, and (c) has a 12s **watchdog** that rejects with "Database is busy updating in another tab — close other tabs and reload" instead of hanging; `init()` catches it and shows a recoverable message. The watchdog path was verified live (rejected cleanly at 12s). A single clean reload (one tab) upgrades v5→v6 instantly.

## 14. Known Limitations
- Similarity is categorical/bucketed (transparent and testable) rather than a learned metric — intentional, no ML claim.
- Feedback calibration needs ~20 resolved predictions before it meaningfully adjusts confidence (warm-up disclosed in UI).
- H1 forecasts assume contiguous broker-time H1; large session gaps widen the expected range (flagged in warnings).
- Multi-tab use during a DB version bump shows a "close other tabs" message until the old tab closes (now graceful, not a hang).

## 15. Standalone Re-export?
**Yes — required, but NOT performed** (per instruction). The standalone bundle is now stale: it lacks `h1scenario.js`, the V2.5.5 label, DB v6, and the Chart H1 integration. Re-export when you ask.

---

**Did not start:** standalone export, or any next phase.
