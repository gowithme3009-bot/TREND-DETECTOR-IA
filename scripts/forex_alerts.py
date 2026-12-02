#!/usr/bin/env python3
"""Surveillance de 7 paires Forex en M5 avec MACD/RSI et notifications ntfy. Aucun ordre n'est envoyé."""
import json
import math
import sys
from datetime import datetime, timedelta, timezone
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
MAX_CLOSED_BAR_AGE_SECONDS = 15 * 60
MAX_FUTURE_BAR_SECONDS = 2 * 60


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


def detect_conditions(macd, rsi_values, macd_signal=None):
    """Évalue les règles MACD/RSI sur les bougies clôturées."""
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

    result = {
        "bearish_start": two_steps_down and recent_rsi[2] > 70,
        "bearish_cross": recent_rsi[1] >= 70 and recent_rsi[2] < 70 and macd_down,
        "bullish_start": two_steps_up and recent_rsi[2] < 30,
        "bullish_cross": recent_rsi[1] <= 30 and recent_rsi[2] > 30 and macd_up,
        "macd_down": macd_down,
        "macd_up": macd_up,
        "two_steps_down": two_steps_down,
        "two_steps_up": two_steps_up,
        "parallel_bullish": False,
        "parallel_bearish": False,
    }

    # Stratégie utilisateur : les deux courbes MACD sont parallèles et le RSI
    # monte dans les zones <30, 30-50 ou 50-70 pour ACHAT, ou baisse dans
    # les zones >70, 70-50 ou 50-30 pour VENTE.
    if macd_signal is not None and len(macd_signal) >= 20:
        recent_signal = macd_signal[-3:]
        if all(value is not None for value in recent_signal):
            main_slopes = [recent_macd[1] - recent_macd[0], recent_macd[2] - recent_macd[1]]
            signal_slopes = [recent_signal[1] - recent_signal[0], recent_signal[2] - recent_signal[1]]
            same_up = all(a > 0 and b > 0 for a, b in zip(main_slopes, signal_slopes))
            same_down = all(a < 0 and b < 0 for a, b in zip(main_slopes, signal_slopes))
            parallel = all(
                max(abs(a), abs(b)) > 0
                and abs(a - b) <= 0.25 * max(abs(a), abs(b))
                for a, b in zip(main_slopes, signal_slopes)
            )
            signed_gaps = [a - b for a, b in zip(recent_macd, recent_signal)]
            gaps = [abs(gap) for gap in signed_gaps]
            no_touch_or_cross = all(gap > 0 for gap in signed_gaps) or all(gap < 0 for gap in signed_gaps)
            scale_values = [value for value in macd[-20:] if value is not None]
            scale = max(scale_values) - min(scale_values) if scale_values else 0.0
            visible_gap = scale > 0 and gaps[2] >= 0.10 * scale
            gap_not_closing = gaps[2] >= gaps[1] >= gaps[0]
            rsi_rising = recent_rsi[0] < recent_rsi[1] < recent_rsi[2]
            rsi_falling = recent_rsi[0] > recent_rsi[1] > recent_rsi[2]
            result["parallel_bullish"] = (
                recent_rsi[2] < 70 and rsi_rising and same_up and parallel
                and no_touch_or_cross and visible_gap and gap_not_closing
            )
            result["parallel_bearish"] = (
                recent_rsi[2] > 30 and rsi_falling and same_down and parallel
                and no_touch_or_cross and visible_gap and gap_not_closing
            )

    return result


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


def format_alert_message(label, direction, current_rsi, rule, macd_state, bar_time):
    """Construit un message ntfy complet, lisible comme une notification."""
    try:
        parsed = datetime.fromisoformat(bar_time.replace("Z", "+00:00"))
        candle_time = parsed.astimezone(timezone.utc).strftime("%d/%m/%Y à %H:%M UTC")
    except (ValueError, TypeError):
        candle_time = str(bar_time)
    return (
        "Nouvelle détection " + direction + " — " + label + "\n"
        "Timeframe : M5\n"
        "RSI(14) : " + current_rsi + "\n"
        "MACD : " + macd_state + "\n"
        "Règle : " + rule + "\n"
        "Bougie clôturée : " + candle_time + "\n\n"
        "Surveillance technique uniquement. Aucun ordre envoyé."
    )


