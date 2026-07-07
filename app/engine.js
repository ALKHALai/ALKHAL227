// ============================================================
// ALKHAL227 — Validation Engine
// Resolution · Accuracy Metrics · Walk-Forward 95/5 · Data Health
// © ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
// ============================================================
//
// Everything here is dataset-isolated: a forecast is only ever
// resolved against candles from its OWN datasetId, and the
// walk-forward backtest never lets the analysis see the test day
// or any future day (no look-ahead bias).
//
// NEUTRAL POLICY: directional accuracy scores only BULLISH / BEARISH
// forecasts. NEUTRAL ("no edge") forecasts are tracked separately and
// are never counted as a directional hit or miss.
// ============================================================

const NEUTRAL_TOL = 0.0005; // |close-open|/range below this ⇒ NEUTRAL day

function outcomeOf(candle) {
  const rng = (candle.high - candle.low) || 1;
  const diff = candle.close - candle.open;
  if (Math.abs(diff) / rng < NEUTRAL_TOL) return 'NEUTRAL';
  return diff > 0 ? 'BULLISH' : 'BEARISH';
}

// multi-class Brier score (sum of squared diffs across 3 classes; 0 = perfect)
function brierScore3(pBull, pBear, pNeut, actual) {
  const one = { BULLISH: [1, 0, 0], BEARISH: [0, 1, 0], NEUTRAL: [0, 0, 1] }[actual] || [0, 0, 0];
  const p = [pBull || 0, pBear || 0, pNeut || 0];
  return +(((p[0] - one[0]) ** 2) + ((p[1] - one[1]) ** 2) + ((p[2] - one[2]) ** 2)).toFixed(4);
}

// ─────────────────────────────────────────────────────────────
// FORECAST RESOLUTION
// ─────────────────────────────────────────────────────────────
async function resolveForecastsForDataset(datasetId) {
  const pending = await DB.getPendingForecasts(datasetId);
  const candles = await DB.getCandles(datasetId);
  const byDate = {};
  candles.forEach(c => { byDate[c.date] = c; });

  let resolved = 0, stillPending = 0;
  for (const fc of pending) {
    const actualCandle = byDate[fc.forecastForDate];
    if (!actualCandle) { stillPending++; continue; }   // future day not available yet

    const actualOutcome = outcomeOf(actualCandle);
    const directional = fc.bias === 'BULLISH' || fc.bias === 'BEARISH';
    // NEUTRAL policy: only directional forecasts produce a true/false hit.
    const correct = directional ? (fc.bias === actualOutcome) : null;
    const resolvedAt = Date.now();
    const brier = brierScore3(fc.probabilityBullish, fc.probabilityBearish, fc.probabilityNeutral, actualOutcome);

    await DB.updateForecastResult(fc.forecastId, {
      status: 'resolved', actualOutcome, correct, resolvedAt,
      resultRecord: {
        forecastId: fc.forecastId, datasetId, instrumentId: fc.instrumentId || null,
        forecastForDate: fc.forecastForDate,
        predictedBias: fc.bias, actualOutcome, correct,
        probabilityBullish: fc.probabilityBullish, probabilityBearish: fc.probabilityBearish,
        probabilityNeutral: fc.probabilityNeutral,
        brierScore: brier, resolvedAt,
      }
    });
    resolved++;
  }
  return { resolved, stillPending, totalPending: pending.length };
}

// ─────────────────────────────────────────────────────────────
// ACCURACY METRICS
// ─────────────────────────────────────────────────────────────
function summarizePredictions(records) {
  // records: [{predictedBias, actualOutcome, correct, confidence?, forecastForDate?, signals?, brierScore?}]
  const resolved = records.filter(r => r.actualOutcome);
  const directional = resolved.filter(r => r.predictedBias === 'BULLISH' || r.predictedBias === 'BEARISH');
  const dirCorrect = directional.filter(r => r.correct === true).length;

  const predBull = directional.filter(r => r.predictedBias === 'BULLISH');
  const predBear = directional.filter(r => r.predictedBias === 'BEARISH');

  const byConf = (level) => {
    const sub = directional.filter(r => (r.confidence || '').toUpperCase() === level);
    return sub.length ? Math.round(sub.filter(r => r.correct).length / sub.length * 1000) / 10 : null;
  };

  // accuracy by day-of-week of the predicted-for date
  const dow = {};
  directional.forEach(r => {
    if (!r.forecastForDate) return;
    const d = new Date(r.forecastForDate + 'T00:00:00Z').getUTCDay(); // UTC
    (dow[d] = dow[d] || { n: 0, correct: 0 });
    dow[d].n++; if (r.correct) dow[d].correct++;
  });
  const accuracyByDayOfWeek = Object.entries(dow).map(([d, v]) => ({
    dow: +d, name: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][+d],
    n: v.n, accuracy: Math.round(v.correct / v.n * 1000) / 10,
  })).sort((a, b) => a.dow - b.dow);

  // accuracy by signal source (a signal is credited when it agreed with the forecast bias)
  const sig = {};
  directional.forEach(r => {
    (r.signals || []).forEach(s => {
      if (s.direction !== r.predictedBias) return;
      const key = s.source || s.name;
      (sig[key] = sig[key] || { n: 0, correct: 0 });
      sig[key].n++; if (r.correct) sig[key].correct++;
    });
  });
  const accuracyBySignal = Object.entries(sig).map(([source, v]) => ({
    source, n: v.n, accuracy: Math.round(v.correct / v.n * 1000) / 10,
  })).sort((a, b) => b.accuracy - a.accuracy);

  const confusionMatrix = {
    predictedBullish_actualBullish: 0, predictedBullish_actualBearish: 0, predictedBullish_actualNeutral: 0,
    predictedBearish_actualBullish: 0, predictedBearish_actualBearish: 0, predictedBearish_actualNeutral: 0,
    predictedNeutral_actualBullish: 0, predictedNeutral_actualBearish: 0, predictedNeutral_actualNeutral: 0,
  };
  resolved.forEach(r => {
    const key = `predicted${cap(r.predictedBias)}_actual${cap(r.actualOutcome)}`;
    if (key in confusionMatrix) confusionMatrix[key]++;
  });

  const brierVals = resolved.map(r => r.brierScore).filter(v => v != null);
  const averageBrierScore = brierVals.length ? +(brierVals.reduce((s, v) => s + v, 0) / brierVals.length).toFixed(4) : null;

  return {
    resolvedForecasts: resolved.length,
    directionalForecasts: directional.length,
    directionalAccuracy: directional.length ? Math.round(dirCorrect / directional.length * 1000) / 10 : null,
    bullishPrecision: predBull.length ? Math.round(predBull.filter(r => r.correct).length / predBull.length * 1000) / 10 : null,
    bearishPrecision: predBear.length ? Math.round(predBear.filter(r => r.correct).length / predBear.length * 1000) / 10 : null,
    neutralCount: resolved.filter(r => r.predictedBias === 'NEUTRAL').length,
    highConfidenceAccuracy: byConf('HIGH'),
    mediumConfidenceAccuracy: byConf('MEDIUM'),
    lowConfidenceAccuracy: byConf('LOW'),
    accuracyByDayOfWeek, accuracyBySignal, confusionMatrix, averageBrierScore,
  };
}
function cap(s) { s = (s || '').toUpperCase(); return s.charAt(0) + s.slice(1).toLowerCase(); }

async function calculateAccuracyMetrics(datasetId) {
  const forecasts = await DB.getForecasts(datasetId);
  const records = forecasts.map(f => ({
    predictedBias: f.bias, actualOutcome: f.actualOutcome, correct: f.correct,
    confidence: f.confidence, forecastForDate: f.forecastForDate, signals: f.signals,
    brierScore: (function () {
      if (!f.actualOutcome) return null;
      return brierScore3(f.probabilityBullish, f.probabilityBearish, f.probabilityNeutral, f.actualOutcome);
    })(),
  }));
  const base = summarizePredictions(records);
  return {
    totalForecasts: forecasts.length,
    pendingForecasts: forecasts.filter(f => f.status !== 'resolved').length,
    neutralResolvedCount: forecasts.filter(f => f.status === 'resolved' && f.bias === 'NEUTRAL').length,
    ...base,
  };
}

// ─────────────────────────────────────────────────────────────
// LEAKAGE VALIDATOR
// ─────────────────────────────────────────────────────────────
function validateH1ReplayNoLeakage(testDate, h1CandlesUsed) {
  if (!h1CandlesUsed || h1CandlesUsed.length === 0) {
    return { passed: true, details: null };
  }
  const leaky = h1CandlesUsed.filter(c => c.date >= testDate);
  if (leaky.length === 0) {
    return { passed: true, details: null };
  }
  return {
    passed: false,
    details: leaky.slice(0, 10).map(c => ({ datetime: c.datetime, date: c.date, testDate })),
  };
}

// ─────────────────────────────────────────────────────────────
// WALK-FORWARD 95/5 BACKTEST — daily-only OR daily + H1 replay
// ─────────────────────────────────────────────────────────────
async function runWalkForwardBacktest(datasetId, options = {}) {
  const opts = {
    trainRatio: 0.95,
    minTrainCandles: 250,
    minSignalSamples: 20,
    saveResults: true,
    forceMode: null,        // null | 'daily_only' | 'daily_h1_replay'
    onProgress: null,
    ...options,
  };

  const ds = await DB.getDataset(datasetId);
  const all = (await DB.getCandles(datasetId))
    .slice().sort((a, b) => a.date.localeCompare(b.date));

  if (all.length < opts.minTrainCandles + 5) {
    throw new Error(`Need at least ${opts.minTrainCandles + 5} daily candles to backtest (have ${all.length}).`);
  }

  // Load ALL hourly candles for this dataset once, sorted ascending.
  const allHourly = (await DB.getHourlyCandles(datasetId))
    .slice().sort((a, b) => a.datetime.localeCompare(b.datetime));
  const hasH1 = allHourly.length > 0;

  // Determine backtest mode
  const backtestMode = (opts.forceMode === 'daily_only' || !hasH1)
    ? 'daily_only'
    : 'daily_h1_replay';

  let splitIdx = Math.floor(all.length * opts.trainRatio);
  if (splitIdx < opts.minTrainCandles) splitIdx = opts.minTrainCandles;
  if (splitIdx >= all.length - 1)      splitIdx = all.length - 2;

  const settings = await DB.getModelSettings(datasetId);
  settings.minSignalSamples = opts.minSignalSamples;

  // Track H1 summary across all predictions
  let h1LeakageDetected   = false;
  let h1TotalUsed         = 0;
  let h1FirstUsedDate     = null;
  let h1LastUsedDate      = null;
  let h1ReplayCount       = 0;
  let dailyOnlyCount      = 0;

  const predictions = [];

  for (let i = splitIdx; i < all.length; i++) {
    const testCandle  = all[i];
    const testDate    = testCandle.date;

    // ── Training data: strictly before testDate ──────────────
    const trainingData = all.slice(0, i);   // candles[0..i-1], all < testDate

    // ── H1 historical slice: only candles where date < testDate ─
    let h1ForTest = [];
    let h1ReplayUsed = false;
    let h1CandlesUsedCount = 0;
    let h1DaysUsedCount    = 0;
    let h1AvailableBeforeTestDate = false;
    let h1LastAvailableDate = null;
    let h1LeakageCheckPassed = true;
    let h1LeakageDetails     = null;

    if (backtestMode === 'daily_h1_replay') {
      // Filter: only H1 candles whose DATE is strictly less than testDate.
      // This is the hard no-leakage boundary for a pre-open-of-day forecast.
      h1ForTest = allHourly.filter(c => c.date < testDate);

      // Explicit leakage check
      const leak = validateH1ReplayNoLeakage(testDate, h1ForTest);
      h1LeakageCheckPassed = leak.passed;
      h1LeakageDetails     = leak.details;
      if (!leak.passed) {
        h1LeakageDetected = true;
        console.warn(`H1 leakage detected on testDate ${testDate}`, leak.details);
      }

      h1AvailableBeforeTestDate = h1ForTest.length > 0;
      if (h1ForTest.length > 0) {
        h1LastAvailableDate = h1ForTest[h1ForTest.length - 1].date;
        h1ReplayUsed        = true;
        h1CandlesUsedCount  = h1ForTest.length;
        const uniqueDates = new Set(h1ForTest.map(c => c.date));
        h1DaysUsedCount     = uniqueDates.size;
        h1TotalUsed        += h1CandlesUsedCount;
        h1ReplayCount++;
        if (!h1FirstUsedDate || h1ForTest[0].date < h1FirstUsedDate) h1FirstUsedDate = h1ForTest[0].date;
        if (!h1LastUsedDate  || h1LastAvailableDate > h1LastUsedDate) h1LastUsedDate  = h1LastAvailableDate;
      } else {
        dailyOnlyCount++;
      }
    } else {
      dailyOnlyCount++;
    }

    // ── Build hourlyByDate from the safe H1 slice ─────────────
    const hourlyByDate = {};
    h1ForTest.forEach(c => {
      (hourlyByDate[c.date] = hourlyByDate[c.date] || []).push(c);
    });

    // ── Run analyses (leak-free) ──────────────────────────────
    const analyses = Analysis.runAllAnalyses(trainingData, {
      datasetId,
      instrumentId:   ds ? ds.instrumentId   : null,
      instrumentName: ds ? ds.instrumentName : null,
      hourlyByDate,
    });
    if (!analyses) continue;

    const fc = Forecast.generateForecast(analyses, trainingData, {
      datasetId,
      instrumentId: ds ? ds.instrumentId : null,
      forecastForDate: testDate,
      modelSettings: settings,
    });
    if (!fc) continue;

    const actualOutcome = outcomeOf(testCandle);
    const directional   = fc.bias === 'BULLISH' || fc.bias === 'BEARISH';
    const correct       = directional ? (fc.bias === actualOutcome) : null;
    const brier         = brierScore3(fc.probabilityBullish, fc.probabilityBearish, fc.probabilityNeutral, actualOutcome);

    predictions.push({
      testDate, basedOnDate: fc.basedOnDate,
      predictedBias: fc.bias, confidence: fc.confidence,
      probabilityBullish: fc.probabilityBullish,
      probabilityBearish: fc.probabilityBearish,
      probabilityNeutral: fc.probabilityNeutral,
      forecastForDate: testDate,
      actualOutcome, correct, brierScore: brier,
      signals: fc.signals.map(s => ({
        name: s.name, source: s.source, direction: s.direction,
        sampleSize: s.sampleSize, weight: s.weight,
      })),
      // H1 replay metadata
      h1ReplayUsed,
      h1CandlesUsedCount,
      h1DaysUsedCount,
      h1AvailableBeforeTestDate,
      h1LastAvailableDate,
      h1LeakageCheckPassed,
      h1LeakageDetails: h1LeakageDetails || null,
    });

    if (opts.onProgress && (i % 10 === 0 || i === all.length - 1)) {
      opts.onProgress(i - splitIdx + 1, all.length - splitIdx);
      await new Promise(r => setTimeout(r, 0));
    }
  }

  const summary     = summarizePredictions(predictions);
  const bestSignals  = summary.accuracyBySignal.filter(s => s.n >= 5).slice(0, 5);
  const worstSignals = summary.accuracyBySignal.filter(s => s.n >= 5).slice().reverse().slice(0, 5);

  const metrics = {
    testCount:               predictions.length,
    resolvedCount:           summary.resolvedForecasts,
    directionalAccuracy:     summary.directionalAccuracy,
    bullishPrecision:        summary.bullishPrecision,
    bearishPrecision:        summary.bearishPrecision,
    highConfidenceAccuracy:  summary.highConfidenceAccuracy,
    mediumConfidenceAccuracy: summary.mediumConfidenceAccuracy,
    lowConfidenceAccuracy:   summary.lowConfidenceAccuracy,
    averageBrierScore:       summary.averageBrierScore,
    accuracyByDayOfWeek:     summary.accuracyByDayOfWeek,
    accuracyBySignal:        summary.accuracyBySignal,
    bestSignals, worstSignals,
    neutralCount:            summary.neutralCount,
  };

  const backtest = {
    datasetId,
    instrumentId: ds ? ds.instrumentId : null,
    trainStart:  all[0].date,
    trainEnd:    all[splitIdx - 1].date,
    testStart:   all[splitIdx].date,
    testEnd:     all[all.length - 1].date,
    trainCount:  splitIdx,
    testCount:   predictions.length,
    settings: {
      trainRatio:       opts.trainRatio,
      minTrainCandles:  opts.minTrainCandles,
      minSignalSamples: opts.minSignalSamples,
    },
    // H1 replay summary fields
    backtestMode,
    h1ReplayUsed:        backtestMode === 'daily_h1_replay' && h1ReplayCount > 0,
    h1PredictionsCount:  h1ReplayCount,
    dailyOnlyPredictionsCount: dailyOnlyCount,
    h1LeakageDetected,
    h1FirstUsedDate:     h1FirstUsedDate || null,
    h1LastUsedDate:      h1LastUsedDate  || null,
    h1TotalCandlesAvailable:  allHourly.length,
    h1TotalCandlesUsedAcrossPredictions: h1TotalUsed,
    predictions, metrics, createdAt: Date.now(),
  };

  if (opts.saveResults) await DB.saveBacktest(backtest);
  return backtest;
}

