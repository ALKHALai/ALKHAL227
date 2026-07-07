// ============================================================
// ALKHAL227 — Forecast Engine (structured, reliability-weighted)
// © ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
// ============================================================
//
// Produces an honest, dataset-aware forecast. Bias is decided from
// reliability-WEIGHTED evidence, not a raw signal count, and NEUTRAL /
// NO-EDGE is a first-class outcome. Every signal carries its own
// sampleSize, probability, weight, source and reason so the verdict
// is fully explainable.
//
// NEUTRAL POLICY (documented): directional accuracy elsewhere scores
// only BULLISH / BEARISH forecasts. NEUTRAL is a deliberate "no edge"
// call and is tracked separately rather than counted as a directional
// hit or miss.
// ============================================================

function nextTradingDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  let nd = new Date(d.getTime() + 86400000);
  while (nd.getUTCDay() === 0 || nd.getUTCDay() === 6) nd = new Date(nd.getTime() + 86400000);
  return nd.toISOString().slice(0, 10);
}

// reliability of a single signal: sample strength × distance-from-neutral × dataset multiplier
function signalReliability(bullProb, n, multiplier) {
  const sampleScore = n / (n + 50);                 // ~0.8 at n=200, ~0.5 at n=50
  const edge        = Math.abs(bullProb - 0.5);
  const edgeScore   = Math.min(1, edge / 0.15);     // full weight once |edge| ≥ 15pts
  return Math.max(0, sampleScore * edgeScore * (multiplier == null ? 1 : multiplier));
}

