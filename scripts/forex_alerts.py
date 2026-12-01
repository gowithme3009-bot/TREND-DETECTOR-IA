#!/usr/bin/env python3
"""Surveillance EUR/USD M5 et notifications ntfy. Aucun ordre n'est envoyé."""
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

API = "https://biquote.io/api/EURUSD/ohlc?interval=5m&limit=100"
NTFY_TOPIC = "trend-detector-eurusd-a3719549093ab95ffe114547e230a247"
STATE_PATH = Path("data/ntfy-alert-state.json")


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "TREND-DETECTOR-IA/1.0"})
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.loads(response.read().decode("utf-8"))


def ema(values, period):
    if len(values) < period:
        return [None] * len(values)
    out = [None] * len(values)
    prev = sum(values[:period]) / period
    out[period - 1] = prev
    k = 2.0 / (period + 1)
    for i in range(period, len(values)):
        prev = values[i] * k + prev * (1.0 - k)
        out[i] = prev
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
    out[period] = 100.0 if losses == 0 else 100.0 - 100.0 / (1.0 + gains / losses)
    for i in range(period + 1, len(values)):
        delta = values[i] - values[i - 1]
        gains = (gains * (period - 1) + max(delta, 0.0)) / period
        losses = (losses * (period - 1) + max(-delta, 0.0)) / period
        out[i] = 100.0 if losses == 0 else 100.0 - 100.0 / (1.0 + gains / losses)
    return out


def send_ntfy(title, message, tags="chart_with_downwards_trend,warning"):
    request = urllib.request.Request(
        "https://ntfy.sh/" + NTFY_TOPIC,
        data=message.encode("utf-8"),
        headers={
            "Title": title,
            "Priority": "default",
            "Tags": tags,
            "Content-Type": "text/plain; charset=utf-8",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        if response.status < 200 or response.status >= 300:
            raise RuntimeError("ntfy a répondu HTTP " + str(response.status))


def load_state():
    if not STATE_PATH.exists():
        return {"first_alert_active": False, "last_cross_below_70": "", "first_bull_alert_active": False, "last_cross_above_30": ""}
    try:
        return json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"first_alert_active": False, "last_cross_below_70": "", "first_bull_alert_active": False, "last_cross_above_30": ""}


def save_state(state):
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    data = get_json(API)
    raw = data.get("bars")
    if not isinstance(raw, list):
        raise RuntimeError("Réponse OHLC invalide : champ bars absent.")
    bars = sorted(
        [b for b in raw if not b.get("isOpen") and all(k in b for k in ("openTime", "close"))],
        key=lambda b: b["openTime"],
    )
    if len(bars) < 40:
        raise RuntimeError("Historique M5 insuffisant : " + str(len(bars)) + " bougies clôturées.")
    closes = [float(b["close"]) for b in bars]
    fast, slow = ema(closes, 12), ema(closes, 26)
    macd = [None if fast[i] is None or slow[i] is None else fast[i] - slow[i] for i in range(len(closes))]
    r = rsi(closes, 14)
    i = len(bars) - 1
    if any(v is None for v in (macd[i], macd[i-1], r[i], r[i-1], macd[i-2], r[i-2])):
        raise RuntimeError("Indicateurs non disponibles sur les dernières bougies.")
    bar_time = bars[i]["openTime"]
    macd_down = macd[i] < macd[i - 1]
    rsi_down = r[i] < r[i - 1]
    previous_macd_down = macd[i - 1] < macd[i - 2]
    previous_rsi_down = r[i - 1] < r[i - 2]
    two_steps_down = macd_down and rsi_down and previous_macd_down and previous_rsi_down

    macd_up = macd[i] > macd[i - 1]
    rsi_up = r[i] > r[i - 1]
    previous_macd_up = macd[i - 1] > macd[i - 2]
    previous_rsi_up = r[i - 1] > r[i - 2]
    two_steps_up = macd_up and rsi_up and previous_macd_up and previous_rsi_up

    state = load_state()
    # Alerte 1 : une seule notification au début de l'épisode de baisse confirmé.
    if two_steps_down and r[i] > 70 and not state.get("first_alert_active", False):
        send_ntfy(
            "EUR/USD M5 — Début de baisse",
            "MACD et RSI baissent ensemble sur deux comparaisons de bougies clôturées. RSI : "
            + format(r[i], ".1f") + ". Surveillance technique uniquement, aucun ordre.",
        )
        state["first_alert_active"] = True
        state["first_alert_bar"] = bar_time
        save_state(state)
        print("Alerte 1 envoyée à ntfy.")
    elif not (two_steps_down and r[i] > 70):
        state["first_alert_active"] = False

    # Alerte 2 : franchissement de 70 vers le bas pendant que le MACD baisse.
    crossed = r[i - 1] >= 70 and r[i] < 70 and macd_down
    if crossed and state.get("last_cross_below_70") != bar_time:
        send_ntfy(
            "EUR/USD M5 — RSI sous 70",
            "Le RSI vient de franchir 70 vers le bas tandis que le MACD continue de baisser. RSI : "
            + format(r[i], ".1f") + ". Surveillance technique uniquement, aucun ordre.",
        )
        state["last_cross_below_70"] = bar_time
        save_state(state)
        print("Alerte 2 envoyée à ntfy.")

    # Alerte 3 : une seule notification au début de l'épisode de hausse confirmé.
    # Condition symétrique à l'alerte 1 : RSI sous 30.
    if two_steps_up and r[i] < 30 and not state.get("first_bull_alert_active", False):
        send_ntfy(
            "EUR/USD M5 — Début de hausse",
            "MACD et RSI montent ensemble sur deux comparaisons de bougies clôturées. RSI : "
            + format(r[i], ".1f") + ". Surveillance technique uniquement, aucun ordre.",
            tags="chart_with_upwards_trend,white_check_mark",
        )
        state["first_bull_alert_active"] = True
        state["first_bull_alert_bar"] = bar_time
        save_state(state)
        print("Alerte 3 envoyée à ntfy.")
    elif not (two_steps_up and r[i] < 30):
        state["first_bull_alert_active"] = False

    # Alerte 4 : franchissement de 30 vers le haut pendant que le MACD monte.
    crossed_up = r[i - 1] <= 30 and r[i] > 30 and macd_up
    if crossed_up and state.get("last_cross_above_30") != bar_time:
        send_ntfy(
            "EUR/USD M5 — RSI au-dessus de 30",
            "Le RSI vient de franchir 30 vers le haut tandis que le MACD continue de monter. RSI : "
            + format(r[i], ".1f") + ". Surveillance technique uniquement, aucun ordre.",
            tags="chart_with_upwards_trend,white_check_mark",
        )
        state["last_cross_above_30"] = bar_time
        save_state(state)
        print("Alerte 4 envoyée à ntfy.")

    save_state(state)
    print("Contrôle terminé : EUR/USD M5, bougie clôturée " + bar_time + ", RSI " + format(r[i], ".1f") + ".")


if __name__ == "__main__":
    try:
        main()
    except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError, KeyError) as exc:
        print("ERREUR : " + str(exc), file=sys.stderr)
        sys.exit(1)
