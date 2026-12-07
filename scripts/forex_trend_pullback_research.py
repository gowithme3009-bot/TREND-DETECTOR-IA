#!/usr/bin/env python3
"""Research-only backtest for a conservative M5 trend-pullback strategy.

No live alerts or orders are changed. Uses only closed candles and a conservative
intrabar rule: if SL and TP are both touched in one candle, count the trade as a loss.
"""
import argparse
import json
import math
from datetime import datetime, timezone
from pathlib import Path

PAIRS = ("EURUSD", "AUDUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "NZDUSD")
PIP = {pair: (0.01 if pair.endswith("JPY") else 0.0001) for pair in PAIRS}


def stamp(bar):
    value = datetime.fromisoformat(bar["openTime"].replace("Z", "+00:00"))
    if value.tzinfo is None:
        raise ValueError("timestamp without timezone")
    return value.timestamp()


def ema(values, period):
    out = [None] * len(values)
    if len(values) < period:
        return out
    value = sum(values[:period]) / period
    out[period - 1] = value
    alpha = 2 / (period + 1)
    for i in range(period, len(values)):
        value = values[i] * alpha + value * (1 - alpha)
        out[i] = value
    return out


def rsi(values, period=14):
    out = [None] * len(values)
    if len(values) <= period:
        return out
    gains = losses = 0.0
    for i in range(1, period + 1):
        delta = values[i] - values[i - 1]
        gains += max(delta, 0)
        losses += max(-delta, 0)
    gains /= period
    losses /= period
    out[period] = 100.0 if losses == 0 else 100 - 100 / (1 + gains / losses)
    for i in range(period + 1, len(values)):
        delta = values[i] - values[i - 1]
        gains = (gains * (period - 1) + max(delta, 0)) / period
        losses = (losses * (period - 1) + max(-delta, 0)) / period
        out[i] = 100.0 if losses == 0 else 100 - 100 / (1 + gains / losses)
    return out


def atr(bars, period=14):
    tr = [None] * len(bars)
    for i, b in enumerate(bars):
        high, low = float(b["high"]), float(b["low"])
        prev = float(bars[i - 1]["close"]) if i else float(b["close"])
        tr[i] = max(high - low, abs(high - prev), abs(low - prev))
    out = [None] * len(bars)
    if len(bars) <= period:
        return out
    value = sum(tr[1:period + 1]) / period
    out[period] = value
    for i in range(period + 1, len(bars)):
        value = (value * (period - 1) + tr[i]) / period
        out[i] = value
    return out


def bias_at(bars, cutoff, cache):
    # Only candles whose close time is <= cutoff can influence the higher-TF bias.
    while cache["pointer"] + 1 < len(bars) and stamp(bars[cache["pointer"] + 1]) + cache["seconds"] <= cutoff:
        cache["pointer"] += 1
    i = cache["pointer"]
    if i < 50:
        return None
    closes = cache["closes"]
    fast, slow, rv = cache["ema20"], cache["ema50"], cache["rsi"]
    if fast[i] is None or slow[i] is None or rv[i] is None:
        return None
    if fast[i] > slow[i] and closes[i] > fast[i] and rv[i] >= 50:
        return "UP"
    if fast[i] < slow[i] and closes[i] < fast[i] and rv[i] <= 50:
        return "DOWN"
    return "FLAT"


def parallel_recent(macd, rsi_values, i, direction):
    # Five closed M5 points: same direction, similar normalized slopes,
    # with a stable visible gap (keeps the user's original visual constraint).
    start = i - 4
    if start < 0 or any(macd[k] is None or rsi_values[k] is None for k in range(start, i + 1)):
        return False
    m = macd[start:i + 1]
    r = rsi_values[start:i + 1]
    def normalize(values):
        mean = sum(values) / len(values)
        sd = math.sqrt(sum((x - mean) ** 2 for x in values) / len(values))
        return None if sd < 1e-12 else [(x - mean) / sd for x in values]
    mn, rn = normalize(m), normalize(r)
    if mn is None or rn is None:
        return False
    gaps = [a - b for a, b in zip(mn, rn)]
    if any(g == 0 or (g > 0) != (gaps[0] > 0) for g in gaps[-3:]):
        return False
    if any(abs(g) < 0.08 for g in gaps[-3:]):
        return False
    if any(abs(gaps[k] - gaps[k - 1]) > 0.08 for k in (2, 3, 4)):
        return False
    sign = 1 if direction == "UP" else -1
    for k in (3, 4):
        ms, rs = mn[k] - mn[k - 1], rn[k] - rn[k - 1]
        if sign * ms <= 0 or sign * rs <= 0:
            return False
        if abs(ms - rs) > 0.35 * max(abs(ms), abs(rs)):
            return False
    return True


def candle_pattern(bars, i, direction):
    # Preserve the approved four-/five-candle shape from the live detector.
    sign = 1 if direction == "UP" else -1
    def body(b): return sign * (float(b["close"]) - float(b["open"]))
    def aligned(a, b):
        ra = float(a["high"]) - float(a["low"])
        rb = float(b["high"]) - float(b["low"])
        scale = max(abs(float(a["close"])), abs(float(b["close"])), 1.0)
        tolerance = max(min(ra, rb) * 0.15, scale * 1e-8)
        key = "low" if sign > 0 else "high"
        return abs(float(a[key]) - float(b[key])) <= tolerance
    if i >= 3:
        a, b, c, d = bars[i - 3:i + 1]
        if body(a) < 0 < body(b) and abs(body(b)) > abs(body(a)) and aligned(a, b) and body(c) > 0 and body(d) > 0:
            return True
    if i >= 4:
        a, b, c, d, e = bars[i - 4:i + 1]
        if body(a) < 0 < body(b) and abs(body(b)) > abs(body(a)) and aligned(a, b) and body(c) > 0 and body(d) < 0 and body(e) > 0:
            return True
    return False


def evaluate_trade(bars, i, direction, atr_value, rr=1.2, horizon=12):
    entry = float(bars[i]["close"])
    risk = atr_value
    stop = entry - risk if direction == "UP" else entry + risk
    target = entry + rr * risk if direction == "UP" else entry - rr * risk
    end = min(len(bars), i + horizon + 1)
    for j in range(i + 1, end):
        b = bars[j]
        if direction == "UP":
            hit_sl = float(b["low"]) <= stop
            hit_tp = float(b["high"]) >= target
        else:
            hit_sl = float(b["high"]) >= stop
            hit_tp = float(b["low"]) <= target
        if hit_sl and hit_tp:
            return "LOSS", -1.0, j
        if hit_sl:
            return "LOSS", -1.0, j
        if hit_tp:
            return "WIN", rr, j
    return "TIMEOUT", None, end - 1


def run_pair(symbol, data, rr=1.2, horizon=12, diagnostics=None):
    # Stage counters explain exactly which condition removes candidates.
    counts = diagnostics if diagnostics is not None else {}
    for key in ("eligible_m5", "higher_tf_available", "higher_tf_aligned", "pullback_seen", "trigger", "cooldown_pass", "parallel_pass", "candle_pass", "wins", "losses", "timeouts"):
        counts[key] = 0
    m5, m15, h1 = (data[k] for k in ("M5", "M15", "H1"))
    closes = [float(b["close"]) for b in m5]
    fast, slow = ema(closes, 12), ema(closes, 26)
    m5_ema20 = ema(closes, 20)
    macd = [None if fast[i] is None or slow[i] is None else fast[i] - slow[i] for i in range(len(closes))]
    rv, av = rsi(closes), atr(m5)
    m15_cache = {"pointer": -1, "seconds": 900, "closes": [float(b["close"]) for b in m15]}
    h1_cache = {"pointer": -1, "seconds": 3600, "closes": [float(b["close"]) for b in h1]}
    for cache in (m15_cache, h1_cache):
        cache["ema20"] = ema(cache["closes"], 20)
        cache["ema50"] = ema(cache["closes"], 50)
        cache["rsi"] = rsi(cache["closes"])
    trades = []
    last_signal = -100
    for i in range(60, len(m5) - horizon - 1):
        if rv[i] is None or rv[i - 1] is None or av[i] is None or av[i] <= 0:
            continue
        counts["eligible_m5"] += 1
        close_time = stamp(m5[i]) + 300
        # Higher timeframe candles are filtered by their actual close timestamps.
        b15 = bias_at(m15, close_time, m15_cache)
        b1h = bias_at(h1, close_time, h1_cache)
        if b15 is None or b1h is None:
            continue
        counts["higher_tf_available"] += 1
        if b15 != b1h or b15 == "FLAT":
            continue
        counts["higher_tf_aligned"] += 1
        direction = b15
        # M5 continuation context; avoid chasing price far below/above EMA20.
        e20 = m5_ema20[i]
        if e20 is None:
            continue
        if direction == "UP":
            pullback_seen = min(rv[max(0, i - 6):i]) >= 40 and min(rv[max(0, i - 6):i]) <= 50
            trigger = rv[i - 1] <= 50 < rv[i] and closes[i] > e20 and macd[i] > macd[i - 1]
        else:
            pullback_seen = max(rv[max(0, i - 6):i]) >= 50 and max(rv[max(0, i - 6):i]) <= 60
            trigger = rv[i - 1] >= 50 > rv[i] and closes[i] < e20 and macd[i] < macd[i - 1]
        if pullback_seen:
            counts["pullback_seen"] += 1
        if not trigger:
            continue
        counts["trigger"] += 1
        if not pullback_seen:
            continue
        if i - last_signal < 12:
            continue
        counts["cooldown_pass"] += 1
        if not parallel_recent(macd, rv, i, direction):
            continue
        counts["parallel_pass"] += 1
        if not candle_pattern(m5, i, direction):
            continue
        counts["candle_pass"] += 1
        outcome, r_multiple, exit_i = evaluate_trade(m5, i, direction, av[i], rr, horizon)
        if outcome == "TIMEOUT":
            counts["timeouts"] += 1
            continue
        counts["wins" if outcome == "WIN" else "losses"] += 1
        trades.append({
            "pair": symbol, "direction": direction,
            "signal_time": m5[i]["openTime"], "exit_time": m5[exit_i]["openTime"],
            "outcome": outcome, "r_multiple_before_costs": r_multiple,
            "entry": closes[i], "atr": av[i], "bars_to_exit": exit_i - i,
        })
        last_signal = i
    return trades


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-file", required=True)
    parser.add_argument("--output", default="trend-pullback-research-report.json")
    parser.add_argument("--rr", type=float, default=1.2)
    parser.add_argument("--horizon", type=int, default=12)
    args = parser.parse_args()
    payload = json.loads(Path(args.data_file).read_text(encoding="utf-8"))
    if payload.get("source") != "Deriv public WebSocket candles":
        raise SystemExit("Source Deriv non reconnue")
    all_trades = []
    pair_summaries = []
    for symbol in PAIRS:
        data = payload["pairs"].get(symbol, {})
        if data.get("status") != "OK":
            pair_summaries.append({"pair": symbol, "status": "UNAVAILABLE"})
            continue
        diagnostics = {}
        trades = run_pair(symbol, data, args.rr, args.horizon, diagnostics)
        all_trades.extend(trades)
        wins = sum(t["outcome"] == "WIN" for t in trades)
        losses = sum(t["outcome"] == "LOSS" for t in trades)
        pair_summaries.append({
            "pair": symbol, "status": "OK", "trades": len(trades),
            "wins": wins, "losses": losses,
            "win_rate_percent": round(100 * wins / (wins + losses), 1) if wins + losses else None,
            "gross_r_multiple": round(sum(t["r_multiple_before_costs"] for t in trades), 2),
            "filter_diagnostics": diagnostics,
        })
    wins = sum(t["outcome"] == "WIN" for t in all_trades)
    losses = sum(t["outcome"] == "LOSS" for t in all_trades)
    report = {
        "strategy": "Trend Pullback 80 — EXPERIMENTAL",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "source": payload["source"],
        "period": "2026-06-24 through 2026-12-07",
        "method": "Closed M5 entries; M15/H1 bias uses only candles closed at signal time; SL=1 ATR; TP=1.2 ATR; max 12 M5 bars; same-candle SL/TP ambiguity counts as loss; timeouts excluded; before spread/commission/slippage.",
        "parameters": {"rr": args.rr, "horizon_m5_bars": args.horizon, "stop_atr": 1.0, "tp_atr": args.rr},
        "total_trades": len(all_trades), "wins": wins, "losses": losses,
        "win_rate_percent": round(100 * wins / (wins + losses), 1) if wins + losses else None,
        "gross_r_multiple": round(sum(t["r_multiple_before_costs"] for t in all_trades), 2),
        "minimum_sample_note": "80% is not established. Treat rates as exploratory; seek at least 100 out-of-sample trades and positive net expectancy after realistic costs.",
        "filter_diagnostics_total": {key: sum(p.get("filter_diagnostics", {}).get(key, 0) for p in pair_summaries) for key in ("eligible_m5", "higher_tf_available", "higher_tf_aligned", "pullback_seen", "trigger", "cooldown_pass", "parallel_pass", "candle_pass", "wins", "losses", "timeouts")},
        "pairs": pair_summaries, "trades": all_trades,
    }
    Path(args.output).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("strategy", "total_trades", "wins", "losses", "win_rate_percent", "gross_r_multiple", "filter_diagnostics_total", "pairs")}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
