# ALKHAL227 V2.5 — Release Notes

## Version 2.5 (Phase 7.5 — Full Situation Studies Library)

### What's New

**Situation Studies Module (227 OHLC + Datetime Studies)**
- Complete import of all 227 studies from `ALKHAL227_OHLC_Datetime_Situation_Studies.xlsx`
- Full validation: 54 Priority A, 94 Priority B, 79 Priority C — all 12 sections at expected counts
- Studies stored in `app/situationStudies.js` as embedded registry
- Reusable OHLC + Datetime feature derivation layer: PDH/PDL, weekly/monthly levels, ATR20, body/wick ratios, swing high/low, BOS/CHOCH, inside/outside days, gap features, weekday/session/month-of-year features
- Per-section generic detectors for sections 1–10 (executable), sections 11–12 marked definition-loaded
- Three-horizon outcome evaluation: H1, next-day, 3-day with MFE/MAE/expectancy
- Baseline comparison: every study compared against previous-candle continuation baseline
- 0–100 result scoring with status labels: STRONG_EDGE / MODERATE_EDGE / WEAK_EDGE / NO_EDGE / FAILED_BASELINE / INSUFFICIENT_SAMPLE
- Walk-forward / no-leakage validation built in
- Minimum sample requirements: A ≥ 30, B ≥ 50, C ≥ 75

**OHLC + Datetime Only Rule**
- No volume, news, order flow, options, sentiment, or non-OHLC data
- Forbidden input scanner ran on all 227 studies — zero violations

**Forecast Integration (Guarded)**
- `getSituationSignalsForForecast()` returns only validated studies that beat baseline AND have minimum sample size AND positive expectancy AND no leakage
- Signal group: `situation_studies` — separate from existing forecast signals
- Default behavior: situation signals do NOT vote until user runs a scan
- Conservative weight cap based on study score

**UI Integration**
- **Simple Mode:** Compact Situation Studies summary card showing studies run, strong/moderate/failed counts, top edge
- **Advanced Mode:** Full Situation Studies panel under Overview tab with:
  - Action buttons: Quick Scan (Priority A), Full Scan (all 227), Export Results
  - Filter buttons: All / A / B / C / Strong / Moderate / Failed / Insufficient
  - Sortable results table with Status badges
- Live progress indicator during scans
- Empty state instructions when no scan run yet

**Chart Tab Bias Fix (from Phase 7.0.1)**
- Already in place — Chart tab uses calibrated/weighted probabilities, not raw signal counts
- Ensures Chart and Forecast tabs agree even with 227 new study signals

**Performance Safeguards**
- Studies do NOT run automatically — user must explicitly start a scan
- Results cached in `model_settings` store per dataset (no DB schema change)
- Quick Scan (54 studies) is fast; Full Scan (227 studies) shows progress
- Top-50 results persisted to keep model_settings size small
- Dataset switching clears stale results immediately

**Storage Decision**
- No DB schema change — DB_VERSION remains 4
- Results stored in existing `model_settings` store under `situationStudiesSummary` / `situationStudiesResults` keys
- Automatically included in Export Backup (already exports model_settings)
- Cascades on `deleteDataset()` (already cascades model_settings)

---

## Version 2.5 (Phase 7 — User Experience Simplification)

### What's New

**Simple Mode / Advanced Mode**
- New toggle in the header switches between Simple and Advanced views
- Simple Mode shows the 6 most important cards at a glance
- Advanced Mode preserves all existing detailed analysis tabs
- Your preference is remembered across sessions

**Dataset Readiness Score**
- Scored 0–100 across 7 components: Data Quality, Backtest Strength, Baseline Edge, Calibration Quality, NO-EDGE Usefulness, H1/D1 Consistency, and H1/Intraday Availability
- Status labels: EXCELLENT (85+), GOOD (70+), WARNING (50+), WEAK (25+), INSUFFICIENT_DATA
- Shows top strengths and weaknesses at a glance

**Simplified Forecast Card**
- Daily Forecast Summary shows bias, confidence, calibrated/raw probability, edge status, and top 3 reasons
- Edge status labeled: STRONG EDGE / MODERATE EDGE / WEAK EDGE / NO EDGE
- Calibrated probability displayed first when calibration is active

**Intraday Update Summary**
- Compact card showing latest H1 bias, probability, change from previous update
- Clear labeling: "Intraday update only — daily candle incomplete"
- Empty state guidance when no H1 data is available

**Warnings Panel**
- Consolidated top warnings from data health, calibration, baselines, backtests, and H1/D1 consistency
- Prioritized by severity (data errors → baseline failures → calibration → missing features)

**Guided Workflow Checklist**
- 8-step checklist showing done/missing/warning status
- Steps: instrument → daily data → backtest → weights → quality → H1 → intraday → backup

**Recommended Next Action**
- Context-aware suggestion with actionable button
- Guides users from first upload through full dataset validation

**Best Dataset Recommendation**
- When multiple datasets exist for an instrument, recommends the strongest one
- Based on quick readiness score comparison

**Honest Forecasting**
- Disclaimer: "ALKHAL227 provides statistical analysis based on uploaded historical data. It is not financial advice and does not guarantee future results."
- NO EDGE states clearly labeled
- Warnings never hidden in Simple Mode

### Previous Features (V2.1 / Phase 6)
All Phase 5.5 and Phase 6 features remain fully functional:
- Incremental D1/H1 upsert engine
- Intraday forecast snapshots with comparison
- DB_VERSION 4 with intraday_updates store
- Export Backup with 10 stores
- Signal weighting, calibration, NO-EDGE quality
- Dataset isolation, stale UI prevention

---
© ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