def confirmation_status(direction, macd, rsi_values, start_index, macd_signal=None, require_parallel=False):
    """Attend trois bougies M5 supplémentaires et vérifie la continuité directionnelle."""
    end_index = start_index + 3
    if end_index >= len(macd) or end_index >= len(rsi_values):
        return "WAIT"
    if require_parallel and (macd_signal is None or end_index >= len(macd_signal)):
        return "WAIT"

    sign = 1 if direction == "HAUSSIÈRE" else -1
    for index in range(start_index + 1, end_index + 1):
        previous_macd, current_macd = macd[index - 1], macd[index]
        previous_rsi, current_rsi = rsi_values[index - 1], rsi_values[index]
        if any(value is None for value in (previous_macd, current_macd, previous_rsi, current_rsi)):
            return "INVALID"
        if sign * (current_macd - previous_macd) <= 0 or sign * (current_rsi - previous_rsi) <= 0:
            return "INVALID"
        if require_parallel and direction == "HAUSSIÈRE" and current_rsi >= 70:
            return "INVALID"
        if require_parallel and direction == "BAISSIÈRE" and current_rsi <= 30:
            return "INVALID"

        if require_parallel:
            previous_signal, current_signal = macd_signal[index - 1], macd_signal[index]
            if previous_signal is None or current_signal is None:
                return "INVALID"
            main_slope = current_macd - previous_macd
            signal_slope = current_signal - previous_signal
            if sign * signal_slope <= 0:
                return "INVALID"
            if abs(main_slope - signal_slope) > 0.25 * max(abs(main_slope), abs(signal_slope)):
                return "INVALID"
            previous_gap = previous_macd - previous_signal
            current_gap = current_macd - current_signal
            if previous_gap == 0 or current_gap == 0 or previous_gap * current_gap <= 0:
                return "INVALID"
            if abs(current_gap) < abs(previous_gap):
                return "INVALID"
    return "CONFIRMED"


def stage_candidate(state, key, label, direction, rule, macd_state, bar_time, rsi_value, require_parallel=False):
    """Mémorise un signal provisoire sans envoyer immédiatement de notification."""
    candidates = state.setdefault("pending_candidates", [])
    last = state.setdefault("last_candidate_bars", {})
    if last.get(key) == bar_time or any(item.get("key") == key for item in candidates):
        return
    candidates.append({
        "key": key, "label": label, "direction": direction, "rule": rule,
        "macd_state": macd_state, "bar_time": bar_time,
        "rsi": format(rsi_value, ".1f"), "require_parallel": require_parallel,
    })
    state["last_candidate_bars"][key] = bar_time
    print(label + " : signal provisoire " + direction + ", confirmation en attente de 3 bougies M5.")


def evaluate_pending_candidates(state, bars, macd, rsi_values, macd_signal):
    """Confirme ou invalide les signaux après trois bougies M5 clôturées supplémentaires."""
    pending = state.setdefault("pending_candidates", [])
    remaining = []
    bar_indexes = {bar["openTime"]: index for index, bar in enumerate(bars)}
    for candidate in pending:
        start_index = bar_indexes.get(candidate.get("bar_time"))
        if start_index is None:
            continue
        result = confirmation_status(
            candidate["direction"], macd, rsi_values, start_index,
            macd_signal, candidate.get("require_parallel", False),
        )
        if result == "WAIT":
            remaining.append(candidate)
        elif result == "CONFIRMED":
            current_rsi = format(rsi_values[start_index + 3], ".1f")
            message = format_alert_message(
                candidate["label"], candidate["direction"], current_rsi,
                candidate["rule"] + " — confirmé après 3 bougies M5 supplémentaires",
                candidate["macd_state"] + " ; confirmation maintenue",
                bars[start_index + 3]["openTime"],
            )
            send_ntfy(
                candidate["label"] + " M5 — " + candidate["direction"] + " CONFIRMÉE",
                message,
                tags="chart_with_upwards_trend,white_check_mark" if candidate["direction"] == "HAUSSIÈRE" else "chart_with_downwards_trend,warning",
            )
            print(candidate["label"] + " : signal " + candidate["direction"] + " confirmé après 3 bougies M5.")
        else:
            print(candidate.get("label", "Paire") + " : signal provisoire invalidé, confirmation non maintenue.")
    state["pending_candidates"] = remaining


