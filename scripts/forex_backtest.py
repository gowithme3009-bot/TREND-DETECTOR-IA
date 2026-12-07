#!/usr/bin/env python3
"""Backtest descriptif sans ordre : rejoue les règles actives sur des bougies clôturées."""

import argparse
import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

from scripts.forex_alerts import (
    SYMBOLS,
    active_signal_rules,
    detect_conditions,
    ema,
    fetch_timeframe_bars,
    get_json,
    prepare_closed_bars,
    rsi,
    strategy_quality_score,
    timeframe_bias,
    validate_latest_bar_freshness,
)

API = "https://biquote.io/api/{symbol}/ohlc?interval={interval}&limit={limit}"
MAIN_STRATEGIES = {"rsi_30_70", "rsi_extreme"}
RULE_PRIORITY = (
    "bullish_30_70",
    "bearish_30_70",
    "extreme_bullish",
    "extreme_bearish",
    "zone_bullish_30_50",
    "zone_bullish_50_70",
    "zone_bearish_50_70",
    "zone_bearish_30_50",
)


def utc_open_time(bar):
    value = bar.get("openTime")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("horodatage sans fuseau horaire")
    return parsed.astimezone(timezone.utc)


def closed_bars_at(bars, cutoff, interval_seconds):
    """Retourne uniquement les bougies déjà clôturées à l'instant cutoff."""
    return [
        bar for bar in bars
        if utc_open_time(bar) + timedelta(seconds=interval_seconds) <= cutoff
    ]


def next_three_m5_are_contiguous(bars, index):
    """Exige trois bougies M5 consécutives après le signal pour évaluer son résultat."""
    if index < 0 or index + 3 >= len(bars):
        return False
    try:
        stamps = [utc_open_time(bars[position]) for position in range(index, index + 4)]
    except (AttributeError, TypeError, ValueError):
        return False
    return all(
        (stamps[position] - stamps[position - 1]).total_seconds() == 300
        for position in range(1, len(stamps))
    )


def directional_outcome(direction, entry, final_close, pip_size):
    """Mesure le mouvement directionnel brut, avant spread, commission et glissement."""
    sign = 1 if direction == "HAUSSIÈRE" else -1 if direction == "BAISSIÈRE" else 0
    if not sign or pip_size <= 0:
        raise ValueError("direction ou taille de pip invalide")
    movement_pips = sign * (float(final_close) - float(entry)) / pip_size
    result = "GAGNÉE" if movement_pips > 0 else "PERDUE" if movement_pips < 0 else "NEUTRE"
    return result, round(movement_pips, 2)


