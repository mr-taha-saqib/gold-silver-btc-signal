// Scheduled alerts for the gold / silver / Bitcoin trend signal.
// Runs the SAME engine as the web page (engine.js) on the same feeds, every few minutes (GitHub Actions cron),
// and sends a phone push (ntfy) and/or a Telegram message when a 4-hour candle confirms a signal, a trade opens or a trade closes.
//   NTFY_TOPIC           optional: ntfy.sh topic to push to (install the ntfy app and subscribe to the same topic)
//   TELEGRAM_BOT_TOKEN   optional: bot token from @BotFather
//   TELEGRAM_CHAT_ID     optional: your chat id; if missing, the latest chat that messaged the bot is used
//   STATE_FILE           default state.json (committed back to the repo so the next run knows what was already sent)
//   DRY_RUN=1            print messages instead of sending
import { createRequire } from "module"; import fs from "fs";
const require = createRequire(import.meta.url);
const E = require(process.env.ENGINE || new URL("../engine.js", import.meta.url).pathname);
const HOUR = 3600, TF = 4 * HOUR, GRACE = 60, PAGE = process.env.PAGE_URL || "https://gold-silver-btc-signal.netlify.app";
const STATE_FILE = process.env.STATE_FILE || "state.json";
const NOW = () => (process.env.NOW_SEC ? +process.env.NOW_SEC : Date.now() / 1000);

const binFut = (sym) => ({ label: `Binance ${sym} perpetual`, url: (lim, end) => `https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=1h&limit=${lim}${end ? "&endTime=" + end * 1000 : ""}`, max: 1500, parse: parseBin });
const binSpot = (sym) => ({ label: `Binance ${sym}`, url: (lim, end) => `https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1h&limit=${lim}${end ? "&endTime=" + end * 1000 : ""}`, max: 1000, parse: parseBin });
const gate = (c) => ({ label: `Gate.io ${c.replace("_", "/")} perpetual`, max: 2000, parse: parseGate,
  url: (lim, end) => end ? `https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=${c}&interval=1h&from=${end - (lim - 1) * HOUR}&to=${end}` : `https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=${c}&interval=1h&limit=${lim}` });
const coinbase = (p) => ({ label: `Coinbase ${p}`, max: 300, parse: parseCb,
  url: (lim, end) => { const e = end || Math.floor(NOW() / HOUR) * HOUR; return `https://api.exchange.coinbase.com/products/${p}/candles?granularity=3600&start=${e - (Math.min(lim, 300) - 1) * HOUR}&end=${e}`; } });
function parseBin(a) { return a.map((k) => ({ t: Math.floor(k[0] / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] })); }
function parseGate(a) { return a.map((k) => ({ t: +k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c })); }
function parseCb(a) { return a.map((k) => ({ t: +k[0], l: +k[1], h: +k[2], o: +k[3], c: +k[4] })); }

export const MARKETS = [
  { id: "gold", name: "Gold", mode: "metal", dec: 2, cost: 3, sources: [binFut("XAUUSDT"), gate("XAU_USDT")] },
  { id: "silver", name: "Silver", mode: "metal", dec: 3, cost: 8, sources: [binFut("XAGUSDT"), gate("XAG_USDT")] },
  { id: "btc", name: "Bitcoin", mode: "utc", dec: 2, cost: 10, sources: [binSpot("BTCUSDT"), coinbase("BTC-USD")] },
];
const fx = (x, m) => Number(x).toLocaleString("en-US", { minimumFractionDigits: m.dec, maximumFractionDigits: m.dec });
const utc = (t) => new Date(t * 1000).toISOString().slice(11, 16);
const fr = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(2) + " R";

