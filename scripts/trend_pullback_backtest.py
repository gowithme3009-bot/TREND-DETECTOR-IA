#!/usr/bin/env python3
"""Backtest strict du moteur Trend Pullback M5 : une seule bougie suivante.

Rejoue les conditions du détecteur live sur un export historique Deriv séparé.
Aucun ordre, SL/TP simulé ou cours futur n'intervient dans la décision du signal.
"""
import argparse
import bisect
import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

PAIRS = ("EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCHF", "USDCAD", "NZDUSD")
LABELS = {p: p[:3] + "/" + p[3:] for p in PAIRS}


def stamp(bar):
    value = datetime.fromisoformat(bar["openTime"].replace("Z", "+00:00"))
    if value.tzinfo is None:
        raise ValueError("horodatage sans fuseau")
    return value.astimezone(timezone.utc)


def ema(values, period):
    out = [None] * len(values)
    if len(values) < period:
        return out
    value = sum(values[:period]) / period
    out[period - 1] = value
    alpha = 2.0 / (period + 1)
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
        gains += max(delta, 0.0)
        losses += max(-delta, 0.0)
    gains /= period
    losses /= period
    out[period] = 100.0 if losses == 0 else 100 - 100 / (1 + gains / losses)
    for i in range(period + 1, len(values)):
        delta = values[i] - values[i - 1]
        gains = (gains * (period - 1) + max(delta, 0.0)) / period
        losses = (losses * (period - 1) + max(-delta, 0.0)) / period
        out[i] = 100.0 if losses == 0 else 100 - 100 / (1 + gains / losses)
    return out


def macd_lines(closes):
    fast, slow = ema(closes, 12), ema(closes, 26)
    main = [None if fast[i] is None or slow[i] is None else fast[i] - slow[i] for i in range(len(closes))]
    valid = [(i, v) for i, v in enumerate(main) if v is not None]
    signal_values = ema([v for _, v in valid], 9)
    signal = [None] * len(main)
    for (i, _), value in zip(valid, signal_values):
        signal[i] = value
    return main, signal


def true_ranges(bars):
    out = []
    for i, bar in enumerate(bars):
        high, low = float(bar["high"]), float(bar["low"])
        previous = float(bars[i - 1]["close"]) if i else float(bar["close"])
        out.append(max(high - low, abs(high - previous), abs(low - previous)))
    return out


def timeframe_bias(bars):
    closes = [float(b["close"]) for b in bars]
    if len(closes) < 51:
        return None
    e20, e50, rv = ema(closes, 20), ema(closes, 50), rsi(closes, 14)
    i = len(closes) - 1
    if None in (e20[i], e50[i], rv[i]):
        return None
    if e20[i] > e50[i] and closes[i] > e20[i] and rv[i] >= 50:
        return "HAUSSIÈRE"
    if e20[i] < e50[i] and closes[i] < e20[i] and rv[i] <= 50:
        return "BAISSIÈRE"
    return "NEUTRE"


def closed_prefix(bars, cutoff, seconds):
    return [b for b in bars if stamp(b) + timedelta(seconds=seconds) <= cutoff]


def contiguous(bars, seconds=300):
    try:
        return all((stamp(bars[i]) - stamp(bars[i - 1])).total_seconds() == seconds
                   for i in range(1, len(bars)))
    except (KeyError, TypeError, ValueError):
        return False