def backtest_pair(symbol, label, m5_bars, m15_bars, h1_bars):
    """Rejoue la priorité du laboratoire, sans utiliser de bougie future pour le signal."""
    if len(m5_bars) < 80:
        raise RuntimeError("historique M5 insuffisant pour le backtest")
    closes = [float(bar["close"]) for bar in m5_bars]
    fast, slow = ema(closes, 12), ema(closes, 26)
    macd = [None if fast[i] is None or slow[i] is None else fast[i] - slow[i] for i in range(len(closes))]
    rsi_values = rsi(closes, 14)
    pip_size = 0.01 if symbol.endswith("JPY") else 0.0001
    records = []
    rule_audit = {
        key: {"detected": 0, "rejected_m15_h1": 0, "rejected_direction_conflict": 0,
              "superseded_by_priority": 0, "rejected_quality": 0, "evaluated": 0}
        for key in RULE_PRIORITY
    }
    diagnostics = {
        "candidate_rules_detected": 0,
        "rejected_by_m15_h1": 0,
        "rejected_by_direction_conflict": 0,
        "rejected_by_quality_score": 0,
        "quality_rejection_reasons": {
            "macd_alignment": 0, "rsi_momentum": 0, "candle_pattern": 0,
            "timeframe_context": 0, "volatility": 0,
        },
        "quality_rejection_details": [],
        "rule_audit": rule_audit,
    }

    for index in range(60, len(m5_bars) - 3):
        if not next_three_m5_are_contiguous(m5_bars, index):
            continue
        if macd[index] is None or rsi_values[index] is None:
            continue

        # Les règles RSI/MACD et les modèles de bougies n'utilisent que les 20
        # dernières valeurs et les 5 dernières bougies : éviter de recopier
        # tout l'historique à chaque index.
        recent_macd = macd[max(0, index - 19):index + 1]
        recent_rsi = rsi_values[max(0, index - 19):index + 1]
        recent_bars = m5_bars[max(0, index - 4):index + 1]
        conditions = detect_conditions(recent_macd, recent_rsi, bars=recent_bars)
        candidates = active_signal_rules(conditions)
        if not candidates:
            continue
        diagnostics["candidate_rules_detected"] += len(candidates)
        for rule in candidates:
            rule_audit[rule[0]]["detected"] += 1

        # Le préfixe complet n'est construit que pour un candidat, car le score
        # ATR et les filtres temporels ont besoin de l'historique antérieur.
        prefix_bars = m5_bars[:index + 1]
        signal_close_time = utc_open_time(m5_bars[index]) + timedelta(minutes=5)
        m15_prefix = closed_bars_at(m15_bars, signal_close_time, 15 * 60)
        h1_prefix = closed_bars_at(h1_bars, signal_close_time, 60 * 60)
        m15_direction = timeframe_bias(m15_prefix) if len(m15_prefix) >= 51 else None
        h1_direction = timeframe_bias(h1_prefix) if len(h1_prefix) >= 51 else None

        eligible = []
        for rule in candidates:
            condition_key, direction, strategy_key, strategy_label = rule
            if strategy_key in MAIN_STRATEGIES and not (
                m15_direction == direction and h1_direction == direction
            ):
                diagnostics["rejected_by_m15_h1"] += 1
                rule_audit[condition_key]["rejected_m15_h1"] += 1
                continue
            eligible.append(rule)
        if not eligible:
            continue

        directions = {rule[1] for rule in eligible}
        if len(directions) != 1:
            diagnostics["rejected_by_direction_conflict"] += 1
            for rule in eligible:
                rule_audit[rule[0]]["rejected_direction_conflict"] += 1
            continue
        direction = next(iter(directions))
        selected = next(
            (rule for key in RULE_PRIORITY for rule in eligible if rule[0] == key),
            None,
        )
        if selected is None:
            continue
        selected_key, direction, strategy_key, strategy_label = selected
        for rule in eligible:
            if rule[0] != selected_key:
                rule_audit[rule[0]]["superseded_by_priority"] += 1

        try:
            m5_direction = timeframe_bias(prefix_bars)
        except (RuntimeError, ValueError, TypeError):
            m5_direction = "NEUTRE"
        timeframe_points = 20 if strategy_key in MAIN_STRATEGIES else (
            20 if m5_direction == direction else 10 if m5_direction == "NEUTRE" else 0
        )
        quality = strategy_quality_score(
            recent_macd, recent_rsi, prefix_bars, direction, timeframe_points
        )
        if not quality["accepted"]:
            diagnostics["rejected_by_quality_score"] += 1
            rule_audit[selected_key]["rejected_quality"] += 1
            breakdown = quality["breakdown"]
            for component, points in (
                ("macd_alignment", breakdown["macd"]),
                ("rsi_momentum", breakdown["rsi"]),
                ("candle_pattern", breakdown["bougies"]),
                ("timeframe_context", breakdown["contexte"]),
                ("volatility", breakdown["volatilite"]),
            ):
                if points == 0:
                    diagnostics["quality_rejection_reasons"][component] += 1
            diagnostics["quality_rejection_details"].append({
                "rule_key": selected_key,
                "strategy": strategy_key,
                "direction": direction,
                "signal_candle_open_utc": m5_bars[index]["openTime"],
                "score": quality["score"],
                "level": quality["level"],
                "breakdown": quality["breakdown"],
                "atr_percentile": quality["atr_percentile"],
            })
            continue

        entry = float(m5_bars[index]["close"])
        final_close = float(m5_bars[index + 3]["close"])
        outcome, movement_pips = directional_outcome(direction, entry, final_close, pip_size)
        rule_audit[selected_key]["evaluated"] += 1
        records.append({
            "pair": label,
            "symbol": symbol,
            "rule_key": selected_key,
            "strategy": strategy_key,
            "rule": strategy_label,
            "direction": direction,
            "signal_candle_open_utc": m5_bars[index]["openTime"],
            "evaluation_candle_open_utc": m5_bars[index + 3]["openTime"],
            "entry_reference": entry,
            "evaluation_close": final_close,
            "result": outcome,
            "directional_movement_pips_before_costs": movement_pips,
            "quality_score": quality["score"],
            "m15_bias_at_signal": m15_direction or "INDISPONIBLE",
            "h1_bias_at_signal": h1_direction or "INDISPONIBLE",
        })
    diagnostics["signals_evaluated"] = len(records)
    return records, diagnostics


def summarize(records):
    """Sépare chaque règle RSI et chaque direction, sans les agréger abusivement."""
    groups = defaultdict(list)
    for record in records:
        rule_key = record.get("rule_key", record["strategy"])
        groups[(record["pair"], rule_key, record["direction"])].append(record)
    result = []
    for (pair, rule_key, direction), items in sorted(groups.items()):
        wins = sum(item["result"] == "GAGNÉE" for item in items)
        losses = sum(item["result"] == "PERDUE" for item in items)
        neutral = sum(item["result"] == "NEUTRE" for item in items)
        decisive = wins + losses
        result.append({
            "pair": pair,
            "rule_key": rule_key,
            "direction": direction,
            "strategy": items[0]["strategy"],
            "signals": len(items),
            "wins": wins,
            "losses": losses,
            "neutral": neutral,
            "descriptive_win_rate_before_costs_percent": round(100 * wins / decisive, 1) if decisive else None,
            "gross_directional_movement_pips_before_costs": round(
                sum(item["directional_movement_pips_before_costs"] for item in items), 2
            ),
            "average_quality_score": round(sum(item["quality_score"] for item in items) / len(items), 1),
        })
    return result


