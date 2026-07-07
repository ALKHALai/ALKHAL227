// ============================================================
// ALKHAL227 V2.5.5 — H1 Scenario Prediction Engine (Phase 7.7)
// © ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
// ============================================================
//
// Forecasts the NEXT H1 candle (and optionally the next 2–3) from:
//   • the current trading day's H1 structure,
//   • historical H1 situations that resemble it (analogue search),
//   • a self-improving statistical feedback loop ("historical feedback
//     calibration") that scores past H1 predictions against what later
//     actually happened and tunes confidence accordingly.
//
// STRICT NO-LEAKAGE CONTRACT
//   extractH1Features(seq, i, ...) only ever reads candles with index ≤ i.
//   The SAME extractor builds both the live "current" scenario and every
//   historical analogue, so a historical situation is detected exactly as
//   it would have been seen in real time. Future candles (index > i) are
//   used ONLY to measure the outcome AFTER the situation occurred.
//
// Pure OHLC + datetime. Degrades to a clear "NO EDGE / upload H1" state.
// ============================================================

(function () {
  'use strict';

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function decimalsFor(p) { p = Math.abs(p); if (p >= 1000) return 1; if (p >= 100) return 2; if (p >= 10) return 3; if (p >= 1) return 4; return 5; }
  function fmt(p) { return p == null || !isFinite(p) ? '—' : (+p).toFixed(decimalsFor(p)); }

  // Session of an hour (uses Analysis config when available)
  function sessionOfHour(h) {
    const A = window.Analysis;
    if (A && A.DEFAULT_SESSION_CONFIG && A.sessionForHour) {
      const s = A.sessionForHour(h, A.DEFAULT_SESSION_CONFIG);
      if (s) return s;                              // fall through if config leaves this hour unmapped
    }
    if (h >= 0 && h < 8) return 'Asia';
    if (h >= 8 && h < 13) return 'London';
    if (h >= 13 && h < 21) return 'NewYork';
    return 'Asia';                                  // 21:00–23:59 → late Asia roll
  }
  function hourOf(c) {
    if (c.time) return parseInt(String(c.time).slice(0, 2), 10) || 0;
    if (c.datetime) return parseInt(String(c.datetime).slice(11, 13), 10) || 0;
    return 0;
  }
  function dowOf(dateStr) { return new Date(dateStr + 'T00:00:00Z').getUTCDay(); }

  // Bucket a normalized value into small/medium/large (for similarity)
  function bucket3(v) { return v < 0.66 ? 'S' : v < 1.33 ? 'M' : 'L'; }
  function posBucket(v) { // position vs a level, ATR-normalized
    if (v <= -1.5) return 'farBelow'; if (v <= -0.4) return 'below';
    if (v < 0.4) return 'at'; if (v < 1.5) return 'above'; return 'farAbove';
  }

  // ──────────────────────────────────────────────────────────
  // CORE FEATURE EXTRACTOR  (reads ONLY seq[0..i])
  // seq: chronological H1 candles for ONE day
  // i:   index of the latest COMPLETED H1 candle in that day
  // ctx: { dailyOpen, pdh, pdl, atr } from data available before the day
  // ──────────────────────────────────────────────────────────
  function extractH1Features(seq, i, ctx) {
    if (!seq || i < 0 || i >= seq.length) return null;
    const cur = seq[i];
    const atr = (ctx && ctx.atr) || 1;
    const range = (cur.high - cur.low) || atr * 0.0001;
    const body = Math.abs(cur.close - cur.open);
    const upWick = cur.high - Math.max(cur.open, cur.close);
    const dnWick = Math.min(cur.open, cur.close) - cur.low;
    const dir = cur.close > cur.open ? 1 : cur.close < cur.open ? -1 : 0;

    // intraday running extremes up to i
    let dayHigh = -Infinity, dayLow = Infinity, dayOpen = seq[0].open;
    for (let k = 0; k <= i; k++) { dayHigh = Math.max(dayHigh, seq[k].high); dayLow = Math.min(dayLow, seq[k].low); }

    // Asian session range (hours strictly before current, same day) — only if complete-ish
    let asiaHigh = -Infinity, asiaLow = Infinity, asiaCount = 0;
    for (let k = 0; k <= i; k++) { if (sessionOfHour(hourOf(seq[k])) === 'Asia') { asiaHigh = Math.max(asiaHigh, seq[k].high); asiaLow = Math.min(asiaLow, seq[k].low); asiaCount++; } }
    const hasAsia = asiaCount >= 2 && isFinite(asiaHigh);

    const hour = hourOf(cur);
    const session = sessionOfHour(hour);

    // position of current close vs reference levels (ATR-normalized)
    const dailyOpen = (ctx && ctx.dailyOpen != null) ? ctx.dailyOpen : dayOpen;
    const vsDailyOpen = (cur.close - dailyOpen) / atr;
    const vsPDH = (ctx && ctx.pdh != null) ? (cur.close - ctx.pdh) / atr : null;
    const vsPDL = (ctx && ctx.pdl != null) ? (cur.close - ctx.pdl) / atr : null;
    const vsAsiaHigh = hasAsia ? (cur.close - asiaHigh) / atr : null;
    const vsAsiaLow = hasAsia ? (cur.close - asiaLow) / atr : null;

    // breakout / rejection of Asian range by current candle
    let sessionBreak = 'none';
    if (hasAsia && session !== 'Asia') {
      if (cur.high > asiaHigh && cur.close > asiaHigh) sessionBreak = 'breakUp';
      else if (cur.high > asiaHigh && cur.close <= asiaHigh) sessionBreak = 'rejectUp';
      else if (cur.low < asiaLow && cur.close < asiaLow) sessionBreak = 'breakDown';
      else if (cur.low < asiaLow && cur.close >= asiaLow) sessionBreak = 'rejectDown';
    }

    // sweep of prior intraday extreme then close back inside (liquidity sweep)
    let sweep = 'none';
    if (i >= 1) {
      const priorHigh = Math.max(...seq.slice(0, i).map(c => c.high));
      const priorLow = Math.min(...seq.slice(0, i).map(c => c.low));
      if (cur.high > priorHigh && cur.close < priorHigh) sweep = 'sweepHigh';
      else if (cur.low < priorLow && cur.close > priorLow) sweep = 'sweepLow';
    }

    // last-3 H1 structure HH/HL/LH/LL
    let structure = 'na';
    if (i >= 2) {
      const a = seq[i - 2], b = seq[i - 1], c = cur;
      const hh = c.high > b.high && b.high > a.high;
      const ll = c.low < b.low && b.low < a.low;
      const hl = c.low > b.low && b.low > a.low;
      const lh = c.high < b.high && b.high < a.high;
      if (hh && hl) structure = 'uptrend'; else if (ll && lh) structure = 'downtrend';
      else if (hh || hl) structure = 'bullish'; else if (ll || lh) structure = 'bearish';
      else structure = 'rotational';
    }

    // intraday bias from day so far (close vs day open + day range position)
    const dayRange = (dayHigh - dayLow) || atr * 0.0001;
    const closePosInDay = (cur.close - dayLow) / dayRange;
    let intradayBias;
    const above = cur.close > dayOpen + atr * 0.1, below = cur.close < dayOpen - atr * 0.1;
    if (above && closePosInDay > 0.6) intradayBias = 'BULLISH';
    else if (below && closePosInDay < 0.4) intradayBias = 'BEARISH';
    else if (Math.abs(cur.close - dayOpen) < atr * 0.15) intradayBias = 'NEUTRAL';
    else intradayBias = 'ROTATIONAL';

    // continuation vs reversal lean
    let lean = 'none';
    if (structure === 'uptrend' && dir > 0) lean = 'continuationUp';
    else if (structure === 'downtrend' && dir < 0) lean = 'continuationDown';
    else if (sweep === 'sweepHigh' || sessionBreak === 'rejectUp') lean = 'reversalDown';
    else if (sweep === 'sweepLow' || sessionBreak === 'rejectDown') lean = 'reversalUp';
    else if (sessionBreak === 'breakUp') lean = 'continuationUp';
    else if (sessionBreak === 'breakDown') lean = 'continuationDown';

    return {
      datetime: cur.datetime || (cur.date + ' ' + (cur.time || '')),
      date: cur.date, time: cur.time || (cur.datetime ? cur.datetime.slice(11, 16) : ''),
      hour, session, dow: dowOf(cur.date),
      dir, rangeATR: range / atr, bodyPct: body / range, upWickPct: upWick / range, dnWickPct: dnWick / range,
      vsDailyOpen, vsPDH, vsPDL, vsAsiaHigh, vsAsiaLow,
      sessionBreak, sweep, structure, intradayBias, lean,
      closePosInDay,
      // categorical signature used for similarity matching
      sig: {
        session, hour, dow: dowOf(cur.date), dir,
        rangeB: bucket3(range / atr), bodyB: body / range > 0.6 ? 'body' : body / range < 0.3 ? 'wick' : 'mid',
        openB: posBucket(vsDailyOpen),
        pdhB: vsPDH == null ? 'na' : posBucket(vsPDH),
        pdlB: vsPDL == null ? 'na' : posBucket(vsPDL),
        sessionBreak, sweep, structure, intradayBias, lean,
      },
      _close: cur.close, _atr: atr,
    };
  }

  // Group a flat H1 list into {date: [candles]} chronological
  function groupByDate(h1) {
    const by = {};
    (h1 || []).forEach(c => { (by[c.date] = by[c.date] || []).push(c); });
    Object.keys(by).forEach(d => by[d].sort((a, b) => (a.datetime || a.time || '').localeCompare(b.datetime || b.time || '')));
    return by;
  }

  // Daily context (prev-day H/L, daily open, ATR) for a given date, using ONLY prior days
  function dailyContextFor(date, dailyByDate, dailyDatesSorted, atr) {
    const idx = dailyDatesSorted.indexOf(date);
    const prev = idx > 0 ? dailyByDate[dailyDatesSorted[idx - 1]] : null;
    const today = dailyByDate[date];
    return {
      dailyOpen: today ? today.open : (prev ? prev.close : null),
      pdh: prev ? prev.high : null,
      pdl: prev ? prev.low : null,
      atr: atr || (prev ? (prev.high - prev.low) : 1) || 1,
    };
  }

  // ──────────────────────────────────────────────────────────
  // PART 1 — DETECT CURRENT H1 SCENARIO  (live, no future data)
  // ──────────────────────────────────────────────────────────
  function detectCurrentH1Scenario(h1ByDate, dailyByDate, atr) {
    const dates = Object.keys(h1ByDate || {}).sort();
    if (!dates.length) return null;
    const scenarioDate = dates[dates.length - 1];
    const seq = h1ByDate[scenarioDate];
    if (!seq || !seq.length) return null;
    const i = seq.length - 1;                       // latest completed H1 of the current day
    const dDates = Object.keys(dailyByDate || {}).sort();
    const ctx = dailyContextFor(scenarioDate, dailyByDate, dDates, atr);
    const f = extractH1Features(seq, i, ctx);
    if (!f) return null;

    const warnings = [];
    if (i < 2) warnings.push('Few H1 candles so far today — structure read is preliminary.');
    if (ctx.pdh == null) warnings.push('No previous-day levels available (first day of data).');
    if (f.session === 'Asia') warnings.push('Asian session — many days range here before London expansion.');

    const keyLevelsTouched = [];
    if (f.vsPDH != null && Math.abs(f.vsPDH) < 0.25) keyLevelsTouched.push('PDH');
    if (f.vsPDL != null && Math.abs(f.vsPDL) < 0.25) keyLevelsTouched.push('PDL');
    if (f.vsDailyOpen != null && Math.abs(f.vsDailyOpen) < 0.2) keyLevelsTouched.push('Daily Open');
    if (f.vsAsiaHigh != null && Math.abs(f.vsAsiaHigh) < 0.25) keyLevelsTouched.push('Asia High');
    if (f.vsAsiaLow != null && Math.abs(f.vsAsiaLow) < 0.25) keyLevelsTouched.push('Asia Low');

    const activeConditions = [];
    if (f.sessionBreak !== 'none') activeConditions.push(f.sessionBreak);
    if (f.sweep !== 'none') activeConditions.push(f.sweep);
    if (f.structure !== 'na' && f.structure !== 'rotational') activeConditions.push(f.structure);
    if (f.lean !== 'none') activeConditions.push(f.lean);

    return {
      scenarioDate, latestH1Datetime: f.datetime, latestH1Time: f.time,
      session: f.session, hour: f.hour, currentDayBias: f.intradayBias,
      h1Structure: f.structure,
      keyLevelsTouched, activeConditions, warnings,
      features: f, context: ctx, asOfIndex: i,
    };
  }

  // ──────────────────────────────────────────────────────────
  // PART 2 — SIMILAR HISTORICAL H1 SCENARIOS
  // ──────────────────────────────────────────────────────────
  // Weighted categorical similarity between two feature signatures (0..1)
  const SIM_WEIGHTS = {
    session: 0.10, hour: 0.10, dow: 0.06, dir: 0.08,
    rangeB: 0.07, bodyB: 0.06, openB: 0.12, pdhB: 0.08, pdlB: 0.08,
    sessionBreak: 0.10, sweep: 0.07, structure: 0.10, intradayBias: 0.10, lean: 0.10,
  };
  function similarity(a, b) {
    let score = 0, total = 0;
    for (const k in SIM_WEIGHTS) {
      const w = SIM_WEIGHTS[k]; total += w;
      if (k === 'hour') { const dh = Math.abs((a.hour || 0) - (b.hour || 0)); score += w * (dh === 0 ? 1 : dh === 1 ? 0.5 : 0); }
      else if (a[k] === b[k]) score += w;
    }
    return total ? score / total : 0;
  }

  function findSimilarH1Scenarios(currentScenario, h1ByDate, dailyByDate, atr, options) {
    const opts = Object.assign({ minSimilarity: 0.6, horizon: 3, maxCases: 400 }, options || {});
    if (!currentScenario || !currentScenario.features) return { similarCases: [], sampleSize: 0, similarityScore: 0, strongestMatches: [], weakestMatches: [], warnings: ['No current scenario.'] };
    const curSig = currentScenario.features.sig;
    const dDates = Object.keys(dailyByDate || {}).sort();
    const dates = Object.keys(h1ByDate || {}).sort();
    const cases = [];

    for (const date of dates) {
      if (date === currentScenario.scenarioDate) continue;     // never match the live day to itself
      const seq = h1ByDate[date];
      if (!seq || seq.length < 4) continue;
      const ctx = dailyContextFor(date, dailyByDate, dDates, atr);
      // need room for at least 1 future candle to measure outcome
      for (let i = 2; i < seq.length - 1; i++) {
        const f = extractH1Features(seq, i, ctx);
        if (!f) continue;
        const sim = similarity(curSig, f.sig);
        if (sim < opts.minSimilarity) continue;
        // OUTCOMES — measured strictly AFTER index i
        const outcomes = [];
        let mfe = 0, mae = 0;
        const entry = f._close;
        for (let h = 1; h <= opts.horizon && i + h < seq.length; h++) {
          const nc = seq[i + h];
          const d = nc.close > nc.open ? 'BULLISH' : nc.close < nc.open ? 'BEARISH' : 'NEUTRAL';
          outcomes.push({ dir: d, ret: (nc.close - entry) / f._atr, hi: (nc.high - entry) / f._atr, lo: (nc.low - entry) / f._atr });
          mfe = Math.max(mfe, (nc.high - entry) / f._atr);
          mae = Math.min(mae, (nc.low - entry) / f._atr);
        }
        if (!outcomes.length) continue;
        const matched = Object.keys(SIM_WEIGHTS).filter(k => k === 'hour' ? Math.abs((curSig.hour||0)-(f.sig.hour||0))<=1 : curSig[k] === f.sig[k]);
        cases.push({
          date, time: f.time, similarityScore: +sim.toFixed(3), matchedConditions: matched,
          nextH1Outcome: outcomes[0] ? outcomes[0].dir : null,
          next2H1Outcome: outcomes[1] ? outcomes[1].dir : null,
          next3H1Outcome: outcomes[2] ? outcomes[2].dir : null,
          nextH1Ret: outcomes[0] ? +outcomes[0].ret.toFixed(3) : null,
          nextH1RangeATR: outcomes[0] ? +(outcomes[0].hi - outcomes[0].lo).toFixed(3) : null,
          mfe: +mfe.toFixed(3), mae: +mae.toFixed(3),
          notes: `${f.session} h${f.hour} ${f.intradayBias.toLowerCase()} ${f.lean !== 'none' ? f.lean : f.structure}`,
        });
      }
    }

    cases.sort((a, b) => b.similarityScore - a.similarityScore);
    const trimmed = cases.slice(0, opts.maxCases);
    const avgSim = trimmed.length ? trimmed.reduce((s, c) => s + c.similarityScore, 0) / trimmed.length : 0;
    const warnings = [];
    if (trimmed.length < 30) warnings.push(`Only ${trimmed.length} similar historical cases — low sample, treat as weak.`);
    if (avgSim < 0.7) warnings.push('Average match quality is moderate — analogues are loose.');
    return {
      similarCases: trimmed, sampleSize: trimmed.length, similarityScore: +avgSim.toFixed(3),
      strongestMatches: trimmed.slice(0, 5), weakestMatches: trimmed.slice(-5).reverse(), warnings,
    };
  }

  // ──────────────────────────────────────────────────────────
  // PART 3 — H1 CANDLE FORECAST
  // ──────────────────────────────────────────────────────────
  function median(arr) { if (!arr.length) return 0; const s = arr.slice().sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

  function generateH1ScenarioForecast(currentScenario, similar, calibration, options) {
    const opts = Object.assign({ minSample: 30, horizon: 1 }, options || {});
    if (!currentScenario || !currentScenario.features) return null;
    const f = currentScenario.features;
    const cases = (similar && similar.similarCases) || [];
    const n = cases.length;
    const nextDt = nextH1Datetime(currentScenario.scenarioDate, f.time);

    const base = {
      forecastId: 'h1fc_' + currentScenario.scenarioDate + '_' + (f.time || '').replace(':', ''),
      datasetId: null, createdAt: new Date().toISOString(), forecastFrame: 'H1',
      forecastFromDatetime: f.datetime, forecastNextDatetime: nextDt, horizon: opts.horizon,
      scenarioSummary: scenarioSentence(currentScenario), similarCaseCount: n,
      topSimilarCases: (similar && similar.strongestMatches) || [],
      currentScenario: { session: f.session, hour: f.hour, intradayBias: f.intradayBias, structure: f.structure, lean: f.lean, sig: f.sig },
    };

    // NO-EDGE guard: too few analogues
    if (n < opts.minSample) {
      return Object.assign(base, {
        bias: 'NEUTRAL', probabilityBullish: null, probabilityBearish: null, probabilityNeutral: null,
        confidence: 'NO_EDGE', expectedRange: null, expectedMFE: null, expectedMAE: null,
        signals: [], warnings: [`Only ${n} similar cases (need ≥ ${opts.minSample}). No statistical edge — informational only.`],
      });
    }

    // direction distribution of the next H1 from analogues
    let bull = 0, bear = 0, neut = 0;
    cases.forEach(c => { if (c.nextH1Outcome === 'BULLISH') bull++; else if (c.nextH1Outcome === 'BEARISH') bear++; else neut++; });
    let pB = bull / n, pBe = bear / n, pN = neut / n;

    // historical feedback calibration — shrink toward base rate when our past
    // H1 calls have been unreliable (NOT machine learning; a feedback weight)
    let calNote = null;
    if (calibration && calibration.totalResolved >= 20 && calibration.directionAccuracy != null) {
      const acc = calibration.directionAccuracy;        // 0..1
      const shrink = clamp((acc - 0.5) / 0.2, 0, 1);     // acc 0.5→0 (full shrink), 0.7+→1 (trust)
      pB = pB * shrink + (1 / 3) * (1 - shrink);
      pBe = pBe * shrink + (1 / 3) * (1 - shrink);
      pN = pN * shrink + (1 / 3) * (1 - shrink);
      calNote = `Adjusted by historical feedback calibration (past H1 direction accuracy ${(acc * 100).toFixed(0)}% over ${calibration.totalResolved} resolved).`;
    }
    const sum = pB + pBe + pN || 1; pB /= sum; pBe /= sum; pN /= sum;

    const edge = Math.abs(pB - pBe);
    let bias = 'NEUTRAL';
    if (edge >= 0.12 && pB > pBe && pB >= 0.45) bias = 'BULLISH';
    else if (edge >= 0.12 && pBe > pB && pBe >= 0.45) bias = 'BEARISH';

    // confidence from sample size, match quality, distribution skew, feedback
    const simQ = (similar && similar.similarityScore) || 0;
    let confScore = 0;
    confScore += n >= 120 ? 2 : n >= 60 ? 1 : 0;
    confScore += simQ >= 0.78 ? 2 : simQ >= 0.7 ? 1 : 0;
    confScore += edge >= 0.25 ? 2 : edge >= 0.15 ? 1 : 0;
    if (calibration && calibration.directionAccuracy != null) confScore += calibration.directionAccuracy >= 0.55 ? 1 : calibration.directionAccuracy < 0.48 ? -1 : 0;
    let confidence = bias === 'NEUTRAL' ? 'LOW' : confScore >= 5 ? 'HIGH' : confScore >= 3 ? 'MEDIUM' : 'LOW';

    // expected range / MFE / MAE from analogues (ATR units → price)
    const atr = f._atr;
    const expRangeATR = median(cases.map(c => c.nextH1RangeATR).filter(v => v != null));
    const expMFE = median(cases.map(c => c.mfe));
    const expMAE = median(cases.map(c => c.mae));
    const expectedRange = { atr: +expRangeATR.toFixed(2), price: +(expRangeATR * atr).toFixed(decimalsFor(f._close)),
      low: +(f._close + expMAE * atr).toFixed(decimalsFor(f._close)), high: +(f._close + expMFE * atr).toFixed(decimalsFor(f._close)) };

    const signals = [
      { name: 'Analogue direction split', value: `${Math.round(pB*100)}% up / ${Math.round(pBe*100)}% dn / ${Math.round(pN*100)}% flat`, n },
      { name: 'Match quality', value: `${Math.round(simQ*100)}% avg similarity`, n },
    ];
    if (f.lean !== 'none') signals.push({ name: 'Structure lean', value: f.lean, n });

    const warnings = [];
    if (expRangeATR > 1.2) warnings.push('Range expectation is wide — use as a statistical scenario only, not a precise level.');
    if (simQ < 0.7) warnings.push('Analogues are loose matches — lower reliability.');
    if (similar && similar.warnings) similar.warnings.forEach(w => warnings.push(w));
    if (calNote) warnings.push(calNote);

    return Object.assign(base, {
      bias,
      probabilityBullish: +pB.toFixed(4), probabilityBearish: +pBe.toFixed(4), probabilityNeutral: +pN.toFixed(4),
      confidence, expectedRange, expectedMFE: +(expMFE * atr).toFixed(decimalsFor(f._close)), expectedMAE: +(expMAE * atr).toFixed(decimalsFor(f._close)),
      expectedMFE_atr: +expMFE.toFixed(2), expectedMAE_atr: +expMAE.toFixed(2),
      signals, warnings, topReason: scenarioSentence(currentScenario),
    });
  }

  function scenarioSentence(s) {
    const f = s.features; if (!f) return '';
    const parts = [];
    parts.push(`${f.session} session (h${f.hour})`);
    if (f.sessionBreak === 'breakUp') parts.push('broke above Asia range');
    else if (f.sessionBreak === 'breakDown') parts.push('broke below Asia range');
    else if (f.sessionBreak === 'rejectUp') parts.push('rejected at Asia high');
    else if (f.sessionBreak === 'rejectDown') parts.push('rejected at Asia low');
    if (f.sweep === 'sweepHigh') parts.push('swept the prior high & reversed');
    else if (f.sweep === 'sweepLow') parts.push('swept the prior low & reversed');
    if (f.vsDailyOpen != null) parts.push(f.vsDailyOpen > 0.1 ? 'above Daily Open' : f.vsDailyOpen < -0.1 ? 'below Daily Open' : 'at Daily Open');
    parts.push(`day is ${f.intradayBias.toLowerCase()}`);
    return parts.join(', ') + '.';
  }

  // next H1 datetime "YYYY-MM-DD HH:MM" (advances hour; rolls date at 24)
  function nextH1Datetime(date, time) {
    const h = parseInt((time || '00:00').slice(0, 2), 10) || 0;
    const m = (time || '00:00').slice(3, 5);
    if (h >= 23) { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10) + ' 00:' + m; }
    return date + ' ' + String(h + 1).padStart(2, '0') + ':' + m;
  }

  // ──────────────────────────────────────────────────────────
  // PART 4 — RESOLUTION + HISTORICAL FEEDBACK CALIBRATION
  // ──────────────────────────────────────────────────────────
  // Resolve saved H1 forecasts against actual H1 candles now present.
  // pendingForecasts: array of saved forecast records (forecastNextDatetime, bias, expectedRange…)
  // h1ByDate: current grouped H1. Returns { resolved:[…], stats:{…} }.
  function resolveH1ScenarioForecasts(pendingForecasts, h1ByDate) {
    const flatByDt = {};
    Object.values(h1ByDate || {}).forEach(seq => seq.forEach(c => { flatByDt[c.datetime || (c.date + ' ' + c.time)] = c; }));
    const resolved = [];
    (pendingForecasts || []).forEach(fc => {
      const actual = flatByDt[fc.forecastNextDatetime];
      if (!actual) return;                                  // not yet available — stay pending
      const actualDir = actual.close > actual.open ? 'BULLISH' : actual.close < actual.open ? 'BEARISH' : 'NEUTRAL';
      const actualRange = actual.high - actual.low;
      const predictedRange = fc.expectedRange ? fc.expectedRange.price : null;
      const correctDirection = fc.bias !== 'NEUTRAL' ? (fc.bias === actualDir) : null;
      const entry = fc.currentScenario && fc.fromClose != null ? fc.fromClose : actual.open;
      const mfeHit = fc.expectedMFE != null ? (actual.high - entry) >= fc.expectedMFE * 0.8 : null;
      const maeExceeded = fc.expectedMAE != null ? (actual.low - entry) <= fc.expectedMAE * 1.2 : null;
      resolved.push({
        forecastId: fc.forecastId, forecastNextDatetime: fc.forecastNextDatetime,
        predictedBias: fc.bias, actualDirection: actualDir,
        predictedRange, actualRange: +actualRange.toFixed(decimalsFor(actualRange)),
        correctDirection, rangeError: predictedRange != null ? +Math.abs(predictedRange - actualRange).toFixed(decimalsFor(actualRange)) : null,
        mfeHit, maeExceeded, confidence: fc.confidence, scenarioKey: scenarioKey(fc),
        resolvedAt: new Date().toISOString(),
      });
    });
    return { resolved, stats: computeFeedbackStats(resolved) };
  }

  function scenarioKey(fc) {
    const s = fc.currentScenario || {}; return `${s.session || '?'}|${s.intradayBias || '?'}|${s.lean || s.structure || '?'}`;
  }

  // Aggregate resolved predictions into performance stats (feedback calibration)
  function computeFeedbackStats(resolvedList, priorResolved) {
    const all = (priorResolved || []).concat(resolvedList || []);
    const directional = all.filter(r => r.correctDirection !== null);
    const tot = directional.length;
    const correct = directional.filter(r => r.correctDirection === true).length;
    const bullPreds = directional.filter(r => r.predictedBias === 'BULLISH');
    const bearPreds = directional.filter(r => r.predictedBias === 'BEARISH');
    const rangeErrs = all.map(r => r.rangeError).filter(v => v != null);
    const byScenario = {};
    directional.forEach(r => { const k = r.scenarioKey || '?'; (byScenario[k] = byScenario[k] || { n: 0, c: 0 }); byScenario[k].n++; if (r.correctDirection) byScenario[k].c++; });
    const scen = Object.entries(byScenario).filter(([, v]) => v.n >= 5).map(([k, v]) => ({ key: k, n: v.n, accuracy: +(v.c / v.n).toFixed(3) }));
    scen.sort((a, b) => b.accuracy - a.accuracy);
    const warnings = [];
    if (tot < 20) warnings.push(`Only ${tot} resolved H1 predictions — feedback calibration is still warming up.`);
    if (tot >= 20 && correct / tot < 0.5) warnings.push('Resolved H1 direction accuracy is below 50% — confidence is being shrunk toward no-edge.');
    return {
      totalResolved: tot,
      directionAccuracy: tot ? +(correct / tot).toFixed(3) : null,
      bullishAccuracy: bullPreds.length ? +(bullPreds.filter(r => r.correctDirection).length / bullPreds.length).toFixed(3) : null,
      bearishAccuracy: bearPreds.length ? +(bearPreds.filter(r => r.correctDirection).length / bearPreds.length).toFixed(3) : null,
      neutralQuality: null,
      averageRangeError: rangeErrs.length ? +(rangeErrs.reduce((a, b) => a + b, 0) / rangeErrs.length).toFixed(5) : null,
      averageMFE: null, averageMAE: null,
      bestScenarioTypes: scen.slice(0, 3), worstScenarioTypes: scen.slice(-3).reverse(),
      warnings, updatedAt: new Date().toISOString(),
    };
  }

  window.H1Scenario = {
    extractH1Features, groupByDate, dailyContextFor,
    detectCurrentH1Scenario, findSimilarH1Scenarios, generateH1ScenarioForecast,
    resolveH1ScenarioForecasts, computeFeedbackStats, nextH1Datetime, fmt,
  };
  console.log('[H1Scenario] Phase 7.7 engine loaded');
})();