async function getJson(url) {
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 20000);
  try { const r = await fetch(url, { signal: ctl.signal, headers: { "user-agent": "trend-signal-alerts" } }); if (!r.ok) throw new Error("HTTP " + r.status); return await r.json(); }
  finally { clearTimeout(tm); }
}
async function loadHours(src, want = 6000) {
  const merge = new Map(); let end = 0;
  for (let page = 0; page < 12 && merge.size < want; page++) {
    let bars; try { bars = src.parse(await getJson(src.url(src.max, end))); } catch (e) { if (page === 0) throw e; break; }
    bars = bars.filter((b) => isFinite(b.t) && b.c > 0 && b.t % HOUR === 0);
    if (!bars.length) break;
    bars.forEach((b) => merge.set(b.t, b));
    end = Math.min(...bars.map((b) => b.t)) - HOUR;
  }
  return [...merge.values()].sort((a, b) => a.t - b.t).filter((b) => b.t <= NOW());
}
// the decision logic, shared with the page: candles, forming flag, engine result and the alert key
export function evaluate(hours, m, now) {
  const out = E.candles(hours, m.mode), last = out[out.length - 1];
  const forming = now < last.t + TF + GRACE;                       // a candle counts once its end has passed and its final prices are in
  const r = E.compute(out, null, { forming });
  const lt = r.trades[r.trades.length - 1];
  const openKey = r.open ? out[r.open.ein].t + ":" + r.open.dir : "flat";
  const pendKey = r.pending.dir !== 0 && !r.open ? out[r.pending.sigbar].t + ":" + r.pending.dir : "none";
  return { out, r, forming, key: (lt ? String(out[lt.eout].t) : "0") + "|" + openKey + "|" + pendKey, prev: { trades: r.trades.length, openKey, pendKey, lastExit: lt ? out[lt.eout].t : 0 } };
}
export function messages(m, ev, prev) {
  const { out, r } = ev, cur = ev.prev, msgs = [], nr = (t) => t.r - (t.entry * m.cost / 1e4) / t.risk;
  // closed trades since the last run (matched by exit time, so a different amount of history cannot replay old trades)
  for (const t of r.trades) if (out[t.eout].t > (prev.lastExit || 0) && prev.lastExit !== undefined) msgs.push(`${t.dir === 1 ? "Buy" : "Sell"} trade closed at ${fx(t.exit, m)} (${fr(nr(t))}, ${t.reason === "stop" ? "trailing stop" : "opposite signal"}).`);
  if (cur.pendKey !== "none" && cur.pendKey !== prev.pendKey) msgs.push(`${r.pending.dir === 1 ? "BUY" : "SELL"} signal confirmed at the ${utc(out[r.pending.sigbar].t + TF)} UTC close. Enter at the next candle's open, first stop ${fx(r.pending.sl, m)}.`);
  if (cur.openKey !== "flat" && cur.openKey !== prev.openKey) msgs.push(`${r.open.dir === 1 ? "BUY" : "SELL"} trade opened at ${fx(r.open.entry, m)}, first stop ${fx(r.open.sl, m)}.`);
  return msgs;
}
export function summary(m, ev) {
  const r = ev.r, o = r.open;
  if (o) return `${m.name}: ${o.dir === 1 ? "BUY" : "SELL"} trade open since ${new Date(ev.out[o.ein].t * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC at ${fx(o.entry, m)}, stop now ${fx(r.slActive[r.slActive.length - 1] || o.sl, m)}.`;
  if (r.pending.dir) return `${m.name}: ${r.pending.dir === 1 ? "BUY" : "SELL"} at the next candle's open.`;
  return `${m.name}: no trade (WAIT).`;
}
async function send(title, body) {
  if (process.env.DRY_RUN === "1") { console.log(`[dry run] ${title}: ${body}`); return; }
  const done = [];
  if (process.env.NTFY_TOPIC) {
    const r = await fetch("https://ntfy.sh/" + encodeURIComponent(process.env.NTFY_TOPIC), { method: "POST", body, headers: { Title: title, Tags: "chart_with_upwards_trend", Click: PAGE } });
    done.push("ntfy " + r.status);
  }
  if (process.env.TELEGRAM_BOT_TOKEN) {
    const api = "https://api.telegram.org/bot" + process.env.TELEGRAM_BOT_TOKEN;
    let chat = process.env.TELEGRAM_CHAT_ID;
    if (!chat) { const u = await getJson(api + "/getUpdates"); const last = (u.result || []).reverse().find((x) => x.message && x.message.chat); chat = last && last.message.chat.id; }
    if (chat) { const r = await fetch(api + "/sendMessage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chat, text: `${title}\n${body}\n${PAGE}`, disable_web_page_preview: true }) }); done.push("telegram " + r.status); }
    else done.push("telegram: no chat yet (send /start to the bot first)");
  }
  console.log(`sent "${title}: ${body}" -> ${done.join(", ") || "no channel configured"}`);
}
export async function run() {
  const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : {};
  const now = NOW(), first = !state.markets; state.markets = state.markets || {};
  const lines = [];
  for (const m of MARKETS) {
    let hours = null, used = null;
    for (const src of m.sources) { try { hours = await loadHours(src); if (E.candles(hours, m.mode).length >= 320) { used = src.label; break; } } catch (e) { console.log(`${m.name}: ${src.label} failed (${e.message})`); } }
    if (!used) { console.log(`${m.name}: no feed reachable, skipped`); continue; }
    const ev = evaluate(hours, m, now), prev = state.markets[m.id];
    console.log(`${m.name}: ${used}, ${hours.length} hours, ${ev.out.length} candles, forming=${ev.forming}, ${summary(m, ev)}`);
    if (prev && prev.key !== ev.key) for (const msg of messages(m, ev, prev.prev)) await send(`${m.name} trend signal`, msg);
    if (first) lines.push(summary(m, ev));
    state.markets[m.id] = { key: ev.key, prev: ev.prev, feed: used, checked: new Date(now * 1000).toISOString() };
  }
  if (first && lines.length) await send("Trend signal alerts are on", lines.join("\n"));
  const week = Math.floor(now / 604800);                    // a weekly heartbeat keeps the repository active, so GitHub keeps the schedule running
  if (state.week !== week) state.week = week;
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1) + "\n");
}
if (import.meta.url === `file://${process.argv[1]}`) run().catch((e) => { console.error(e); process.exit(1); });