def candle_pattern(bars, direction):
    sign = 1 if direction == "HAUSSIÈRE" else -1
    if len(bars) not in (4, 5) or not contiguous(bars):
        return False

    def body(b):
        return sign * (float(b["close"]) - float(b["open"]))

    def valid(b):
        o, h, low, c = (float(b[k]) for k in ("open", "high", "low", "close"))
        return h >= max(o, c, low) and low <= min(o, c, h)

    def aligned(a, b):
        ra = float(a["high"]) - float(a["low"])
        rb = float(b["high"]) - float(b["low"])
        scale = max(abs(float(a["close"])), abs(float(b["close"])), 1.0)
        tolerance = max(min(ra, rb) * 0.15, scale * 1e-8)
        key = "low" if sign > 0 else "high"
        return abs(float(a[key]) - float(b[key])) <= tolerance

    if not all(valid(b) for b in bars):
        return False
    a, b = bars[0], bars[1]
    sizes = [body(x) for x in bars]
    if not (sizes[0] < 0 < sizes[1] and abs(sizes[1]) > abs(sizes[0]) and aligned(a, b)):
        return False
    if len(bars) == 4:
        return sizes[2] > 0 and sizes[3] > 0
    return sizes[2] > 0 and sizes[3] < 0 and sizes[4] > 0


def bias_at_cutoff(bars, cutoff, seconds, timestamps=None):
    # Recherche binaire : ne reparcourt jamais tout l'historique pour chaque M5.
    timestamps = timestamps if timestamps is not None else [stamp(bar) for bar in bars]
    last = bisect.bisect_right(timestamps, cutoff - timedelta(seconds=seconds)) - 1
    if last < 59:
        return None
    closed = bars[max(0, last - 219):last + 1]
    if len(closed) < 60 or not contiguous(closed[-3:], seconds):
        return None
    return timeframe_bias(closed)


def signal_at(m5, i, indicators, m15, h1, m15_times=None, h1_times=None):
    """Conditions identiques à trendPullbackSignal / trend_pullback_signal."""
    if i < 119:
        return None, "historique M5 insuffisant"
    cutoff = stamp(m5[i]) + timedelta(minutes=5)
    direction15 = bias_at_cutoff(m15, cutoff, 900, m15_times)
    direction1h = bias_at_cutoff(h1, cutoff, 3600, h1_times)
    if direction15 is None or direction1h is None or direction15 != direction1h or direction15 == "NEUTRE":
        return None, "contexte M15/H1 non aligné"
    direction = direction15
    sign = 1 if direction == "HAUSSIÈRE" else -1
    closes, e20, e50, rv, main, macd_signal, tr, atr_values, atr_percentiles = indicators
    required = (e20[i], e20[i-1], e50[i], rv[i], rv[i-1], main[i], main[i-1], main[i-2], macd_signal[i])
    if any(v is None for v in required):
        return None, "indicateurs incomplets"
    atr = atr_values[i]
    if atr is None or atr <= 0:
        return None, "ATR nul"
    sample = atr_percentiles[max(0, i-99):i+1]
    if len(sample) < 20:
        return None, "historique ATR insuffisant"
    percentile = sum(v <= sample[-1] for v in sample) / len(sample)
    if percentile < .10 or percentile > .90:
        return None, "volatilité hors percentiles 10–90"
    if sign * (e20[i] - e50[i]) <= 0:
        return None, "tendance M5 incohérente"
    pullback = any(
        float(bar["low"]) <= e20[i-4+j] + atr*.25 if sign > 0
        else float(bar["high"]) >= e20[i-4+j] - atr*.25
        for j, bar in enumerate(m5[i-4:i])
    )
    if not pullback:
        return None, "repli EMA20 absent"
    reclaim = (
        float(m5[i-1]["close"]) <= e20[i-1] + atr*.10 and closes[i] > e20[i]
        if sign > 0 else
        float(m5[i-1]["close"]) >= e20[i-1] - atr*.10 and closes[i] < e20[i]
    )
    if not reclaim:
        return None, "reprise EMA20 absente"
    if not (rv[i-1] <= 50 < rv[i] if sign > 0 else rv[i-1] >= 50 > rv[i]):
        return None, "RSI ne franchit pas 50"
    if not (main[i] > main[i-1] > main[i-2] and main[i] > macd_signal[i]
            if sign > 0 else
            main[i] < main[i-1] < main[i-2] and main[i] < macd_signal[i]):
        return None, "MACD non confirmé"
    model = 4 if candle_pattern(m5[i-3:i+1], direction) else 5 if candle_pattern(m5[i-4:i+1], direction) else 0
    if not model:
        return None, "modèle de bougies absent"
    return {
        "direction": direction, "model_bars": model, "rsi": round(rv[i], 2),
        "atr_percentile": round(percentile * 100, 1), "entry": closes[i],
        "signal_open_utc": m5[i]["openTime"],
        "m15_bias": direction15, "h1_bias": direction1h,
    }, "signal confirmé"