// ─────────────────────────────────────────────────────────────
// DAILY-ONLY vs H1-REPLAY COMPARISON
// Runs both modes on the same dataset and same 95/5 split.
// ─────────────────────────────────────────────────────────────
async function compareBacktestModes(datasetId, options = {}) {
  const allHourly = await DB.getHourlyCandles(datasetId);
  if (allHourly.length === 0) {
    return {
      available: false,
      conclusion: 'H1 replay unavailable for this dataset.',
      dailyOnly: null, h1Replay: null,
    };
  }

  const baseOpts = { ...options, saveResults: false, onProgress: null };

  const [btDaily, btH1] = await Promise.all([
    runWalkForwardBacktest(datasetId, { ...baseOpts, forceMode: 'daily_only' }),
    runWalkForwardBacktest(datasetId, { ...baseOpts, forceMode: 'daily_h1_replay' }),
  ]);

  const dAcc  = btDaily.metrics.directionalAccuracy;
  const hAcc  = btH1.metrics.directionalAccuracy;
  const dBr   = btDaily.metrics.averageBrierScore;
  const hBr   = btH1.metrics.averageBrierScore;
  const dHC   = btDaily.metrics.highConfidenceAccuracy;
  const hHC   = btH1.metrics.highConfidenceAccuracy;

  const improvedAcc    = dAcc  != null && hAcc  != null && hAcc  > dAcc;
  const improvedBrier  = dBr   != null && hBr   != null && hBr   < dBr;   // lower = better
  const improvedHC     = dHC   != null && hHC   != null && hHC   > dHC;

  let conclusion;
  const enoughH1 = btH1.h1PredictionsCount >= 5;
  if (!enoughH1) {
    conclusion = 'Not enough H1 data to compare (fewer than 5 test days had H1).';
  } else if (improvedAcc && improvedBrier) {
    conclusion = 'H1 replay improved both directional accuracy and Brier score for this dataset.';
  } else if (improvedBrier && !improvedAcc) {
    conclusion = 'H1 replay improved Brier score (probability calibration) but not directional accuracy.';
  } else if (improvedAcc && !improvedBrier) {
    conclusion = 'H1 replay improved directional accuracy but not Brier score.';
  } else {
    conclusion = 'H1 replay did not improve this dataset (daily-only is equally or more accurate).';
  }

  return {
    available: true,
    dailyOnlyAccuracy:          dAcc,
    h1ReplayAccuracy:           hAcc,
    dailyOnlyBrierScore:        dBr,
    h1ReplayBrierScore:         hBr,
    dailyOnlyHighConfidenceAccuracy: dHC,
    h1ReplayHighConfidenceAccuracy:  hHC,
    h1ImprovedAccuracy:   improvedAcc,
    h1ImprovedBrier:      improvedBrier,
    h1ImprovedHighConfidence: improvedHC,
    conclusion,
    dailyOnly: { mode: btDaily.backtestMode, testCount: btDaily.testCount, metrics: btDaily.metrics },
    h1Replay:  { mode: btH1.backtestMode,  testCount: btH1.testCount,  metrics: btH1.metrics,
                 h1PredictionsCount: btH1.h1PredictionsCount, h1LeakageDetected: btH1.h1LeakageDetected },
  };
}

// ─────────────────────────────────────────────────────────────
// INTRADAY CHECKPOINT UTILITIES
// ─────────────────────────────────────────────────────────────

// Normalise "HH:MM:SS" or "HH:MM" → "HH:MM" for safe string comparison.
function normalizeTime(t) { return (t || '00:00').slice(0, 5); }

// Validate that a checkpoint prediction has zero leakage.
function validateIntradayCheckpointNoLeakage({ testDate, checkpointTime, trainingDailyCandles, h1CandlesUsed }) {
  const violations = [];
  let maxDailyDateUsed  = null;
  let maxH1DateTimeUsed = null;

  (trainingDailyCandles || []).forEach(c => {
    if (c.date >= testDate) violations.push({ type: 'daily_future', date: c.date, testDate });
    if (!maxDailyDateUsed || c.date > maxDailyDateUsed) maxDailyDateUsed = c.date;
  });

  (h1CandlesUsed || []).forEach(c => {
    const dt = c.datetime || (c.date + ' ' + (c.time || '00:00'));
    if (!maxH1DateTimeUsed || dt > maxH1DateTimeUsed) maxH1DateTimeUsed = dt;

    if (c.date > testDate) {
      violations.push({ type: 'h1_future_date', datetime: dt, date: c.date, testDate });
    } else if (c.date === testDate && normalizeTime(c.time) > checkpointTime) {
      violations.push({ type: 'h1_after_checkpoint', datetime: dt, date: c.date, time: c.time, checkpointTime });
    }
  });

  return {
    passed: violations.length === 0,
    violations: violations.slice(0, 20),
    maxDailyDateUsed,
    maxH1DateTimeUsed,
  };
}

// ─────────────────────────────────────────────────────────────
// CHECKPOINT METRICS
// ─────────────────────────────────────────────────────────────
function summarizeCheckpointPredictions(predictions) {
  // Group by checkpointTime
  const byCheckpoint = {};
  predictions.forEach(p => {
    (byCheckpoint[p.checkpointTime] = byCheckpoint[p.checkpointTime] || []).push(p);
  });

  const checkpointTimes = Object.keys(byCheckpoint).sort();
  const metricsByCheckpoint = checkpointTimes.map(ct => {
    const preds = byCheckpoint[ct];
    const asPredRecords = preds.map(p => ({
      predictedBias: p.predictedBias, actualOutcome: p.actualOutcome,
      correct: p.correct, confidence: p.confidence,
      forecastForDate: p.forecastForDate, signals: p.signals,
      brierScore: p.brierScore,
    }));
    const s = summarizePredictions(asPredRecords);
    const avgBull = preds.length ? +(preds.reduce((a, p) => a + (p.probabilityBullish || 0), 0) / preds.length).toFixed(4) : null;
    const avgBear = preds.length ? +(preds.reduce((a, p) => a + (p.probabilityBearish || 0), 0) / preds.length).toFixed(4) : null;
    const avgNeut = preds.length ? +(preds.reduce((a, p) => a + (p.probabilityNeutral || 0), 0) / preds.length).toFixed(4) : null;
    return {
      checkpointTime: ct,
      sampleCount: preds.length,
      directionalForecasts: s.directionalForecasts,
      noEdgeCount: s.neutralCount,
      noEdgeRate: preds.length ? Math.round(s.neutralCount / preds.length * 1000) / 10 : null,
      directionalAccuracy: s.directionalAccuracy,
      highConfidenceAccuracy: s.highConfidenceAccuracy,
      mediumConfidenceAccuracy: s.mediumConfidenceAccuracy,
      lowConfidenceAccuracy: s.lowConfidenceAccuracy,
      bullishPrecision: s.bullishPrecision,
      bearishPrecision: s.bearishPrecision,
      averageBrierScore: s.averageBrierScore,
      averageProbabilityBullish: avgBull,
      averageProbabilityBearish: avgBear,
      averageProbabilityNeutral: avgNeut,
    };
  });

  // global summary
  const validAcc   = metricsByCheckpoint.filter(m => m.directionalAccuracy   != null);
  const validBrier = metricsByCheckpoint.filter(m => m.averageBrierScore     != null);
  const validHC    = metricsByCheckpoint.filter(m => m.highConfidenceAccuracy != null);

  const bestByAcc   = validAcc.length   ? validAcc.reduce((b, m)   => m.directionalAccuracy   > b.directionalAccuracy   ? m : b) : null;
  const bestByBrier = validBrier.length ? validBrier.reduce((b, m) => m.averageBrierScore      < b.averageBrierScore      ? m : b) : null;
  const bestByHC    = validHC.length    ? validHC.reduce((b, m)    => m.highConfidenceAccuracy > b.highConfidenceAccuracy ? m : b) : null;
  const worstByAcc  = validAcc.length   ? validAcc.reduce((b, m)   => m.directionalAccuracy   < b.directionalAccuracy   ? m : b) : null;

  const first = validAcc[0], last = validAcc[validAcc.length - 1];
  const improvement = (first && last && first !== last)
    ? +(last.directionalAccuracy - first.directionalAccuracy).toFixed(1) : null;

  let conclusion;
  if (metricsByCheckpoint.every(m => m.sampleCount === 0)) {
    conclusion = 'Not enough H1 data for intraday checkpoint testing.';
  } else if (!bestByAcc) {
    conclusion = 'No checkpoint provides a reliable improvement.';
  } else if (improvement != null && improvement > 2) {
    conclusion = `Later checkpoints improve directional accuracy. Best: ${bestByAcc.checkpointTime} (${bestByAcc.directionalAccuracy}%).`;
  } else if (bestByBrier && bestByAcc && bestByBrier.checkpointTime !== bestByAcc.checkpointTime) {
    conclusion = `${bestByAcc.checkpointTime} provides the best directional accuracy; ${bestByBrier.checkpointTime} provides the best Brier score on this dataset.`;
  } else if (bestByAcc) {
    conclusion = `${bestByAcc.checkpointTime} provides the best directional accuracy on this dataset (${bestByAcc.directionalAccuracy}%).`;
  } else {
    conclusion = 'No checkpoint provides a reliable improvement.';
  }

  return {
    metricsByCheckpoint,
    summary: {
      bestCheckpointByAccuracy:            bestByAcc    ? bestByAcc.checkpointTime    : null,
      bestCheckpointByBrierScore:          bestByBrier  ? bestByBrier.checkpointTime  : null,
      bestCheckpointByHighConfidenceAccuracy: bestByHC  ? bestByHC.checkpointTime     : null,
      worstCheckpointByAccuracy:           worstByAcc   ? worstByAcc.checkpointTime   : null,
      intradayImprovementFromFirstToLast:  improvement,
      conclusion,
    },
  };
}

