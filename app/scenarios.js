// ============================================================
// ALKHAL227 — Scenario, Classification & Path Engine (Phase 8)
// © ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
// ============================================================
//
// Turns the weighted daily bias into actionable structure:
//   • Key levels (PDH/PDL/PDMid · swing · BOS/CHOCH · sessions · ATR)
//   • 3 probability-weighted scenarios (sum to 100%), each with an
//     entry zone, target ladder, invalidation level and conditional
//     follow-up checkpoints (continue / add / manage / fail).
//   • A chart classification (Trend / Pullback / Range / Reversal /
//     Breakout) derived from the scenarios + bias percentages.
//   • A next-day CLOSE prediction (zone + most-likely price + which
//     third of the range + expected % move).
//   • An HOURLY view: session-by-session path (Asia→London→NY),
//     where/when the day high & low tend to form, next-H1 read, and
//     intraday entry refinement against live session levels.
//
// Pure OHLC + datetime. Everything degrades gracefully without H1.
// ============================================================

(function () {
  'use strict';

  // ── small math helpers ──────────────────────────────────────
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function erf(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return x >= 0 ? y : -y;
  }
  const normCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));

  // Largest-remainder rounding so a set of fractions becomes integers summing to total
  function roundToSum(fractions, total) {
    const raw = fractions.map(f => f * total);
    const floor = raw.map(Math.floor);
    let rem = total - floor.reduce((a, b) => a + b, 0);
    const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
    const out = floor.slice();
    for (let k = 0; k < order.length && rem > 0; k++) { out[order[k].i]++; rem--; }
    return out;
  }

  function decimalsFor(price) {
    const p = Math.abs(price);
    if (p >= 1000) return 1; if (p >= 100) return 2; if (p >= 10) return 3; if (p >= 1) return 4; return 5;
  }
  function fmt(price) {
    if (price == null || !isFinite(price)) return '—';
    return (+price).toFixed(decimalsFor(price));
  }

  // ── SESSION LEVELS for one day's H1 candles ─────────────────
  function sessionLevels(h1, config) {
    const A = window.Analysis;
    if (!A || !h1 || !h1.length) return null;
    const cfg = config || A.DEFAULT_SESSION_CONFIG;
    const names = Object.keys(cfg);
    const out = {};
    names.forEach(name => {
      const inS = h1.filter(c => A.sessionForHour(A.hourOf(c), cfg) === name)
                    .sort((a, b) => (a.datetime || a.time || '').localeCompare(b.datetime || b.time || ''));
      if (!inS.length) { out[name] = null; return; }
      const high = Math.max(...inS.map(c => c.high));
      const low = Math.min(...inS.map(c => c.low));
      out[name] = {
        open: inS[0].open, close: inS[inS.length - 1].close, high, low,
        direction: inS[inS.length - 1].close > inS[0].open ? 'BULLISH' : inS[inS.length - 1].close < inS[0].open ? 'BEARISH' : 'NEUTRAL',
        candleCount: inS.length,
      };
    });
    return out;
  }

  // ── KEY LEVELS ──────────────────────────────────────────────
  // "Reference day" = last completed daily candle (tomorrow's previous day).
  function computeKeyLevels(candles, hourlyByDate, analyses) {
    if (!candles || candles.length < 2) return null;
    const n = candles.length;
    const ref = candles[n - 1];                 // previous-day reference
    const atr = (analyses && analyses.candleRatios && analyses.candleRatios.avgRange)
      ? analyses.candleRatios.avgRange : (ref.high - ref.low) || 1;

    const pdh = ref.high, pdl = ref.low, pdMid = (ref.high + ref.low) / 2;
    const prevClose = ref.close, prevOpen = ref.open;
    const refRange = ref.high - ref.low || atr;
    const refClosePos = clamp((ref.close - ref.low) / refRange, 0, 1);

    // 5-bar fractal swings over a recent window
    const win = candles.slice(Math.max(0, n - 90));
    let swingHigh = null, swingLow = null, swingHighDate = null, swingLowDate = null;
    for (let i = win.length - 3; i >= 2; i--) {
      const c = win[i];
      if (swingHigh == null && c.high > win[i - 1].high && c.high > win[i - 2].high && c.high > win[i + 1].high && c.high > win[i + 2].high) {
        swingHigh = c.high; swingHighDate = c.date;
      }
      if (swingLow == null && c.low < win[i - 1].low && c.low < win[i - 2].low && c.low < win[i + 1].low && c.low < win[i + 2].low) {
        swingLow = c.low; swingLowDate = c.date;
      }
      if (swingHigh != null && swingLow != null) break;
    }

    // Structure: BOS (close beyond last swing high) / CHOCH (close below last swing low)
    let bos = false, choch = false;
    if (swingHigh != null && ref.close > swingHigh) bos = true;
    if (swingLow != null && ref.close < swingLow) choch = true;

    // Recent micro-trend over last 5 closes
    const tail = candles.slice(Math.max(0, n - 6));
    let upDays = 0, downDays = 0;
    for (let i = 1; i < tail.length; i++) { if (tail[i].close > tail[i - 1].close) upDays++; else if (tail[i].close < tail[i - 1].close) downDays++; }
    const microTrend = upDays - downDays >= 2 ? 'UP' : downDays - upDays >= 2 ? 'DOWN' : 'FLAT';

    // consecutive same-direction candle run ending at ref
    let run = 0, runDir = 0;
    for (let i = n - 1; i >= 0; i--) {
      const up = candles[i].close > candles[i].open, dn = candles[i].close < candles[i].open;
      if (i === n - 1) { runDir = up ? 1 : dn ? -1 : 0; if (runDir === 0) break; run = 1; }
      else { const d = up ? 1 : dn ? -1 : 0; if (d === runDir && d !== 0) run++; else break; }
    }

    // Sessions from the most recent H1 day that is reasonably complete
    let sessions = null, sessionDate = null;
    if (hourlyByDate) {
      const dates = Object.keys(hourlyByDate).sort();
      for (let i = dates.length - 1; i >= 0; i--) {
        const h1 = hourlyByDate[dates[i]];
        if (h1 && h1.length >= 4) { sessions = sessionLevels(h1, analyses && analyses.sessionStats ? analyses.sessionStats.config : null); sessionDate = dates[i]; break; }
      }
    }

    return {
      refDate: ref.date, refOpen: prevOpen, refClose: prevClose, refRange, refClosePos,
      pdh, pdl, pdMid, prevClose, atr,
      swingHigh, swingLow, swingHighDate, swingLowDate,
      bos, choch, microTrend, run, runDir,
      lastBullish: ref.close > ref.open,
      sessions, sessionDate,
      // ATR projections from the reference close
      projUp1: prevClose + atr, projUp15: prevClose + atr * 1.5, projUpHalf: prevClose + atr * 0.5,
      projDn1: prevClose - atr, projDn15: prevClose - atr * 1.5, projDnHalf: prevClose - atr * 0.5,
    };
  }

  // ── helper: build a follow-up checkpoint at a level ─────────
  function followUp(dir, level, levelName, nextName) {
    const up = dir === 'BULLISH';
    return {
      at: level, atLabel: levelName,
      continue: `H1 closes ${up ? 'above' : 'below'} ${fmt(level)} → hold the trade, extend toward ${nextName}.`,
      add: `Clean ${up ? 'breakout-retest hold' : 'breakdown-retest hold'} of ${fmt(level)} → optional add, stop under the retest ${up ? 'low' : 'high'}.`,
      manage: `Reached with strong momentum → trail stop to breakeven / last H1 ${up ? 'low' : 'high'}.`,
      fail: `Tags ${fmt(level)} then M5/H1 closes back ${up ? 'below' : 'above'} it → failed break. Do not add; consider exit or a ${up ? 'reversal short' : 'reversal long'}.`,
    };
  }

  // ── SCENARIOS ───────────────────────────────────────────────
  function buildScenarios(fc, analyses, candles, L) {
    if (!fc || !L) return [];
    const pB = fc.probabilityBullish != null ? fc.probabilityBullish : 0.34;
    const pBe = fc.probabilityBearish != null ? fc.probabilityBearish : 0.33;
    const pN = fc.probabilityNeutral != null ? fc.probabilityNeutral : 0.33;
    const pcts = roundToSum([pB, pBe, pN], 100);

    const atr = L.atr;
    const close = L.prevClose;
    // counter-trend directional read ⇒ name a directional scenario a "reversal"
    const bullIsReversal = L.microTrend === 'DOWN' || (L.choch && !L.bos);
    const bearIsReversal = L.microTrend === 'UP' || (L.bos && !L.choch);

    // ---- Bullish scenario ----
    const bullSupLow = Math.min(L.pdMid, L.swingLow != null ? Math.max(L.swingLow, L.pdl) : L.pdMid);
    const bullEntryLow = Math.min(L.pdMid, L.pdl + (L.pdh - L.pdl) * 0.25);
    const bullTargets = [
      { price: L.pdh, label: 'PDH' },
      { price: L.swingHigh != null && L.swingHigh > L.pdh ? L.swingHigh : L.projUp1, label: L.swingHigh != null && L.swingHigh > L.pdh ? 'Swing High' : '+1 ATR' },
      { price: L.projUp15, label: '+1.5 ATR' },
    ];
    const bull = {
      key: 'bull', direction: 'BULLISH',
      name: bullIsReversal ? 'Bullish reversal' : 'Bullish continuation',
      type: bullIsReversal ? 'REVERSAL' : 'CONTINUATION',
      prob: pcts[0],
      entry: {
        zone: [Math.min(bullEntryLow, close), L.pdMid > close ? L.pdMid : close],
        label: `Buy the dip into ${fmt(Math.min(bullEntryLow, close))}–${fmt(Math.max(L.pdMid, close))} (PDMid / prior support), or buy a confirmed H1 break-&-hold of ${fmt(L.pdh)} (PDH).`,
        trigger: L.pdh,
      },
      targets: bullTargets,
      invalidation: { price: L.swingLow != null ? Math.min(L.swingLow, L.pdl) : L.pdl, label: 'H1 close below ' + (L.swingLow != null && L.swingLow < L.pdl ? 'swing low' : 'PDL') },
      followUps: [
        followUp('BULLISH', bullTargets[0].price, bullTargets[0].label, bullTargets[1].label),
        followUp('BULLISH', bullTargets[1].price, bullTargets[1].label, bullTargets[2].label),
      ],
    };

    // ---- Bearish scenario ----
    const bearEntryHigh = Math.max(L.pdMid, L.pdh - (L.pdh - L.pdl) * 0.25);
    const bearTargets = [
      { price: L.pdl, label: 'PDL' },
      { price: L.swingLow != null && L.swingLow < L.pdl ? L.swingLow : L.projDn1, label: L.swingLow != null && L.swingLow < L.pdl ? 'Swing Low' : '−1 ATR' },
      { price: L.projDn15, label: '−1.5 ATR' },
    ];
    const bear = {
      key: 'bear', direction: 'BEARISH',
      name: bearIsReversal ? 'Bearish reversal' : 'Bearish continuation',
      type: bearIsReversal ? 'REVERSAL' : 'CONTINUATION',
      prob: pcts[1],
      entry: {
        zone: [L.pdMid < close ? L.pdMid : close, Math.max(bearEntryHigh, close)],
        label: `Sell the rally into ${fmt(Math.min(L.pdMid, close))}–${fmt(Math.max(bearEntryHigh, close))} (PDMid / prior resistance), or sell a confirmed H1 break-&-hold of ${fmt(L.pdl)} (PDL).`,
        trigger: L.pdl,
      },
      targets: bearTargets,
      invalidation: { price: L.swingHigh != null ? Math.max(L.swingHigh, L.pdh) : L.pdh, label: 'H1 close above ' + (L.swingHigh != null && L.swingHigh > L.pdh ? 'swing high' : 'PDH') },
      followUps: [
        followUp('BEARISH', bearTargets[0].price, bearTargets[0].label, bearTargets[1].label),
        followUp('BEARISH', bearTargets[1].price, bearTargets[1].label, bearTargets[2].label),
      ],
    };

    // ---- Range / balance scenario ----
    const range = {
      key: 'range', direction: 'NEUTRAL', name: 'Range / balance', type: 'RANGE',
      prob: pcts[2],
      entry: {
        zone: [L.pdl, L.pdh],
        label: `Fade the edges: sell into ${fmt(L.pdh)} (PDH), buy into ${fmt(L.pdl)} (PDL). Skip the middle.`,
        trigger: null,
      },
      targets: [{ price: L.pdMid, label: 'PDMid (mean)' }, { price: L.pdh, label: 'PDH (top)' }, { price: L.pdl, label: 'PDL (bottom)' }],
      invalidation: { price: null, label: `H1 close & hold beyond PDH/PDL (${fmt(L.pdl)}–${fmt(L.pdh)}) → range broken, switch to the breakout side.` },
      followUps: [{
        at: L.pdh, atLabel: 'Range edge',
        continue: `Rejection wick at the edge → rotation back toward PDMid ${fmt(L.pdMid)}.`,
        add: 'Second touch that holds → add toward the opposite edge.',
        manage: 'Take partials at PDMid; range trades pay at the mean.',
        fail: `Two H1 closes beyond the edge → range is breaking; stand aside or flip to the breakout scenario.`,
      }],
    };

    // order by probability, keep stable directional ordering for ties
    return [bull, bear, range].sort((a, b) => b.prob - a.prob);
  }

  // ── CHART CLASSIFICATION ────────────────────────────────────
  // Taxonomy: TREND_UP · TREND_DOWN · PULLBACK_UP · PULLBACK_DOWN ·
  //           RANGE · REVERSAL_UP · REVERSAL_DOWN · BREAKOUT_PENDING
  function classifyChart(fc, scenarios, analyses, L, candles) {
    if (!fc || !L) return null;
    const pB = Math.round((fc.probabilityBullish || 0) * 100);
    const pBe = Math.round((fc.probabilityBearish || 0) * 100);
    const pN = Math.round((fc.probabilityNeutral || 0) * 100);
    const edge = pB - pBe;
    const conf = fc.confidence || 'LOW';
    const top = scenarios && scenarios.length ? scenarios[0] : null;

    // structural read
    const n = candles.length;
    const ref = candles[n - 1], prev = candles[n - 2] || ref;
    const insideBar = ref.high <= prev.high && ref.low >= prev.low;
    const outsideBar = ref.high > prev.high && ref.low < prev.low;
    const narrow = L.refRange < L.atr * 0.7;
    const isReversalRead = (top && top.type === 'REVERSAL');

    let code, label, color, blurb;
    const STRONG = conf === 'HIGH' && Math.abs(edge) >= 14;
    const MILD = Math.abs(edge) >= 6;

    if (fc.bias === 'NEUTRAL' || (Math.abs(edge) < 6 && !insideBar && !narrow)) {
      code = 'RANGE'; label = 'Range / Balance'; color = '#9CA3AF';
      blurb = 'No directional edge — price is balancing. Trade the range edges (PDH/PDL) and fade extremes; avoid the middle.';
    } else if ((insideBar || narrow) && Math.abs(edge) < 12) {
      code = 'BREAKOUT_PENDING'; label = 'Breakout Pending'; color = '#F59E0B';
      blurb = `Compression (${insideBar ? 'inside bar' : 'narrow range'}). Energy is coiling — wait for an H1 break-&-hold of PDH/PDL, then trade the expansion in that direction.`;
    } else if (edge > 0) {
      if (isReversalRead) { code = 'REVERSAL_UP'; label = 'Bullish Reversal'; color = '#10B981'; blurb = `Counter-trend turn higher: recent structure was down but the weighted edge has flipped bullish (${pB}% vs ${pBe}%). Favour longs from swept lows / PDL back toward PDMid–PDH.`; }
      else if (STRONG) { code = 'TREND_UP'; label = 'Trend Up — Expansion'; color = '#10B981'; blurb = `Strong bullish edge (${pB}% vs ${pBe}%, ${conf} confidence). Favour breakout-continuation longs above PDH; buy dips into PDMid.`; }
      else { code = 'PULLBACK_UP'; label = MILD ? 'Bullish Continuation' : 'Lean Bullish'; color = '#34D399'; blurb = `Bullish lean (${pB}% vs ${pBe}%). Prefer buying pullbacks into PDMid/support over chasing; confirm with an H1 hold.`; }
    } else {
      if (isReversalRead) { code = 'REVERSAL_DOWN'; label = 'Bearish Reversal'; color = '#EF4444'; blurb = `Counter-trend turn lower: recent structure was up but the weighted edge has flipped bearish (${pBe}% vs ${pB}%). Favour shorts from swept highs / PDH back toward PDMid–PDL.`; }
      else if (STRONG) { code = 'TREND_DOWN'; label = 'Trend Down — Expansion'; color = '#EF4444'; blurb = `Strong bearish edge (${pBe}% vs ${pB}%, ${conf} confidence). Favour breakdown-continuation shorts below PDL; sell rallies into PDMid.`; }
      else { code = 'PULLBACK_DOWN'; label = MILD ? 'Bearish Continuation' : 'Lean Bearish'; color = '#F87171'; blurb = `Bearish lean (${pBe}% vs ${pB}%). Prefer selling rallies into PDMid/resistance over chasing; confirm with an H1 hold.`; }
    }

    const strength = STRONG ? 'STRONG' : MILD ? 'MODERATE' : 'WEAK';
    return {
      code, label, color, strength, blurb,
      pB, pBe, pN, edge,
      structure: insideBar ? 'Inside bar' : outsideBar ? 'Outside bar' : narrow ? 'Narrow range' : L.bos ? 'BOS (break of structure)' : L.choch ? 'CHOCH (change of character)' : L.microTrend === 'UP' ? 'Higher closes' : L.microTrend === 'DOWN' ? 'Lower closes' : 'Mixed',
    };
  }

  // ── NEXT-DAY CLOSE PREDICTION ───────────────────────────────
  function predictNextClose(fc, analyses, candles, L) {
    if (!fc || !L) return null;
    const pB = fc.probabilityBullish || 0, pBe = fc.probabilityBearish || 0;
    const edge = pB - pBe;                                   // −1..1
    const atr = L.atr, close = L.prevClose;
    const conf = fc.confidence || 'LOW';

    // mean close position within the next day's expected range (ATR-wide)
    const meanPos = clamp(0.5 + edge * 0.34, 0.10, 0.90);   // 0=low, 1=high
    const expectedClose = close + (meanPos - 0.5) * atr;
    const movePct = ((expectedClose - close) / close) * 100;

    // uncertainty band — tighter when confident
    const spread = atr * (conf === 'HIGH' ? 0.45 : conf === 'MEDIUM' ? 0.6 : conf === 'NEUTRAL' ? 0.85 : 0.75);
    const zone = [expectedClose - spread, expectedClose + spread];

    // probability the close lands in each third of the day range (normal approx)
    const sd = 0.24;
    const pLower = normCdf((1 / 3 - meanPos) / sd);
    const pUpper = 1 - normCdf((2 / 3 - meanPos) / sd);
    const thirdsRaw = [pUpper, 1 - pUpper - pLower, pLower];  // upper, middle, lower
    const thirds = roundToSum(thirdsRaw.map(v => clamp(v, 0, 1)), 100);

    const dir = movePct > 0.03 ? 'higher' : movePct < -0.03 ? 'lower' : 'flat';
    return {
      expectedClose, mostLikely: expectedClose, zone,
      movePct, direction: dir, refClose: close,
      thirds: { upper: thirds[0], middle: thirds[1], lower: thirds[2] },
      meanPos,
      note: `Most-likely close ≈ ${fmt(expectedClose)} (${movePct >= 0 ? '+' : ''}${movePct.toFixed(2)}% vs ${fmt(close)}), inside ${fmt(zone[0])}–${fmt(zone[1])}. ${thirds[0]}% upper / ${thirds[1]}% middle / ${thirds[2]}% lower third of the day's range.`,
    };
  }

  // ── HOURLY VIEW (short-term) ─────────────────────────────────
  function buildHourlyView(fc, analyses, candles, L, hourlyByDate, m5Micro) {
    const A = window.Analysis;
    const ss = analyses ? analyses.sessionStats : null;
    const hl = analyses ? analyses.hourlyHighLow : null;
    const hasH1 = !!(ss && ss.validDays);
    const biasDir = fc ? fc.bias : 'NEUTRAL';

    // session path: per session direction tendency + continuation relationships
    const path = [];
    if (hasH1 && ss.sessionDirection) {
      const rel = ss.relationships || {};
      ss.sessionDirection.forEach(sd => {
        let lean = sd.bullPct >= sd.bearPct ? 'BULLISH' : 'BEARISH';
        let leanPct = Math.max(sd.bullPct, sd.bearPct);
        let note = '';
        if (sd.session === 'London' && rel.asiaBullLondonBull) note = `Asia→London bull continuation ${rel.asiaBullLondonBull.pct}% · London breaks Asia high ${rel.londonBreaksAsiaHigh ? rel.londonBreaksAsiaHigh.pct : '—'}%`;
        if (sd.session === 'NewYork' && rel.londonBullNYBull) note = `London→NY bull continuation ${rel.londonBullNYBull.pct}%`;
        path.push({ session: sd.session, lean, leanPct, days: sd.days, note });
      });
    }

    // where / when the day high & low form
    const formation = hl && hl.summary ? {
      highHour: hl.summary.mostCommonHighHour, lowHour: hl.summary.mostCommonLowHour,
      highSession: hl.summary.mostCommonHighSession, lowSession: hl.summary.mostCommonLowSession,
      validDays: hl.validDays || 0,
    } : null;

    // intraday entries against the latest live session levels
    const entries = [];
    if (L && L.sessions) {
      const s = L.sessions;
      const dirUp = biasDir === 'BULLISH';
      const dirDn = biasDir === 'BEARISH';
      if (s.Asia) {
        if (dirUp) entries.push({ label: 'First target = Asia High', level: s.Asia.high, note: `Long bias: first objective ${fmt(s.Asia.high)}. H1 close above → extend to London high / +0.5 ATR. Tag-then-reject (M5 back below) → failed break, stand down.` });
        if (dirDn) entries.push({ label: 'First target = Asia Low', level: s.Asia.low, note: `Short bias: first objective ${fmt(s.Asia.low)}. H1 close below → extend to London low / −0.5 ATR. Tag-then-reclaim → failed break, stand down.` });
        if (!dirUp && !dirDn) entries.push({ label: 'Asia range edges', level: s.Asia.high, note: `Neutral: fade ${fmt(s.Asia.low)}–${fmt(s.Asia.high)} (Asia range) until London picks a side.` });
      }
      if (s.London && (dirUp || dirDn)) {
        entries.push({ label: dirUp ? 'Continuation = London High' : 'Continuation = London Low', level: dirUp ? s.London.high : s.London.low, note: dirUp ? `Hold above London high ${fmt(s.London.high)} into NY → trend day risk up.` : `Hold below London low ${fmt(s.London.low)} into NY → trend day risk down.` });
      }
    }

    // next-H1 read (descriptive momentum lean)
    let nextH1 = null;
    if (hasH1 && L && L.sessions) {
      const latest = L.sessions.NewYork || L.sessions.London || L.sessions.Asia;
      if (latest) {
        nextH1 = { lean: biasDir === 'NEUTRAL' ? latest.direction : biasDir, note: `Last live session (${L.sessionDate}) closed ${latest.direction}. Daily bias ${biasDir}. Treat the first H1 of the next session as confirmation — trade with it only on a close in the bias direction.` };
      }
    }

    return {
      hasH1, biasDir, path, formation, entries, nextH1,
      sessionDate: L ? L.sessionDate : null,
      sessions: L ? L.sessions : null,
      m5: m5Micro || null,
    };
  }

  // ── M5 MICROSTRUCTURE (Phase 9) ─────────────────────────────
  // Studies each H1 candle through its 5-minute sub-candles: where in the
  // hour the extreme prints, and how front-loaded the move is. Practical
  // for entry timing & confirmation ("wait out the first 20m sweep").
  function computeM5Microstructure(m5ByDate, hourlyByDate) {
    const dates = Object.keys(m5ByDate || {}).sort();
    if (!dates.length) return null;
    const recent = dates.slice(-40);
    let n = 0, highMinSum = 0, lowMinSum = 0, earlyExtreme = 0, firstHalfImpulse = 0;
    const minuteOfDayHigh = {};   // hour -> [minutes] when that hour set its high
    for (const date of recent) {
      const m5 = m5ByDate[date];
      if (!m5 || m5.length < 3) continue;
      const byHour = {};
      m5.forEach(c => { const h = (c.time || '00:00').slice(0, 2); (byHour[h] = byHour[h] || []).push(c); });
      Object.entries(byHour).forEach(([hh, arr]) => {
        if (arr.length < 3) return;
        arr.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
        const hi = Math.max(...arr.map(c => c.high)), lo = Math.min(...arr.map(c => c.low));
        const hiC = arr.find(c => c.high === hi), loC = arr.find(c => c.low === lo);
        const hiMin = parseInt((hiC.time || '00:00').slice(3, 5), 10) || 0;
        const loMin = parseInt((loC.time || '00:00').slice(3, 5), 10) || 0;
        n++; highMinSum += hiMin; lowMinSum += loMin;
        if (Math.min(hiMin, loMin) <= 20) earlyExtreme++;
        const mid = Math.floor(arr.length / 2);
        const fh = arr.slice(0, mid), full = (hi - lo) || 1;
        const fhRange = Math.max(...fh.map(c => c.high)) - Math.min(...fh.map(c => c.low));
        firstHalfImpulse += fhRange / full;
        (minuteOfDayHigh[hh] = minuteOfDayHigh[hh] || []).push(hiMin);
      });
    }
    if (!n) return null;
    return {
      days: recent.length, hoursAnalyzed: n,
      avgHighMinute: Math.round(highMinSum / n),
      avgLowMinute: Math.round(lowMinSum / n),
      earlyExtremePct: Math.round(earlyExtreme / n * 100),
      firstHalfImpulsePct: Math.round(firstHalfImpulse / n * 100),
    };
  }

  // ── MASTER BUILD ────────────────────────────────────────────
  function buildScenarioPack(fc, analyses, candles, hourlyByDate, m5Micro) {
    if (!fc || !candles || candles.length < 2) return null;
    const levels = computeKeyLevels(candles, hourlyByDate, analyses);
    if (!levels) return null;
    const scenarios = buildScenarios(fc, analyses, candles, levels);
    const classification = classifyChart(fc, scenarios, analyses, levels, candles);
    const closePrediction = predictNextClose(fc, analyses, candles, levels);
    const hourly = buildHourlyView(fc, analyses, candles, levels, hourlyByDate, m5Micro || null);
    return { levels, scenarios, classification, closePrediction, hourly, m5Micro: m5Micro || null, fmt, forecastForDate: fc.forecastForDate };
  }

  window.Scenarios = {
    buildScenarioPack, computeKeyLevels, buildScenarios,
    classifyChart, predictNextClose, buildHourlyView,
    computeM5Microstructure, sessionLevels, fmt,
  };

  console.log('[Scenarios] Phase 8 engine loaded');
})();