def evaluate_pair(symbol, data, start_utc, end_utc):
    m5_all, m15, h1 = (data[k] for k in ("M5", "M15", "H1"))
    if min(len(m5_all), len(m15), len(h1)) < 60:
        raise ValueError("historique M5/M15/H1 insuffisant")
    records, counts = [], defaultdict(int)
    # Bornes calculées une seule fois : l'historique antérieur reste disponible
    # pour les indicateurs, mais seules les bougies de la fenêtre sont rejouées.
    m5_times = [stamp(bar) for bar in m5_all]
    m15_times = [stamp(bar) for bar in m15]
    h1_times = [stamp(bar) for bar in h1]
    first = max(119, bisect.bisect_left(m5_times, start_utc))
    stop = min(len(m5_all) - 1, bisect.bisect_left(m5_times, end_utc))
    for i in range(first, stop):
        signal_time = m5_times[i]
        # Reproduit les limites du scanner live : 500 bougies M5,
        # 220 bougies M15/H1, toutes clôturées au moment du signal.
        m5 = m5_all[max(0, i-499):i+1]
        local_i = len(m5) - 1
        if not contiguous(m5[max(0, local_i-4):local_i+1]):
            counts["rejected_m5_gap"] += 1
            continue
        closes = [float(b["close"]) for b in m5]
        e20, e50, rv = ema(closes, 20), ema(closes, 50), rsi(closes, 14)
        main, macd_signal = macd_lines(closes)
        tr = true_ranges(m5)
        atr_values, atr_percentiles = [None] * len(m5), [None] * len(m5)
        for end in range(13, len(m5)):
            value = sum(tr[end-13:end+1]) / 14
            atr_values[end] = value
            atr_percentiles[end] = value / closes[end] if closes[end] > 0 else None
        indicators = (closes, e20, e50, rv, main, macd_signal, tr, atr_values, atr_percentiles)
        signal, reason = signal_at(m5, local_i, indicators, m15, h1, m15_times, h1_times)
        if not signal:
            counts["no_signal:" + reason] += 1
            continue
        next_bar = m5_all[i + 1]
        if (stamp(next_bar) - stamp(m5_all[i])).total_seconds() != 300:
            counts["not_evaluable_missing_next_candle"] += 1
            continue
        o, c = float(next_bar["open"]), float(next_bar["close"])
        result = classify_next_candle(signal["direction"], o, c)
        pip = .01 if symbol.endswith("JPY") else .0001
        movement = (c - o) / pip * (1 if signal["direction"] == "HAUSSIÈRE" else -1)
        records.append({
            "pair": LABELS[symbol], **signal,
            "evaluation_open_utc": next_bar["openTime"],
            "next_candle_open": o, "next_candle_close": c,
            "result": result, "directional_body_pips_before_costs": round(movement, 2),
        })
    return records, dict(counts)


