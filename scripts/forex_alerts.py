#!/usr/bin/env python3
"""Surveillance de 7 paires Forex en M5 avec MACD/RSI et notifications ntfy. Aucun ordre n'est envoyé."""
import json
import sys
import urllib.error
import urllib.request
import unicodedata
from pathlib import Path

SYMBOLS = {
    "EURUSD": "EUR/USD",
    "AUDUSD": "AUD/USD",
    "GBPUSD": "GBP/USD",
    "USDJPY": "USD/JPY",
    "USDCHF": "USD/CHF",
    "USDCAD": "USD/CAD",
    "NZDUSD": "NZD/USD",
}
API_BASE = "https://biquote.io/api/{symbol}/ohlc?interval=5m&limit=100"
NTFY_TOPIC = "trend-detector-eurusd-a3719549093ab95ffe114547e230a247"
STATE_PATH = Path("data/ntfy-alert-state.json")


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "TREND-DETECTOR-IA/1.0"})
    with urllib.request.urlopen(req, timeout=25) as response:
        return json.loads(response.read().decode("utf-8"))


def ema(values, period):
    out = [None] * len(values)
    if len(values) < period:
        return out
    previous = sum(values[:period]) / period
    out[period - 1] = previous
    factor = 2.0 / (period + 1)
    for index in range(period, len(values)):
        previous = values[index] * factor + previous * (1.0 - factor)
        out[index] = previous
    return out


def rsi(values, period=14):
    out = [None] * len(values)
    if len(values) <= period:
        return out
    gains = losses = 0.0
    for index in range(1, period + 1):
        delta = values[index] - values[index - 1]
        gains += max(delta, 0.0)
        losses += max(-delta, 0.0)
    gains /= period
    losses /= period
    out[period] = 100.0 if losses == 0 else 100.0 - 100.0 / (1.0 + gains / losses)
    for index in range(period + 1, len(values)):
        delta = values[index] - values[index - 1]
        gains = (gains * (period - 1) + max(delta, 0.0)) / period
        losses = (losses * (period - 1) + max(-delta, 0.0)) / period
        out[index] = 100.0 if losses == 0 else 100.0 - 100.0 / (1.0 + gains / losses)
    return out


def detect_conditions(macd, rsi_values):
    """Évalue les quatre règles sur les trois dernières bougies clôturées."""
    if len(macd) < 3 or len(rsi_values) < 3:
        raise ValueError("trois valeurs MACD et RSI sont nécessaires")
    recent_macd = macd[-3:]
    recent_rsi = rsi_values[-3:]
    if any(value is None for value in recent_macd + recent_rsi):
        raise ValueError("valeurs MACD/RSI manquantes")

    macd_down = recent_macd[2] < recent_macd[1]
    rsi_down = recent_rsi[2] < recent_rsi[1]
    two_steps_down = (
        macd_down and rsi_down
        and recent_macd[1] < recent_macd[0]
        and recent_rsi[1] < recent_rsi[0]
    )
    macd_up = recent_macd[2] > recent_macd[1]
    rsi_up = recent_rsi[2] > recent_rsi[1]
    two_steps_up = (
        macd_up and rsi_up
        and recent_macd[1] > recent_macd[0]
        and recent_rsi[1] > recent_rsi[0]
    )

    return {
        "bearish_start": two_steps_down and recent_rsi[2] > 70,
        "bearish_cross": recent_rsi[1] >= 70 and recent_rsi[2] < 70 and macd_down,
        "bullish_start": two_steps_up and recent_rsi[2] < 30,
        "bullish_cross": recent_rsi[1] <= 30 and recent_rsi[2] > 30 and macd_up,
        "macd_down": macd_down,
        "macd_up": macd_up,
        "two_steps_down": two_steps_down,
        "two_steps_up": two_steps_up,
    }


