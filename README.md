# Gold, silver and Bitcoin trend signal

Live page: https://gold-silver-btc-signal.netlify.app (backup copy on GitHub Pages: see Settings, Pages).

One fixed set of trend rules on 4-hour candles: trade only on the side of the 200-candle EMA, enter on a 20-candle breakout, a MACD (12, 26, 9) cross or an EMA 9/21 cross, exit on a 3 x ATR (14) trailing stop or an opposite signal. Tested on 19 years of gold, silver and Bitcoin with costs. About 4 in 10 trades win; winners average about twice the size of losers. It is not 100% accurate and it is not financial advice.

## Alerts on your phone, with the page closed

`.github/workflows/alerts.yml` runs `server/notify.mjs` every 10 minutes. It uses the same engine as the page (`engine.js`) and sends a message when a 4-hour candle confirms a signal, a trade opens or a trade closes.

- **Phone push (works now):** install the free **ntfy** app (Android or iPhone), tap **+**, and subscribe to the topic `gsb-signal-b9c388b9ebbe`.
- **Telegram (optional):** create a bot with @BotFather, send `/start` to your new bot, then add the bot token as a repository secret named `TELEGRAM_BOT_TOKEN` (Settings, Secrets and variables, Actions). The chat is found automatically.

Feeds: Binance first; if Binance refuses (it blocks US servers, where GitHub runs), Gate.io for gold and silver and Coinbase for Bitcoin. In testing those backups gave the same signal on the same candle 92% (gold), 89% (silver) and 97% (Bitcoin) of the time.

`state.json` records what was already sent, so nothing is sent twice. Scheduled runs can be delayed by a few minutes at busy times.

## TradingView
`pine/XAU_Trend_Signal_4H.pine` (indicator with alerts) and `pine/XAU_Trend_Signal_4H_strategy.pine` (Strategy Tester). Both compile in TradingView's Pine Editor (Pine Script v6). Use them on 4-hour charts.