def default_pair_state():
    return {
        "first_alert_active": False,
        "last_cross_below_70": "",
        "first_bull_alert_active": False,
        "last_cross_above_30": "",
        "last_parallel_bullish": "",
        "last_parallel_bearish": "",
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


def prepare_closed_bars(raw):
    """Valide les bougies clôturées avant tout calcul d'indicateur."""
    if not isinstance(raw, list):
        raise RuntimeError("réponse OHLC invalide (champ bars absent ou non-list)")

    bars = []
    seen_times = set()
    for index, bar in enumerate(raw):
        if not isinstance(bar, dict):
            raise RuntimeError("bougie OHLC invalide à l'index " + str(index))
        if bar.get("isOpen") is not False:
            continue
        if any(key not in bar for key in ("openTime", "open", "high", "low", "close")):
            raise RuntimeError("bougie clôturée incomplète à l'index " + str(index))

        open_time = bar["openTime"]
        if isinstance(open_time, bool) or not isinstance(open_time, (str, int, float)):
            raise RuntimeError("horodatage OHLC invalide à l'index " + str(index))
        if isinstance(open_time, str) and not open_time.strip():
            raise RuntimeError("horodatage OHLC vide à l'index " + str(index))
        if isinstance(open_time, float) and not math.isfinite(open_time):
            raise RuntimeError("horodatage OHLC non fini à l'index " + str(index))
        prices = {}
        for field in ("open", "high", "low", "close"):
            try:
                prices[field] = float(bar[field])
            except (TypeError, ValueError):
                raise RuntimeError("prix OHLC non numérique (" + field + ") à l'index " + str(index))
            if not math.isfinite(prices[field]) or prices[field] <= 0:
                raise RuntimeError("prix OHLC invalide (" + field + ") à l'index " + str(index))
        if prices["high"] < max(prices["open"], prices["close"], prices["low"]):
            raise RuntimeError("plus haut OHLC incohérent à l'index " + str(index))
        if prices["low"] > min(prices["open"], prices["close"], prices["high"]):
            raise RuntimeError("plus bas OHLC incohérent à l'index " + str(index))
        if open_time in seen_times:
            raise RuntimeError("horodatage OHLC dupliqué : " + str(open_time))
        seen_times.add(open_time)
        bars.append({**bar, **prices})

    try:
        bars.sort(key=lambda bar: bar["openTime"])
    except TypeError:
        raise RuntimeError("formats d'horodatage OHLC incompatibles")
    return bars


def validate_latest_bar_freshness(bars, now=None):
    """Refuse les bougies M5 trop anciennes ou datées dans le futur."""
    if not bars:
        raise RuntimeError("aucune bougie clôturée disponible")
    raw_time = bars[-1].get("openTime")
    if not isinstance(raw_time, str):
        raise RuntimeError("horodatage de la dernière bougie non ISO 8601")
    try:
        parsed_time = datetime.fromisoformat(raw_time.replace("Z", "+00:00"))
    except ValueError:
        raise RuntimeError("horodatage de la dernière bougie illisible")
    if parsed_time.tzinfo is None:
        raise RuntimeError("horodatage de la dernière bougie sans fuseau horaire")
    # openTime désigne le début de la bougie : une M5 clôture cinq minutes plus tard.
    closed_time = parsed_time.astimezone(timezone.utc) + timedelta(minutes=5)
    current_time = now or datetime.now(timezone.utc)
    if current_time.tzinfo is None:
        raise ValueError("now doit inclure un fuseau horaire")
    age_seconds = (current_time.astimezone(timezone.utc) - closed_time).total_seconds()
    if age_seconds < -MAX_FUTURE_BAR_SECONDS:
        raise RuntimeError("dernière bougie datée dans le futur")
    if age_seconds > MAX_CLOSED_BAR_AGE_SECONDS:
        raise RuntimeError(
            "dernière bougie trop ancienne : " + str(int(age_seconds // 60))
            + " min (limite " + str(MAX_CLOSED_BAR_AGE_SECONDS // 60) + " min)"
        )
    return age_seconds


def inspect_pair(symbol, label, state):
    data = get_json(API_BASE.format(symbol=symbol))
    if not isinstance(data, dict):
        raise RuntimeError("réponse OHLC invalide (objet attendu)")
    bars = prepare_closed_bars(data.get("bars"))
    if len(bars) < 40:
        raise RuntimeError("historique M5 insuffisant : " + str(len(bars)) + " bougies clôturées")
    validate_latest_bar_freshness(bars)

    closes = [bar["close"] for bar in bars]
    fast, slow = ema(closes, 12), ema(closes, 26)
    macd = [None if fast[i] is None or slow[i] is None else fast[i] - slow[i] for i in range(len(closes))]
    values_rsi = rsi(closes, 14)
    i = len(bars) - 1
    if any(value is None for value in (macd[i], macd[i - 1], values_rsi[i], values_rsi[i - 1], macd[i - 2], values_rsi[i - 2])):
        raise RuntimeError("indicateurs indisponibles sur les dernières bougies")

    bar_time = bars[i]["openTime"]
    # Ligne signal MACD = EMA9 du MACD principal, comme le réglage MT5 (12,26,9).
    valid_macd = [(index, value) for index, value in enumerate(macd) if value is not None]
    signal_values = ema([value for _, value in valid_macd], 9)
    macd_signal = [None] * len(macd)
    for (index, _), signal_value in zip(valid_macd, signal_values):
        macd_signal[index] = signal_value

    conditions = detect_conditions(macd, values_rsi, macd_signal)
    macd_down = conditions["macd_down"]
    macd_up = conditions["macd_up"]
    two_steps_down = conditions["two_steps_down"]
    two_steps_up = conditions["two_steps_up"]

    state.setdefault("first_alert_active", False)
    state.setdefault("last_cross_below_70", "")
    state.setdefault("first_bull_alert_active", False)
    state.setdefault("last_cross_above_30", "")
    state.setdefault("last_parallel_bullish", "")
    state.setdefault("last_parallel_bearish", "")
    current_rsi = format(values_rsi[i], ".1f")

    # Évaluer d'abord les signaux provisoires issus de bougies antérieures.
    evaluate_pending_candidates(state, bars, macd, values_rsi, macd_signal)

    # Les détections deviennent provisoires : aucune alerte active avant 3 bougies M5 supplémentaires.
    if two_steps_down and values_rsi[i] > 70 and not state.get("first_alert_active", False):
        stage_candidate(state, "bearish_start", label, "BAISSIÈRE",
            "MACD + RSI baissent sur deux comparaisons, RSI > 70", "en baisse", bar_time, values_rsi[i])
        state["first_alert_active"] = True
    elif not (two_steps_down and values_rsi[i] > 70):
        state["first_alert_active"] = False

    if values_rsi[i - 1] >= 70 and values_rsi[i] < 70 and macd_down:
        stage_candidate(state, "bearish_cross", label, "BAISSIÈRE",
            "Franchissement RSI 70 vers le bas avec MACD en baisse", "en baisse", bar_time, values_rsi[i])

    if two_steps_up and values_rsi[i] < 30 and not state.get("first_bull_alert_active", False):
        stage_candidate(state, "bullish_start", label, "HAUSSIÈRE",
            "MACD + RSI montent sur deux comparaisons, RSI < 30", "en hausse", bar_time, values_rsi[i])
        state["first_bull_alert_active"] = True
    elif not (two_steps_up and values_rsi[i] < 30):
        state["first_bull_alert_active"] = False

    if values_rsi[i - 1] <= 30 and values_rsi[i] > 30 and macd_up:
        stage_candidate(state, "bullish_cross", label, "HAUSSIÈRE",
            "Franchissement RSI 30 vers le haut avec MACD en hausse", "en hausse", bar_time, values_rsi[i])

    if conditions["parallel_bullish"]:
        if not state.get("last_parallel_bullish"):
            stage_candidate(state, "parallel_bullish", label, "HAUSSIÈRE",
                "MACD bleu et signal rouge montent presque parallèlement, écart visible",
                "en hausse et presque parallèle", bar_time, values_rsi[i], require_parallel=True)
            state["last_parallel_bullish"] = bar_time
    else:
        state["last_parallel_bullish"] = ""

    if conditions["parallel_bearish"]:
        if not state.get("last_parallel_bearish"):
            stage_candidate(state, "parallel_bearish", label, "BAISSIÈRE",
                "MACD bleu et signal rouge descendent presque parallèlement, écart visible",
                "en baisse et presque parallèle", bar_time, values_rsi[i], require_parallel=True)
            state["last_parallel_bearish"] = bar_time
    else:
        state["last_parallel_bearish"] = ""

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