// ─────────────────────────────────────────────────────────────
// INTRADAY H1 CHECKPOINT BACKTEST
// ─────────────────────────────────────────────────────────────
async function runIntradayCheckpointBacktest(datasetId, options = {}) {
  const opts = {
    trainRatio:       0.95,
    minTrainCandles:  250,
    checkpoints:      ['07:00', '10:00', '13:00', '16:00', '19:00'],
    requireH1:        true,
    saveResults:      true,
    onProgress:       null,
    ...options,
  };

  const ds  = await DB.getDataset(datasetId);
  const all = (await DB.getCandles(datasetId))
    .slice().sort((a, b) => a.date.localeCompare(b.date));

  if (all.length < opts.minTrainCandles + 5) {
    throw new Error(`Need at least ${opts.minTrainCandles + 5} daily candles (have ${all.length}).`);
  }

  const allHourly = (await DB.getHourlyCandles(datasetId))
    .slice().sort((a, b) => a.datetime.localeCompare(b.datetime));

  if (opts.requireH1 && allHourly.length === 0) {
    return {
      error: 'Intraday checkpoint backtest requires H1 data for this dataset.',
      predictions: [], metricsByCheckpoint: [], summary: { conclusion: 'No H1 data available.' },
      backtestMode: 'intraday_checkpoint', datasetId,
    };
  }

  let splitIdx = Math.floor(all.length * opts.trainRatio);
  if (splitIdx < opts.minTrainCandles) splitIdx = opts.minTrainCandles;
  if (splitIdx >= all.length - 1)      splitIdx = all.length - 2;

  const settings = await DB.getModelSettings(datasetId);

  const predictions       = [];
  let intradayLeakageDetected = false;
  let testDaysWithH1      = 0;
  let testDaysWithoutH1   = 0;
  const totalTestDays     = all.length - splitIdx;

  // Build an H1 lookup by date once (Map<date, candle[]>)
  const h1ByDate = new Map();
  allHourly.forEach(c => {
    if (!h1ByDate.has(c.date)) h1ByDate.set(c.date, []);
    h1ByDate.get(c.date).push(c);
  });

  for (let i = splitIdx; i < all.length; i++) {
    const testCandle = all[i];
    const testDate   = testCandle.date;

    const trainingDailyCandles  = all.slice(0, i);          // strictly < testDate
    const h1BeforeToday = allHourly.filter(c => c.date < testDate);
    const todayH1       = h1ByDate.get(testDate) || [];

    if (todayH1.length === 0 && opts.requireH1) {
      testDaysWithoutH1++;
      // Skip: this test day has no intraday H1 to checkpoint
      if (opts.onProgress) {
        opts.onProgress(i - splitIdx + 1, totalTestDays);
        await new Promise(r => setTimeout(r, 0));
      }
      continue;
    }
    testDaysWithH1++;

    const actualOutcome = outcomeOf(testCandle);

    for (const checkpoint of opts.checkpoints) {
      // Allowed intraday H1: testDate candles up to and including checkpoint time
      const todayAllowed = todayH1.filter(c => normalizeTime(c.time) <= checkpoint);
      const allowedH1    = [...h1BeforeToday, ...todayAllowed];

      // Leakage check
      const leak = validateIntradayCheckpointNoLeakage({
        testDate, checkpointTime: checkpoint,
        trainingDailyCandles, h1CandlesUsed: allowedH1,
      });
      if (!leak.passed) {
        intradayLeakageDetected = true;
        console.warn(`Intraday leakage ${testDate} @${checkpoint}`, leak.violations);
      }

      // Build hourlyByDate from allowed H1 only
      const hourlyByDate = {};
      allowedH1.forEach(c => {
        (hourlyByDate[c.date] = hourlyByDate[c.date] || []).push(c);
      });

      const analyses = Analysis.runAllAnalyses(trainingDailyCandles, {
        datasetId,
        instrumentId:   ds ? ds.instrumentId   : null,
        instrumentName: ds ? ds.instrumentName : null,
        hourlyByDate,
      });
      if (!analyses) continue;

      const fc = Forecast.generateForecast(analyses, trainingDailyCandles, {
        datasetId,
        instrumentId:   ds ? ds.instrumentId : null,
        forecastForDate: testDate,
        modelSettings:  settings,
      });
      if (!fc) continue;

      const directional = fc.bias === 'BULLISH' || fc.bias === 'BEARISH';
      const correct     = directional ? (fc.bias === actualOutcome) : null;
      const brier       = brierScore3(fc.probabilityBullish, fc.probabilityBearish, fc.probabilityNeutral, actualOutcome);
      const uniqueDates = new Set(allowedH1.map(c => c.date));
      const lastDT      = allowedH1.length ? allowedH1[allowedH1.length - 1].datetime : null;

      predictions.push({
        datasetId, instrumentId: ds ? ds.instrumentId : null,
        testDate, checkpointTime: checkpoint,
        basedOnDate:   trainingDailyCandles.length ? trainingDailyCandles[trainingDailyCandles.length - 1].date : null,
        forecastForDate: testDate,
        h1CandlesSeenToday:    todayAllowed.length,
        h1CandlesBeforeToday:  h1BeforeToday.length,
        h1CandlesUsedCount:    allowedH1.length,
        h1DaysUsedCount:       uniqueDates.size,
        lastH1DateTimeUsed:    lastDT,
        predictedBias:  fc.bias,
        confidence:     fc.confidence,
        probabilityBullish: fc.probabilityBullish,
        probabilityBearish: fc.probabilityBearish,
        probabilityNeutral: fc.probabilityNeutral,
        actualOutcome, correct, brierScore: brier,
        signals: fc.signals.map(s => ({
          name: s.name, source: s.source, direction: s.direction,
          sampleSize: s.sampleSize, weight: s.weight,
        })),
        leakageCheckPassed: leak.passed,
        leakageDetails: leak.passed ? null : leak.violations.slice(0, 5),
      });
    }

    if (opts.onProgress && (i % 5 === 0 || i === all.length - 1)) {
      opts.onProgress(i - splitIdx + 1, totalTestDays);
      await new Promise(r => setTimeout(r, 0));
    }
  }

  const { metricsByCheckpoint, summary } = summarizeCheckpointPredictions(predictions);

  const backtest = {
    datasetId, instrumentId: ds ? ds.instrumentId : null,
    type:        'intraday_checkpoint',
    backtestMode:'intraday_checkpoint',
    trainStart:  all[0].date,          trainEnd: all[splitIdx - 1].date,
    testStart:   all[splitIdx].date,   testEnd:  all[all.length - 1].date,
    trainCount:  splitIdx,
    testCount:   testDaysWithH1,
    testDaysTotal:    totalTestDays,
    testDaysWithH1,
    testDaysWithoutH1,
    checkpoints: opts.checkpoints,
    intradayLeakageDetected,
    predictions, metricsByCheckpoint, summary,
    createdAt: Date.now(),
  };

  if (opts.saveResults) await DB.saveBacktest(backtest);
  return backtest;
}

// ─────────────────────────────────────────────────────────────
// COMPARE PRE-MARKET H1 REPLAY vs INTRADAY CHECKPOINTS
// ─────────────────────────────────────────────────────────────
async function comparePreMarketVsIntraday(datasetId, options = {}) {
  const allHourly = await DB.getHourlyCandles(datasetId);
  if (allHourly.length === 0) {
    return {
      available: false,
      conclusion: 'H1 replay unavailable — no H1 data for this dataset.',
    };
  }

  const baseOpts = { ...options, saveResults: false, onProgress: null };

  // Run pre-market H1 replay (daily+H1, date < testDate)
  const preMarket = await runWalkForwardBacktest(datasetId, {
    ...baseOpts, forceMode: 'daily_h1_replay',
  });

  // Run intraday checkpoint
  const intraday  = await runIntradayCheckpointBacktest(datasetId, baseOpts);

  if (intraday.error) {
    return {
      available: false,
      conclusion: intraday.error,
    };
  }

  const pmAcc  = preMarket.metrics.directionalAccuracy;
  const pmBr   = preMarket.metrics.averageBrierScore;
  const best   = intraday.summary.bestCheckpointByAccuracy;
  const bestM  = best ? intraday.metricsByCheckpoint.find(m => m.checkpointTime === best) : null;
  const bestAcc = bestM ? bestM.directionalAccuracy : null;
  const bestBr  = bestM ? bestM.averageBrierScore   : null;

  const improvedAcc   = pmAcc  != null && bestAcc != null && bestAcc > pmAcc;
  const improvedBrier = pmBr   != null && bestBr  != null && bestBr  < pmBr;

  let conclusion;
  if (bestAcc == null) {
    conclusion = 'Not enough intraday H1 data for a valid comparison.';
  } else if (improvedAcc && improvedBrier) {
    conclusion = `Intraday checkpoint (${best}) improved both accuracy (${bestAcc}% vs pre-market ${pmAcc}%) and Brier score.`;
  } else if (improvedAcc) {
    conclusion = `Intraday checkpoint (${best}) improved directional accuracy (${bestAcc}% vs pre-market ${pmAcc}%) but not Brier score.`;
  } else if (improvedBrier) {
    conclusion = `Intraday checkpoint (${best}) improved Brier score but not directional accuracy vs pre-market.`;
  } else {
    conclusion = `Pre-market forecast (${pmAcc}%) matches or outperforms intraday checkpoints on this dataset.`;
  }

  return {
    available: true,
    preMarketAccuracy:   pmAcc,
    preMarketBrierScore: pmBr,
    bestIntradayCheckpoint:  best,
    bestIntradayAccuracy:    bestAcc,
    bestIntradayBrierScore:  bestBr,
    intradayImprovedAccuracy: improvedAcc,
    intradayImprovedBrier:    improvedBrier,
    conclusion,
    preMarket: { metrics: preMarket.metrics },
    intraday:  { summary: intraday.summary, metricsByCheckpoint: intraday.metricsByCheckpoint },
  };
}
// ─────────────────────────────────────────────────────────────
// DATA HEALTH
// ─────────────────────────────────────────────────────────────
function isWeekend(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z').getUTCDay(); // UTC — no tz drift
  return d === 0 || d === 6;
}

