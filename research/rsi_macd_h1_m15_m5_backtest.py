#!/usr/bin/env python3
"""Research-only H1/M15/M5 RSI-MACD strategy backtest; no live execution."""
from __future__ import annotations
import argparse
import json
import math
from datetime import datetime
from pathlib import Path

PAIRS = ("EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCHF", "USDCAD", "NZDUSD")
PIP = {p: (0.01 if p.endswith("JPY") else 0.0001) for p in PAIRS}
SECONDS = {"M5": 300, "M15": 900, "H1": 3600}
COSTS = (0.0, 1.2, 2.0)


def epoch(bar):
    value = datetime.fromisoformat(bar["openTime"].replace("Z", "+00:00"))
    if value.tzinfo is None:
        raise ValueError("Timestamp sans fuseau horaire")
    return value.timestamp()


def contiguous(times, start, end, seconds):
    if start < 0 or end >= len(times) or end < start:
        return False
    return all(times[k] - times[k-1] == seconds for k in range(start+1, end+1))


def latest_closed(times, signal_close, seconds):
    lo, hi = 0, len(times)
    while lo < hi:
        mid = (lo+hi)//2
        if times[mid]+seconds <= signal_close:
            lo = mid+1
        else:
            hi = mid
    return lo-1


def ema(values, period):
    out = [None]*len(values)
    if len(values) < period:
        return out
    value = sum(values[:period])/period
    out[period-1] = value
    alpha = 2/(period+1)
    for i in range(period, len(values)):
        value = alpha*values[i] + (1-alpha)*value
        out[i] = value
    return out


def rsi(values, period=14):
    out = [None]*len(values)
    if len(values) <= period:
        return out
    gains = sum(max(values[i]-values[i-1], 0) for i in range(1, period+1))/period
    losses = sum(max(values[i-1]-values[i], 0) for i in range(1, period+1))/period
    out[period] = 100.0 if losses == 0 else 100-100/(1+gains/losses)
    for i in range(period+1, len(values)):
        delta = values[i]-values[i-1]
        gains = (gains*(period-1)+max(delta,0))/period
        losses = (losses*(period-1)+max(-delta,0))/period
        out[i] = 100.0 if losses == 0 else 100-100/(1+gains/losses)
    return out


def indicators(bars):
    op = [float(b["open"]) for b in bars]
    hi = [float(b["high"]) for b in bars]
    lo = [float(b["low"]) for b in bars]
    cl = [float(b["close"]) for b in bars]
    times = [epoch(b) for b in bars]
    for i in range(len(bars)):
        vals = (op[i], hi[i], lo[i], cl[i])
        if not all(math.isfinite(v) and v > 0 for v in vals):
            raise ValueError("OHLC invalide")
        if hi[i] < max(op[i], cl[i], lo[i]) or lo[i] > min(op[i], cl[i], hi[i]):
            raise ValueError("Bougie OHLC incohérente")
    if times != sorted(times) or len(set(times)) != len(times):
        raise ValueError("Horodatages non triés ou doublons")
    e12, e26 = ema(cl, 12), ema(cl, 26)
    macd = [None if e12[i] is None or e26[i] is None else e12[i]-e26[i] for i in range(len(cl))]
    return {"times": times, "open": op, "high": hi, "low": lo, "close": cl,
            "rsi": rsi(cl, 14), "macd": macd}


def normalized_slope(values, idx, window=5, scale_window=20):
    start = idx-window+1
    scale_start = idx-scale_window+1
    if start < 0 or scale_start < 0:
        return None
    sample = values[start:idx+1]
    scale = values[scale_start:idx+1]
    if any(v is None for v in sample+scale):
        return None
    # OLS slope over equally spaced observations.
    n = len(sample)
    xm = (n-1)/2
    ym = sum(sample)/n
    denom = sum((j-xm)**2 for j in range(n))
    slope = sum((j-xm)*(sample[j]-ym) for j in range(n))/denom
    mean = sum(scale)/len(scale)
    variance = sum((v-mean)**2 for v in scale)/len(scale)
    sd = math.sqrt(variance)
    if sd <= 1e-12:
        return None
    return slope/sd


def indicator_direction(ind, idx, window=5):
    if idx < 0:
        return None
    rs = normalized_slope(ind["rsi"], idx, window)
    ms = normalized_slope(ind["macd"], idx, window)
    if rs is None or ms is None or rs == 0 or ms == 0:
        return None
    if rs*ms <= 0 or abs(rs) <= abs(ms):
        return None
    return "LONG" if rs > 0 else "SHORT"


