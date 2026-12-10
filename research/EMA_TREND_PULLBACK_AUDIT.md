# Audit technique — TREND PULLBACK EMA v1

Date: 2026-12-10  
Scope: research branch only; no production changes.

## Findings

1. The active `engine.js` implements the current M5/M15 candle-pattern + RSI/MACD-parallelism strategy. It is not a reusable implementation of the EMA pullback candidate; importing it for signals would silently reintroduce rules that this candidate explicitly removes.
2. The active backtest `scripts/engine_backtest.mjs` tests only M5/M15, scores the next M5 candle close, and applies a fixed assumed 1.2-pip cost. It does not model H1 direction, EMA20/50/200 alignment, ATR pullback, stop/target execution, or intrabar ambiguity. It must not be used to claim results for EMA Pullback.
3. The repository already contains `scripts/deriv_history_export.mjs`, which exports closed M5, M15 and H1 candles for the seven Forex pairs from Deriv public WebSocket. This is the preferred starting data source for the experimental backtest. It does not supply historical bid/ask spread, commission or slippage, so costs must be reported as explicit scenarios unless separate historical cost data is obtained.
4. `scripts/forex_trend_pullback_research.py` is an older experimental variant. Its logic differs materially from the agreed EMA20/50/200 + RSI rules (including EMA20/50/RSI context on higher timeframes, MACD, RSI pullback triggers and a three-candle pattern). Do not reuse its signal logic or attribute its previous results to this new candidate.
5. The current exporter stores each pair as `pairs[SYMBOL].M5`, `M15`, and `H1`; the new runner must validate this exact structure, timestamps, closed status, duplicates, gaps, and minimum warm-up before testing.

## Implementation requirements

- Add a separate experimental module and tests under `research/` and `tests/`; do not change `engine.js`, `laboratoire.html`, `app.js`, active workflows, notifications, or `main`.
- Calculate EMA20, EMA50, EMA200, RSI(14), and ATR(14) using closed candles only.
- H1: EMA50 vs EMA200 and EMA50 slope over three completed H1 bars.
- M15: EMA20 vs EMA50 and RSI(14) >52 for buys / <48 for sells.
- M5: define pullback-before-trigger ordering explicitly; use the last five completed M5 candles for EMA20 proximity (<=0.25 ATR), then require a completed continuation candle with body >=0.35 ATR and close beyond the previous candle high/low.
- Signal time is the continuation candle close; entry reference is the next M5 open, never the signal candle close.
- Stop is beyond the preceding five-bar swing with 0.10 ATR buffer. Reject zero/invalid risk and reject trades whose cost scenario consumes the planned reward.
- Simulate 0.7R, 1R and 1.2R as predeclared variants. Maximum holding period: 12 M5 bars. If SL and TP both occur in one bar, count SL first. Timeouts must be marked and marked-to-market, not silently removed from the denominator.
- Avoid overlapping trades per pair; define deterministic re-entry rules.
- Split data chronologically before parameter selection; report in-sample and untouched out-of-sample separately. Report per-pair and pooled trades, win rate, net expectancy in R/pips, profit factor, max drawdown, timeout share, and cost sensitivity.
- No claim of >65% win rate unless at least 200 out-of-sample trades exist and the net expectancy remains positive after realistic cost scenarios. Even then, label it historical test performance, not a guarantee.

## Status

Audit completed. No implementation or production change has been made in this audit step.