async function calculateDataHealth(datasetId) {
  const candles = await DB.getCandles(datasetId);
  const hourly  = await DB.getHourlyCandles(datasetId);
  const issues = [];

  const dailyCount = candles.length;
  const hourlyCount = hourly.length;
  const dateStart = dailyCount ? candles[0].date : null;
  const dateEnd   = dailyCount ? candles[dailyCount - 1].date : null;

  // duplicates
  const seen = new Set(); let duplicateCount = 0;
  candles.forEach(c => { if (seen.has(c.date)) duplicateCount++; else seen.add(c.date); });
  if (duplicateCount) issues.push({ level: 'ERROR', msg: `${duplicateCount} duplicate daily date(s).` });

  // missing weekday gaps
  let missingDateWarnings = 0; const gapSamples = [];
  for (let i = 1; i < candles.length; i++) {
    const prev = new Date(candles[i - 1].date + 'T00:00:00');
    const cur  = new Date(candles[i].date + 'T00:00:00');
    let gapDays = 0;
    for (let t = prev.getTime() + 86400000; t < cur.getTime(); t += 86400000) {
      const ds = new Date(t).toISOString().slice(0, 10);
      if (!isWeekend(ds)) gapDays++;
    }
    if (gapDays >= 3) { missingDateWarnings++; if (gapSamples.length < 5) gapSamples.push(`${candles[i - 1].date}→${candles[i].date} (${gapDays}d)`); }
  }
  if (missingDateWarnings) issues.push({ level: 'WARNING', msg: `${missingDateWarnings} large weekday gap(s). e.g. ${gapSamples.join(', ')}` });

  // invalid OHLC + suspicious ranges
  let invalidOhlcCount = 0, zeroRange = 0;
  const ranges = candles.map(c => c.high - c.low);
  const avgRange = ranges.length ? ranges.reduce((s, v) => s + v, 0) / ranges.length : 0;
  let extremeRange = 0;
  candles.forEach(c => {
    if (c.high < c.low || c.open > c.high || c.open < c.low || c.close > c.high || c.close < c.low) invalidOhlcCount++;
    if ((c.high - c.low) === 0) zeroRange++;
    if (avgRange > 0 && (c.high - c.low) > avgRange * 8) extremeRange++;
  });
  if (invalidOhlcCount) issues.push({ level: 'ERROR', msg: `${invalidOhlcCount} candle(s) with invalid OHLC (high<low, open/close outside range).` });
  if (zeroRange)        issues.push({ level: 'WARNING', msg: `${zeroRange} candle(s) with zero range (high == low).` });
  if (extremeRange)     issues.push({ level: 'WARNING', msg: `${extremeRange} candle(s) with extreme range (>8× average).` });

  // hourly checks
  let incompleteHourlyDays = 0, hourlyDateMismatch = 0, dailyVsHourlyMismatch = 0;
  if (hourlyCount) {
    const byDate = {};
    hourly.forEach(c => { (byDate[c.date] = byDate[c.date] || []).push(c); });
    const counts = Object.values(byDate).map(a => a.length).sort((a, b) => a - b);
    const median = counts[Math.floor(counts.length / 2)] || 0;
    const minComplete = Math.max(1, Math.round(median * 0.6));
    const dailyDates = new Set(candles.map(c => c.date));
    Object.entries(byDate).forEach(([date, arr]) => {
      if (arr.length < minComplete) incompleteHourlyDays++;
      if (dailyCount && !dailyDates.has(date)) hourlyDateMismatch++;
      // compare aggregated hourly OHLC with the daily candle when both exist
      const daily = candles.find(c => c.date === date);
      if (daily && arr.length >= minComplete) {
        const aggHigh = Math.max(...arr.map(c => c.high));
        const aggLow  = Math.min(...arr.map(c => c.low));
        const tol = (daily.high - daily.low) * 0.05 + 1e-9;
        if (Math.abs(aggHigh - daily.high) > tol || Math.abs(aggLow - daily.low) > tol) dailyVsHourlyMismatch++;
      }
    });
    if (incompleteHourlyDays) issues.push({ level: 'WARNING', msg: `${incompleteHourlyDays} hourly day(s) look incomplete.` });
    if (hourlyDateMismatch)   issues.push({ level: 'WARNING', msg: `${hourlyDateMismatch} hourly date(s) have no matching daily candle.` });
    if (dailyVsHourlyMismatch) issues.push({ level: 'WARNING', msg: `${dailyVsHourlyMismatch} day(s) where aggregated H1 high/low diverges from the daily candle.` });
  }

  if (!dailyCount) issues.push({ level: 'WARNING', msg: 'No daily candles in this dataset yet.' });

  const hasError = issues.some(i => i.level === 'ERROR');
  const hasWarn  = issues.some(i => i.level === 'WARNING');
  const status = hasError ? 'ERROR' : hasWarn ? 'WARNING' : 'GOOD';

  return {
    status, issues,
    dailyCount, hourlyCount, dateStart, dateEnd,
    duplicateCount, missingDateWarnings, invalidOhlcCount, incompleteHourlyDays,
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 4 — SIGNAL PERFORMANCE ANALYSIS
// ─────────────────────────────────────────────────────────────
async function analyzeSignalPerformance(datasetId, options = {}) {
  const opts = {
    minSignalOccurrences: 20,
    includeDailyBacktests: true,
    includeH1ReplayBacktests: true,
    includeIntradayBacktests: false,
    ...options,
  };

  const backtests = await DB.getBacktests(datasetId);
  if (!backtests || backtests.length === 0) {
    return { datasetId, signals: [], summary: { totalBacktests: 0, totalPredictions: 0, signalsAnalyzed: 0 }, error: null };
  }

  const filtered = backtests.filter(bt => {
    if (bt.type === 'intraday_checkpoint') return opts.includeIntradayBacktests;
    if (bt.backtestMode === 'daily_only') return opts.includeDailyBacktests;
    if (bt.backtestMode === 'daily_h1_replay') return opts.includeH1ReplayBacktests;
    return true;
  });

  const allPredictions = [];
  filtered.forEach(bt => {
    (bt.predictions || []).forEach(p => { if (p.actualOutcome) allPredictions.push(p); });
  });

  const signalMap = {};
  allPredictions.forEach(pred => {
    (pred.signals || []).forEach(sig => {
      const key = sig.source || sig.name;
      if (!signalMap[key]) {
        signalMap[key] = {
          signalName: sig.name, source: key,
          occurrences: 0, bullishOccurrences: 0, bearishOccurrences: 0, neutralOccurrences: 0,
          correctCount: 0, wrongCount: 0,
          brierScores: [], probabilities: [], sampleSizes: [],
          lastSeenAt: null, usedInBacktestTypes: new Set(),
          highConfCorrect: 0, highConfTotal: 0,
          bullishCorrect: 0, bullishTotal: 0, bearishCorrect: 0, bearishTotal: 0,
        };
      }
      const e = signalMap[key];
      e.occurrences++;
      e.signalName = sig.name;
      if (sig.direction === 'BULLISH') e.bullishOccurrences++;
      else if (sig.direction === 'BEARISH') e.bearishOccurrences++;
      else e.neutralOccurrences++;

      if (sig.direction === 'BULLISH' || sig.direction === 'BEARISH') {
        const ok = sig.direction === pred.actualOutcome;
        if (ok) e.correctCount++; else e.wrongCount++;
        if (sig.direction === 'BULLISH') { e.bullishTotal++; if (ok) e.bullishCorrect++; }
        else { e.bearishTotal++; if (ok) e.bearishCorrect++; }
        if ((pred.confidence || '').toUpperCase() === 'HIGH') { e.highConfTotal++; if (ok) e.highConfCorrect++; }
      }
      if (sig.probability != null) e.probabilities.push(sig.probability);
      if (sig.sampleSize != null) e.sampleSizes.push(sig.sampleSize);
      if (pred.brierScore != null) e.brierScores.push(pred.brierScore);
      if (pred.testDate) e.lastSeenAt = pred.testDate;
      e.usedInBacktestTypes.add(pred.h1ReplayUsed ? 'daily_h1_replay' : 'daily_only');
    });
  });

  const signals = Object.values(signalMap)
    .filter(s => s.occurrences >= opts.minSignalOccurrences)
    .map(s => {
      const td = s.correctCount + s.wrongCount;
      return {
        signalName: s.signalName, source: s.source,
        occurrences: s.occurrences, bullishOccurrences: s.bullishOccurrences,
        bearishOccurrences: s.bearishOccurrences, neutralOccurrences: s.neutralOccurrences,
        correctCount: s.correctCount, wrongCount: s.wrongCount,
        accuracy: td > 0 ? Math.round(s.correctCount / td * 1000) / 10 : null,
        bullishAccuracy: s.bullishTotal > 0 ? Math.round(s.bullishCorrect / s.bullishTotal * 1000) / 10 : null,
        bearishAccuracy: s.bearishTotal > 0 ? Math.round(s.bearishCorrect / s.bearishTotal * 1000) / 10 : null,
        highConfidenceAccuracy: s.highConfTotal > 0 ? Math.round(s.highConfCorrect / s.highConfTotal * 1000) / 10 : null,
        averageBrierScore: s.brierScores.length ? +(s.brierScores.reduce((a, b) => a + b, 0) / s.brierScores.length).toFixed(4) : null,
        averageProbability: s.probabilities.length ? +(s.probabilities.reduce((a, b) => a + b, 0) / s.probabilities.length).toFixed(4) : null,
        averageSampleSize: s.sampleSizes.length ? Math.round(s.sampleSizes.reduce((a, b) => a + b, 0) / s.sampleSizes.length) : null,
        lastSeenAt: s.lastSeenAt, usedInBacktestTypes: [...s.usedInBacktestTypes],
      };
    }).sort((a, b) => (b.accuracy || 0) - (a.accuracy || 0));

  return {
    datasetId, signals,
    summary: { totalBacktests: filtered.length, totalPredictions: allPredictions.length,
      signalsAnalyzed: signals.length, signalsBelowMinOccurrences: Object.keys(signalMap).length - signals.length },
    error: null,
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 4 — CONSERVATIVE SIGNAL WEIGHT OPTIMIZATION
// ─────────────────────────────────────────────────────────────
async function optimizeSignalWeightsFromBacktest(datasetId, options = {}) {
  const opts = {
    minSignalOccurrences: 20,
    minAccuracyToBoost: 55,
    strongAccuracyToBoost: 60,
    disableBelowAccuracy: 48,
    maxWeight: 2.0,
    minWeight: 0.0,
    defaultWeight: 1.0,
    conservativeMode: true,
    saveResults: true,
    ...options,
  };

  const perf = await analyzeSignalPerformance(datasetId, { minSignalOccurrences: 1 });

  if (!perf.signals || perf.signals.length === 0) {
    return {
      datasetId, signals: [], signalWeights: {}, summary: { boosted: 0, reduced: 0, disabled: 0, insufficientData: 0, normal: 0, totalSignals: 0 },
      error: perf.summary.totalBacktests === 0 ? 'No backtests exist for this dataset. Run a backtest first.' : 'No signals found in backtests.',
    };
  }

  const weightedSignals = perf.signals.map(sig => {
    const r = {
      signalName: sig.signalName, source: sig.source,
      occurrences: sig.occurrences, accuracy: sig.accuracy, averageBrierScore: sig.averageBrierScore,
      baseWeight: opts.defaultWeight,
      sampleSizeFactor: 1.0, accuracyFactor: 1.0, brierFactor: 1.0, stabilityFactor: 1.0,
      finalWeight: opts.defaultWeight, status: 'normal', reason: '',
    };

    // 1. Insufficient data
    if (sig.occurrences < opts.minSignalOccurrences) {
      r.status = 'insufficient_data';
      r.finalWeight = opts.conservativeMode ? 0.5 : 0.7;
      r.reason = `Not enough historical occurrences (${sig.occurrences} < ${opts.minSignalOccurrences}).`;
      return r;
    }

    if (sig.accuracy == null) {
      r.status = 'insufficient_data'; r.finalWeight = 0.5;
      r.reason = 'No directional accuracy data available.';
      return r;
    }

    // 2. Sample size factor
    r.sampleSizeFactor = Math.min(1.0, sig.occurrences / (opts.minSignalOccurrences * 3));

    // 3. Accuracy factor
    if (sig.accuracy < opts.disableBelowAccuracy) {
      r.status = 'disabled'; r.accuracyFactor = 0; r.finalWeight = opts.minWeight;
      r.reason = `Signal performed below acceptable threshold (${sig.accuracy}% < ${opts.disableBelowAccuracy}%).`;
      return r;
    } else if (sig.accuracy < 50) {
      r.status = 'reduced';
      r.accuracyFactor = 0.3 + (sig.accuracy - opts.disableBelowAccuracy) / (50 - opts.disableBelowAccuracy) * 0.4;
      r.reason = `Signal accuracy below 50% (${sig.accuracy}%). Weight reduced.`;
    } else if (sig.accuracy >= opts.strongAccuracyToBoost) {
      r.status = 'boosted';
      const accAbove = Math.min(sig.accuracy - opts.strongAccuracyToBoost, 15);
      r.accuracyFactor = 1.2 + (accAbove / 15) * (opts.maxWeight - 1.2);
      r.reason = `Signal showed strong walk-forward performance (${sig.accuracy}%).`;
    } else if (sig.accuracy >= opts.minAccuracyToBoost) {
      r.status = 'normal';
      r.accuracyFactor = 1.0 + (sig.accuracy - opts.minAccuracyToBoost) / (opts.strongAccuracyToBoost - opts.minAccuracyToBoost) * 0.2;
      r.reason = `Signal performance slightly above average (${sig.accuracy}%).`;
    } else {
      r.status = 'normal';
      r.accuracyFactor = 0.7 + (sig.accuracy - 50) / (opts.minAccuracyToBoost - 50) * 0.3;
      r.reason = `Signal performance near baseline (${sig.accuracy}%).`;
    }

    // 4. Brier factor
    if (sig.averageBrierScore != null) {
      if (sig.averageBrierScore > 0.6) r.brierFactor = 0.7;
      else if (sig.averageBrierScore > 0.5) r.brierFactor = 0.85;
    }

    // 5. Stability factor
    if (sig.bullishAccuracy != null && sig.bearishAccuracy != null) {
      const spread = Math.abs(sig.bullishAccuracy - sig.bearishAccuracy);
      r.stabilityFactor = spread > 30 ? 0.8 : spread > 20 ? 0.9 : 1.0;
    }

    // Final weight
    r.finalWeight = r.baseWeight * r.accuracyFactor * r.sampleSizeFactor * r.brierFactor * r.stabilityFactor;
    if (opts.conservativeMode) r.finalWeight = Math.min(1.8, Math.max(opts.minWeight, r.finalWeight));
    r.finalWeight = +r.finalWeight.toFixed(3);
    return r;
  });

  const summary = {
    boosted: weightedSignals.filter(s => s.status === 'boosted').length,
    reduced: weightedSignals.filter(s => s.status === 'reduced').length,
    disabled: weightedSignals.filter(s => s.status === 'disabled').length,
    insufficientData: weightedSignals.filter(s => s.status === 'insufficient_data').length,
    normal: weightedSignals.filter(s => s.status === 'normal').length,
    totalSignals: weightedSignals.length,
  };

  const signalWeightsMap = {};
  weightedSignals.forEach(s => { signalWeightsMap[s.source] = s.finalWeight; });

  if (opts.saveResults) {
    await DB.saveModelSettings(datasetId, {
      signalWeights: signalWeightsMap,
      signalWeightProfile: {
        generatedAt: Date.now(),
        fromBacktestTypes: ['daily_only', 'daily_h1_replay'],
        minSignalOccurrences: opts.minSignalOccurrences,
        conservativeMode: opts.conservativeMode,
        signals: weightedSignals,
        summary,
      },
      lastOptimizedAt: Date.now(),
      boostedSignals: weightedSignals.filter(s => s.status === 'boosted').map(s => s.source),
      reducedSignals: weightedSignals.filter(s => s.status === 'reduced').map(s => s.source),
      disabledSignals: weightedSignals.filter(s => s.status === 'disabled').map(s => s.source),
      insufficientDataSignals: weightedSignals.filter(s => s.status === 'insufficient_data').map(s => s.source),
    });
  }

  return { datasetId, signals: weightedSignals, signalWeights: signalWeightsMap, summary, error: null };
}

// ─────────────────────────────────────────────────────────────
// PHASE 4 — BASELINE MODELS
// ─────────────────────────────────────────────────────────────
function calculateBaselinePerformance(allCandles, predictions) {
  if (!predictions || predictions.length === 0 || !allCandles || allCandles.length < 10) {
    return { baselines: [], error: 'Insufficient data for baseline comparison.' };
  }

  const dateIndex = {};
  allCandles.forEach((c, i) => { dateIndex[c.date] = i; });

  const baselines = [];

  // ── Baseline 1: Majority Class ──────────────────────────
  {
    let total = 0, correct = 0, bullCorrect = 0, bullTotal = 0, bearCorrect = 0, bearTotal = 0;
    const briers = [];
    predictions.forEach(pred => {
      const idx = dateIndex[pred.testDate || pred.forecastForDate];
      if (idx == null || idx < 10 || !pred.actualOutcome) return;
      const train = allCandles.slice(0, idx);
      let bC = 0, beC = 0, nC = 0;
      train.forEach(c => { const o = outcomeOf(c); if (o === 'BULLISH') bC++; else if (o === 'BEARISH') beC++; else nC++; });
      const predicted = bC >= beC && bC >= nC ? 'BULLISH' : beC >= bC && beC >= nC ? 'BEARISH' : 'NEUTRAL';
      total++;
      if (predicted === pred.actualOutcome) correct++;
      if (predicted === 'BULLISH') { bullTotal++; if (pred.actualOutcome === 'BULLISH') bullCorrect++; }
      if (predicted === 'BEARISH') { bearTotal++; if (pred.actualOutcome === 'BEARISH') bearCorrect++; }
      const tt = train.length || 1;
      briers.push(brierScore3(bC / tt, beC / tt, nC / tt, pred.actualOutcome));
    });
    baselines.push({
      name: 'Majority Class', totalPredictions: total,
      directionalAccuracy: total > 0 ? Math.round(correct / total * 1000) / 10 : null,
      bullishPrecision: bullTotal > 0 ? Math.round(bullCorrect / bullTotal * 1000) / 10 : null,
      bearishPrecision: bearTotal > 0 ? Math.round(bearCorrect / bearTotal * 1000) / 10 : null,
      averageBrierScore: briers.length ? +(briers.reduce((a, b) => a + b, 0) / briers.length).toFixed(4) : null,
      highConfidenceAccuracy: null,
      notes: 'Predicts the most common historical outcome for each test day.',
    });
  }

  // ── Baseline 2: Weekday Bias ──────────────────────────
  {
    let total = 0, correct = 0, bullCorrect = 0, bullTotal = 0, bearCorrect = 0, bearTotal = 0;
    const briers = [];
    predictions.forEach(pred => {
      const testDate = pred.testDate || pred.forecastForDate;
      const idx = dateIndex[testDate];
      if (idx == null || idx < 10 || !pred.actualOutcome) return;
      const train = allCandles.slice(0, idx);
      const testDow = new Date(testDate + 'T00:00:00Z').getUTCDay();
      let bC = 0, beC = 0, nC = 0;
      train.forEach(c => { if (new Date(c.date + 'T00:00:00Z').getUTCDay() !== testDow) return; const o = outcomeOf(c); if (o === 'BULLISH') bC++; else if (o === 'BEARISH') beC++; else nC++; });
      const dowTotal = bC + beC + nC;
      let predicted, pB, pBe, pN;
      if (dowTotal < 5) {
        let bAll = 0, beAll = 0, nAll = 0;
        train.forEach(c => { const o = outcomeOf(c); if (o === 'BULLISH') bAll++; else if (o === 'BEARISH') beAll++; else nAll++; });
        const tt = train.length || 1;
        predicted = bAll >= beAll && bAll >= nAll ? 'BULLISH' : beAll >= bAll ? 'BEARISH' : 'NEUTRAL';
        pB = bAll / tt; pBe = beAll / tt; pN = nAll / tt;
      } else {
        predicted = bC >= beC && bC >= nC ? 'BULLISH' : beC >= bC && beC >= nC ? 'BEARISH' : 'NEUTRAL';
        pB = bC / dowTotal; pBe = beC / dowTotal; pN = nC / dowTotal;
      }
      total++;
      if (predicted === pred.actualOutcome) correct++;
      if (predicted === 'BULLISH') { bullTotal++; if (pred.actualOutcome === 'BULLISH') bullCorrect++; }
      if (predicted === 'BEARISH') { bearTotal++; if (pred.actualOutcome === 'BEARISH') bearCorrect++; }
      briers.push(brierScore3(pB, pBe, pN, pred.actualOutcome));
    });
    baselines.push({
      name: 'Weekday Bias', totalPredictions: total,
      directionalAccuracy: total > 0 ? Math.round(correct / total * 1000) / 10 : null,
      bullishPrecision: bullTotal > 0 ? Math.round(bullCorrect / bullTotal * 1000) / 10 : null,
      bearishPrecision: bearTotal > 0 ? Math.round(bearCorrect / bearTotal * 1000) / 10 : null,
      averageBrierScore: briers.length ? +(briers.reduce((a, b) => a + b, 0) / briers.length).toFixed(4) : null,
      highConfidenceAccuracy: null,
      notes: 'Predicts the most common outcome for the same weekday. Falls back to majority class if < 5 samples.',
    });
  }

  // ── Baseline 3: Previous Candle Continuation ──────────
  {
    let total = 0, correct = 0, bullCorrect = 0, bullTotal = 0, bearCorrect = 0, bearTotal = 0;
    const briers = [];
    predictions.forEach(pred => {
      const idx = dateIndex[pred.testDate || pred.forecastForDate];
      if (idx == null || idx < 1 || !pred.actualOutcome) return;
      const prevO = outcomeOf(allCandles[idx - 1]);
      let predicted = prevO;
      if (predicted === 'NEUTRAL') {
        const train = allCandles.slice(0, idx);
        let bAll = 0, beAll = 0;
        train.forEach(c => { const o = outcomeOf(c); if (o === 'BULLISH') bAll++; else if (o === 'BEARISH') beAll++; });
        predicted = bAll >= beAll ? 'BULLISH' : 'BEARISH';
      }
      total++;
      if (predicted === pred.actualOutcome) correct++;
      if (predicted === 'BULLISH') { bullTotal++; if (pred.actualOutcome === 'BULLISH') bullCorrect++; }
      if (predicted === 'BEARISH') { bearTotal++; if (pred.actualOutcome === 'BEARISH') bearCorrect++; }
      const pc = 0.55;
      if (prevO === 'BULLISH') briers.push(brierScore3(pc, 1 - pc, 0, pred.actualOutcome));
      else if (prevO === 'BEARISH') briers.push(brierScore3(1 - pc, pc, 0, pred.actualOutcome));
      else briers.push(brierScore3(0.4, 0.4, 0.2, pred.actualOutcome));
    });
    baselines.push({
      name: 'Previous Candle Continuation', totalPredictions: total,
      directionalAccuracy: total > 0 ? Math.round(correct / total * 1000) / 10 : null,
      bullishPrecision: bullTotal > 0 ? Math.round(bullCorrect / bullTotal * 1000) / 10 : null,
      bearishPrecision: bearTotal > 0 ? Math.round(bearCorrect / bearTotal * 1000) / 10 : null,
      averageBrierScore: briers.length ? +(briers.reduce((a, b) => a + b, 0) / briers.length).toFixed(4) : null,
      highConfidenceAccuracy: null,
      notes: 'Predicts same direction as the previous candle. Neutral falls back to majority class.',
    });
  }

  // ── Baseline 4: Previous Candle Reversal ──────────────
  {
    let total = 0, correct = 0, bullCorrect = 0, bullTotal = 0, bearCorrect = 0, bearTotal = 0;
    const briers = [];
    predictions.forEach(pred => {
      const idx = dateIndex[pred.testDate || pred.forecastForDate];
      if (idx == null || idx < 1 || !pred.actualOutcome) return;
      const prevO = outcomeOf(allCandles[idx - 1]);
      let predicted;
      if (prevO === 'BULLISH') predicted = 'BEARISH';
      else if (prevO === 'BEARISH') predicted = 'BULLISH';
      else {
        const train = allCandles.slice(0, idx);
        let bAll = 0, beAll = 0;
        train.forEach(c => { const o = outcomeOf(c); if (o === 'BULLISH') bAll++; else if (o === 'BEARISH') beAll++; });
        predicted = bAll >= beAll ? 'BULLISH' : 'BEARISH';
      }
      total++;
      if (predicted === pred.actualOutcome) correct++;
      if (predicted === 'BULLISH') { bullTotal++; if (pred.actualOutcome === 'BULLISH') bullCorrect++; }
      if (predicted === 'BEARISH') { bearTotal++; if (pred.actualOutcome === 'BEARISH') bearCorrect++; }
      const pr = 0.55;
      if (prevO === 'BULLISH') briers.push(brierScore3(1 - pr, pr, 0, pred.actualOutcome));
      else if (prevO === 'BEARISH') briers.push(brierScore3(pr, 1 - pr, 0, pred.actualOutcome));
      else briers.push(brierScore3(0.4, 0.4, 0.2, pred.actualOutcome));
    });
    baselines.push({
      name: 'Previous Candle Reversal', totalPredictions: total,
      directionalAccuracy: total > 0 ? Math.round(correct / total * 1000) / 10 : null,
      bullishPrecision: bullTotal > 0 ? Math.round(bullCorrect / bullTotal * 1000) / 10 : null,
      bearishPrecision: bearTotal > 0 ? Math.round(bearCorrect / bearTotal * 1000) / 10 : null,
      averageBrierScore: briers.length ? +(briers.reduce((a, b) => a + b, 0) / briers.length).toFixed(4) : null,
      highConfidenceAccuracy: null,
      notes: 'Predicts the opposite direction of the previous candle. Neutral falls back to majority class.',
    });
  }

  return { baselines, error: null };
}

// ─────────────────────────────────────────────────────────────
// PHASE 4 — ENGINE VS BASELINE COMPARISON
// ─────────────────────────────────────────────────────────────
function compareEngineVsBaselines(engineMetrics, baselineResult) {
  if (!baselineResult || !baselineResult.baselines || baselineResult.baselines.length === 0) {
    return {
      engineAccuracy: engineMetrics?.directionalAccuracy ?? null,
      engineBrierScore: engineMetrics?.averageBrierScore ?? null,
      engineHighConfidenceAccuracy: engineMetrics?.highConfidenceAccuracy ?? null,
      baselines: [], bestBaselineName: null, bestBaselineAccuracy: null,
      engineBeatsBestBaseline: null, engineAccuracyEdge: null, engineBrierEdge: null,
      conclusion: 'Not enough data to compare against baselines.',
    };
  }

  const eAcc = engineMetrics?.directionalAccuracy;
  const eBrier = engineMetrics?.averageBrierScore;
  const validBL = baselineResult.baselines.filter(b => b.directionalAccuracy != null);
  const best = validBL.length > 0 ? validBL.reduce((a, b) => b.directionalAccuracy > a.directionalAccuracy ? b : a) : null;
  const beats = eAcc != null && best != null ? eAcc > best.directionalAccuracy : null;
  const edge = eAcc != null && best != null ? +(eAcc - best.directionalAccuracy).toFixed(1) : null;
  const brierBL = baselineResult.baselines.filter(b => b.averageBrierScore != null);
  const bestBrier = brierBL.length > 0 ? brierBL.reduce((a, b) => b.averageBrierScore < a.averageBrierScore ? b : a) : null;
  const brierEdge = eBrier != null && bestBrier ? +(bestBrier.averageBrierScore - eBrier).toFixed(4) : null;

  let conclusion;
  if (eAcc == null || !best) {
    conclusion = 'Not enough data to compare reliably.';
  } else if (beats && brierEdge != null && brierEdge > 0) {
    conclusion = 'Engine outperformed all simple baselines on this dataset (both accuracy and Brier score).';
  } else if (beats) {
    conclusion = `Engine outperformed the best baseline (${best.name}: ${best.directionalAccuracy}%) on directional accuracy by ${edge}pp.`;
  } else if (edge != null && edge === 0) {
    conclusion = `Engine matched the best baseline (${best.name}: ${best.directionalAccuracy}%). No clear edge.`;
  } else {
    const beaten = validBL.filter(b => eAcc > b.directionalAccuracy);
    if (beaten.length > 0) {
      conclusion = `Engine beat ${beaten.map(b => b.name).join(', ')} but not ${best.name} (${best.directionalAccuracy}%).`;
    } else {
      conclusion = 'Engine did not outperform simple baselines; forecasts should be treated as experimental.';
    }
  }

  return {
    engineAccuracy: eAcc, engineBrierScore: eBrier,
    engineHighConfidenceAccuracy: engineMetrics?.highConfidenceAccuracy ?? null,
    baselines: baselineResult.baselines,
    majorityBaselineAccuracy: (baselineResult.baselines.find(b => b.name === 'Majority Class') || {}).directionalAccuracy ?? null,
    weekdayBaselineAccuracy: (baselineResult.baselines.find(b => b.name === 'Weekday Bias') || {}).directionalAccuracy ?? null,
    continuationBaselineAccuracy: (baselineResult.baselines.find(b => b.name === 'Previous Candle Continuation') || {}).directionalAccuracy ?? null,
    reversalBaselineAccuracy: (baselineResult.baselines.find(b => b.name === 'Previous Candle Reversal') || {}).directionalAccuracy ?? null,
    bestBaselineName: best ? best.name : null, bestBaselineAccuracy: best ? best.directionalAccuracy : null,
    engineBeatsBestBaseline: beats, engineAccuracyEdge: edge, engineBrierEdge: brierEdge,
    conclusion,
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 4 — WEIGHTED BACKTEST (walk-forward with saved weights)
// ─────────────────────────────────────────────────────────────
async function runWeightedBacktest(datasetId, options = {}) {
  const settings = await DB.getModelSettings(datasetId);
  const profile = settings.signalWeightProfile;

  if (!profile || !settings.signalWeights || Object.keys(settings.signalWeights).length === 0) {
    return { error: 'No optimized signal weights found. Run optimizeSignalWeightsFromBacktest first.', weightProfileApplied: false };
  }

  const bt = await runWalkForwardBacktest(datasetId, options);
  bt.weightProfileApplied = true;
  bt.weightProfileGeneratedAt = profile.generatedAt;
  bt.weightProfileSummary = profile.summary;
  return bt;
}

// ─────────────────────────────────────────────────────────────
// PHASE 5 — PROBABILITY CALIBRATION ANALYSIS
// ─────────────────────────────────────────────────────────────
async function analyzeProbabilityCalibration(datasetId, options = {}) {
  const opts = {
    buckets: [
      { label: '50-55%', min: 0.50, max: 0.55 },
      { label: '55-60%', min: 0.55, max: 0.60 },
      { label: '60-65%', min: 0.60, max: 0.65 },
      { label: '65-70%', min: 0.65, max: 0.70 },
      { label: '70-80%', min: 0.70, max: 0.80 },
      { label: '80%+',   min: 0.80, max: 1.00 },
    ],
    minSamplesPerBucket: 10,
    ...options,
  };

  const backtests = await DB.getBacktests(datasetId);
  const preds = [];
  (backtests || []).forEach(bt => {
    (bt.predictions || []).forEach(p => {
      if (!p.actualOutcome) return;
      preds.push(p);
    });
  });

  if (preds.length < 10) {
    return {
      datasetId, buckets: [], summary: {
        expectedCalibrationError: null, maxCalibrationError: null,
        bestCalibratedBucket: null, worstCalibratedBucket: null,
        isOverconfident: null, isUnderconfident: null,
        calibrationConclusion: 'Not enough resolved predictions for reliable calibration.',
        totalPredictions: preds.length,
      }, error: null,
    };
  }

  // For each prediction, determine predicted direction probability
  const entries = preds.map(p => {
    const dir = p.predictedBias;
    let prob;
    if (dir === 'BULLISH') prob = p.probabilityBullish || 0.5;
    else if (dir === 'BEARISH') prob = p.probabilityBearish || 0.5;
    else prob = p.probabilityNeutral || 0.33;
    const won = dir === 'NEUTRAL' ? false : (dir === p.actualOutcome);
    return { dir, prob, won, brier: p.brierScore, confidence: p.confidence };
  }).filter(e => e.dir === 'BULLISH' || e.dir === 'BEARISH'); // only directional

  const bucketResults = opts.buckets.map(b => {
    const inBucket = entries.filter(e => e.prob >= b.min && e.prob < b.max);
    const count = inBucket.length;
    const avgProb = count > 0 ? +(inBucket.reduce((s, e) => s + e.prob, 0) / count).toFixed(4) : null;
    const winRate = count > 0 ? +(inBucket.filter(e => e.won).length / count).toFixed(4) : null;
    const calErr = avgProb != null && winRate != null ? +Math.abs(avgProb - winRate).toFixed(4) : null;
    const briers = inBucket.filter(e => e.brier != null).map(e => e.brier);
    const avgBrier = briers.length > 0 ? +(briers.reduce((s, v) => s + v, 0) / briers.length).toFixed(4) : null;
    const hcCount = inBucket.filter(e => (e.confidence || '').toUpperCase() === 'HIGH').length;
    return {
      bucket: b.label, min: b.min, max: b.max, count,
      averagePredictedProbability: avgProb, actualWinRate: winRate,
      calibrationError: calErr, averageBrierScore: avgBrier,
      highConfidenceCount: hcCount,
      notes: count < opts.minSamplesPerBucket ? 'Low sample size — treat with caution.' : '',
    };
  });

  const validBuckets = bucketResults.filter(b => b.count >= opts.minSamplesPerBucket && b.calibrationError != null);
  const ece = validBuckets.length > 0
    ? +(validBuckets.reduce((s, b) => s + b.calibrationError * b.count, 0) / validBuckets.reduce((s, b) => s + b.count, 0)).toFixed(4)
    : null;
  const maxCE = validBuckets.length > 0 ? Math.max(...validBuckets.map(b => b.calibrationError)) : null;
  const best = validBuckets.length > 0 ? validBuckets.reduce((a, b) => b.calibrationError < a.calibrationError ? b : a) : null;
  const worst = validBuckets.length > 0 ? validBuckets.reduce((a, b) => b.calibrationError > a.calibrationError ? b : a) : null;

  // Over/underconfident: check if predicted probability systematically exceeds or falls below win rate
  let overCount = 0, underCount = 0;
  validBuckets.forEach(b => {
    if (b.averagePredictedProbability > b.actualWinRate + 0.02) overCount++;
    else if (b.averagePredictedProbability < b.actualWinRate - 0.02) underCount++;
  });
  const isOverconfident = validBuckets.length >= 2 && overCount > validBuckets.length * 0.6;
  const isUnderconfident = validBuckets.length >= 2 && underCount > validBuckets.length * 0.6;

  // Shrink factor
  let shrinkFactor = 1.0;
  if (isOverconfident && ece != null) {
    if (ece > 0.12) shrinkFactor = 0.6;
    else if (ece > 0.08) shrinkFactor = 0.7;
    else if (ece > 0.04) shrinkFactor = 0.8;
    else shrinkFactor = 0.9;
  }

  let conclusion;
  if (validBuckets.length < 2) conclusion = 'Not enough resolved predictions for reliable calibration.';
  else if (ece <= 0.04 && !isOverconfident) conclusion = 'The engine is reasonably calibrated on this dataset.';
  else if (isOverconfident && worst) conclusion = `The engine is overconfident, especially in the ${worst.bucket} bucket (predicted ${(worst.averagePredictedProbability * 100).toFixed(0)}% vs actual ${(worst.actualWinRate * 100).toFixed(0)}%).`;
  else if (isUnderconfident && worst) conclusion = `The engine is underconfident in the ${worst.bucket} bucket.`;
  else if (ece > 0.08) conclusion = `Calibration is poor (ECE ${(ece * 100).toFixed(1)}%). Probabilities should be treated as directional indicators only.`;
  else conclusion = `Calibration is acceptable (ECE ${(ece * 100).toFixed(1)}%).`;

  return {
    datasetId, buckets: bucketResults,
    summary: {
      totalPredictions: entries.length,
      expectedCalibrationError: ece, maxCalibrationError: maxCE != null ? +maxCE.toFixed(4) : null,
      bestCalibratedBucket: best ? best.bucket : null,
      worstCalibratedBucket: worst ? worst.bucket : null,
      isOverconfident, isUnderconfident, shrinkFactor,
      calibrationConclusion: conclusion,
    },
    error: null,
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 5 — NO-EDGE QUALITY ANALYSIS
// ─────────────────────────────────────────────────────────────
async function analyzeNoEdgeQuality(datasetId, options = {}) {
  const backtests = await DB.getBacktests(datasetId);
  const preds = [];
  (backtests || []).forEach(bt => {
    (bt.predictions || []).forEach(p => { if (p.actualOutcome) preds.push(p); });
  });

  if (preds.length < 10) {
    return {
      datasetId, totalPredictions: preds.length, edgePredictions: 0, noEdgePredictions: 0,
      noEdgeRate: null, allPredictionsAccuracy: null, edgeOnlyAccuracy: null,
      noEdgeResolvedCount: 0, avoidedWrongPredictions: null, missedCorrectPredictions: null,
      noEdgeBrierScore: null, edgeBrierScore: null, qualityImprovementFromNoEdge: null,
      conclusion: 'Not enough resolved predictions to evaluate NO-EDGE quality.',
    };
  }

  const edge = preds.filter(p => p.predictedBias === 'BULLISH' || p.predictedBias === 'BEARISH');
  const noEdge = preds.filter(p => p.predictedBias === 'NEUTRAL' || p.predictedBias === 'NO-EDGE');

  const edgeCorrect = edge.filter(p => p.correct === true).length;
  const edgeWrong = edge.filter(p => p.correct === false).length;
  const edgeTotal = edgeCorrect + edgeWrong;

  // All-predictions accuracy: if we forced directional on no-edge too
  // For no-edge, look at underlying signal balance to guess what would have been predicted
  let forcedCorrect = edgeCorrect;
  let forcedTotal = edgeTotal;
  let avoidedWrong = 0, missedCorrect = 0;

  noEdge.forEach(p => {
    // Heuristic: look at probabilityBullish vs probabilityBearish to infer forced direction
    const pB = p.probabilityBullish || 0;
    const pBe = p.probabilityBearish || 0;
    const forcedDir = pB > pBe ? 'BULLISH' : pBe > pB ? 'BEARISH' : null;
    if (!forcedDir) return;
    forcedTotal++;
    const wouldBeCorrect = forcedDir === p.actualOutcome;
    if (wouldBeCorrect) { forcedCorrect++; missedCorrect++; }
    else { avoidedWrong++; }
  });

  const edgeAcc = edgeTotal > 0 ? Math.round(edgeCorrect / edgeTotal * 1000) / 10 : null;
  const allAcc = forcedTotal > 0 ? Math.round(forcedCorrect / forcedTotal * 1000) / 10 : null;

  const edgeBriers = edge.filter(p => p.brierScore != null).map(p => p.brierScore);
  const noEdgeBriers = noEdge.filter(p => p.brierScore != null).map(p => p.brierScore);
  const edgeBrier = edgeBriers.length ? +(edgeBriers.reduce((s, v) => s + v, 0) / edgeBriers.length).toFixed(4) : null;
  const noEdgeBrier = noEdgeBriers.length ? +(noEdgeBriers.reduce((s, v) => s + v, 0) / noEdgeBriers.length).toFixed(4) : null;

  const improvement = edgeAcc != null && allAcc != null ? +(edgeAcc - allAcc).toFixed(1) : null;
  const noEdgeRate = preds.length > 0 ? Math.round(noEdge.length / preds.length * 1000) / 10 : null;

  let conclusion;
  if (noEdge.length < 3) conclusion = 'Not enough NO-EDGE predictions to evaluate.';
  else if (improvement != null && improvement > 2) conclusion = `NO-EDGE improves quality by filtering weak days (+${improvement}pp edge-only vs all).`;
  else if (improvement != null && improvement > 0) conclusion = 'NO-EDGE provides marginal quality improvement.';
  else if (noEdgeRate != null && noEdgeRate > 40) conclusion = 'NO-EDGE skips too many potentially correct forecasts.';
  else conclusion = 'NO-EDGE does not currently improve this dataset.';

  return {
    datasetId,
    totalPredictions: preds.length,
    edgePredictions: edge.length,
    noEdgePredictions: noEdge.length,
    noEdgeRate,
    allPredictionsAccuracy: allAcc,
    edgeOnlyAccuracy: edgeAcc,
    noEdgeResolvedCount: noEdge.length,
    avoidedWrongPredictions: avoidedWrong,
    missedCorrectPredictions: missedCorrect,
    noEdgeBrierScore: noEdgeBrier,
    edgeBrierScore: edgeBrier,
    qualityImprovementFromNoEdge: improvement,
    conclusion,
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 5 — H1/D1 CONSISTENCY CHECK
// ─────────────────────────────────────────────────────────────
async function analyzeH1D1Consistency(datasetId, options = {}) {
  const opts = {
    relativeTolerance: 0.0005,
    maxExamples: 10,
    ...options,
  };

  const candles = await DB.getCandles(datasetId);
  const hourly = await DB.getHourlyCandles(datasetId);

  if (!candles || candles.length === 0 || !hourly || hourly.length === 0) {
    return {
      datasetId, comparedDays: 0, matchedDays: 0, mismatchedDays: 0, mismatchRate: null,
      averageOpenMismatch: null, averageHighMismatch: null, averageLowMismatch: null, averageCloseMismatch: null,
      worstMismatchDate: null, examples: [], status: 'INSUFFICIENT_DATA',
      warning: 'Need both D1 and H1 data to check consistency.',
      possibleTimezoneMismatch: false, possibleSessionBoundaryMismatch: false,
    };
  }

  // Build H1 aggregates by date
  const h1ByDate = {};
  hourly.forEach(c => { (h1ByDate[c.date] = h1ByDate[c.date] || []).push(c); });
  Object.values(h1ByDate).forEach(arr => arr.sort((a, b) => a.datetime.localeCompare(b.datetime)));

  // Median candle count for completeness check
  const counts = Object.values(h1ByDate).map(a => a.length).sort((a, b) => a - b);
  const median = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  const minComplete = Math.max(3, Math.round(median * 0.6));

  const dailyMap = {};
  candles.forEach(c => { dailyMap[c.date] = c; });

  let compared = 0, matched = 0, mismatched = 0;
  let sumOpenDiff = 0, sumHighDiff = 0, sumLowDiff = 0, sumCloseDiff = 0;
  let worstDate = null, worstDiff = 0;
  const examples = [];

  const dates = Object.keys(h1ByDate).filter(d => dailyMap[d] && h1ByDate[d].length >= minComplete).sort();

  dates.forEach(date => {
    const daily = dailyMap[date];
    const h1 = h1ByDate[date];
    const aggOpen = h1[0].open;
    const aggClose = h1[h1.length - 1].close;
    const aggHigh = Math.max(...h1.map(c => c.high));
    const aggLow = Math.min(...h1.map(c => c.low));

    const range = daily.high - daily.low || 1;
    const tol = range * opts.relativeTolerance;

    const openDiff = Math.abs(aggOpen - daily.open);
    const highDiff = Math.abs(aggHigh - daily.high);
    const lowDiff = Math.abs(aggLow - daily.low);
    const closeDiff = Math.abs(aggClose - daily.close);

    compared++;
    sumOpenDiff += openDiff; sumHighDiff += highDiff; sumLowDiff += lowDiff; sumCloseDiff += closeDiff;

    const isMismatch = openDiff > tol || highDiff > tol || lowDiff > tol || closeDiff > tol;
    if (isMismatch) {
      mismatched++;
      const totalDiff = openDiff + highDiff + lowDiff + closeDiff;
      if (totalDiff > worstDiff) { worstDiff = totalDiff; worstDate = date; }
      if (examples.length < opts.maxExamples) {
        examples.push({
          date,
          daily: { open: daily.open, high: daily.high, low: daily.low, close: daily.close },
          h1Agg: { open: +aggOpen.toFixed(6), high: +aggHigh.toFixed(6), low: +aggLow.toFixed(6), close: +aggClose.toFixed(6) },
          diffs: { open: +openDiff.toFixed(6), high: +highDiff.toFixed(6), low: +lowDiff.toFixed(6), close: +closeDiff.toFixed(6) },
          h1CandleCount: h1.length,
        });
      }
    } else {
      matched++;
    }
  });

  const mismatchRate = compared > 0 ? Math.round(mismatched / compared * 1000) / 10 : null;

  let status, warning;
  if (compared === 0) { status = 'INSUFFICIENT_DATA'; warning = 'No overlapping D1/H1 dates found.'; }
  else if (mismatchRate <= 5) { status = 'GOOD'; warning = 'H1 and Daily data appear aligned.'; }
  else if (mismatchRate <= 20) { status = 'WARNING'; warning = 'H1 and Daily candles show moderate mismatch. Check broker timezone or session boundaries.'; }
  else { status = 'ERROR'; warning = 'H1 and Daily candles are highly inconsistent. H1-based analysis may be unreliable.'; }

  const possibleTZ = mismatchRate != null && mismatchRate > 15;
  const possibleSession = compared > 0 && sumOpenDiff / compared > sumHighDiff / compared * 2;

  return {
    datasetId, comparedDays: compared, matchedDays: matched, mismatchedDays: mismatched,
    mismatchRate,
    averageOpenMismatch: compared > 0 ? +(sumOpenDiff / compared).toFixed(6) : null,
    averageHighMismatch: compared > 0 ? +(sumHighDiff / compared).toFixed(6) : null,
    averageLowMismatch: compared > 0 ? +(sumLowDiff / compared).toFixed(6) : null,
    averageCloseMismatch: compared > 0 ? +(sumCloseDiff / compared).toFixed(6) : null,
    worstMismatchDate: worstDate, examples, status, warning,
    possibleTimezoneMismatch: possibleTZ,
    possibleSessionBoundaryMismatch: possibleSession,
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 5 — COMBINED FORECAST QUALITY SUMMARY
// ─────────────────────────────────────────────────────────────
async function summarizeForecastQuality(datasetId, preComputed) {
  const strengths = [], weaknesses = [], warnings = [], recommendations = [];

  // Gather data
  const backtests = await DB.getBacktests(datasetId);
  const latestBt = backtests.filter(b => b.type !== 'intraday_checkpoint').pop() || null;
  const candles = await DB.getCandles(datasetId);

  // Baseline comparison
  let baselineResult = null;
  if (latestBt && latestBt.predictions && latestBt.predictions.length > 0 && candles.length > 10) {
    const bRes = calculateBaselinePerformance(candles, latestBt.predictions);
    baselineResult = compareEngineVsBaselines(latestBt.metrics, bRes);
  }

  // Use pre-computed results if available (avoids double-computation from recalculate)
  const _pre = preComputed || {};
  const calibration = _pre.calibration || await analyzeProbabilityCalibration(datasetId);
  const noEdge = _pre.noEdge || await analyzeNoEdgeQuality(datasetId);
  const h1d1 = _pre.h1d1 || await analyzeH1D1Consistency(datasetId);

  // Signal weights
  const settings = await DB.getModelSettings(datasetId);
  const hasWeights = settings.signalWeightProfile && settings.signalWeightProfile.signals && settings.signalWeightProfile.signals.length > 0;

  // ── Evaluate ──
  const btAcc = latestBt ? latestBt.metrics.directionalAccuracy : null;
  const btBrier = latestBt ? latestBt.metrics.averageBrierScore : null;

  if (!latestBt || !btAcc) {
    return {
      datasetId, overallStatus: 'INSUFFICIENT_DATA',
      strengths, weaknesses, warnings,
      recommendations: ['Run a walk-forward backtest to establish baseline performance.'],
      isProductionReady: false,
    };
  }

  // Accuracy
  if (btAcc >= 55) strengths.push(`Walk-forward accuracy ${btAcc}% is above random.`);
  else if (btAcc >= 50) warnings.push(`Walk-forward accuracy ${btAcc}% is marginally above random.`);
  else weaknesses.push(`Walk-forward accuracy ${btAcc}% is below random — engine may not have a real edge.`);

  // Baselines
  if (baselineResult) {
    if (baselineResult.engineBeatsBestBaseline === true) strengths.push(`Engine beats the best baseline (${baselineResult.bestBaselineName}: ${baselineResult.bestBaselineAccuracy}%).`);
    else if (baselineResult.engineBeatsBestBaseline === false) weaknesses.push(`Engine does not beat the best baseline (${baselineResult.bestBaselineName}: ${baselineResult.bestBaselineAccuracy}%).`);
  }

  // Calibration
  if (calibration.summary.expectedCalibrationError != null) {
    if (calibration.summary.expectedCalibrationError <= 0.04) strengths.push('Probability calibration is good (ECE ≤ 4%).');
    else if (calibration.summary.isOverconfident) weaknesses.push('Engine is overconfident — predicted probabilities exceed actual win rates.');
    else if (calibration.summary.expectedCalibrationError > 0.08) weaknesses.push(`Poor calibration (ECE ${(calibration.summary.expectedCalibrationError * 100).toFixed(1)}%).`);
  }

  // No-edge
  if (noEdge.qualityImprovementFromNoEdge != null) {
    if (noEdge.qualityImprovementFromNoEdge > 2) strengths.push(`NO-EDGE filter improves accuracy by ${noEdge.qualityImprovementFromNoEdge}pp.`);
    else if (noEdge.noEdgeRate != null && noEdge.noEdgeRate > 40) warnings.push('NO-EDGE filters out >40% of predictions — may be too aggressive.');
  }

  // H1/D1
  if (h1d1.status === 'GOOD') strengths.push('H1 and Daily data are well aligned.');
  else if (h1d1.status === 'WARNING') warnings.push(h1d1.warning);
  else if (h1d1.status === 'ERROR') weaknesses.push(h1d1.warning);

  // Signal weights
  if (hasWeights) strengths.push('Dataset-specific signal weights are active.');
  else recommendations.push('Run signal weight optimization after accumulating backtest results.');

  // Data
  if (candles.length < 500) recommendations.push(`Only ${candles.length} candles — upload more data (500+ recommended).`);
  if (calibration.summary.totalPredictions < 30) recommendations.push('Run more backtests before trusting calibration metrics.');
  if (h1d1.possibleTimezoneMismatch) recommendations.push('Check H1/D1 timezone alignment — possible mismatch detected.');
  if (noEdge.qualityImprovementFromNoEdge != null && noEdge.qualityImprovementFromNoEdge > 0) {
    recommendations.push('Use edge forecasts only; NO-EDGE filter improves quality.');
  }

  // Overall status
  let overallStatus;
  if (weaknesses.length === 0 && strengths.length >= 3) overallStatus = 'GOOD';
  else if (weaknesses.length >= 2 || (weaknesses.length >= 1 && strengths.length < 2)) overallStatus = 'WEAK';
  else overallStatus = 'WARNING';

  const isProductionReady = overallStatus === 'GOOD' && btAcc >= 52 && candles.length >= 300;

  return {
    datasetId, overallStatus, strengths, weaknesses, warnings, recommendations, isProductionReady,
    metrics: {
      backtestAccuracy: btAcc, backtestBrier: btBrier,
      calibrationECE: calibration.summary.expectedCalibrationError,
      isOverconfident: calibration.summary.isOverconfident,
      noEdgeRate: noEdge.noEdgeRate,
      edgeOnlyAccuracy: noEdge.edgeOnlyAccuracy,
      h1d1Status: h1d1.status,
      baselineBeaten: baselineResult ? baselineResult.engineBeatsBestBaseline : null,
      signalWeightsActive: hasWeights,
    },
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 6 — CURRENT INTRADAY STATE
// ─────────────────────────────────────────────────────────────
async function getCurrentIntradayState(datasetId) {
  const hourly = await DB.getHourlyCandles(datasetId);
  const candles = await DB.getCandles(datasetId);

  if (!hourly || hourly.length === 0) {
    return {
      datasetId, lastH1Datetime: null, lastH1Date: null,
      currentDayH1Count: 0, currentDayFirstTime: null, currentDayLastTime: null,
      isCurrentDayPartial: false, latestCompletedDailyDate: candles.length ? candles[candles.length - 1].date : null,
      hasIntradayUpdate: false,
    };
  }

  const lastH1 = hourly[hourly.length - 1];
  const lastH1Date = lastH1.date;
  const currentDayH1 = hourly.filter(c => c.date === lastH1Date);
  const latestDaily = candles.length ? candles[candles.length - 1].date : null;

  // Current day is "partial" if it has H1 candles but no corresponding completed daily candle,
  // or if the H1 date matches or exceeds the latest daily date
  const isPartial = currentDayH1.length > 0 && (!latestDaily || lastH1Date >= latestDaily);

  return {
    datasetId,
    lastH1Datetime: lastH1.datetime,
    lastH1Date,
    currentDayH1Count: currentDayH1.length,
    currentDayFirstTime: currentDayH1.length ? normalizeTime(currentDayH1[0].time) : null,
    currentDayLastTime: currentDayH1.length ? normalizeTime(currentDayH1[currentDayH1.length - 1].time) : null,
    isCurrentDayPartial: isPartial,
    latestCompletedDailyDate: latestDaily,
    hasIntradayUpdate: isPartial && currentDayH1.length >= 1,
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 6 — INTRADAY FORECAST UPDATE FROM H1
// ─────────────────────────────────────────────────────────────
async function generateIntradayUpdatedForecast(datasetId, options = {}) {
  const opts = {
    useLatestH1: true,
    allowCurrentDayPartialH1: true,
    saveSnapshot: true,
    ...options,
  };

  const ds = await DB.getDataset(datasetId);
  if (!ds) throw new Error('Dataset not found');

  const state = await getCurrentIntradayState(datasetId);
  if (!state.hasIntradayUpdate) {
    return { error: 'No partial current-day H1 data available for intraday update.', datasetId };
  }

  const candles = await DB.getCandles(datasetId);
  const allHourly = await DB.getHourlyCandles(datasetId);

  // Training daily candles: all completed daily candles BEFORE the intraday date
  const intradayDate = state.lastH1Date;
  const trainingDaily = candles.filter(c => c.date < intradayDate);
  if (trainingDaily.length < 50) {
    return { error: 'Not enough daily candles before the intraday date.', datasetId };
  }

  // H1 candles: all before intradayDate + current day up to latest H1
  const h1BeforeToday = allHourly.filter(c => c.date < intradayDate);
  const h1Today = allHourly.filter(c => c.date === intradayDate);

  const allowedH1 = [...h1BeforeToday, ...h1Today];

  // Build hourlyByDate
  const hourlyByDate = {};
  allowedH1.forEach(c => {
    (hourlyByDate[c.date] = hourlyByDate[c.date] || []).push(c);
  });

  // Run analyses on training daily data with allowed H1
  const analyses = Analysis.runAllAnalyses(trainingDaily, {
    datasetId,
    instrumentId: ds.instrumentId,
    instrumentName: ds.instrumentName,
    hourlyByDate,
  });

  if (!analyses) return { error: 'Analysis failed.', datasetId };

  // Load model settings for weights + calibration
  const settings = await DB.getModelSettings(datasetId);

  // Generate forecast
  const fc = Forecast.generateForecast(analyses, trainingDaily, {
    datasetId,
    instrumentId: ds.instrumentId,
    instrumentName: ds.instrumentName,
    forecastForDate: intradayDate,
    modelSettings: settings,
  });

  if (!fc) return { error: 'Forecast generation failed.', datasetId };

  const update = {
    datasetId,
    instrumentId: ds.instrumentId,
    intradayDate,
    basedOnDailyDate: trainingDaily[trainingDaily.length - 1].date,
    latestH1Datetime: state.lastH1Datetime,
    latestH1Time: state.currentDayLastTime,
    h1CandlesSeenToday: h1Today.length,
    bias: fc.bias,
    confidence: fc.confidence,
    rawProbabilityBullish: fc.rawProbabilityBullish,
    rawProbabilityBearish: fc.rawProbabilityBearish,
    rawProbabilityNeutral: fc.rawProbabilityNeutral,
    calibratedProbabilityBullish: fc.calibratedProbabilityBullish,
    calibratedProbabilityBearish: fc.calibratedProbabilityBearish,
    calibratedProbabilityNeutral: fc.calibratedProbabilityNeutral,
    probabilityBullish: fc.probabilityBullish,
    probabilityBearish: fc.probabilityBearish,
    probabilityNeutral: fc.probabilityNeutral,
    calibrationApplied: fc.calibrationApplied,
    weightProfileApplied: fc.weightProfileApplied,
    signals: fc.signals.map(s => ({
      name: s.name, source: s.source, direction: s.direction,
      probability: s.probability, sampleSize: s.sampleSize, weight: s.weight,
      weightStatus: s.weightStatus,
    })),
    scenarioNotes: fc.explanation,
    warnings: [
      'Current daily candle is incomplete. This is an intraday update, not final daily resolution.',
      ...(fc.riskNotes || []),
    ],
  };

  // Compare with previous intraday update for same date
  const previousUpdates = await DB.getIntradayUpdatesByDate(datasetId, intradayDate);
  const prevUpdate = previousUpdates.length ? previousUpdates[previousUpdates.length - 1] : null;
  update.whatChangedSincePreviousUpdate = prevUpdate
    ? compareIntradayUpdates(prevUpdate, update)
    : { summary: 'First intraday update for this date.' };

  if (opts.saveSnapshot) {
    await DB.saveIntradayUpdate(update);
  }

  return update;
}

// ─────────────────────────────────────────────────────────────
// PHASE 6 — COMPARE INTRADAY UPDATE SNAPSHOTS
// ─────────────────────────────────────────────────────────────
function compareIntradayUpdates(prev, curr) {
  if (!prev || !curr) return { summary: 'First intraday update for this date.' };

  const pBullChange = curr.probabilityBullish != null && prev.probabilityBullish != null
    ? +(curr.probabilityBullish - prev.probabilityBullish).toFixed(4) : null;
  const pBearChange = curr.probabilityBearish != null && prev.probabilityBearish != null
    ? +(curr.probabilityBearish - prev.probabilityBearish).toFixed(4) : null;
  const pNeutChange = curr.probabilityNeutral != null && prev.probabilityNeutral != null
    ? +(curr.probabilityNeutral - prev.probabilityNeutral).toFixed(4) : null;
  const biasChanged = prev.bias !== curr.bias;
  const confChanged = prev.confidence !== curr.confidence;

  // Signal changes
  const prevSigs = new Set((prev.signals || []).map(s => s.source));
  const currSigs = new Set((curr.signals || []).map(s => s.source));
  const newSignals = [...currSigs].filter(s => !prevSigs.has(s));
  const removedSignals = [...prevSigs].filter(s => !currSigs.has(s));

  // Strengthened / weakened
  const prevSigMap = {};
  (prev.signals || []).forEach(s => { prevSigMap[s.source] = s; });
  const strengthened = [], weakened = [];
  (curr.signals || []).forEach(s => {
    if (prevSigMap[s.source]) {
      if (s.weight > prevSigMap[s.source].weight + 0.05) strengthened.push(s.source);
      else if (s.weight < prevSigMap[s.source].weight - 0.05) weakened.push(s.source);
    }
  });

  // Build summary
  const parts = [];
  if (pBullChange != null && Math.abs(pBullChange) >= 0.01) {
    const dir = pBullChange > 0 ? 'increased' : 'decreased';
    parts.push(`Bullish probability ${dir} from ${Math.round(prev.probabilityBullish * 100)}% to ${Math.round(curr.probabilityBullish * 100)}%`);
  }
  if (biasChanged) parts.push(`Bias changed from ${prev.bias} to ${curr.bias}`);
  if (confChanged) parts.push(`Confidence changed from ${prev.confidence} to ${curr.confidence}`);
  const h1Diff = (curr.h1CandlesSeenToday || 0) - (prev.h1CandlesSeenToday || 0);
  if (h1Diff > 0) parts.push(`after ${h1Diff} new H1 candle${h1Diff > 1 ? 's' : ''}`);
  if (newSignals.length) parts.push(`New signal${newSignals.length > 1 ? 's' : ''}: ${newSignals.join(', ')}`);

  return {
    probabilityBullishChange: pBullChange,
    probabilityBearishChange: pBearChange,
    probabilityNeutralChange: pNeutChange,
    biasChanged,
    confidenceChanged: confChanged,
    newSignals,
    removedSignals,
    strengthenedSignals: strengthened,
    weakenedSignals: weakened,
    summary: parts.length > 0 ? parts.join('. ') + '.' : 'No significant changes.',
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 7 — DATASET READINESS SCORE
// ─────────────────────────────────────────────────────────────
function calculateDatasetReadinessScore(opts = {}) {
  const {
    dataHealth, backtest, calibration, noEdge, h1d1,
    forecastQuality, baselineComparison, signalWeightProfile,
    dailyCount = 0, hourlyCount = 0, hasIntradayUpdate = false,
  } = opts;

  const components = [];
  const strengths = [];
  const weaknesses = [];
  const recommendations = [];
  let totalScore = 0;

  // 1. Data Quality — 20 pts
  let dqScore = 0;
  if (dailyCount >= 1000) dqScore = 20;
  else if (dailyCount >= 500) dqScore = 16;
  else if (dailyCount >= 200) dqScore = 10;
  else if (dailyCount >= 50) dqScore = 5;
  else dqScore = 0;
  if (dataHealth) {
    if (dataHealth.status === 'ERROR') dqScore = Math.max(0, dqScore - 8);
    else if (dataHealth.status === 'WARNING') dqScore = Math.max(0, dqScore - 3);
    if (dataHealth.status === 'GOOD' && dailyCount >= 500) strengths.push('Clean data with no integrity issues');
  }
  if (dailyCount < 200) { weaknesses.push('Limited daily candle history (' + dailyCount + ')'); recommendations.push('Upload more historical data (500+ candles recommended)'); }
  components.push({ name: 'Data Quality', maxPoints: 20, score: dqScore, status: dqScore >= 16 ? 'GOOD' : dqScore >= 10 ? 'WARNING' : 'WEAK' });
  totalScore += dqScore;

  // 2. Backtest Strength — 20 pts
  let btScore = 0;
  if (backtest && backtest.metrics) {
    const m = backtest.metrics;
    const acc = m.directionalAccuracy;
    if (acc != null) {
      if (acc >= 58) btScore = 20;
      else if (acc >= 55) btScore = 16;
      else if (acc >= 52) btScore = 12;
      else if (acc >= 50) btScore = 8;
      else btScore = 4;
    }
    if (m.averageBrierScore != null && m.averageBrierScore <= 0.22) btScore = Math.min(20, btScore + 2);
    if (acc != null && acc >= 55) strengths.push('Backtest accuracy ' + acc + '% (above 55% threshold)');
    if (acc != null && acc < 50) weaknesses.push('Backtest accuracy below 50%');
  } else {
    recommendations.push('Run a walk-forward backtest to validate this dataset');
  }
  components.push({ name: 'Backtest Strength', maxPoints: 20, score: btScore, status: btScore >= 16 ? 'GOOD' : btScore >= 10 ? 'WARNING' : backtest ? 'WEAK' : 'MISSING' });
  totalScore += btScore;

  // 3. Baseline Edge — 15 pts
  let blScore = 0;
  if (baselineComparison) {
    if (baselineComparison.engineBeatsBestBaseline === true) {
      blScore = 15;
      const edge = baselineComparison.engineAccuracyEdge;
      if (edge != null && edge >= 3) strengths.push('Engine beats best baseline by ' + edge + 'pp');
    } else if (baselineComparison.engineBeatsBestBaseline === false) {
      blScore = 3;
      weaknesses.push('Engine does not beat simple baselines');
      recommendations.push('Review signal quality or add more training data');
    }
  } else if (backtest) {
    blScore = 5; // partial credit if backtest exists but no baseline computed
  }
  components.push({ name: 'Baseline Edge', maxPoints: 15, score: blScore, status: blScore >= 12 ? 'GOOD' : blScore >= 5 ? 'WARNING' : backtest ? 'WEAK' : 'MISSING' });
  totalScore += blScore;

  // 4. Calibration Quality — 15 pts
  let calScore = 0;
  if (calibration && calibration.summary && calibration.summary.totalPredictions >= 10) {
    const ece = calibration.summary.expectedCalibrationError;
    if (ece != null) {
      if (ece <= 0.03) calScore = 15;
      else if (ece <= 0.05) calScore = 12;
      else if (ece <= 0.08) calScore = 8;
      else calScore = 4;
    }
    if (calibration.summary.isOverconfident) { weaknesses.push('Calibration shows overconfidence'); }
    else if (ece != null && ece <= 0.05) strengths.push('Good probability calibration (ECE ' + (ece * 100).toFixed(1) + '%)');
  } else {
    if (backtest) recommendations.push('Run more backtests for calibration data');
  }
  components.push({ name: 'Calibration Quality', maxPoints: 15, score: calScore, status: calScore >= 12 ? 'GOOD' : calScore >= 8 ? 'WARNING' : calibration ? 'WEAK' : 'MISSING' });
  totalScore += calScore;

  // 5. NO-EDGE Usefulness — 10 pts
  let neScore = 0;
  if (noEdge && noEdge.totalPredictions >= 10) {
    if (noEdge.qualityImprovementFromNoEdge != null && noEdge.qualityImprovementFromNoEdge > 0) {
      neScore = Math.min(10, 6 + Math.round(noEdge.qualityImprovementFromNoEdge));
      strengths.push('NO-EDGE filter improves accuracy by ' + noEdge.qualityImprovementFromNoEdge + 'pp');
    } else {
      neScore = 4;
    }
  }
  components.push({ name: 'NO-EDGE Quality', maxPoints: 10, score: neScore, status: neScore >= 8 ? 'GOOD' : neScore >= 4 ? 'WARNING' : noEdge ? 'WEAK' : 'MISSING' });
  totalScore += neScore;

  // 6. H1/D1 Consistency — 10 pts
  let h1d1Score = 0;
  if (h1d1 && h1d1.comparedDays > 0) {
    if (h1d1.status === 'GOOD') { h1d1Score = 10; strengths.push('H1 and Daily data are consistent'); }
    else if (h1d1.status === 'WARNING') { h1d1Score = 6; weaknesses.push('H1 and Daily data may not fully align'); }
    else { h1d1Score = 2; weaknesses.push('High H1/D1 mismatch rate'); }
  } else if (hourlyCount === 0) {
    h1d1Score = 5; // partial: H1 is optional
  }
  components.push({ name: 'H1/D1 Consistency', maxPoints: 10, score: h1d1Score, status: h1d1Score >= 8 ? 'GOOD' : h1d1Score >= 5 ? 'WARNING' : h1d1 ? 'WEAK' : 'MISSING' });
  totalScore += h1d1Score;

  // 7. H1 / Intraday Availability — 10 pts
  let h1Score = 0;
  if (hourlyCount > 0) {
    h1Score += 5;
    if (hasIntradayUpdate) { h1Score += 5; strengths.push('Intraday H1 updates available'); }
    else { h1Score += 2; recommendations.push('Upload updated H1 data for intraday bias updates'); }
  } else {
    recommendations.push('Upload H1 data to enable intraday analysis');
  }
  components.push({ name: 'H1 / Intraday', maxPoints: 10, score: h1Score, status: h1Score >= 8 ? 'GOOD' : h1Score >= 5 ? 'WARNING' : 'MISSING' });
  totalScore += h1Score;

  // Weight optimization bonus (not a scored component but affects recommendations)
  if (signalWeightProfile) strengths.push('Signal weights are optimized');
  else if (backtest) recommendations.push('Optimize signal weights for better forecast accuracy');

  let status;
  if (totalScore >= 85) status = 'EXCELLENT';
  else if (totalScore >= 70) status = 'GOOD';
  else if (totalScore >= 50) status = 'WARNING';
  else if (totalScore >= 25) status = 'WEAK';
  else status = 'INSUFFICIENT_DATA';

  return { score: totalScore, status, components, strengths, weaknesses, recommendations };
}

// ─────────────────────────────────────────────────────────────
// PHASE 7 — BEST DATASET RECOMMENDATION
// ─────────────────────────────────────────────────────────────
async function getBestDatasetRecommendation(instrumentId) {
  const datasets = await DB.getDatasetsByInstrument(instrumentId);
  if (!datasets || datasets.length < 2) {
    return { bestDatasetId: null, bestDatasetLabel: null, reason: 'Not enough validated datasets to recommend.', comparedDatasets: [], warnings: [] };
  }

  const compared = [];
  for (const ds of datasets) {
    const bts = await DB.getBacktests(ds.datasetId);
    const bt = bts.filter(b => b.type !== 'intraday_checkpoint').pop() || null;
    const settings = await DB.getModelSettings(ds.datasetId);
    const acc = bt && bt.metrics ? bt.metrics.directionalAccuracy : null;
    const brier = bt && bt.metrics ? bt.metrics.averageBrierScore : null;
    const hourlyCount = ds.hourlyCount || 0;

    // Quick readiness estimate without full quality analyses
    let quickScore = 0;
    if (ds.dailyCount >= 500) quickScore += 20; else if (ds.dailyCount >= 200) quickScore += 10;
    if (acc != null && acc >= 55) quickScore += 20; else if (acc != null && acc >= 50) quickScore += 12;
    if (brier != null && brier <= 0.22) quickScore += 5;
    if (hourlyCount > 0) quickScore += 5;
    if (settings.signalWeightProfile) quickScore += 5;
    if (settings.calibrationProfile) quickScore += 5;

    compared.push({
      datasetId: ds.datasetId, label: ds.label, dailyCount: ds.dailyCount || 0,
      hourlyCount, accuracy: acc, brierScore: brier,
      hasWeights: !!settings.signalWeightProfile, hasCalibration: !!settings.calibrationProfile,
      quickScore,
    });
  }

  compared.sort((a, b) => b.quickScore - a.quickScore);
  const best = compared[0];
  const parts = [];
  if (best.accuracy != null) parts.push('accuracy ' + best.accuracy + '%');
  if (best.dailyCount > 0) parts.push(best.dailyCount + ' daily candles');
  if (best.hasWeights) parts.push('optimized weights');
  if (best.hasCalibration) parts.push('calibration active');

  return {
    bestDatasetId: best.datasetId,
    bestDatasetLabel: best.label,
    reason: 'Best readiness score' + (parts.length ? ': ' + parts.join(', ') : '') + '.',
    comparedDatasets: compared,
    warnings: compared.filter(d => d.accuracy == null).length > 0
      ? ['Some datasets have no backtest results — run backtests for a more accurate comparison.']
      : [],
  };
}

// ─────────────────────────────────────────────────────────────
// PHASE 7 — RECOMMENDED NEXT ACTION
// ─────────────────────────────────────────────────────────────
function getRecommendedNextAction(opts = {}) {
  const { hasDataset, hasDailyCandles, hasH1, hasBacktest, hasWeights, hasCalibration, hasIntraday, readinessScore, isStale } = opts;
  if (!hasDataset) return { actionType: 'upload_daily', title: 'Get Started', description: 'Create an instrument and upload a Daily CSV file to begin analysis.', buttonLabel: '+ Instrument', targetAction: 'new-instrument' };
  if (!hasDailyCandles) return { actionType: 'upload_daily', title: 'Upload Daily Data', description: 'Upload a Daily OHLC CSV to start statistical analysis.', buttonLabel: 'Upload CSV', targetAction: 'upload-daily' };
  if (!hasBacktest) return { actionType: 'run_backtest', title: 'Run Backtest', description: 'Run a walk-forward backtest to validate this dataset before relying on forecasts.', buttonLabel: '▶ Run Backtest', targetAction: 'run-backtest' };
  if (!hasWeights) return { actionType: 'optimize_weights', title: 'Optimize Signal Weights', description: 'Optimize signal weights based on backtest results for more accurate forecasts.', buttonLabel: '⚡ Optimize', targetAction: 'optimize-weights' };
  if (!hasH1) return { actionType: 'upload_h1', title: 'Upload H1 Data (Optional)', description: 'Upload hourly data to enable intraday forecast updates during the trading day.', buttonLabel: 'Upload H1', targetAction: 'upload-hourly' };
  if (hasH1 && !hasIntraday && isStale) return { actionType: 'update_h1', title: 'Update H1 Data', description: 'Upload updated H1 file to refresh intraday bias analysis.', buttonLabel: 'Upload H1', targetAction: 'upload-hourly' };
  if (readinessScore != null && readinessScore >= 70) return { actionType: 'ready', title: 'Dataset Ready', description: 'Review the Daily Forecast and Intraday Update. Export a backup when satisfied.', buttonLabel: '⬇ Backup', targetAction: 'export-backup' };
  return { actionType: 'review', title: 'Review Quality', description: 'Check the forecast quality summary and warnings. Consider running additional backtests.', buttonLabel: 'View Forecast', targetAction: 'view-forecast' };
}

// ─────────────────────────────────────────────────────────────
// PHASE 7 — WORKFLOW CHECKLIST
// ─────────────────────────────────────────────────────────────
function getWorkflowChecklist(opts = {}) {
  const { hasInstrument, hasDataset, hasDailyCandles, hasBacktest, hasWeights, hasH1, hasIntraday, hasBackup, readinessStatus, h1d1Status } = opts;
  const steps = [
    { id: 'instrument', label: 'Create/select instrument', done: !!hasInstrument, required: true },
    { id: 'daily', label: 'Upload Daily data', done: !!hasDailyCandles, required: true },
    { id: 'backtest', label: 'Run backtest', done: !!hasBacktest, required: true },
    { id: 'weights', label: 'Optimize signal weights', done: !!hasWeights, recommended: true },
    { id: 'quality', label: 'Review forecast quality', done: readinessStatus === 'EXCELLENT' || readinessStatus === 'GOOD', recommended: true },
    { id: 'h1', label: 'Upload H1 data', done: !!hasH1, recommended: false, optional: true },
    { id: 'intraday', label: 'Update H1 during the day', done: !!hasIntraday, optional: true, warning: h1d1Status === 'ERROR' ? 'H1/D1 mismatch' : null },
    { id: 'backup', label: 'Export backup', done: !!hasBackup, recommended: true },
  ];
  return steps;
}

window.Engine = {
  resolveForecastsForDataset, calculateAccuracyMetrics,
  runWalkForwardBacktest, validateH1ReplayNoLeakage,
  compareBacktestModes, calculateDataHealth,
  runIntradayCheckpointBacktest, validateIntradayCheckpointNoLeakage,
  comparePreMarketVsIntraday,
  outcomeOf, brierScore3, normalizeTime,
  // Phase 4
  analyzeSignalPerformance, optimizeSignalWeightsFromBacktest,
  calculateBaselinePerformance, compareEngineVsBaselines,
  runWeightedBacktest,
  // Phase 5
  analyzeProbabilityCalibration, analyzeNoEdgeQuality,
  analyzeH1D1Consistency, summarizeForecastQuality,
  // Phase 6
  getCurrentIntradayState, generateIntradayUpdatedForecast, compareIntradayUpdates,
  // Phase 7
  calculateDatasetReadinessScore, getBestDatasetRecommendation,
  getRecommendedNextAction, getWorkflowChecklist,
};