def candle_color(ind, idx):
    if ind["close"][idx] > ind["open"][idx]:
        return "LONG"
    if ind["close"][idx] < ind["open"][idx]:
        return "SHORT"
    return "DOJI"


def h1_pattern(ind, idx, direction, base_tolerance=0.15):
    """Check the user's 4- or 5-candle body-only model on closed H1 bars."""
    for count in (4, 5):
        start = idx-count+1
        if start < 0:
            continue
        ix = list(range(start, idx+1))
        colors = [candle_color(ind, k) for k in ix]
        bodies = [abs(ind["close"][k]-ind["open"][k]) for k in ix]
        if any(b <= 0 for b in bodies):
            continue
        first = "SHORT" if direction == "LONG" else "LONG"
        second = direction
        if colors[0] != first or colors[1] != second or bodies[1] <= bodies[0]:
            continue
        # Align the body bases: bullish bodies start at open; bearish bodies start at close.
        base0 = min(ind["open"][ix[0]], ind["close"][ix[0]])
        base1 = min(ind["open"][ix[1]], ind["close"][ix[1]])
        tolerance = base_tolerance*bodies[1]
        if abs(base0-base1) > tolerance:
            continue
        if count == 4:
            if colors[2] in ("DOJI",) or colors[3] != direction:
                continue
            # Third candle is unrestricted in length but should not contradict the final bar.
            if colors[2] not in (direction, first):
                continue
            return True
        # Five-bar model: middle candle unrestricted; penultimate is inverse;
        # final closed candle confirms the requested direction.
        if colors[3] != first or colors[4] != direction:
            continue
        return True
    return False


def two_of_three(ind, idx, direction):
    if idx < 2:
        return False
    colors = [candle_color(ind, k) for k in range(idx-2, idx+1)]
    return colors.count(direction) >= 2


def signal_at(m5, m15, h1, i, slope_window=5):
    close_time = m5["times"][i]+SECONDS["M5"]
    mi = latest_closed(m15["times"], close_time, SECONDS["M15"])
    hi = latest_closed(h1["times"], close_time, SECONDS["H1"])
    if mi < 0 or hi < 0:
        return None
    # Require recent uninterrupted observations for all three timeframes.
    if not contiguous(m5["times"], i-19, i, SECONDS["M5"]):
        return None
    if mi < 19 or not contiguous(m15["times"], mi-19, mi, SECONDS["M15"]):
        return None
    if hi < 19 or not contiguous(h1["times"], hi-19, hi, SECONDS["H1"]):
        return None
    hdir = indicator_direction(h1, hi, slope_window)
    mdir = indicator_direction(m15, mi, slope_window)
    tdir = indicator_direction(m5, i, slope_window)
    if hdir not in ("LONG", "SHORT") or mdir != hdir or tdir != hdir:
        return None
    if not h1_pattern(h1, hi, hdir):
        return None
    if not two_of_three(m15, mi, hdir) or not two_of_three(m5, i, hdir):
        return None
    return hdir


def backtest_pair(pair, data, split, slope_window):
    bars = {tf: data[tf] for tf in SECONDS}
    if any(len(bars[tf]) < 100 for tf in SECONDS):
        return None, "HISTORIQUE_INSUFFISANT"
    ind = {tf: indicators(bars[tf]) for tf in SECONDS}
    first = ind["M5"]["times"][0]
    end = ind["M5"]["times"][-1]+SECONDS["M5"]
    cutoff = first+(end-first)*split
    trades = []
    # i is the completed signal M5 candle; trade result is the very next M5 candle.
    for i in range(19, len(bars["M5"])-1):
        direction = signal_at(ind["M5"], ind["M15"], ind["H1"], i, slope_window)
        if not direction:
            continue
        nxt = i+1
        entry = ind["M5"]["open"][nxt]
        exit_price = ind["M5"]["close"][nxt]
        pip = PIP[pair]
        gross = (exit_price-entry)/pip if direction == "LONG" else (entry-exit_price)/pip
        trades.append({
            "pair": pair, "direction": direction,
            "signal_time": bars["M5"][i]["openTime"],
            "entry_time": bars["M5"][nxt]["openTime"],
            "exit_time": bars["M5"][nxt]["openTime"],
            "gross_pips": round(gross, 3),
            "raw_win": gross > 0,
            "period": "IN_SAMPLE" if ind["M5"]["times"][i] < cutoff else "OUT_OF_SAMPLE"
        })
    return trades, "OK"


