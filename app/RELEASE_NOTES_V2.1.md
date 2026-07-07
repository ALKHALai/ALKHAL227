# ALKHAL227 V2.1 — Release Notes

## What is ALKHAL227?

ALKHAL227 is a statistical analysis engine for financial instruments. It analyzes historical OHLC (Open/High/Low/Close) candlestick data to identify recurring patterns, calculate directional probabilities, and produce structured next-day forecasts with honest confidence levels.

**This is statistical analysis, not a trading guarantee. Past performance does not guarantee future results.**

## Active Application

**The active ALKHAL227 V2.1 application is located in `app/`.**

Open `app/ALKHAL227.html` in any modern browser to start.

## Features in V2.1

### Core Analysis (Sections 5.1–5.14)
- Daily direction probabilities (positive/negative close, high/low break)
- Weekly high/low formation by weekday
- Daily high/low formation hours (requires H1 data)
- Session statistics (Asia/London/New York) with inter-session relationships
- Thu/Fri/Monday continuation patterns
- Lower high / Tuesday lower low patterns
- Consecutive candle sequences
- Inside bar / outside bar (engulfing) patterns
- High/low break continuation analysis
- Candle ratio analysis (body/range, close position)
- Gap analysis with multi-day fill rates
- Abnormal candle detection (>2× average range)
- Seasonal/week-number heatmap
- Thursday special pattern
- Fractal (3-candle / 5-candle) pattern recognition

### Dataset Management
- Multi-instrument support with IndexedDB v3
- Isolated datasets — each CSV upload creates an independent dataset
- Multiple datasets per instrument (e.g. 5Y vs 10Y histories)
- Daily (D1) and hourly (H1) data support
- Manual OHLC entry
- Dataset health checks (duplicates, gaps, invalid OHLC, H1 completeness)

### Forecast Engine
- Reliability-weighted signal aggregation
- NEUTRAL / NO-EDGE as a first-class outcome (not a failed prediction)
- 3-class probabilities (bullish / bearish / neutral)
- Signal weight optimization from walk-forward backtests
- Calibration shrinkage for overconfident datasets
- Raw vs calibrated probability display

### Validation & Backtesting
- Walk-forward 95/5 backtest (daily-only or daily + H1 replay)
- Intraday H1 checkpoint backtesting (07:00, 10:00, 13:00, 16:00, 19:00)
- Mode comparison (daily-only vs H1 replay)
- Strict no-leakage validation for all H1 usage
- Signal performance analysis
- Conservative signal weight optimization
- Baseline comparison (majority class, weekday bias, continuation, reversal)
- Probability calibration analysis (ECE, bucket-level, overconfidence detection)
- NO-EDGE quality evaluation
- H1/D1 consistency checking
- Combined forecast quality summary

### Export & Backup
- Full IndexedDB backup to JSON (all stores including model_settings)
- Per-forecast PDF export
- Main forecast PDF export

## Getting Started

1. **Open** `app/ALKHAL227.html` in a modern browser (Chrome, Firefox, Edge)
2. **Create an instrument** — click `+ Instrument` and enter a name (e.g. EURUSD, GOLD)
3. **Upload a Daily CSV** — use the Daily upload slot in the sidebar. This creates an isolated dataset.
4. **View analysis** — the Overview, Patterns, Forecast, Seasonal, and Chart tabs populate automatically
5. **Optional: Upload H1 CSV** — use the Hourly upload slot to enable session analysis and H1 backtesting
6. **Run a backtest** — click `▶ Run Backtest` in the Overview tab to evaluate out-of-sample performance
7. **Optimize signal weights** — click `⚡ Optimize Signal Weights` after backtesting
8. **Review forecast quality** — check the Forecast Quality Summary card for an honest assessment
9. **Export backup** — click the `⬇ Backup` button to save all data as JSON

## Important Warnings

- **This is statistical analysis, not a trading signal service.** Probabilities reflect historical patterns only.
- **Backtests do not guarantee future results.** Walk-forward accuracy is out-of-sample but still historical.
- **H1/D1 mismatch can affect session analysis.** If your D1 and H1 data come from different broker time zones, check the H1/D1 Consistency card.
- **Calibrated probabilities should be preferred over raw probabilities** when calibration is active. The calibration system detects overconfidence and adjusts probabilities conservatively.
- **NEUTRAL (NO-EDGE) forecasts are deliberate.** They mean the engine found no statistically reliable directional signal. They are tracked separately from directional accuracy.

## Recommended Workflow

1. Upload ≥500 daily candles for reliable statistics
2. Run a walk-forward backtest
3. Check baseline comparison — does the engine beat simple strategies?
4. If yes, optimize signal weights
5. Run another backtest to verify weighted performance
6. Upload H1 data if available for session-level analysis
7. Use the Forecast tab for next-day analysis, always respecting confidence level
8. Regularly re-upload updated data and re-run analysis

## Version History

- **V2.1** — Phase 5.5 stabilization: calibration order fix, raw/calibrated probability display, stale-UI prevention, performance optimization, backup completeness, release hardening
- **V2.0** — Full feature set: dataset isolation, H1 support, backtesting, signal optimization, calibration, quality summary

---
© ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