def send_ntfy(title, message, tags="chart_with_downwards_trend,warning"):
    request = urllib.request.Request(
        "https://ntfy.sh/" + NTFY_TOPIC,
        data=message.encode("utf-8"),
        headers={
            "Title": unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii"),
            "Priority": "default",
            "Tags": tags,
            "Content-Type": "text/plain; charset=utf-8",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        if response.status < 200 or response.status >= 300:
            raise RuntimeError("ntfy a répondu HTTP " + str(response.status))


def default_pair_state():
    return {
        "first_alert_active": False,
        "last_cross_below_70": "",
        "first_bull_alert_active": False,
        "last_cross_above_30": "",
    }


def load_state():
    if not STATE_PATH.exists():
        return {}
    try:
        loaded = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        if not isinstance(loaded, dict):
            return {}
        # Migration de l'ancien état EUR/USD, qui était stocké à la racine.
        if "EURUSD" not in loaded and any(key in loaded for key in default_pair_state()):
            return {"EURUSD": loaded}
        return loaded
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(state):
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def inspect_pair(symbol, label, state):
    data = get_json(API_BASE.format(symbol=symbol))
    raw = data.get("bars")
    if not isinstance(raw, list):
        raise RuntimeError("réponse OHLC invalide (champ bars absent)")
    bars = sorted(
        [bar for bar in raw if not bar.get("isOpen") and all(key in bar for key in ("openTime", "close"))],
        key=lambda bar: bar["openTime"],
    )
    if len(bars) < 40:
        raise RuntimeError("historique M5 insuffisant : " + str(len(bars)) + " bougies clôturées")

    closes = [float(bar["close"]) for bar in bars]
    fast, slow = ema(closes, 12), ema(closes, 26)
    macd = [None if fast[i] is None or slow[i] is None else fast[i] - slow[i] for i in range(len(closes))]
    values_rsi = rsi(closes, 14)
    i = len(bars) - 1
    if any(value is None for value in (macd[i], macd[i - 1], values_rsi[i], values_rsi[i - 1], macd[i - 2], values_rsi[i - 2])):
        raise RuntimeError("indicateurs indisponibles sur les dernières bougies")

    bar_time = bars[i]["openTime"]
    conditions = detect_conditions(macd, values_rsi)
    macd_down = conditions["macd_down"]
    macd_up = conditions["macd_up"]
    two_steps_down = conditions["two_steps_down"]
    two_steps_up = conditions["two_steps_up"]

    state.setdefault("first_alert_active", False)
    state.setdefault("last_cross_below_70", "")
    state.setdefault("first_bull_alert_active", False)
    state.setdefault("last_cross_above_30", "")
    current_rsi = format(values_rsi[i], ".1f")

    # Alerte 1 : MACD et RSI baissent ensemble pendant deux comparaisons, RSI > 70.
    if two_steps_down and values_rsi[i] > 70 and not state["first_alert_active"]:
        send_ntfy(
            label + " M5 — Début de baisse",
            "MACD et RSI baissent ensemble sur deux comparaisons de bougies clôturées. RSI : "
            + current_rsi + ". Surveillance technique uniquement, aucun ordre.",
        )
        state["first_alert_active"] = True
        state["first_alert_bar"] = bar_time
        print(label + " : alerte 1 envoyée.")
    elif not (two_steps_down and values_rsi[i] > 70):
        state["first_alert_active"] = False

    # Alerte 2 : RSI franchit 70 vers le bas pendant que le MACD baisse.
    if values_rsi[i - 1] >= 70 and values_rsi[i] < 70 and macd_down and state["last_cross_below_70"] != bar_time:
        send_ntfy(
            label + " M5 — RSI sous 70",
            "Le RSI franchit 70 vers le bas tandis que le MACD baisse. RSI : "
            + current_rsi + ". Surveillance technique uniquement, aucun ordre.",
        )
        state["last_cross_below_70"] = bar_time
        print(label + " : alerte 2 envoyée.")

    # Alerte 3 : MACD et RSI montent ensemble pendant deux comparaisons, RSI < 30.
    if two_steps_up and values_rsi[i] < 30 and not state["first_bull_alert_active"]:
        send_ntfy(
            label + " M5 — Début de hausse",
            "MACD et RSI montent ensemble sur deux comparaisons de bougies clôturées. RSI : "
            + current_rsi + ". Surveillance technique uniquement, aucun ordre.",
            tags="chart_with_upwards_trend,white_check_mark",
        )
        state["first_bull_alert_active"] = True
        state["first_bull_alert_bar"] = bar_time
        print(label + " : alerte 3 envoyée.")
    elif not (two_steps_up and values_rsi[i] < 30):
        state["first_bull_alert_active"] = False

    # Alerte 4 : RSI franchit 30 vers le haut pendant que le MACD monte.
    if values_rsi[i - 1] <= 30 and values_rsi[i] > 30 and macd_up and state["last_cross_above_30"] != bar_time:
        send_ntfy(
            label + " M5 — RSI au-dessus de 30",
            "Le RSI franchit 30 vers le haut tandis que le MACD monte. RSI : "
            + current_rsi + ". Surveillance technique uniquement, aucun ordre.",
            tags="chart_with_upwards_trend,white_check_mark",
        )
        state["last_cross_above_30"] = bar_time
        print(label + " : alerte 4 envoyée.")

    print("Contrôle terminé : " + label + " M5, bougie clôturée " + bar_time + ", RSI " + current_rsi + ".")


def main():
    all_states = load_state()
    errors = []
    for symbol, label in SYMBOLS.items():
        pair_state = all_states.setdefault(symbol, default_pair_state())
        try:
            inspect_pair(symbol, label, pair_state)
        except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError, KeyError, TypeError) as exc:
            message = label + " : " + str(exc)
            errors.append(message)
            print("ERREUR " + message, file=sys.stderr)
        finally:
            all_states[symbol] = pair_state
            save_state(all_states)

    print("Surveillance terminée : " + str(len(SYMBOLS)) + " paires demandées, " + str(len(errors)) + " erreur(s).")
    if errors:
        sys.exit(1)


if __name__ == "__main__":
    main()