def summarize(trades, cost):
    if not trades:
        return {"trades": 0, "net_win_rate_pct": None, "net_expectancy_pips": None,
                "net_total_pips": 0.0, "profit_factor": None}
    nets = [t["gross_pips"]-cost for t in trades]
    wins = [x for x in nets if x > 0]
    losses = [-x for x in nets if x < 0]
    return {
        "trades": len(trades),
        "net_wins": len(wins),
        "net_win_rate_pct": round(100*len(wins)/len(trades), 2),
        "gross_directional_win_rate_pct": round(100*sum(t["raw_win"] for t in trades)/len(trades), 2),
        "net_expectancy_pips": round(sum(nets)/len(nets), 4),
        "net_total_pips": round(sum(nets), 2),
        "profit_factor": round(sum(wins)/sum(losses), 3) if losses else None,
        "average_gross_pips": round(sum(t["gross_pips"] for t in trades)/len(trades), 3)
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-file", required=True)
    ap.add_argument("--output", default="rsi-macd-h1-m15-m5-report.json")
    ap.add_argument("--split", type=float, default=0.70)
    ap.add_argument("--slope-window", type=int, default=5)
    ap.add_argument("--cost-pips", default="0,1.2,2.0")
    args = ap.parse_args()
    if not 0.5 <= args.split <= 0.9 or args.slope_window not in (3, 5, 8):
        raise SystemExit("Paramètres split/fenêtre invalides")
    payload = json.loads(Path(args.data_file).read_text(encoding="utf-8"))
    if payload.get("source") != "Deriv public WebSocket candles":
        raise SystemExit("Source Deriv non reconnue")
    costs = [float(x) for x in args.cost_pips.split(",")]
    all_trades, pair_status = [], {}
    for pair in PAIRS:
        data = payload.get("pairs", {}).get(pair, {})
        if data.get("status") != "OK":
            pair_status[pair] = "UNAVAILABLE"
            continue
        trades, status = backtest_pair(pair, data, args.split, args.slope_window)
        pair_status[pair] = status
        if trades:
            all_trades.extend(trades)
    report = {
        "strategy": "RSI-MACD H1/M15/M5 — user-defined rules — research only",
        "source": payload["source"], "generated_at_utc": payload.get("generated_at_utc"),
        "split_chronological_in_sample": args.split, "slope_window": args.slope_window,
        "slope_normalization_window": 20,
        "rules": {
            "H1": "RSI and MACD same direction; normalized RSI slope magnitude strictly greater; body-only 4- or 5-candle pattern",
            "M15": "same indicator direction as H1; at least 2 of last 3 completed candles same directional color",
            "M5": "same indicator direction as H1/M15; at least 2 of last 3 completed candles same directional color",
            "entry": "next M5 open; evaluate only the next completed M5 candle close",
            "win_definition": "directional close-to-open move strictly positive; doji/flat is not a win",
            "candle_alignment": "H1 body-base tolerance 15% of second candle body; wicks ignored",
            "slope": "OLS slope over selected 3/5/8 observations divided by standard deviation of last 20 observations",
            "costs": "scenario assumptions in pips per completed one-candle idea; actual historical spread/commission/slippage unavailable"
        },
        "pairs": pair_status,
        "sample": {},
        "scenarios": {},
        "warnings": [
            "A one-candle directional win rate is not a guarantee of profitability.",
            "Costs are scenario assumptions; actual historical bid/ask and slippage are not supplied by the candle archive.",
            "65% is a target only, not a claimed result."
        ]
    }
    for period in ("IN_SAMPLE", "OUT_OF_SAMPLE"):
        subset = [t for t in all_trades if t["period"] == period]
        report["sample"][period] = {
            "trades": len(subset),
            "by_pair": {p: len([t for t in subset if t["pair"] == p]) for p in PAIRS}
        }
        report["scenarios"][period] = {
            str(cost): summarize(subset, cost) for cost in costs
        }
    report["per_pair_out_of_sample"] = {
        p: {str(cost): summarize([t for t in all_trades if t["pair"] == p and t["period"] == "OUT_OF_SAMPLE"], cost)
            for cost in costs} for p in PAIRS
    }
    Path(args.output).write_text(json.dumps(report, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    print(json.dumps({"sample": report["sample"], "out_of_sample": report["scenarios"]["OUT_OF_SAMPLE"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
