// ============================================================
// ALKHAL227 — Direct Daily Outcome Studies (V2.8)
// 100 direct condition → daily-outcome studies.
// OHLC + Datetime derived features ONLY. No news / volume /
// sentiment / order-flow / options / external data.
// © ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
// ============================================================
//
// Each study is a measurable rule: a CONDITION detected using only
// candles up to and including day i, whose OUTCOME is measured strictly
// AFTER i (next day / 3-day / rest-of-week) — except "sameday" studies,
// which are same-candle conditionals (broke PDH today → closed bullish
// today) and are therefore NOT eligible as forward signals.
//
// Anti-leakage: the forecast never sees the candle being predicted.
// Every forward study measures its outcome on a strictly later index.
// ============================================================
(function () {
'use strict';

const NEUTRAL_TOL = 0.0005;     // |close-open|/range below this ⇒ NEUTRAL day
const MIN_SAMPLE  = 20;         // n ≥ 20 required; n ≥ 50 preferred
const DIRECT_PRIORITY_MULT = 0.85; // medium starting multiplier until proven by OOS

const clamp01 = (x) => Math.max(0, Math.min(1, x));

// ── FEATURE / DERIVATIVE LAYER (OHLC + Datetime only) ────────
function augment(daily) {
  const A = daily.slice().sort((a, b) => a.date.localeCompare(b.date)).map(c => ({
    date: c.date, open: +c.open, high: +c.high, low: +c.low, close: +c.close,
  }));
  const n = A.length;

  for (let i = 0; i < n; i++) {
    const c = A[i];
    const rng = (c.high - c.low) || 1e-9;
    c.o = c.open; c.h = c.high; c.l = c.low; c.c = c.close;
    c.range = c.high - c.low;
    const diff = c.close - c.open;
    c.dir = Math.abs(diff) / rng < NEUTRAL_TOL ? 0 : (diff > 0 ? 1 : -1);
    c.bodyRatio = Math.abs(diff) / rng;
    c.upWR = (c.high - Math.max(c.open, c.close)) / rng;
    c.loWR = (Math.min(c.open, c.close) - c.low) / rng;
    c.closePos = (c.close - c.low) / rng;
    const prev = i > 0 ? A[i - 1] : null;
    c.pdh = prev ? prev.high : null;
    c.pdl = prev ? prev.low : null;
    c.pdc = prev ? prev.close : null;
    c.gapUp = prev ? c.open > prev.close : false;
    c.gapDn = prev ? c.open < prev.close : false;
    c.inside = prev ? (c.high <= prev.high && c.low >= prev.low) : false;
    c.outside = prev ? (c.high >= prev.high && c.low <= prev.low) : false;
    const d = new Date(c.date + 'T00:00:00Z');
    c.dow = d.getUTCDay();               // 0=Sun … 5=Fri
    const sh = (c.dow + 6) % 7;
    const mon = new Date(d); mon.setUTCDate(d.getUTCDate() - sh);
    c.weekKey = mon.toISOString().slice(0, 10);
  }

  // ATR20 (mean True Range) — no look-ahead
  const tr = [];
  for (let i = 0; i < n; i++) {
    if (i === 0) tr.push(A[i].range);
    else tr.push(Math.max(A[i].high - A[i].low, Math.abs(A[i].high - A[i - 1].close), Math.abs(A[i].low - A[i - 1].close)));
  }
  for (let i = 0; i < n; i++) {
    if (i < 19) { A[i].atr = null; }
    else { let s = 0; for (let j = i - 19; j <= i; j++) s += tr[j]; A[i].atr = s / 20; }
    A[i].rangeATR = A[i].atr ? A[i].range / A[i].atr : null;
  }
  for (let i = 0; i < n; i++) {
    A[i].atrRising = (i > 0 && A[i].atr != null && A[i - 1].atr != null) ? A[i].atr > A[i - 1].atr : false;
  }

  // Consecutive up / down streaks ending at i (inclusive)
  for (let i = 0; i < n; i++) {
    let up = 0, dn = 0;
    for (let j = i; j >= 0; j--) { if (A[j].dir === 1) up++; else break; }
    for (let j = i; j >= 0; j--) { if (A[j].dir === -1) dn++; else break; }
    A[i].upStreak = up; A[i].downStreak = dn;
  }

  // Running week high / low (up to & including i — known at day i's close)
  let curKey = null, hi = -Infinity, lo = Infinity;
  for (let i = 0; i < n; i++) {
    if (A[i].weekKey !== curKey) { curKey = A[i].weekKey; hi = -Infinity; lo = Infinity; }
    hi = Math.max(hi, A[i].high); lo = Math.min(lo, A[i].low);
    A[i].weekHi = hi; A[i].weekLo = lo;
  }

  // 10-day range rank + range compression (lookback only)
  for (let i = 0; i < n; i++) {
    const start = Math.max(0, i - 9);
    let mn = Infinity, mx = -Infinity;
    for (let j = start; j <= i; j++) { mn = Math.min(mn, A[j].range); mx = Math.max(mx, A[j].range); }
    A[i].smallest10 = i >= 9 && A[i].range <= mn + 1e-9;
    A[i].largest10 = i >= 9 && A[i].range >= mx - 1e-9;
    A[i].compress3 = i >= 2 && A[i].atr != null && A[i].range < A[i].atr && A[i - 1].range < A[i - 1].atr && A[i - 2].range < A[i - 2].atr;
    A[i].compress5 = i >= 4 && A[i].atr != null && [0, 1, 2, 3, 4].every(k => A[i - k].atr != null && A[i - k].range < A[i - k].atr);
  }
  return A;
}

function lastIdxSameWeek(A, i) {
  let j = -1;
  for (let k = i + 1; k < A.length && A[k].weekKey === A[i].weekKey; k++) j = k;
  return j;
}

// ── STUDY REGISTRY (100) ─────────────────────────────────────
const STUDIES = [];
let _n = 0;
// horizon: 'next' | '3day' | 'week' | 'sameday'
// forecastUsability classifies how a study may be used in a forecast:
//   forward       — plain next-day directional prediction
//   monday        — Thu/Fri conditions measuring the Monday outcome
//   multi_day     — 3-day / end-of-week outcomes
//   same_day      — same-candle conditional (e.g. broke PDH → same-day close)
//   intraday_only — same-day but only actionable live intraday (needs H1 path)
//   report_only   — measured for the report but never fed to the forecast
// Forward-eligible = forward | monday | multi_day. ONLY these influence the
// next-day forecast; same_day / intraday_only are context, not tomorrow's vote.
function usabilityOf(name, horizon, reqTF) {
  if (horizon === 'sameday') return /H1/.test(reqTF || '') ? 'intraday_only' : 'same_day';
  if (horizon === 'week' || horizon === '3day') return 'multi_day';
  if (/→\s*(Next\s+)?Monday/.test(name)) return 'monday';
  return 'forward';
}
function S(name, family, category, horizon, reqTF, condition, cond) {
  _n++;
  const forecastUsability = usabilityOf(name, horizon, reqTF);
  const forwardEligible = forecastUsability === 'forward' || forecastUsability === 'monday' || forecastUsability === 'multi_day';
  STUDIES.push({
    id: 'D' + _n, num: _n, name, family, category, horizon,
    requiredTimeframe: reqTF, minSample: MIN_SAMPLE,
    priorityMult: DIRECT_PRIORITY_MULT, source: 'Direct',
    forecastUsability, forwardEligible, liveEligible: forwardEligible,
    targetOutcome: horizon === 'sameday' ? 'Same-day close direction'
      : horizon === 'week' ? 'Rest-of-week direction'
      : horizon === '3day' ? '3-day forward direction' : 'Next-day direction',
    condition, cond,
  });
}
const F = { // family keys (correlation groups aligned to the 12-family taxonomy)
  DOW: 'day_of_week_cycles', WKL: 'weekly_monthly_levels', PDL: 'previous_day_levels',
  GAP: 'gaps_closes', MOM: 'momentum_streaks', CND: 'candle_ratios',
  IOC: 'inside_outside_compression', ATR: 'atr_volatility',
};

// 1–14 · Thu/Fri → Monday & Friday-vs-Thursday
S('Thu Bearish + Fri Bullish → Monday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Thu close bearish AND Fri close bullish', (A, i) => A[i].dow === 5 && A[i - 1].dir === -1 && A[i].dir === 1);
S('Thu Bullish + Fri Bullish → Monday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Thu & Fri both close bullish', (A, i) => A[i].dow === 5 && A[i - 1].dir === 1 && A[i].dir === 1);
S('Thu Bearish + Fri Bearish → Monday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Thu & Fri both close bearish', (A, i) => A[i].dow === 5 && A[i - 1].dir === -1 && A[i].dir === -1);
S('Thu Bullish + Fri Bearish → Monday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Thu close bullish AND Fri close bearish', (A, i) => A[i].dow === 5 && A[i - 1].dir === 1 && A[i].dir === -1);
S('Friday Strong Bullish Body → Monday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Fri bullish with body > 60% of range', (A, i) => A[i].dow === 5 && A[i].dir === 1 && A[i].bodyRatio > 0.6);
S('Friday Strong Bearish Body → Monday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Fri bearish with body > 60% of range', (A, i) => A[i].dow === 5 && A[i].dir === -1 && A[i].bodyRatio > 0.6);
S('Friday Close Near Weekly High → Monday', F.WKL, 'Weekly level', 'next', 'D1', 'Fri closes within 0.2·ATR of the weekly high', (A, i) => A[i].dow === 5 && A[i].atr && (A[i].weekHi - A[i].close) / A[i].atr < 0.2);
S('Friday Close Near Weekly Low → Monday', F.WKL, 'Weekly level', 'next', 'D1', 'Fri closes within 0.2·ATR of the weekly low', (A, i) => A[i].dow === 5 && A[i].atr && (A[i].close - A[i].weekLo) / A[i].atr < 0.2);
S('Friday Breaks Thursday High → Monday', F.PDL, 'Prev-day level', 'next', 'D1', 'Fri high > Thu (prev-day) high', (A, i) => A[i].dow === 5 && A[i].pdh != null && A[i].high > A[i].pdh);
S('Friday Breaks Thursday Low → Monday', F.PDL, 'Prev-day level', 'next', 'D1', 'Fri low < Thu (prev-day) low', (A, i) => A[i].dow === 5 && A[i].pdl != null && A[i].low < A[i].pdl);
S('Friday Fails Above Thursday High → Monday', F.PDL, 'Prev-day level', 'next', 'D1', 'Fri breaks above Thu high but closes back below it', (A, i) => A[i].dow === 5 && A[i].pdh != null && A[i].high > A[i].pdh && A[i].close < A[i].pdh);
S('Friday Fails Below Thursday Low → Monday', F.PDL, 'Prev-day level', 'next', 'D1', 'Fri breaks below Thu low but closes back above it', (A, i) => A[i].dow === 5 && A[i].pdl != null && A[i].low < A[i].pdl && A[i].close > A[i].pdl);
S('Friday Inside Thursday Range → Monday', F.IOC, 'Inside/outside', 'next', 'D1', 'Fri range inside Thu (prev-day) range', (A, i) => A[i].dow === 5 && A[i].inside);
S('Friday Outside Thursday Range → Monday', F.IOC, 'Inside/outside', 'next', 'D1', 'Fri engulfs Thu (prev-day) range', (A, i) => A[i].dow === 5 && A[i].outside);

// 15 · Monday gap after bullish Friday (same-day behavior)
S('Monday Gap After Friday Bullish Close', F.GAP, 'Gap / open', 'sameday', 'D1', 'Mon opens with a gap (>0.1·ATR) after a bullish Fri', (A, i) => A[i].dow === 1 && A[i - 1].dir === 1 && A[i].atr && Math.abs(A[i].open - A[i].pdc) / A[i].atr > 0.1);

// 16–23 · Weekday continuation chains
S('Monday Bullish → Tuesday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Mon closes bullish', (A, i) => A[i].dow === 1 && A[i].dir === 1);
S('Monday Bearish → Tuesday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Mon closes bearish', (A, i) => A[i].dow === 1 && A[i].dir === -1);
S('Tuesday Bullish → Wednesday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Tue closes bullish', (A, i) => A[i].dow === 2 && A[i].dir === 1);
S('Tuesday Bearish → Wednesday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Tue closes bearish', (A, i) => A[i].dow === 2 && A[i].dir === -1);
S('Wednesday Bullish → Thursday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Wed closes bullish', (A, i) => A[i].dow === 3 && A[i].dir === 1);
S('Wednesday Bearish → Thursday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Wed closes bearish', (A, i) => A[i].dow === 3 && A[i].dir === -1);
S('Thursday Bullish → Friday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Thu closes bullish', (A, i) => A[i].dow === 4 && A[i].dir === 1);
S('Thursday Bearish → Friday', F.DOW, 'Weekday sequence', 'next', 'D1', 'Thu closes bearish', (A, i) => A[i].dow === 4 && A[i].dir === -1);

// 24 · Monday range expansion
S('Monday Range Expansion → Tuesday', F.ATR, 'Volatility', 'next', 'D1', 'Mon range > 1.3·ATR', (A, i) => A[i].dow === 1 && A[i].rangeATR != null && A[i].rangeATR > 1.3);
// 25 · Friday direction → next Monday
S('Friday Direction → Next Monday Continuation', F.DOW, 'Weekday sequence', 'next', 'D1', 'Fri closes directionally (bull or bear)', (A, i) => A[i].dow === 5 && A[i].dir !== 0);

// 26–35 · Momentum / streaks
S('Two Bullish Days → Next Day', F.MOM, 'Streak', 'next', 'D1', '2 consecutive bullish days', (A, i) => A[i].upStreak >= 2);
S('Three Bullish Days → Next Day', F.MOM, 'Streak', 'next', 'D1', '3 consecutive bullish days', (A, i) => A[i].upStreak >= 3);
S('Four Bullish Days → Next Day', F.MOM, 'Streak', 'next', 'D1', '4 consecutive bullish days', (A, i) => A[i].upStreak >= 4);
S('Two Bearish Days → Next Day', F.MOM, 'Streak', 'next', 'D1', '2 consecutive bearish days', (A, i) => A[i].downStreak >= 2);
S('Three Bearish Days → Next Day', F.MOM, 'Streak', 'next', 'D1', '3 consecutive bearish days', (A, i) => A[i].downStreak >= 3);
S('Four Bearish Days → Next Day', F.MOM, 'Streak', 'next', 'D1', '4 consecutive bearish days', (A, i) => A[i].downStreak >= 4);
S('Bullish Day After Bearish Day → Continuation', F.MOM, 'Streak', 'next', 'D1', 'Bullish day immediately after a bearish day', (A, i) => A[i].dir === 1 && A[i - 1].dir === -1);
S('Bearish Day After Bullish Day → Continuation', F.MOM, 'Streak', 'next', 'D1', 'Bearish day immediately after a bullish day', (A, i) => A[i].dir === -1 && A[i - 1].dir === 1);
S('Alternating Up/Down Pattern → Next Day', F.MOM, 'Streak', 'next', 'D1', 'Last 3 days alternate (X / not-X / X)', (A, i) => A[i].dir !== 0 && A[i - 1].dir === -A[i].dir && A[i - 2].dir === A[i].dir);
S('Same Direction Most of Last 5 → Reversal', F.MOM, 'Streak', 'next', 'D1', '≥4 of the last 5 days moved the same direction', (A, i) => {
  let up = 0, dn = 0; for (let k = 0; k < 5; k++) { if (A[i - k].dir === 1) up++; else if (A[i - k].dir === -1) dn++; } return up >= 4 || dn >= 4;
});

// 36–50 · Candle shape / ratios
S('Strong Bullish Body → Next Day', F.CND, 'Candle body', 'next', 'D1', 'Bullish body > 60% of range', (A, i) => A[i].dir === 1 && A[i].bodyRatio > 0.6);
S('Strong Bearish Body → Next Day', F.CND, 'Candle body', 'next', 'D1', 'Bearish body > 60% of range', (A, i) => A[i].dir === -1 && A[i].bodyRatio > 0.6);
S('Small Body Candle → Next Day Breakout', F.CND, 'Candle body', 'next', 'D1', 'Body < 25% of range', (A, i) => A[i].bodyRatio < 0.25);
S('Doji Candle → Next Day', F.CND, 'Candle body', 'next', 'D1', 'Near-doji: body < 10% of range', (A, i) => A[i].bodyRatio < 0.1);
S('Long Upper Wick → Next Day', F.CND, 'Wick', 'next', 'D1', 'Upper wick > 50% of range', (A, i) => A[i].upWR > 0.5);
S('Long Lower Wick → Next Day', F.CND, 'Wick', 'next', 'D1', 'Lower wick > 50% of range', (A, i) => A[i].loWR > 0.5);
S('Bullish + Long Upper Wick → Next Day', F.CND, 'Wick', 'next', 'D1', 'Bullish close but upper wick > 40% of range', (A, i) => A[i].dir === 1 && A[i].upWR > 0.4);
S('Bearish + Long Lower Wick → Next Day', F.CND, 'Wick', 'next', 'D1', 'Bearish close but lower wick > 40% of range', (A, i) => A[i].dir === -1 && A[i].loWR > 0.4);
S('Close Near Daily High → Next Day', F.CND, 'Close position', 'next', 'D1', 'Close in top 20% of range', (A, i) => A[i].closePos >= 0.8);
S('Close Near Daily Low → Next Day', F.CND, 'Close position', 'next', 'D1', 'Close in bottom 20% of range', (A, i) => A[i].closePos <= 0.2);
S('Close Above Candle Midpoint → Next Day', F.CND, 'Close position', 'next', 'D1', 'Close above the candle midpoint', (A, i) => A[i].closePos > 0.5);
S('Close Below Candle Midpoint → Next Day', F.CND, 'Close position', 'next', 'D1', 'Close below the candle midpoint', (A, i) => A[i].closePos < 0.5);
S('Open Near Low + Close Near High → Next Day', F.CND, 'Close position', 'next', 'D1', 'Opens near low & closes near high', (A, i) => A[i].range > 0 && (A[i].open - A[i].low) / A[i].range <= 0.2 && A[i].closePos >= 0.8);
S('Open Near High + Close Near Low → Next Day', F.CND, 'Close position', 'next', 'D1', 'Opens near high & closes near low', (A, i) => A[i].range > 0 && (A[i].high - A[i].open) / A[i].range <= 0.2 && A[i].closePos <= 0.2);
S('Long Upper & Lower Wicks → Next Day', F.CND, 'Wick', 'next', 'D1', 'Both wicks > 35% of range', (A, i) => A[i].upWR > 0.35 && A[i].loWR > 0.35);

// 51–70 · Previous-day levels & opens
S('Break Previous Day High → Same-Day Close', F.PDL, 'Prev-day level', 'sameday', 'D1 (H1 preferred)', 'High breaks the previous-day high', (A, i) => A[i].pdh != null && A[i].high > A[i].pdh);
S('Break Previous Day Low → Same-Day Close', F.PDL, 'Prev-day level', 'sameday', 'D1 (H1 preferred)', 'Low breaks the previous-day low', (A, i) => A[i].pdl != null && A[i].low < A[i].pdl);
S('Break PDH Then Close Below → Next Day', F.PDL, 'Prev-day level', 'next', 'D1', 'Breaks PDH but closes back below it', (A, i) => A[i].pdh != null && A[i].high > A[i].pdh && A[i].close < A[i].pdh);
S('Break PDL Then Close Above → Next Day', F.PDL, 'Prev-day level', 'next', 'D1', 'Breaks PDL but closes back above it', (A, i) => A[i].pdl != null && A[i].low < A[i].pdl && A[i].close > A[i].pdl);
S('Close Above Previous Day High → Next Day', F.PDL, 'Prev-day level', 'next', 'D1', 'Closes above the previous-day high', (A, i) => A[i].pdh != null && A[i].close > A[i].pdh);
S('Close Below Previous Day Low → Next Day', F.PDL, 'Prev-day level', 'next', 'D1', 'Closes below the previous-day low', (A, i) => A[i].pdl != null && A[i].close < A[i].pdl);
S('Open Above Previous Day High → Same-Day', F.PDL, 'Prev-day level', 'sameday', 'D1', 'Opens above the previous-day high', (A, i) => A[i].pdh != null && A[i].open > A[i].pdh);
S('Open Below Previous Day Low → Same-Day', F.PDL, 'Prev-day level', 'sameday', 'D1', 'Opens below the previous-day low', (A, i) => A[i].pdl != null && A[i].open < A[i].pdl);
S('Full Day Inside Previous Range → Next Day', F.IOC, 'Inside/outside', 'next', 'D1', 'Entire day inside the previous-day range', (A, i) => A[i].inside);
S('Outside Previous Day Range → Next Day', F.IOC, 'Inside/outside', 'next', 'D1', 'Day fully engulfs the previous-day range', (A, i) => A[i].outside);
S('Open Above Previous Close → Same-Day', F.GAP, 'Gap / open', 'sameday', 'D1', 'Opens above the previous close', (A, i) => A[i].pdc != null && A[i].open > A[i].pdc);
S('Open Below Previous Close → Same-Day', F.GAP, 'Gap / open', 'sameday', 'D1', 'Opens below the previous close', (A, i) => A[i].pdc != null && A[i].open < A[i].pdc);
S('Open Above Previous High (Gap) → Next Day', F.GAP, 'Gap / open', 'next', 'D1', 'Opens above the previous-day high', (A, i) => A[i].pdh != null && A[i].open > A[i].pdh);
S('Open Below Previous Low (Gap) → Next Day', F.GAP, 'Gap / open', 'next', 'D1', 'Opens below the previous-day low', (A, i) => A[i].pdl != null && A[i].open < A[i].pdl);
S('Open Inside Range + Break PDH → Same-Day', F.PDL, 'Prev-day level', 'sameday', 'D1 (H1 preferred)', 'Opens inside prev range then breaks PDH', (A, i) => A[i].pdh != null && A[i].pdl != null && A[i].open <= A[i].pdh && A[i].open >= A[i].pdl && A[i].high > A[i].pdh);
S('Open Inside Range + Break PDL → Same-Day', F.PDL, 'Prev-day level', 'sameday', 'D1 (H1 preferred)', 'Opens inside prev range then breaks PDL', (A, i) => A[i].pdh != null && A[i].pdl != null && A[i].open <= A[i].pdh && A[i].open >= A[i].pdl && A[i].low < A[i].pdl);
S('Open Near Previous Day High → Same-Day', F.PDL, 'Prev-day level', 'sameday', 'D1', 'Opens within 0.15·ATR of PDH', (A, i) => A[i].pdh != null && A[i].atr && Math.abs(A[i].open - A[i].pdh) / A[i].atr < 0.15);
S('Open Near Previous Day Low → Same-Day', F.PDL, 'Prev-day level', 'sameday', 'D1', 'Opens within 0.15·ATR of PDL', (A, i) => A[i].pdl != null && A[i].atr && Math.abs(A[i].open - A[i].pdl) / A[i].atr < 0.15);
S('Daily Open Retest From Above → Next Day', F.PDL, 'Open decision', 'next', 'H1 preferred', 'Bullish day that dipped below open then closed above it', (A, i) => A[i].dir === 1 && A[i].low < A[i].open && A[i].close > A[i].open);
S('Daily Open Retest From Below → Next Day', F.PDL, 'Open decision', 'next', 'H1 preferred', 'Bearish day that popped above open then closed below it', (A, i) => A[i].dir === -1 && A[i].high > A[i].open && A[i].close < A[i].open);

// 71–78 · Gaps
S('Bullish Gap Up → Same-Day Close', F.GAP, 'Gap / open', 'sameday', 'D1', 'Opens with a gap up (open > prev close)', (A, i) => A[i].gapUp);
S('Bearish Gap Down → Same-Day Close', F.GAP, 'Gap / open', 'sameday', 'D1', 'Opens with a gap down (open < prev close)', (A, i) => A[i].gapDn);
S('Gap Up Filled Same Day → Next Day', F.GAP, 'Gap / open', 'next', 'D1', 'Gap up that trades back to prev close (low ≤ PDC)', (A, i) => A[i].gapUp && A[i].low <= A[i].pdc);
S('Gap Down Filled Same Day → Next Day', F.GAP, 'Gap / open', 'next', 'D1', 'Gap down that trades back to prev close (high ≥ PDC)', (A, i) => A[i].gapDn && A[i].high >= A[i].pdc);
S('Gap Up Not Filled → Next Day', F.GAP, 'Gap / open', 'next', 'D1', 'Gap up that never fills (low > PDC)', (A, i) => A[i].gapUp && A[i].low > A[i].pdc);
S('Gap Down Not Filled → Next Day', F.GAP, 'Gap / open', 'next', 'D1', 'Gap down that never fills (high < PDC)', (A, i) => A[i].gapDn && A[i].high < A[i].pdc);
S('Monday Gap Up After Friday → Same-Day', F.GAP, 'Gap / open', 'sameday', 'D1', 'Mon opens above Fri close', (A, i) => A[i].dow === 1 && A[i].pdc != null && A[i].open > A[i].pdc);
S('Monday Gap Down After Friday → Same-Day', F.GAP, 'Gap / open', 'sameday', 'D1', 'Mon opens below Fri close', (A, i) => A[i].dow === 1 && A[i].pdc != null && A[i].open < A[i].pdc);

// 79–88 · Inside / outside / compression
S('Inside Day → Next Day Break', F.IOC, 'Inside/outside', 'next', 'D1', 'Inside day', (A, i) => A[i].inside);
S('Inside Day After Bullish Day → Breakout', F.IOC, 'Inside/outside', 'next', 'D1', 'Inside day following a bullish day', (A, i) => A[i].inside && A[i - 1].dir === 1);
S('Inside Day After Bearish Day → Breakout', F.IOC, 'Inside/outside', 'next', 'D1', 'Inside day following a bearish day', (A, i) => A[i].inside && A[i - 1].dir === -1);
S('Two Consecutive Inside Days → Breakout', F.IOC, 'Inside/outside', 'next', 'D1', 'Two inside days in a row', (A, i) => A[i].inside && A[i - 1].inside);
S('Outside Bullish Day → Next Day', F.IOC, 'Inside/outside', 'next', 'D1', 'Outside day closing bullish', (A, i) => A[i].outside && A[i].dir === 1);
S('Outside Bearish Day → Next Day', F.IOC, 'Inside/outside', 'next', 'D1', 'Outside day closing bearish', (A, i) => A[i].outside && A[i].dir === -1);
S('Three-Day Range Compression → Breakout', F.IOC, 'Compression', 'next', 'D1', '3 consecutive days with range < ATR', (A, i) => A[i].compress3);
S('Five-Day Range Compression → Breakout', F.IOC, 'Compression', 'next', 'D1', '5 consecutive days with range < ATR', (A, i) => A[i].compress5);
S('Smallest Range in 10 Days → Next Day', F.IOC, 'Compression', 'next', 'D1', "Today's range is the smallest of the last 10 days", (A, i) => A[i].smallest10);
S('Largest Range in 10 Days → Next Day', F.ATR, 'Volatility', 'next', 'D1', "Today's range is the largest of the last 10 days", (A, i) => A[i].largest10);

// 89–96 · ATR / volatility
S('Daily Range Above ATR → Next Day', F.ATR, 'Volatility', 'next', 'D1', 'Range > ATR', (A, i) => A[i].rangeATR != null && A[i].rangeATR > 1.0);
S('Daily Range Below ATR → Next Day', F.ATR, 'Volatility', 'next', 'D1', 'Range < ATR', (A, i) => A[i].rangeATR != null && A[i].rangeATR < 1.0);
S('Bullish Close + ATR Expansion → Continuation', F.ATR, 'Volatility', 'next', 'D1', 'Bullish close while ATR is rising', (A, i) => A[i].dir === 1 && A[i].atrRising);
S('Bearish Close + ATR Expansion → Continuation', F.ATR, 'Volatility', 'next', 'D1', 'Bearish close while ATR is rising', (A, i) => A[i].dir === -1 && A[i].atrRising);
S('ATR Compression + Bullish Close → Breakout', F.ATR, 'Volatility', 'next', 'D1', 'Bullish close while ATR compressed (range < 0.8·ATR, ATR not rising)', (A, i) => A[i].dir === 1 && !A[i].atrRising && A[i].rangeATR != null && A[i].rangeATR < 0.8);
S('ATR Compression + Bearish Close → Breakout', F.ATR, 'Volatility', 'next', 'D1', 'Bearish close while ATR compressed (range < 0.8·ATR, ATR not rising)', (A, i) => A[i].dir === -1 && !A[i].atrRising && A[i].rangeATR != null && A[i].rangeATR < 0.8);
S('ATR Expansion After Inside Day → Follow-Through', F.ATR, 'Volatility', 'next', 'D1', 'ATR rising the day after an inside day', (A, i) => A[i - 1].inside && A[i].atrRising);
S('ATR Spike Near PDH → Real Break or Fail', F.ATR, 'Volatility', 'next', 'D1', 'ATR rising with high within 0.2·ATR of PDH', (A, i) => A[i].atrRising && A[i].pdh != null && A[i].atr && Math.abs(A[i].high - A[i].pdh) / A[i].atr < 0.2);

// 97–100 · Weekly bias
S('Monday Breaks Friday High → Weekly Bias', F.WKL, 'Weekly bias', 'week', 'D1', 'Mon high breaks the previous (Fri) high', (A, i) => A[i].dow === 1 && A[i].pdh != null && A[i].high > A[i].pdh);
S('Monday Breaks Friday Low → Weekly Bias', F.WKL, 'Weekly bias', 'week', 'D1', 'Mon low breaks the previous (Fri) low', (A, i) => A[i].dow === 1 && A[i].pdl != null && A[i].low < A[i].pdl);
S('Tuesday Confirms Monday → Weekly Continuation', F.WKL, 'Weekly bias', 'week', 'D1', 'Tue closes the same direction as Mon', (A, i) => A[i].dow === 2 && A[i].dir !== 0 && A[i].dir === A[i - 1].dir);
S('Wednesday Reverses Mon-Tue → End of Week', F.WKL, 'Weekly bias', 'week', 'D1', 'Wed closes opposite to Tue', (A, i) => A[i].dow === 3 && A[i].dir !== 0 && A[i - 1].dir !== 0 && A[i].dir === -A[i - 1].dir);

// ── OUTCOME OF A STUDY OCCURRENCE (strictly-after target) ────
function outcomeFor(study, A, i) {
  if (study.horizon === 'sameday') return { out: A[i].dir, target: i };
  if (study.horizon === 'next') { const t = i + 1; return t < A.length ? { out: A[t].dir, target: t } : null; }
  if (study.horizon === '3day') { const t = i + 3; return t < A.length ? { out: Math.sign(A[t].close - A[i].close), target: t } : null; }
  if (study.horizon === 'week') { const t = lastIdxSameWeek(A, i); return t > i ? { out: Math.sign(A[t].close - A[i].close), target: t } : null; }
  return null;
}

// ── UNCONDITIONAL BASELINES (majority-class per horizon) ─────
function computeBaselines(A) {
  const acc = { next: { b: 0, r: 0, n: 0 }, '3day': { b: 0, r: 0, n: 0 }, week: { b: 0, r: 0, n: 0 }, sameday: { b: 0, r: 0, n: 0 } };
  for (let i = 2; i < A.length; i++) {
    ['next', '3day', 'week', 'sameday'].forEach(h => {
      const o = outcomeFor({ horizon: h }, A, i);
      if (!o) return;
      acc[h].n++; if (o.out > 0) acc[h].b++; else if (o.out < 0) acc[h].r++;
    });
  }
  const rate = {};
  Object.keys(acc).forEach(h => {
    const a = acc[h];
    rate[h] = { bull: a.n ? a.b / a.n : 0.5, bear: a.n ? a.r / a.n : 0.5, n: a.n };
  });
  return rate;
}

// ── EVALUATE ONE STUDY (in-sample stats + walk-forward OOS) ──
function evaluateStudy(study, A, baselines) {
  const occ = [];
  for (let i = 2; i < A.length; i++) {
    let active = false;
    try { active = !!study.cond(A, i); } catch (e) { active = false; }
    if (!active) continue;
    const o = outcomeFor(study, A, i);
    if (!o) continue;
    // anti-leakage: forward studies MUST resolve on a strictly later index
    if (study.horizon !== 'sameday' && o.target <= i) continue;
    occ.push({ i, out: o.out });
  }
  const n = occ.length;
  const bull = occ.filter(o => o.out > 0).length;
  const bear = occ.filter(o => o.out < 0).length;
  const neut = n - bull - bear;
  const pBull = n ? bull / n : 0.5;
  const pBear = n ? bear / n : 0;
  const pNeut = n ? neut / n : 0;
  const studyDir = pBull >= pBear ? 'BULLISH' : 'BEARISH';
  const studyAcc = Math.max(pBull, pBear);

  const base = baselines[study.horizon] || baselines.next;
  const baselineAcc = studyDir === 'BULLISH' ? base.bull : base.bear;
  const edge = studyAcc - baselineAcc;
  const beatsBaseline = studyAcc > baselineAcc + 0.005;

  // avg next return (open→close of target for 'next'/'sameday'; close→close for 3day/week)
  let sumRet = 0, cnt = 0;
  occ.forEach(o => {
    const t = study.horizon === 'sameday' ? o.i : (study.horizon === 'next' ? o.i + 1 : null);
    if (study.horizon === 'sameday' || study.horizon === 'next') {
      const c = A[study.horizon === 'sameday' ? o.i : o.i + 1];
      if (c && c.open) { sumRet += (c.close - c.open) / c.open; cnt++; }
    } else {
      const tgt = study.horizon === '3day' ? o.i + 3 : lastIdxSameWeek(A, o.i);
      if (tgt > o.i && A[tgt] && A[o.i].close) { sumRet += (A[tgt].close - A[o.i].close) / A[o.i].close; cnt++; }
    }
  });
  const avgReturn = cnt ? sumRet / cnt : 0;

  // ── WALK-FORWARD (time-based 70/30, no shuffle, no look-ahead) ──
  let oosAcc = null, oosScore = 0, trainDir = studyDir, oosN = 0;
  if (n >= MIN_SAMPLE) {
    const split = Math.floor(n * 0.7);
    const train = occ.slice(0, split), test = occ.slice(split);
    oosN = test.length;
    const tb = train.filter(o => o.out > 0).length, tr = train.filter(o => o.out < 0).length;
    trainDir = tb >= tr ? 'BULLISH' : 'BEARISH';
    if (test.length >= 6) {
      const hit = test.filter(o => (o.out > 0 && trainDir === 'BULLISH') || (o.out < 0 && trainDir === 'BEARISH')).length;
      oosAcc = hit / test.length;
      const lift = oosAcc - baselineAcc;
      oosScore = +(clamp01(lift / 0.10) * (trainDir === studyDir ? 1 : 0.5)).toFixed(3);
    } else {
      oosScore = 0.25; // insufficient out-of-sample window
    }
  }

  // ── INTELLIGENT WEIGHTING FACTORS ──
  const sampleScore = +(n / (n + 50)).toFixed(3);
  const edgeScore = +clamp01(Math.abs(pBull - 0.5) / 0.15).toFixed(3);
  const baselineScore = +clamp01(edge / 0.10).toFixed(3);
  const score = Math.round(100 * (0.4 * baselineScore + 0.3 * oosScore + 0.3 * edgeScore));

  // status
  let status, reason;
  if (n < MIN_SAMPLE) {
    status = 'INSUFFICIENT_SAMPLE';
    reason = `Only ${n} historical cases (need ≥${MIN_SAMPLE}). Not enough evidence to trust.`;
  } else if (!beatsBaseline) {
    status = 'REJECTED';
    reason = `Conditional accuracy ${(studyAcc * 100).toFixed(0)}% does not beat the ${(baselineAcc * 100).toFixed(0)}% majority-class baseline.`;
  } else if (oosScore < 0.15) {
    status = 'REJECTED';
    reason = `Edge failed walk-forward validation (out-of-sample ${oosAcc != null ? (oosAcc * 100).toFixed(0) + '%' : 'n/a'}). Likely in-sample noise.`;
  } else if (edgeScore >= 0.4 && oosScore >= 0.4) {
    status = 'ACCEPTED';
    reason = `${studyDir} edge: ${(studyAcc * 100).toFixed(0)}% vs ${(baselineAcc * 100).toFixed(0)}% baseline (+${(edge * 100).toFixed(0)}pp), holds out-of-sample (${(oosAcc * 100).toFixed(0)}%).`;
  } else {
    status = 'WATCHLIST';
    reason = `Beats baseline (+${(edge * 100).toFixed(0)}pp) but edge or out-of-sample stability is borderline — kept on watch, low weight.`;
  }

  return {
    id: study.id, num: study.num, source: 'Direct', name: study.name,
    family: study.family, category: study.category, priority: 'Direct',
    horizon: study.horizon, requiredTimeframe: study.requiredTimeframe,
    condition: study.condition, targetOutcome: study.targetOutcome,
    liveEligible: study.liveEligible, forecastUsability: study.forecastUsability, forwardEligible: study.forwardEligible, minSample: MIN_SAMPLE,
    sampleSize: n, bullCount: bull, bearCount: bear, neutralCount: neut,
    bullPct: Math.round(pBull * 100), bearPct: Math.round(pBear * 100), neutralPct: Math.round(pNeut * 100),
    pBull: +pBull.toFixed(4), avgReturn: +(avgReturn * 100).toFixed(3),
    studyDirection: studyDir, studyAccuracy: +studyAcc.toFixed(4),
    baselineName: 'Majority-class (' + study.horizon + ')', baselineAccuracy: +baselineAcc.toFixed(4),
    edgeOverBaseline: +edge.toFixed(4), beatsBaseline,
    outOfSampleAccuracy: oosAcc != null ? +oosAcc.toFixed(4) : null, outOfSampleN: oosN,
    sampleScore, edgeScore, baselineScore, oosScore, priorityMult: study.priorityMult,
    familyPenalty: 1, finalWeight: 0, score,
    status, reason, noLeakage: true,
  };
}

// ── BACKTEST RUNNER ──────────────────────────────────────────
function runDirectStudyBacktest(datasetId, options = {}) {
  const { dailyCandles, onProgress } = options;
  if (!dailyCandles || dailyCandles.length < 50) {
    return { error: 'Insufficient data: need at least 50 daily candles. Got ' + (dailyCandles ? dailyCandles.length : 0) };
  }
  if (onProgress) onProgress({ pct: 8, message: 'Building direct-study features…' });
  const A = augment(dailyCandles);
  const baselines = computeBaselines(A);
  if (onProgress) onProgress({ pct: 18, message: 'Evaluating 100 direct studies…' });

  const lastIdx = A.length - 1;
  const results = [];
  for (let k = 0; k < STUDIES.length; k++) {
    const study = STUDIES[k];
    if (onProgress && k % 20 === 0) onProgress({ pct: 18 + Math.round((k / STUDIES.length) * 70), message: 'Study ' + study.id + ' / ' + STUDIES.length });
    const r = evaluateStudy(study, A, baselines);
    // active on the latest candle? (forward studies only)
    let activeNow = false;
    if (study.liveEligible && lastIdx >= 2) { try { activeNow = !!study.cond(A, lastIdx); } catch (e) { activeNow = false; } }
    r.activeNow = activeNow;
    results.push(r);
  }

  // ── FAMILY-CORRELATION PENALTY (applied to finalWeight) ──
  const contribByFamily = {};
  results.forEach(r => {
    if (r.beatsBaseline && r.sampleSize >= MIN_SAMPLE && r.oosScore >= 0.15) {
      contribByFamily[r.family] = (contribByFamily[r.family] || 0) + 1;
    }
  });
  results.forEach(r => {
    const cnt = contribByFamily[r.family] || 1;
    r.familyPenalty = +(1 / Math.sqrt(Math.max(1, cnt))).toFixed(3);
    r.finalWeight = +(r.sampleScore * r.edgeScore * r.baselineScore * r.oosScore * r.familyPenalty * r.priorityMult).toFixed(4);
  });

  if (onProgress) onProgress({ pct: 100, message: 'Direct studies complete.' });
  return {
    datasetId, runAt: new Date().toISOString(),
    totalStudies: STUDIES.length, studiesRun: STUDIES.length,
    baselines, results, summary: summarizeDirectResults(results),
  };
}

function summarizeDirectResults(results) {
  if (!results || !results.length) return null;
  const byStatus = {};
  results.forEach(r => { byStatus[r.status] = (byStatus[r.status] || 0) + 1; });
  const accepted = results.filter(r => r.status === 'ACCEPTED');
  const byFamily = {};
  results.forEach(r => {
    (byFamily[r.family] = byFamily[r.family] || { total: 0, accepted: 0 });
    byFamily[r.family].total++; if (r.status === 'ACCEPTED') byFamily[r.family].accepted++;
  });
  const topEdges = accepted.slice().sort((a, b) => b.score - a.score).slice(0, 10)
    .map(r => ({ id: r.id, name: r.name, score: r.score, direction: r.studyDirection, edge: r.edgeOverBaseline, sample: r.sampleSize }));
  return {
    totalRun: results.length, byStatus,
    accepted: byStatus.ACCEPTED || 0, watchlist: byStatus.WATCHLIST || 0,
    rejected: byStatus.REJECTED || 0, insufficientSample: byStatus.INSUFFICIENT_SAMPLE || 0,
    beatsBaseline: results.filter(r => r.beatsBaseline).length,
    passesOOS: results.filter(r => r.oosScore >= 0.4).length,
    activeNow: results.filter(r => r.activeNow && r.liveEligible).length,
    activeAccepted: accepted.filter(r => r.activeNow).length,
    byFamily, topEdges,
  };
}

// ── FORECAST BRIDGE — family-grouped live signals ────────────
// Only ACCEPTED, forward-eligible studies that are ACTIVE on the latest
// candle contribute. They are collapsed per family so a correlated group
// can't vote multiple times, then the forecast engine collapses families
// into ONE reliability-weighted composite.
function getDirectSignalsForForecast(results, options = {}) {
  if (!results) return [];
  const includeWatch = !!options.includeWatchlist;
  const live = results.filter(r => r.forwardEligible && r.activeNow &&
    (r.status === 'ACCEPTED' || (includeWatch && r.status === 'WATCHLIST')));
  const byFam = {};
  live.forEach(r => { (byFam[r.family] = byFam[r.family] || []).push(r); });
  const signals = [];
  Object.keys(byFam).forEach(fam => {
    const rs = byFam[fam];
    let wsum = 0, psum = 0, nsum = 0, sSum = 0;
    rs.forEach(r => { const w = Math.max(1e-6, r.finalWeight); wsum += w; psum += w * r.pBull; nsum += r.sampleSize; sSum += r.score; });
    const pBull = wsum > 0 ? psum / wsum : 0.5;
    const dir = pBull >= 0.5 ? 'BULLISH' : 'BEARISH';
    const famLabel = fam.replace(/_/g, ' ');
    signals.push({
      studyId: rs.map(r => r.id).join(','), studyName: 'Direct · ' + famLabel + ' (' + rs.length + ')',
      family: fam, signalGroup: 'direct_daily_outcome',
      direction: dir, probability: +pBull.toFixed(4),
      score: Math.round(sSum / rs.length), sampleSize: Math.min(150, Math.round(nsum / rs.length)),
      confidence: (sSum / rs.length) >= 55 ? 'HIGH' : 'MEDIUM',
      studies: rs.map(r => ({ id: r.id, name: r.name, dir: r.studyDirection })),
      reason: rs.length + ' active ' + famLabel + ' stud' + (rs.length > 1 ? 'ies' : 'y') + ' on the latest candle.',
      weight: Math.min(1, rs.reduce((s, r) => s + r.finalWeight, 0)),
    });
  });
  return signals;
}

function exportDirectResults(results) {
  if (!results) return null;
  return JSON.stringify(results, null, 2);
}

// ── PUBLIC API ───────────────────────────────────────────────
window.DirectDailyStudies = {
  STUDIES, TOTAL: STUDIES.length,
  augment, computeBaselines, evaluateStudy,
  runDirectStudyBacktest, summarizeDirectResults,
  getDirectSignalsForForecast, exportDirectResults,
  families: [...new Set(STUDIES.map(s => s.family))],
};

console.log('[DirectDailyStudies] Loaded', STUDIES.length, 'direct daily outcome studies');
})();