def classify_next_candle(direction, open_price, close_price):
    if close_price == open_price:
        return "NEUTRE"
    return "GAGNÉE" if (close_price > open_price) == (direction == "HAUSSIÈRE") else "PERDUE"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-file", required=True)
    parser.add_argument("--output", default="trend-pullback-exact-report.json")
    parser.add_argument("--start-utc", default="2026-11-01T00:00:00Z",
                        help="Début inclusif de la fenêtre de comptage (UTC)")
    parser.add_argument("--end-utc", default="2026-12-09T00:00:00Z",
                        help="Fin exclusive de la fenêtre de comptage (UTC)")
    args = parser.parse_args()
    start_utc = datetime.fromisoformat(args.start_utc.replace("Z", "+00:00"))
    end_utc = datetime.fromisoformat(args.end_utc.replace("Z", "+00:00"))
    if start_utc.tzinfo is None or end_utc.tzinfo is None or end_utc <= start_utc:
        raise SystemExit("Fenêtre UTC invalide")
    payload = json.loads(Path(args.data_file).read_text(encoding="utf-8"))
    if payload.get("source") != "Deriv public WebSocket candles":
        raise SystemExit("Fichier Deriv non reconnu")
    all_records, pair_reports = [], []
    for symbol in PAIRS:
        data = payload.get("pairs", {}).get(symbol, {})
        if data.get("status") != "OK":
            pair_reports.append({"pair": LABELS[symbol], "status": "INDISPONIBLE",
                                 "reason": data.get("reason", "données absentes")})
            continue
        try:
            records, diagnostics = evaluate_pair(symbol, data, start_utc, end_utc)
            all_records.extend(records)
            wins = sum(r["result"] == "GAGNÉE" for r in records)
            losses = sum(r["result"] == "PERDUE" for r in records)
            neutral = sum(r["result"] == "NEUTRE" for r in records)
            pair_reports.append({
                "pair": LABELS[symbol], "status": "OK",
                "signals": len(records), "wins": wins, "losses": losses, "neutral": neutral,
                "win_rate_percent": round(100*wins/(wins+losses), 1) if wins+losses else None,
                "diagnostics": diagnostics,
                "first_signal_utc": records[0]["signal_open_utc"] if records else None,
                "last_signal_utc": records[-1]["signal_open_utc"] if records else None,
            })
        except Exception as exc:
            pair_reports.append({"pair": LABELS[symbol], "status": "ERREUR", "reason": str(exc)})
    wins = sum(r["result"] == "GAGNÉE" for r in all_records)
    losses = sum(r["result"] == "PERDUE" for r in all_records)
    neutral = sum(r["result"] == "NEUTRE" for r in all_records)
    decisive = wins + losses
    report = {
        "strategy": "Trend Pullback M5 — règles du moteur live",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "source": payload["source"],
        "requested_window_utc": {"start_inclusive": start_utc.isoformat(),
                                 "end_exclusive": end_utc.isoformat()},
        "period_start_utc": min((r["signal_open_utc"] for r in all_records), default=None),
        "period_end_utc": max((r["evaluation_open_utc"] for r in all_records), default=None),
        "method": "Signal à clôture M5 après biais M15/H1 clos, EMA20/50, repli/reprise EMA20, RSI50, MACD 3 points, modèle 4/5 bougies, filtre ATR 10-90; résultat uniquement sur la bougie M5 suivante. Pas de bougie suivante continue = non évaluable.",
        "totals": {
            "signals": len(all_records), "wins": wins, "losses": losses, "neutral": neutral,
            "descriptive_win_rate_percent": round(100*wins/decisive, 1) if decisive else None,
            "gross_directional_body_pips_before_costs": round(sum(r["directional_body_pips_before_costs"] for r in all_records), 2),
            "sample_warning": "Échantillon insuffisant pour conclure" if decisive < 30 else "Descriptif seulement; validation hors échantillon et coûts réels encore nécessaires",
        },
        "pairs": pair_reports,
        "records": all_records,
        "limitations": [
            "Résultat directionnel d'une seule bougie, pas un rendement de portefeuille.",
            "Avant spread, commission, slippage et qualité d'exécution.",
            "Données Deriv indépendantes; les prix peuvent différer de BiQuote et MT5.",
            "Le moteur Python rejoue les règles live; le rapport ne prouve pas une rentabilité future.",
        ],
    }
    Path(args.output).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"strategy": report["strategy"], "source": report["source"],
                      "totals": report["totals"], "pairs": pair_reports}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