function generateForecast(analyses, candles, options = {}) {
  if (!analyses || !candles || candles.length < 2) return null;

  const settings   = options.modelSettings || {};
  const MIN_N      = settings.minSignalSamples != null ? settings.minSignalSamples : 20;
  const bullThresh = settings.bullishThreshold != null ? settings.bullishThreshold : 0.54;
  const bearThresh = settings.bearishThreshold != null ? settings.bearishThreshold : 0.46;

  // Phase 5: calibration profile
  const calibrationProfile = settings.calibrationProfile || null;
  const shrinkFactor = calibrationProfile ? (calibrationProfile.shrinkFactor || 1.0) : 1.0;
  const calibrationApplied = calibrationProfile != null && shrinkFactor < 1.0;
  const sigWeights = settings.signalWeights || options.signalWeights || {};
  const weightProfile = settings.signalWeightProfile || null;
  const weightProfileApplied = weightProfile != null && Object.keys(sigWeights).length > 0;
  const weightSignalMap = {};
  if (weightProfile && weightProfile.signals) {
    weightProfile.signals.forEach(s => { weightSignalMap[s.source] = s; });
  }

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const basedOnDate = last.date;
  const forecastForDate = options.forecastForDate || nextTradingDate(basedOnDate);

  const { direction, weeklyHighLow, thuFriMon, lowerHighLow, consecutive,
          barPatterns, breakCont, candleRatios } = analyses;

  const signals = [];

  // add a signal expressed as a BULLISH probability (0–100)
  function addSignal(name, source, bullPct, n, reason) {
    if (!n || n < MIN_N) return;
    const pBull = Math.max(0, Math.min(1, bullPct / 100));
    const direction = pBull >= bullThresh ? 'BULLISH' : pBull <= bearThresh ? 'BEARISH' : 'NEUTRAL';
    const mult   = sigWeights[source] != null ? sigWeights[source] : 1;
    const rawW   = signalReliability(pBull, n, 1);
    const weight = signalReliability(pBull, n, mult);
    const probability = direction === 'BULLISH' ? pBull : direction === 'BEARISH' ? 1 - pBull : 0.5;
    const profileEntry = weightSignalMap[source] || null;
    signals.push({
      name, source, direction,
      probability: +probability.toFixed(4),
      pBull: +pBull.toFixed(4),
      sampleSize: n,
      weight: +weight.toFixed(4),
      rawWeight: +rawW.toFixed(4),
      finalWeight: +weight.toFixed(4),
      profileMultiplier: +mult.toFixed(3),
      weightStatus: profileEntry ? profileEntry.status : 'default',
      weightReason: profileEntry ? profileEntry.reason : (weightProfileApplied ? 'Signal not in weight profile.' : 'No weight profile applied.'),
      reason,
      // backward-compatible aliases for existing renderers / PDF
      bias: direction, n, bullPct: Math.round(bullPct), bearPct: Math.round(100 - bullPct),
      description: reason,
    });
  }

  // 1. Day-of-week direction
  addSignal('Day of Week Bias', 'dailyDirection', direction.PC, direction.n,
    `Historical positive-close probability after ${direction.dayName} is ${direction.PC}% (n=${direction.n}).`);

  // 2. High-break probability (directional tilt)
  addSignal('High Break Probability', 'highBreak', direction.HB, direction.n,
    `${direction.HB}% historical chance the next day breaks today's high.`);

  // 3. Consecutive runs
  let posRun = 0, negRun = 0;
  for (let i = candles.length - 1; i >= 0; i--) {
    if (candles[i].close > candles[i].open) { if (negRun > 0) break; posRun++; }
    else if (candles[i].close < candles[i].open) { if (posRun > 0) break; negRun++; }
    else break;
  }
  if (posRun >= 2) {
    const row = consecutive.posTable.find(r => r.run === Math.min(posRun, 10));
    if (row) addSignal(`After ${posRun}+ Up Candles`, 'consecutive', row.nextPos, row.n,
      `After ${posRun} consecutive up days, next day closed positive ${row.nextPos}% of the time.`);
  }
  if (negRun >= 2) {
    const row = consecutive.negTable.find(r => r.run === Math.min(negRun, 10));
    if (row) addSignal(`After ${negRun}+ Down Candles`, 'consecutive', row.nextPos, row.n,
      `After ${negRun} consecutive down days, next day closed positive ${row.nextPos}% of the time.`);
  }

  // 4. Inside bar
  if (last.high < prev.high && last.low > prev.low) {
    addSignal('Inside Bar Pattern', 'insideBar', barPatterns.insideBar.nextPos, barPatterns.insideBar.total,
      `Inside bar present — next day positive ${barPatterns.insideBar.nextPos}%.`);
  }

  // 5. Engulfing / outside bar
  if (last.high > prev.high && last.low < prev.low) {
    const ib = barPatterns.engulfing;
    addSignal('Outside Bar (Engulfing)', 'engulfing', ib.breakHigh, ib.total,
      `Outside bar — next day breaks the high ${ib.breakHigh}% vs breaks the low ${ib.breakLow}%.`);
  }

  // 6. Lower high
  if (last.high < prev.high) {
    const lh = lowerHighLow.lowerHigh;
    addSignal('Lower High Detected', 'lowerHigh', lh.nextDayPos, lh.total,
      `Lower high formed — next day positive ${lh.nextDayPos}%.`);
  }

  // 7. Body-to-range ratio
  const br = Math.abs(last.close - last.open) / ((last.high - last.low) || 1);
  if (br > 0.6) {
    addSignal('High Body Ratio Candle', 'candleRatio', candleRatios.highBodyRatio.nextPos, candleRatios.highBodyRatio.n,
      `Strong body (${Math.round(br * 100)}% of range) — next day positive ${candleRatios.highBodyRatio.nextPos}%.`);
  }

  // 8. Close vs midpoint
  const cp = (last.close - last.low) / ((last.high - last.low) || 1);
  if (cp > 0.5) {
    addSignal('Close Above Midpoint', 'candleRatio', candleRatios.aboveMidpoint.nextPos, candleRatios.aboveMidpoint.n,
      `Closed in upper half of range — next day positive ${candleRatios.aboveMidpoint.nextPos}%.`);
  } else {
    addSignal('Close Below Midpoint', 'candleRatio', candleRatios.belowMidpoint.nextPos, candleRatios.belowMidpoint.n,
      `Closed in lower half of range — next day positive ${candleRatios.belowMidpoint.nextPos}%.`);
  }

  // 9. Thu/Fri → Monday (only meaningful on Fridays)
  const lastDow = new Date(last.date + 'T00:00:00').getDay();
  if (lastDow === 5) {
    const thu = candles[candles.length - 2];
    if (thu && new Date(thu.date + 'T00:00:00').getDay() === 4) {
      const thuPos = thu.close > thu.open;
      const friPos = last.close > last.open;
      const key = thuPos && friPos ? 'C' : !thuPos && !friPos ? 'D' : !thuPos && friPos ? 'A' : 'B';
      const pattern = thuFriMon.find(p => p.pattern === key);
      if (pattern) addSignal(`Thu/Fri Pattern ${key} (${pattern.label})`, 'thuFriMon', pattern.bullPct, pattern.n,
        `Pattern ${key}: Monday closed bullish ${pattern.bullPct}% of the time (n=${pattern.n}).`);
    }
  }

  // 10. Situation Studies composite (Phase 8 — unifies levels, sessions,
  //     structure, ATR, gaps & H1/D1 edges from the 227-study registry).
  //     All qualifying studies are collapsed into ONE reliability-weighted
  //     signal so a correlated family can't dominate the verdict by count.
  const situationSignals = Array.isArray(options.situationSignals) ? options.situationSignals : [];
  let situationComposite = null;
  if (situationSignals.length) {
    let wsum = 0, bsum = 0, nsum = 0;
    const used = [];
    situationSignals.forEach(s => {
      const dir = s.direction;
      if (dir !== 'BULLISH' && dir !== 'BEARISH') return;
      const p = Math.max(0, Math.min(1, s.probability != null ? s.probability : 0.5));
      const bullEq = dir === 'BULLISH' ? p : 1 - p;        // express as P(bullish)
      const score  = s.score != null ? s.score : 60;
      const sample = s.sampleSize != null ? s.sampleSize : 30;
      const w = score * Math.sqrt(Math.max(1, sample));    // score × √sample
      wsum += w; bsum += bullEq * w; nsum += sample;
      used.push({ studyId: s.studyId, name: s.studyName || s.reason, direction: dir, probability: +p.toFixed(3), score, sampleSize: sample });
    });
    if (wsum > 0) {
      const compBull = bsum / wsum;                         // 0..1 P(bullish)
      const compN = Math.min(150, Math.round(nsum));        // cap pooled sample — SS edges are in-sample, keep it one strong voice not a dominator
      used.sort((a, b) => b.score - a.score);
      const top = used.slice(0, 3).map(u => `#${u.studyId} ${u.direction === 'BULLISH' ? '▲' : '▼'}`).join(', ');
      addSignal(`Situation Studies (${used.length})`, 'situation_studies', compBull * 100, compN,
        `Validated 227-study composite across ${used.length} edges (levels · sessions · structure · ATR · gaps). Top: ${top}.`);
      situationComposite = { count: used.length, pBull: +compBull.toFixed(4), pooledSample: compN, studies: used.slice(0, 12) };
    }
  }

  // 11. Direct Daily Outcome Studies composite (V2.8 — the 100-study family).
  //     Signals arrive ALREADY grouped by correlation-family (so a family
  //     can't vote by count); here they are collapsed into ONE reliability-
  //     weighted voice, exactly like the situation-study composite.
  const directSignals = Array.isArray(options.directSignals) ? options.directSignals : [];
  let directComposite = null;
  if (directSignals.length) {
    let wsum = 0, bsum = 0, nsum = 0;
    const used = [];
    directSignals.forEach(s => {
      const dir = s.direction;
      if (dir !== 'BULLISH' && dir !== 'BEARISH') return;
      const p = Math.max(0, Math.min(1, s.probability != null ? s.probability : 0.5));
      const bullEq = dir === 'BULLISH' ? p : 1 - p;
      const score = s.score != null ? s.score : 55;
      const sample = s.sampleSize != null ? s.sampleSize : 30;
      const w = score * Math.sqrt(Math.max(1, sample));
      wsum += w; bsum += bullEq * w; nsum += sample;
      used.push({ family: s.family, name: s.studyName || s.reason, direction: dir, probability: +p.toFixed(3), score, sampleSize: sample });
    });
    if (wsum > 0) {
      const compBull = bsum / wsum;
      const compN = Math.min(150, Math.round(nsum));
      used.sort((a, b) => b.score - a.score);
      const top = used.slice(0, 3).map(u => `${(u.family || '').replace(/_/g, ' ')} ${u.direction === 'BULLISH' ? '▲' : '▼'}`).join(', ');
      addSignal(`Direct Daily Studies (${used.length})`, 'direct_daily_outcome', compBull * 100, compN,
        `Validated 100-study composite across ${used.length} active famil${used.length > 1 ? 'ies' : 'y'} (walk-forward tested). Top: ${top}.`);
      directComposite = { count: used.length, pBull: +compBull.toFixed(4), pooledSample: compN, families: used.slice(0, 12) };
    }
  }

  // ── WEIGHTED AGGREGATION ──────────────────────────────────
  const directional = signals.filter(s => s.direction !== 'NEUTRAL' && s.weight > 0);
  let totalW = 0, bullW = 0, bearW = 0, weightedBull = 0;
  directional.forEach(s => {
    totalW += s.weight;
    weightedBull += s.weight * s.pBull;
    if (s.direction === 'BULLISH') bullW += s.weight; else bearW += s.weight;
  });

  const pBullAgg = totalW > 0 ? weightedBull / totalW : 0.5;
  const edgeAgg  = Math.abs(pBullAgg - 0.5);
  const agreement = (bullW + bearW) > 0 ? Math.max(bullW, bearW) / (bullW + bearW) : 0.5;
  const strength  = Math.min(1, totalW / 2.5);   // cumulative reliability needed for full confidence

  // 3-class probabilities with an honest neutral mass
  const nm = Math.max(0, Math.min(0.6, (1 - Math.min(1, edgeAgg / 0.12)) * 0.5 + (1 - strength) * 0.15));
  let pB = pBullAgg * (1 - nm);
  let pBe = (1 - pBullAgg) * (1 - nm);
  let pN = nm;
  const sum = pB + pBe + pN || 1;
  pB /= sum; pBe /= sum; pN /= sum;

  // ── CALIBRATED PROBABILITIES (Phase 5.5: normalized) ──
  let calPB = pB, calPBe = pBe, calPN = pN;
  if (calibrationApplied) {
    calPB  = Math.max(0, 0.5 + (pB - 0.5) * shrinkFactor);
    calPBe = Math.max(0, 0.5 + (pBe - 0.5) * shrinkFactor);
    calPN  = Math.max(0, 0.5 + (pN - 0.5) * shrinkFactor);
    const calSum = calPB + calPBe + calPN || 1;
    calPB /= calSum; calPBe /= calSum; calPN /= calSum;
  }

  // ── BIAS ──
  let bias;
  if (totalW < 0.4 || directional.length === 0) bias = 'NEUTRAL';
  else if (pBullAgg >= bullThresh) bias = 'BULLISH';
  else if (pBullAgg <= bearThresh) bias = 'BEARISH';
  else bias = 'NEUTRAL';

  // ── CONFIDENCE ──
  let confidence;
  if (bias === 'NEUTRAL') confidence = 'NEUTRAL';
  else if (agreement >= 0.70 && edgeAgg >= 0.08 && totalW >= 1.2) confidence = 'HIGH';
  else if (agreement >= 0.58 && totalW >= 0.6) confidence = 'MEDIUM';
  else confidence = 'LOW';

  const bullishSignalCount = signals.filter(s => s.direction === 'BULLISH').length;
  const bearishSignalCount = signals.filter(s => s.direction === 'BEARISH').length;
  const neutralSignalCount = signals.filter(s => s.direction === 'NEUTRAL').length;
  const agreePct = Math.round(agreement * 100);

  // ── SIGNAL CONTRIBUTIONS & WEIGHT STATS ──
  signals.forEach(s => {
    s.contribution = totalW > 0 && s.weight > 0 ? +(s.weight / totalW).toFixed(4) : 0;
  });
  let disabledSigCount = 0, reducedSigCount = 0, boostedSigCount = 0;
  signals.forEach(s => {
    if (s.weightStatus === 'disabled') disabledSigCount++;
    else if (s.weightStatus === 'reduced') reducedSigCount++;
    else if (s.weightStatus === 'boosted') boostedSigCount++;
  });

  // ── SCENARIOS ──
  const avgRng = candleRatios.avgRange || (last.high - last.low);
  const scenarioBull = +(last.high + avgRng).toFixed(5);
  const scenarioBear = +(last.low  - avgRng).toFixed(5);
  const scenarios = [
    { name: 'Bullish continuation', direction: 'BULLISH', target: scenarioBull, note: "Break today's high + ~1 average range." },
    { name: 'Bearish continuation', direction: 'BEARISH', target: scenarioBear, note: "Break today's low − ~1 average range." },
    { name: 'Range / no-edge', direction: 'NEUTRAL', target: null, note: `Hold inside ${last.low} – ${last.high}.` },
  ];

  // ── EXPLANATION + RISK ──
  const topSignals = directional.slice().sort((a, b) => b.weight - a.weight).slice(0, 3)
    .map(s => `${s.name} (${s.direction}, n=${s.sampleSize})`).join('; ');
  const explanation = bias === 'NEUTRAL'
    ? `No statistically reliable edge for ${forecastForDate}. Weighted evidence is balanced (bullish ${Math.round(pB*100)}% / bearish ${Math.round(pBe*100)}% / neutral ${Math.round(pN*100)}%). Treat as NO-EDGE.`
    : `${bias} call for ${forecastForDate} with ${confidence} confidence. Weighted bullish probability ${Math.round(pBullAgg*100)}% across ${directional.length} reliable signals. Strongest: ${topSignals || 'n/a'}.`;
  const riskNotes = [];
  if (totalW < 0.6) riskNotes.push('Low cumulative signal reliability — thin evidence.');
  if (candles.length < 500) riskNotes.push(`Only ${candles.length} candles in training data; 500+ recommended.`);
  if (bias !== 'NEUTRAL' && agreement < 0.6) riskNotes.push('Signals are conflicted; directional edge is weak.');

  return {
    // identity / dates
    datasetId: options.datasetId || null,
    instrumentId: options.instrumentId || null,
    instrumentName: options.instrumentName || null,
    basedOnDate, forecastForDate,
    date: forecastForDate,            // back-compat (renderForecast / PDF use fc.date)
    lastCandle: last,

    // verdict
    bias, overallBias: bias,          // overallBias = back-compat alias
    confidence,
    probabilityBullish: +pB.toFixed(4),
    probabilityBearish: +pBe.toFixed(4),
    probabilityNeutral: +pN.toFixed(4),
    agreePct,

    // signal tallies
    signalCount: signals.length,
    bullishSignalCount, bearishSignalCount, neutralSignalCount,
    bullish: bullishSignalCount, bearish: bearishSignalCount, total: signals.length, // back-compat
    signals,
    situationComposite,
    directComposite,

    // scenarios (new structured + back-compat scalars)
    scenarios,
    scenarioBull, scenarioBear,
    scenarioRange: { h: last.high, l: last.low },

    explanation, riskNotes,

    // KPIs (back-compat)
    KPIs: { PC: direction.PC, NC: direction.NC, HB: direction.HB, LB: direction.LB, n: direction.n },

    // Phase 5: calibration metadata
    calibrationApplied,
    calibrationShrinkFactor: shrinkFactor,
    rawProbabilityBullish: +pB.toFixed(4),
    rawProbabilityBearish: +pBe.toFixed(4),
    rawProbabilityNeutral: +pN.toFixed(4),
    calibratedProbabilityBullish: +calPB.toFixed(4),
    calibratedProbabilityBearish: +calPBe.toFixed(4),
    calibratedProbabilityNeutral: +calPN.toFixed(4),
    calibrationWarning: calibrationProfile && calibrationProfile.isOverconfident
      ? 'Calibration warning: this dataset has shown overconfidence in backtests. Calibrated probabilities are shown conservatively.'
      : null,

    // Phase 4: signal weight metadata
    weightedBullishScore: +pB.toFixed(4),
    weightedBearishScore: +pBe.toFixed(4),
    weightedNeutralScore: +pN.toFixed(4),
    weightProfileApplied,
    weightProfileGeneratedAt: weightProfile ? weightProfile.generatedAt : null,
    disabledSignalsUsedCount: disabledSigCount,
    reducedSignalsUsedCount: reducedSigCount,
    boostedSignalsUsedCount: boostedSigCount,
  };
}

window.Forecast = { generateForecast, nextTradingDate, signalReliability };