def load_deriv_history(history_path):
    """Charge un export Deriv séparé ; aucune donnée n'est mélangée à BiQuote."""
    payload = json.loads(Path(history_path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or payload.get("source") != "Deriv public WebSocket candles":
        raise RuntimeError("fichier historique Deriv absent ou source non reconnue")
    if not isinstance(payload.get("pairs"), dict):
        raise RuntimeError("structure de paires Deriv invalide")
    return payload


def run_backtest(source="biquote", history_path=None):
    if source not in ("biquote", "deriv"):
        raise ValueError("source doit être biquote ou deriv")
    deriv_history = load_deriv_history(history_path) if source == "deriv" and history_path else None
    if source == "deriv" and deriv_history is None:
        raise ValueError("--data-file est obligatoire pour le backtest Deriv")

    all_records = []
    pair_status = []
    for symbol, label in SYMBOLS.items():
        try:
            if source == "deriv":
                pair_data = deriv_history["pairs"].get(symbol)
                if not isinstance(pair_data, dict) or pair_data.get("status") != "OK":
                    reason = pair_data.get("reason", "paire absente de l'export Deriv") if isinstance(pair_data, dict) else "paire absente de l'export Deriv"
                    raise RuntimeError(reason)
                m5_bars = prepare_closed_bars(pair_data.get("M5"))
                m15_bars = prepare_closed_bars(pair_data.get("M15"))
                h1_bars = prepare_closed_bars(pair_data.get("H1"))
                if len(m5_bars) < 80 or len(m15_bars) < 60 or len(h1_bars) < 60:
                    raise RuntimeError("historique Deriv insuffisant sur M5/M15/H1")
            else:
                payload = get_json(API.format(symbol=symbol, interval="5m", limit=500))
                if not isinstance(payload, dict):
                    raise RuntimeError("réponse OHLC M5 invalide")
                m5_bars = prepare_closed_bars(payload.get("bars"))
                validate_latest_bar_freshness(m5_bars)
                m15_bars = fetch_timeframe_bars(symbol, "15m", 15 * 60)
                h1_bars = fetch_timeframe_bars(symbol, "1h", 60 * 60)

            records, diagnostics = backtest_pair(symbol, label, m5_bars, m15_bars, h1_bars)
            all_records.extend(records)
            pair_status.append({
                "pair": label,
                "status": "OK",
                "m5_bars": len(m5_bars),
                "m15_bars": len(m15_bars),
                "h1_bars": len(h1_bars),
                "m5_oldest_utc": m5_bars[0]["openTime"],
                "m5_newest_utc": m5_bars[-1]["openTime"],
                **diagnostics,
            })
        except Exception as exc:
            pair_status.append({"pair": label, "status": "INDISPONIBLE", "reason": str(exc)})

    signal_count = len(all_records)
    sample_status = (
        "AUCUN SIGNAL DANS LA FENÊTRE — aucun taux de réussite calculable"
        if signal_count == 0
        else "ÉCHANTILLON INSUFFISANT — aucune conclusion statistique"
        if signal_count < 30
        else "RÉSULTATS DESCRIPTIFS — validation indépendante encore nécessaire"
    )
    return {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "source": "BiQuote public OHLC" if source == "biquote" else "Deriv public WebSocket candles (historique indépendant)",
        "method": "M5 signal close; M15/H1 use only candles closed at signal time; outcome at close of the third following consecutive M5 candle.",
        "sample_status": sample_status,
        "total_signals": signal_count,
        "pairs": pair_status,
        "summary_by_pair_and_strategy": summarize(all_records),
        "records": all_records,
        "limitations": [
            "Le rapport ne constitue pas une probabilité de gain ni une garantie.",
            "Mouvement brut avant spread, commission, glissement et contraintes d'exécution.",
            "Les résultats Deriv sont indépendants et ne sont pas interchangeables avec les prix BiQuote ou MT5.",
            "Les bougies M5 interrompues par une fermeture de marché ou une lacune sont exclues de l'évaluation sur trois bougies consécutives.",
            "Les résultats descriptifs doivent être confirmés sur une période plus longue et par une source de prix indépendante.",
        ],
    }

def main():
    parser = argparse.ArgumentParser(description="Backtest descriptif Forex sans exécution d'ordres.")
    parser.add_argument("--source", choices=("biquote", "deriv"), default="biquote")
    parser.add_argument("--data-file", help="Export JSON Deriv requis lorsque --source=deriv")
    args = parser.parse_args()
    print(json.dumps(run_backtest(source=args.source, history_path=args.data_file), ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
