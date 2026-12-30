/* XAU Trend Signal engine — pure functions, no dependencies. Runs in the browser and in Node.
 * Must reproduce src/ref_model.py bar for bar (checked by test/parity_js.mjs). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.XauEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DEFAULTS = { ema_trend: 200, don: 20, macd_fast: 12, macd_slow: 26, macd_sig: 9, ema_fast: 9, ema_slow: 21, atr_len: 14, sl_mult: 3.0, trail_mult: 3.0 };

  // Pine-compatible recursive average, seeded with the simple mean of the first n valid values.
  function recursive(x, n, alpha) {
    var out = new Array(x.length), s = 0, cnt = 0, prev = NaN;
    for (var i = 0; i < x.length; i++) {
      var v = x[i];
      out[i] = NaN;
      if (v !== v) continue; // NaN
      if (prev !== prev) {
        s += v; cnt++;
        if (cnt === n) { prev = s / n; out[i] = prev; }
      } else {
        prev = alpha * v + (1 - alpha) * prev; out[i] = prev;
      }
    }
    return out;
  }
  function ema(x, n) { return recursive(x, n, 2 / (n + 1)); }
  function rma(x, n) { return recursive(x, n, 1 / n); }

  /* bars: array of {t, o, h, l, c} oldest first (t = bar open time, seconds).
   * opts.forming = true  -> the last bar is still forming: stops can still be hit on it, but its signal is only "provisional"
   *                         and nothing is scheduled from it. */
  function compute(bars, params, opts) {
    var p = {}; var k;
    for (k in DEFAULTS) p[k] = DEFAULTS[k];
    if (params) for (k in params) if (params[k] !== undefined) p[k] = params[k];
    opts = opts || {};
    var n = bars.length, i, j;
    var o = new Array(n), h = new Array(n), l = new Array(n), c = new Array(n);
    for (i = 0; i < n; i++) { o[i] = bars[i].o; h[i] = bars[i].h; l[i] = bars[i].l; c[i] = bars[i].c; }

    var emaTr = ema(c, p.ema_trend), ef = ema(c, p.ema_fast), es = ema(c, p.ema_slow);
    var mf = ema(c, p.macd_fast), ms = ema(c, p.macd_slow), macd = new Array(n);
    for (i = 0; i < n; i++) macd[i] = (mf[i] === mf[i] && ms[i] === ms[i]) ? mf[i] - ms[i] : NaN;
    var msig = ema(macd, p.macd_sig);
    var tr = new Array(n);
    for (i = 0; i < n; i++) tr[i] = i === 0 ? h[0] - l[0] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    var atr = rma(tr, p.atr_len);
    var ph = new Array(n), pl = new Array(n);
    for (i = 0; i < n; i++) {
      if (i < p.don) { ph[i] = NaN; pl[i] = NaN; continue; }
      var mx = -Infinity, mn = Infinity;
      for (j = i - p.don; j < i; j++) { if (h[j] > mx) mx = h[j]; if (l[j] < mn) mn = l[j]; }
      ph[i] = mx; pl[i] = mn;
    }

    var sig = new Array(n), why = new Array(n), posArr = new Array(n), slActive = new Array(n), dirActive = new Array(n), trades = [];
    var pos = 0, entry = NaN, sl = NaN, ext = NaN, risk = NaN, ein = -1, sigbar = -1;
    var pendDir = 0, pendSl = NaN, pendSig = -1, pendExit = false;
    var upPrev = false, dnPrev = false, mabPrev = false, eabPrev = false;
    var formingSignal = 0, formingWhy = "";

    function closeTrade(idx, px, reason) {
      trades.push({ dir: pos, sigbar: sigbar, ein: ein, eout: idx, entry: entry, exit: px, risk: risk, r: (px - entry) * pos / risk, reason: reason });
      pos = 0;
    }

    for (j = 0; j < n; j++) {
      var isForming = !!opts.forming && j === n - 1;
      // 1) exit at the open because of an opposite signal on the previous bar
      if (pos !== 0 && pendExit) closeTrade(j, o[j], "opposite");
      pendExit = false;
      // 2) entry at the open
      if (pos === 0 && pendDir !== 0) {
        if ((o[j] - pendSl) * pendDir > 0) {
          pos = pendDir; entry = o[j]; sl = pendSl; risk = Math.abs(o[j] - pendSl); ext = o[j]; ein = j; sigbar = pendSig;
        }
      }
      pendDir = 0;
      // 3) stop check inside bar j (the stop in force is the one fixed at the previous close)
      slActive[j] = NaN; dirActive[j] = 0;
      if (pos !== 0) {
        slActive[j] = sl; dirActive[j] = pos;
        if (pos === 1) {
          if (o[j] <= sl) closeTrade(j, o[j], "stop");
          else if (l[j] <= sl) closeTrade(j, sl, "stop");
        } else {
          if (o[j] >= sl) closeTrade(j, o[j], "stop");
          else if (h[j] >= sl) closeTrade(j, sl, "stop");
        }
      }
      // 4) signal on the close of bar j
      var up = ph[j] === ph[j] && c[j] > ph[j];
      var dn = pl[j] === pl[j] && c[j] < pl[j];
      var brkL = up && !upPrev, brkS = dn && !dnPrev;
      var mOk = j >= 1 && msig[j] === msig[j] && msig[j - 1] === msig[j - 1];
      var mab = macd[j] === macd[j] && msig[j] === msig[j] && macd[j] > msig[j];
      var macL = mab && !mabPrev && mOk, macS = !mab && mabPrev && mOk;
      var eOk = j >= 1 && es[j] === es[j] && es[j - 1] === es[j - 1];
      var eab = ef[j] === ef[j] && es[j] === es[j] && ef[j] > es[j];
      var emxL = eab && !eabPrev && eOk, emxS = !eab && eabPrev && eOk;
      var tOk = emaTr[j] === emaTr[j] && atr[j] === atr[j];
      var s = 0, w = "";
      if (tOk && c[j] > emaTr[j] && (brkL || macL || emxL)) {
        s = 1; w = [brkL ? "breakout" : "", macL ? "macd" : "", emxL ? "ema" : ""].filter(Boolean).join("+");
      } else if (tOk && c[j] < emaTr[j] && (brkS || macS || emxS)) {
        s = -1; w = [brkS ? "breakout" : "", macS ? "macd" : "", emxS ? "ema" : ""].filter(Boolean).join("+");
      }
      if (isForming) {
        // provisional only: report it, change nothing
        formingSignal = s; formingWhy = w; sig[j] = 0; why[j] = ""; posArr[j] = pos;
        continue;
      }
      sig[j] = s; why[j] = w;
      upPrev = up; dnPrev = dn; mabPrev = mab; eabPrev = eab;
      // 5) manage the open trade / schedule orders for the next open
      if (pos !== 0) {
        ext = pos === 1 ? Math.max(ext, h[j]) : Math.min(ext, l[j]);
        if (atr[j] === atr[j]) {
          var nsl = ext - pos * p.trail_mult * atr[j];
          if ((nsl - sl) * pos > 0) sl = nsl;
        }
        if (s === -pos) { pendExit = true; pendDir = s; pendSl = c[j] - s * p.sl_mult * atr[j]; pendSig = j; }
      } else if (s !== 0) {
        pendDir = s; pendSl = c[j] - s * p.sl_mult * atr[j]; pendSig = j;
      }
      posArr[j] = pos;
    }

    var open = null;
    if (pos !== 0) open = { dir: pos, sigbar: sigbar, ein: ein, entry: entry, risk: risk, sl: sl, ext: ext };
    return {
      params: p, n: n, sig: sig, why: why, pos: posArr, slActive: slActive, dirActive: dirActive, trades: trades, open: open,
      pending: { dir: pendDir, sl: pendSl, exit: pendExit, sigbar: pendSig },
      forming: { active: !!opts.forming, signal: formingSignal, why: formingWhy },
      emaTrend: emaTr, atr: atr, ph: ph, pl: pl, macd: macd, msig: msig, ef: ef, es: es
    };
  }

  /* Performance of closed trades, net of a round-trip cost given in basis points of the entry price.
   * fromIdx: ignore trades whose signal bar is before this index (indicator warm-up). */
  function stats(res, costBps, fromIdx) {
    var rs = [], t, i;
    for (i = 0; i < res.trades.length; i++) {
      t = res.trades[i];
      if (fromIdx !== undefined && t.sigbar < fromIdx) continue;
      rs.push(t.r - (t.entry * (costBps || 0) / 1e4) / t.risk);
    }
    var nT = rs.length, wins = 0, gw = 0, gl = 0, sum = 0, eq = 0, peak = 0, dd = 0, streak = 0, cur = 0;
    for (i = 0; i < nT; i++) {
      var r = rs[i]; sum += r;
      if (r > 0) { wins++; gw += r; cur = 0; } else { gl -= r; cur++; if (cur > streak) streak = cur; }
      eq += r; if (eq > peak) peak = eq; if (peak - eq > dd) dd = peak - eq;
    }
    return { n: nT, wins: wins, winPct: nT ? 100 * wins / nT : NaN, avgR: nT ? sum / nT : NaN, totalR: sum,
             pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : NaN), maxDD: dd, loseStreak: streak,
             avgWin: wins ? gw / wins : NaN, avgLoss: (nT - wins) ? gl / (nT - wins) : NaN, netR: rs };
  }

  /* ---- Candle building. Forex and gold charts (TradingView's OANDA feed, most MT4/MT5 brokers) start the trading day at
   * 17:00 New York, so their 4-hour candles open at 17:00, 21:00, 01:00, 05:00, 09:00 and 13:00 New York time.
   * The live feeds here trade 24/7, so hours when spot gold is shut are dropped before 1-hour bars are grouped. */
  function nyOffset(t) {            // seconds to add to a UTC time to get New York wall-clock time (US rules since 2007)
    var y = new Date(t * 1000).getUTCFullYear();
    var mar1 = new Date(Date.UTC(y, 2, 1)).getUTCDay(), nov1 = new Date(Date.UTC(y, 10, 1)).getUTCDay();
    var dstStart = Date.UTC(y, 2, 1 + ((7 - mar1) % 7) + 7, 7) / 1000;   // second Sunday of March, 02:00 EST
    var dstEnd = Date.UTC(y, 10, 1 + ((7 - nov1) % 7), 6) / 1000;        // first Sunday of November, 02:00 EDT
    return (t >= dstStart && t < dstEnd) ? -14400 : -18000;
  }
  function spotOpen(t) {            // is spot gold open during the hour that starts at t (UTC seconds)?
    var d = new Date((t + nyOffset(t)) * 1000), dow = d.getUTCDay(), hr = d.getUTCHours();
    if (hr === 17) return false;                    // daily break, 17:00-18:00 New York
    if (dow === 6) return false;                    // Saturday
    if (dow === 5 && hr > 17) return false;         // Friday after the close
    if (dow === 0 && hr < 18) return false;         // Sunday before the open
    return true;
  }
  function bucketStart(t) {         // UTC open time of the New-York-anchored 4-hour candle that contains time t
    var off = nyOffset(t), loc = t + off;
    return Math.floor((loc - 17 * 3600) / 14400) * 14400 + 17 * 3600 - off;
  }
  /* hours: 1-hour bars {t,o,h,l,c}, oldest first. Returns 4-hour candles {t,o,h,l,c,lastH} built only from hours when spot gold is open. */
  function aggregate(hours) {
    var out = [], cur = null, i, b, bt;
    for (i = 0; i < hours.length; i++) {
      b = hours[i];
      if (!spotOpen(b.t)) continue;
      bt = bucketStart(b.t);
      if (!cur || cur.t !== bt) { cur = { t: bt, o: b.o, h: b.h, l: b.l, c: b.c, lastH: b.t }; out.push(cur); }
      else { if (b.h > cur.h) cur.h = b.h; if (b.l < cur.l) cur.l = b.l; cur.c = b.c; cur.lastH = b.t; }
    }
    return out;
  }

  /* Markets that never close (crypto): plain 4-hour candles from 00:00 UTC, the way every crypto chart draws them. */
  function aggregateUtc(hours) {
    var out = [], cur = null, i, b, bt;
    for (i = 0; i < hours.length; i++) {
      b = hours[i]; bt = Math.floor(b.t / 14400) * 14400;
      if (!cur || cur.t !== bt) { cur = { t: bt, o: b.o, h: b.h, l: b.l, c: b.c, lastH: b.t }; out.push(cur); }
      else { if (b.h > cur.h) cur.h = b.h; if (b.l < cur.l) cur.l = b.l; cur.c = b.c; cur.lastH = b.t; }
    }
    return out;
  }
  function candles(hours, mode) { return mode === "utc" ? aggregateUtc(hours) : aggregate(hours); }
  function marketOpen(t, mode) { return mode === "utc" ? true : spotOpen(t); }

  return { DEFAULTS: DEFAULTS, compute: compute, stats: stats, nyOffset: nyOffset, spotOpen: spotOpen, bucketStart: bucketStart, aggregate: aggregate,
           aggregateUtc: aggregateUtc, candles: candles, marketOpen: marketOpen, ema: ema, rma: rma };
});
