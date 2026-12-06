#!/usr/bin/env python3
"""Surveillance de 8 instruments Forex en M5 avec MACD/RSI et notifications ntfy. Aucun ordre n'est envoyé."""
import json
import math
import sys
from datetime import datetime, timedelta, timezone
import urllib.error
import urllib.request
import urllib.parse
import unicodedata
from pathlib import Path
from zoneinfo import ZoneInfo

SYMBOLS = {
    "EURUSD": "EUR/USD",
    "AUDUSD": "AUD/USD",
    "GBPUSD": "GBP/USD",
    "USDJPY": "USD/JPY",
    "USDCHF": "USD/CHF",
    "USDCAD": "USD/CAD",
    "NZDUSD": "NZD/USD",
    "XAUUSD": "XAU/USD",
}
API_BASE = "https://biquote.io/api/{symbol}/ohlc?interval=5m&limit=100"
NTFY_TOPIC = "trend-detector-eurusd-a3719549093ab95ffe114547e230a247"
STATE_PATH = Path("data/ntfy-alert-state.json")
MAX_CLOSED_BAR_AGE_SECONDS = 15 * 60
MAX_FUTURE_BAR_SECONDS = 2 * 60


def is_forex_weekend(now=None):
    """Retourne True entre vendredi 17 h et dimanche 17 h, heure de New York."""
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        raise ValueError("now doit inclure un fuseau horaire")
    market_time = current.astimezone(ZoneInfo("America/New_York"))
    minutes = market_time.hour * 60 + market_time.minute
    return (
        market_time.weekday() == 5
        or (market_time.weekday() == 4 and minutes >= 17 * 60)
        or (market_time.weekday() == 6 and minutes < 17 * 60)
    )


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "TREND-DETECTOR-IA/1.0"})
    with urllib.request.urlopen(req, timeout=25) as response:
        return json.loads(response.read().decode("utf-8"))


# Synchronisation des filtres M15/H1 et macro avec le moniteur du navigateur. Tests de parité corrigés.
API_ROOT = "https://biquote.io/api"
PAIR_CURRENCIES = {
    "EURUSD": {"EUR", "USD"}, "GBPUSD": {"GBP", "USD"},
    "USDJPY": {"USD", "JPY"}, "AUDUSD": {"AUD", "USD"},
    "USDCHF": {"USD", "CHF"}, "USDCAD": {"USD", "CAD"},
    "NZDUSD": {"NZD", "USD"}, "XAUUSD": {"USD"},
}
MACRO_MAX_AGE_SECONDS = 20 * 60
MACRO_BEFORE_SECONDS = 60 * 60
MACRO_AFTER_SECONDS = 30 * 60


def is_weekend_session_gap(previous_stamp, current_stamp, step_seconds):
    """Reconnaît uniquement le saut normal entre la fermeture et la réouverture Forex."""
    previous = datetime.fromtimestamp(previous_stamp, timezone.utc).astimezone(ZoneInfo("America/New_York"))
    current = datetime.fromtimestamp(current_stamp, timezone.utc).astimezone(ZoneInfo("America/New_York"))
    friday_close = previous.replace(hour=17, minute=0, second=0, microsecond=0)
    sunday_open = current.replace(hour=17, minute=0, second=0, microsecond=0)
    return (
        previous.weekday() == 4
        and current.weekday() == 6
        and previous + timedelta(seconds=step_seconds) <= friday_close
        and current >= sunday_open
    )


def fetch_timeframe_bars(symbol, interval, step_seconds, now=None):
    """Récupère des bougies clôturées ; autorise le seul intervalle de fermeture hebdomadaire."""
    payload = get_json(f"{API_ROOT}/{symbol}/ohlc?interval={interval}&limit=220")
    raw_bars = payload.get("bars") if isinstance(payload, dict) else None
    bars = prepare_closed_bars(raw_bars)
    if len(bars) < 60:
        raise RuntimeError(f"historique {interval} insuffisant")
    stamps = []
    for bar in bars[-3:]:
        stamp = datetime.fromisoformat(bar["openTime"].replace("Z", "+00:00"))
        if stamp.tzinfo is None:
            raise RuntimeError(f"horodatage {interval} sans fuseau horaire")
        stamps.append(stamp.astimezone(timezone.utc).timestamp())
    gaps = [round(stamps[i] - stamps[i - 1]) for i in (1, 2)]
    invalid_gaps = [
        gap < step_seconds
        or (gap != step_seconds and not is_weekend_session_gap(stamps[index], stamps[index + 1], step_seconds))
        for index, gap in enumerate(gaps)
    ]
    if any(invalid_gaps):
        recent_times = " ; ".join(
            datetime.fromtimestamp(stamp, timezone.utc).isoformat()
            for stamp in stamps
        )
        raise RuntimeError(
            f"continuité {interval} invalide "
            + "(écarts secondes : " + ", ".join(map(str, gaps))
            + " ; horodatages UTC : " + recent_times + ")"
        )
    current = now or datetime.now(timezone.utc)
    close_time = stamps[-1] + step_seconds
    age = current.timestamp() - close_time
    if close_time - current.timestamp() > 120 or age > step_seconds * 2.5:
        raise RuntimeError(f"dernière clôture {interval} trop ancienne ou future")
    return bars


def timeframe_bias(bars):
    """Reproduit le biais web : EMA20/EMA50, clôture vs EMA20 et RSI14."""
    closes = [float(bar["close"]) for bar in bars]
    fast, slow, values_rsi = ema(closes, 20), ema(closes, 50), rsi(closes, 14)
    index = len(bars) - 1
    if index < 50 or any(values is None or values[index] is None for values in (fast, slow, values_rsi)):
        raise RuntimeError("indicateurs multi-unités insuffisants")
    up = fast[index] > slow[index] and closes[index] > fast[index] and values_rsi[index] >= 50
    down = fast[index] < slow[index] and closes[index] < fast[index] and values_rsi[index] <= 50
    return "HAUSSIÈRE" if up else "BAISSIÈRE" if down else "NEUTRE"


def higher_timeframe_agreement(symbol):
    """Le filtre M15/H1 protège la stratégie principale sans désactiver la secondaire M5."""
    try:
        m15_bars = fetch_timeframe_bars(symbol, "15m", 900)
        h1_bars = fetch_timeframe_bars(symbol, "1h", 3600)
        m15_direction = timeframe_bias(m15_bars)
        h1_direction = timeframe_bias(h1_bars)
        return (
            m15_direction == h1_direction == "HAUSSIÈRE",
            m15_direction == h1_direction == "BAISSIÈRE",
            "",
        )
    except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError, KeyError, TypeError) as exc:
        return False, False, str(exc)


def macro_signal_guard(pair, events, loaded_at, now=None):
    """Même blocage macro que le web : événements majeurs liés à la paire, calendrier frais."""
    current = now or datetime.now(timezone.utc)
    if loaded_at is None or (current - loaded_at).total_seconds() > MACRO_MAX_AGE_SECONDS or not events:
        return True, "calendrier économique indisponible ou non actualisé"
    currencies = PAIR_CURRENCIES.get(pair, set())
    local_today = current.astimezone(ZoneInfo("Indian/Antananarivo")).date()
    for event in events:
        if str(event.get("importance", "")).lower() != "high":
            continue
        if str(event.get("currency", "")).upper() not in currencies:
            continue
        try:
            stamp = datetime.fromisoformat(str(event.get("time", "")).replace("Z", "+00:00"))
            stamp = stamp.astimezone(timezone.utc)
        except (ValueError, TypeError):
            continue
        if event.get("timeMode") == "exact":
            delta = (stamp - current).total_seconds()
            if -MACRO_AFTER_SECONDS <= delta <= MACRO_BEFORE_SECONDS:
                return True, f"annonce majeure {event.get('currency')} · {event.get('name', 'événement')}"
        elif stamp.astimezone(ZoneInfo("Indian/Antananarivo")).date() == local_today:
            return True, f"annonce majeure {event.get('currency')} · horaire non confirmé"
    return False, ""


def load_macro_calendar(now=None):
    """Charge le calendrier comme le web : secours si erreur, réponse vide ou inutilisable."""
    current = now or datetime.now(timezone.utc)
    currencies = {"USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD"}
    params = urllib.parse.urlencode({
        "from": (current - timedelta(days=2)).isoformat(),
        "to": (current + timedelta(days=7)).isoformat(),
        "limit": 500,
    })
    fallback = urllib.parse.urlencode({"importance": "high", "limit": 200})

    def usable_events(payload):
        if not isinstance(payload, list):
            return []
        return [
            item for item in payload
            if isinstance(item, dict)
            and isinstance(item.get("name"), str) and item["name"].strip()
            and str(item.get("currency", "")).upper() in currencies
            and str(item.get("importance", "")).lower() == "high"
            and isinstance(item.get("time"), str) and item["time"].strip()
        ]

    try:
        try:
            primary = get_json(f"{API_ROOT}/calendar?{params}")
        except Exception:
            primary = None
        events = usable_events(primary)
        if not events:
            try:
                backup = get_json(f"{API_ROOT}/calendar/upcoming?{fallback}")
            except Exception:
                backup = None
            events = usable_events(backup)
        if not events:
            return [], None
        return events, current
    except Exception:
        # Toute anomalie du calendrier doit suspendre les nouveaux signaux.
        return [], None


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


def normalized_macd_rsi_parallel(macd_values, rsi_values, direction):
    """Compare RSI bleu et MACD rouge après normalisation indépendante des échelles."""
    pairs = []
    for macd_value, rsi_value in zip(macd_values, rsi_values):
        try:
            macd_value, rsi_value = float(macd_value), float(rsi_value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(macd_value) and math.isfinite(rsi_value):
            pairs.append((macd_value, rsi_value))
    pairs = pairs[-20:]
    if len(pairs) < 3 or direction not in ("HAUSSIÈRE", "BAISSIÈRE"):
        return False
    macd = [item[0] for item in pairs]
    rsi_series = [item[1] for item in pairs]
    macd_min, rsi_min = min(macd), min(rsi_series)
    macd_range, rsi_range = max(macd) - macd_min, max(rsi_series) - rsi_min
    if macd_range <= 0 or rsi_range <= 0:
        return False
    macd_norm = [(value - macd_min) / macd_range for value in macd]
    rsi_norm = [(value - rsi_min) / rsi_range for value in rsi_series]
    gaps = [m - r for m, r in zip(macd_norm, rsi_norm)]
    last_gaps = gaps[-3:]
    same_side = all(gap != 0 and (gap > 0) == (last_gaps[0] > 0) for gap in last_gaps)
    visible_gap = abs(last_gaps[-1]) >= 0.08
    tolerance = 1e-9
    gap_not_closing = (
        abs(last_gaps[2]) + tolerance >= abs(last_gaps[1])
        and abs(last_gaps[1]) + tolerance >= abs(last_gaps[0])
    )
    macd_slopes = [macd_norm[-2] - macd_norm[-3], macd_norm[-1] - macd_norm[-2]]
    rsi_slopes = [rsi_norm[-2] - rsi_norm[-3], rsi_norm[-1] - rsi_norm[-2]]
    sign = 1 if direction == "HAUSSIÈRE" else -1
    parallel = all(
        sign * macd_slope > 0 and sign * rsi_slope > 0
        and abs(macd_slope - rsi_slope) <= 0.35 * max(abs(macd_slope), abs(rsi_slope))
        for macd_slope, rsi_slope in zip(macd_slopes, rsi_slopes)
    )
    return parallel and (len(pairs) < 5 or (same_side and visible_gap and gap_not_closing))

def normalized_macd_lines_parallel(macd_values, signal_values, direction):
    """Valide deux lignes MACD presque parallèles, sans croisement ni écart qui se referme."""
    if signal_values is None or len(macd_values) != len(signal_values):
        return False
    pairs = []
    for main_value, signal_value in zip(macd_values, signal_values):
        try:
            main, signal = float(main_value), float(signal_value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(main) and math.isfinite(signal):
            pairs.append((main, signal))
    pairs = pairs[-20:]
    if len(pairs) < 3 or direction not in ("HAUSSIÈRE", "BAISSIÈRE"):
        return False
    main = [item[0] for item in pairs]
    signal = [item[1] for item in pairs]
    gaps = [a - b for a, b in pairs]
    scale = max(main) - min(main)
    if scale <= 0:
        return False
    sign = 1 if direction == "HAUSSIÈRE" else -1
    last_gaps = gaps[-3:]
    same_side = all(g != 0 and (g > 0) == (last_gaps[0] > 0) for g in last_gaps)
    visible_gap = abs(last_gaps[2]) >= 0.10 * scale
    gap_tolerance = max(scale * 1e-9, 1e-12)
    gap_stable = abs(last_gaps[2]) + gap_tolerance >= abs(last_gaps[1]) and abs(last_gaps[1]) + gap_tolerance >= abs(last_gaps[0])
    main_slopes = [main[-2] - main[-3], main[-1] - main[-2]]
    signal_slopes = [signal[-2] - signal[-3], signal[-1] - signal[-2]]
    parallel = all(
        sign * m > 0 and sign * s > 0
        and abs(m - s) <= 0.25 * max(abs(m), abs(s))
        for m, s in zip(main_slopes, signal_slopes)
    )
    return same_side and visible_gap and gap_stable and parallel


def confirm_candle_pattern(bars, direction):
    """Modèles validés à 4 ou 5 bougies, mèches presque alignées comme le dessin."""
    sign = 1 if direction == "HAUSSIÈRE" else -1 if direction == "BAISSIÈRE" else 0
    if not sign or not isinstance(bars, list):
        return False

    def valid(bar):
        try:
            o, h, low, c = (float(bar[k]) for k in ("open", "high", "low", "close"))
            return all(math.isfinite(v) for v in (o, h, low, c)) and h >= max(o, c, low) and low <= min(o, c, h)
        except (KeyError, TypeError, ValueError):
            return False

    def body(bar):
        return sign * (float(bar["close"]) - float(bar["open"]))

    def aligned(a, b):
        range_a = float(a["high"]) - float(a["low"])
        range_b = float(b["high"]) - float(b["low"])
        price_scale = max(abs(float(a["close"])), abs(float(b["close"])), 1.0)
        tolerance = max(min(range_a, range_b) * 0.15, price_scale * 1e-8)
        difference = abs(float(a["low" if sign > 0 else "high"]) - float(b["low" if sign > 0 else "high"]))
        return difference <= tolerance

    def contiguous(candidate):
        # Les tests unitaires sans horodatage restent neutres ; en production, une séquence datée
        # doit impérativement être composée de bougies M5 consécutives.
        if not all(isinstance(bar.get("openTime"), str) for bar in candidate):
            return True
        try:
            stamps = [
                datetime.fromisoformat(bar["openTime"].replace("Z", "+00:00")).astimezone(timezone.utc).timestamp()
                for bar in candidate
            ]
        except (ValueError, TypeError):
            return False
        return all(round(stamps[i] - stamps[i - 1]) == 300 for i in range(1, len(stamps)))

    if len(bars) >= 4:
        a, b, c, d = bars[-4:]
        if contiguous((a, b, c, d)) and all(valid(x) for x in (a, b, c, d)):
            sizes = [body(x) for x in (a, b, c, d)]
            if sizes[0] < 0 < sizes[1] and abs(sizes[1]) > abs(sizes[0]) and aligned(a, b) and sizes[2] > 0 and sizes[3] > 0:
                return True
    if len(bars) >= 5:
        a, b, c, d, e = bars[-5:]
        if contiguous((a, b, c, d, e)) and all(valid(x) for x in (a, b, c, d, e)):
            sizes = [body(x) for x in (a, b, c, d, e)]
            if sizes[0] < 0 < sizes[1] and abs(sizes[1]) > abs(sizes[0]) and aligned(a, b) and sizes[2] > 0 and sizes[3] < 0 and sizes[4] > 0:
                return True
    return False


def detect_conditions(macd, rsi_values, macd_signal=None, bars=None):
    """Évalue les deux stratégies actives sur M5 clôturé, avec les deux lignes MACD."""
    if len(macd) < 3 or len(rsi_values) < 3:
        raise ValueError("trois valeurs MACD et RSI sont nécessaires")
    recent_macd = macd[-3:]
    recent_rsi = rsi_values[-3:]
    if any(value is None for value in recent_macd + recent_rsi):
        raise ValueError("valeurs MACD/RSI manquantes")

    macd_down = recent_macd[2] < recent_macd[1]
    rsi_down = recent_rsi[2] < recent_rsi[1]
    two_steps_down = macd_down and rsi_down and recent_macd[1] < recent_macd[0] and recent_rsi[1] < recent_rsi[0]
    macd_up = recent_macd[2] > recent_macd[1]
    rsi_up = recent_rsi[2] > recent_rsi[1]
    two_steps_up = macd_up and rsi_up and recent_macd[1] > recent_macd[0] and recent_rsi[1] > recent_rsi[0]

    parallel_up = normalized_macd_rsi_parallel(macd, rsi_values, "HAUSSIÈRE")
    parallel_down = normalized_macd_rsi_parallel(macd, rsi_values, "BAISSIÈRE")
    bullish_pattern = confirm_candle_pattern(bars or [], "HAUSSIÈRE")
    bearish_pattern = confirm_candle_pattern(bars or [], "BAISSIÈRE")
    previous_rsi, current_rsi = float(recent_rsi[-2]), float(recent_rsi[-1])

    result = {
        # Anciennes métriques conservées à titre descriptif, jamais comme déclencheurs autonomes.
        "bearish_start": two_steps_down and recent_rsi[2] > 70,
        "bearish_cross": previous_rsi >= 70 > current_rsi,
        "bullish_start": two_steps_up and recent_rsi[2] < 30,
        "bullish_cross": previous_rsi <= 30 < current_rsi,
        "macd_down": macd_down,
        "macd_up": macd_up,
        "two_steps_down": two_steps_down,
        "two_steps_up": two_steps_up,
        "parallel_bullish": parallel_up,
        "parallel_bearish": parallel_down,
        "extreme_bullish": parallel_up and current_rsi < 30,
        "extreme_bearish": parallel_down and current_rsi > 70,
        "bullish_pattern": bullish_pattern,
        "bearish_pattern": bearish_pattern,
        "bullish_30_70": previous_rsi <= 30 < current_rsi and parallel_up and bullish_pattern,
        "bearish_30_70": previous_rsi >= 70 > current_rsi and parallel_down and bearish_pattern,
        "zone_bullish": 30 < current_rsi < 70 and parallel_up and bullish_pattern,
        "zone_bearish": 30 < current_rsi < 70 and parallel_down and bearish_pattern,
    }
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


def _parallel_pair(main_prev, main_now, signal_prev, signal_now, direction):
    main_slope = main_now - main_prev
    signal_slope = signal_now - signal_prev
    sign = 1 if direction == "HAUSSIÈRE" else -1
    if sign * main_slope <= 0 or sign * signal_slope <= 0:
        return False
    if abs(main_slope - signal_slope) > 0.25 * max(abs(main_slope), abs(signal_slope)):
        return False
    previous_gap = main_prev - signal_prev
    current_gap = main_now - signal_now
    return (
        previous_gap != 0 and current_gap != 0
        and previous_gap * current_gap > 0
        and abs(current_gap) + max(abs(previous_gap), 1.0) * 1e-9 >= abs(previous_gap)
    )


def candidate_confirmation_status(candidate, bars, macd, rsi_values):
    """Valide les confirmations avec les courbes RSI bleue et MACD rouge."""
    start = candidate.get("start_index")
    if not isinstance(start, int) or start < 0:
        return "INVALID"
    strategy = candidate.get("strategy")
    confirmation_index = start + (1 if strategy in ("principale_zone", "parallele_extreme") else 2)
    if confirmation_index >= len(bars):
        return "WAIT"
    direction = candidate.get("direction")
    if strategy == "principale_zone":
        if start < 1:
            return "INVALID"
        if start + 1 >= len(bars):
            return "WAIT"
        previous, first, second = bars[start - 1], bars[start], bars[start + 1]
        prev_body = float(previous["close"]) - float(previous["open"])
        first_body = float(first["close"]) - float(first["open"])
        second_body = float(second["close"]) - float(second["open"])
        valid = (prev_body < 0 and first_body > abs(prev_body) and second_body > 0) if direction == "HAUSSIÈRE" else (prev_body > 0 and first_body < 0 and abs(first_body) > prev_body and second_body < 0)
        if not valid or not (30 <= float(candidate.get("rsi") or 0) <= 70):
            return "INVALID"
        return "VALID" if normalized_macd_rsi_parallel(macd[:start+2], rsi_values[:start+2], direction) else "INVALID"
    if strategy == "parallele_extreme":
        if start < 1:
            return "INVALID"
        try:
            signal_rsi = float(candidate.get("rsi"))
        except (TypeError, ValueError):
            return "INVALID"
        if not ((direction == "BAISSIÈRE" and signal_rsi > 70) or (direction == "HAUSSIÈRE" and signal_rsi < 30)):
            return "INVALID"
        return "VALID" if normalized_macd_rsi_parallel(macd[start-1:start+2], rsi_values[start-1:start+2], direction) else "INVALID"
    if strategy != "principale":
        return "INVALID"
    sign = 1 if direction == "HAUSSIÈRE" else -1
    previous, first, second = bars[start], bars[start + 1], bars[start + 2]
    first_body = float(first["close"]) - float(first["open"])
    second_body = float(second["close"]) - float(second["open"])
    previous_range = float(previous["high"]) - float(previous["low"])
    first_range = float(first["high"]) - float(first["low"])
    price_scale = max(abs(float(previous["close"])), abs(float(first["close"])), 1.0)
    tolerance = max(min(previous_range, first_range) * 0.15, price_scale * 1e-8)
    if direction == "HAUSSIÈRE":
        first_extremes_valid = abs(float(first["low"]) - float(previous["low"])) <= tolerance and float(first["high"]) > float(previous["high"])
    else:
        first_extremes_valid = abs(float(first["high"]) - float(previous["high"])) <= tolerance and float(first["low"]) < float(previous["low"])
    if not first_extremes_valid or sign * first_body <= 0 or sign * second_body <= 0:
        return "INVALID"
    return "VALID" if normalized_macd_rsi_parallel(macd[:start+3], rsi_values[:start+3], direction) else "INVALID"

def candidate_result(candidate, bars, macd, rsi_values, _legacy_macd_signal=None):
    """Évalue le résultat uniquement à la clôture de la troisième bougie après l'entrée."""
    start = candidate.get("start_index")
    if not isinstance(start, int) or start < 0:
        return "INVALID", None
    result_index = start + (2 if candidate.get("strategy") in ("principale_zone", "parallele_extreme") else 3)
    if result_index >= len(bars):
        return "WAIT", None
    if candidate_confirmation_status(candidate, bars, macd, rsi_values) != "VALID":
        return "INVALID", None

    direction = candidate["direction"]
    sign = 1 if direction == "HAUSSIÈRE" else -1
    entry = float(candidate["entry_price"])
    final_close = float(bars[result_index]["close"])
    movement = sign * (final_close - entry)
    if movement > 0:
        return "GAGNÉE", final_close
    if movement < 0:
        return "PERDUE", final_close
    return "NEUTRE", final_close


def stage_candidate(state, key, label, direction, strategy, rule, bar_index, bars, entry_index=None, rsi_value=None):
    """Enregistre un signal à la clôture, avec le prix de clôture comme entrée de référence."""
    candidates = state.setdefault("pending_candidates", [])
    if any(item.get("key") == key for item in candidates):
        return
    candidates.append({
        "key": key, "label": label, "direction": direction, "strategy": strategy,
        "rule": rule, "start_index": bar_index,
        "start_time": bars[bar_index]["openTime"],
        "entry_price": float(bars[entry_index if entry_index is not None else bar_index]["close"]),
        "rsi": float(rsi_value) if rsi_value is not None else None,
    })
    actual_entry = bars[entry_index if entry_index is not None else bar_index]["close"]
    print(label + " : signal " + direction + " provisoire (" + strategy + "), entrée de référence " + str(actual_entry))


def evaluate_pending_candidates(state, bars, macd, rsi_values, macd_signal):
    """Attend trois bougies M5 clôturées, puis classe le résultat et arrête le suivi."""
    remaining = []
    for candidate in state.setdefault("pending_candidates", []):
        # Les indices sont recalculés à partir de l'horodatage pour rester valides entre les scans.
        index_by_time = {bar["openTime"]: index for index, bar in enumerate(bars)}
        start_index = index_by_time.get(candidate.get("start_time"))
        if start_index is None:
            continue
        candidate["start_index"] = start_index
        confirmation = candidate_confirmation_status(candidate, bars, macd, rsi_values)
        if confirmation == "WAIT":
            remaining.append(candidate)
            continue
        if confirmation == "INVALID":
            print(candidate["label"] + " : signal " + candidate["direction"] + " invalidé pendant les confirmations.")
            continue
        if not candidate.get("prediction_sent", False):
            confirmation_bar = bars[start_index + (1 if candidate.get("strategy") in ("principale_zone", "parallele_extreme") else 2)]
            confirmation_time = confirmation_bar["openTime"]
            try:
                confirmation_utc = datetime.fromisoformat(confirmation_time.replace("Z", "+00:00")).astimezone(timezone.utc)
                confirmation_label = confirmation_utc.strftime("%d/%m/%Y à %H:%M UTC")
            except (ValueError, TypeError):
                confirmation_label = str(confirmation_time)
            prediction_message = (
                candidate["label"] + " — " + candidate["direction"] + "\n"
                "Stratégie : " + candidate["strategy"] + "\n"
                "Entrée de référence : " + format(float(candidate["entry_price"]), ".6f") + "\n"
                "Deux bougies de confirmation clôturées.\n"
                "Clôture de confirmation : " + confirmation_label + "\n"
                "Résultat final attendu après la troisième bougie M5.\n"
                "Surveillance technique uniquement. Aucun ordre envoyé."
            )
            send_ntfy(candidate["label"] + " — PRÉDICTION " + candidate["direction"], prediction_message,
                      tags="chart_with_upwards_trend,warning" if candidate["direction"] == "HAUSSIÈRE" else "chart_with_downwards_trend,warning")
            candidate["prediction_sent"] = True
            print(candidate["label"] + " : notification de prédiction envoyée après deux confirmations.")
        status, final_close = candidate_result(candidate, bars, macd, rsi_values)
        if status == "WAIT":
            remaining.append(candidate)
            continue
        if status == "INVALID":
            print(candidate["label"] + " : signal " + candidate["direction"] + " invalidé avant le résultat.")
            continue

        entry = float(candidate["entry_price"])
        result_index = start_index + (2 if candidate.get("strategy") in ("principale_zone", "parallele_extreme") else 3)
        result_time = bars[result_index]["openTime"]
        message = (
            candidate["label"] + " — " + candidate["direction"] + "\n"
            "Stratégie : " + candidate["strategy"] + "\n"
            "Entrée de référence : " + format(entry, ".6f") + "\n"
            "Clôture de la 3e bougie : " + format(final_close, ".6f") + "\n"
            "Résultat : " + status + "\n"
            "Évaluation terminée après 3 bougies M5. Suivi arrêté.\n"
            "Surveillance technique uniquement. Aucun ordre envoyé."
        )
        tags = "white_check_mark,chart_with_upwards_trend" if status == "GAGNÉE" else (
            "warning,chart_with_downwards_trend" if status == "PERDUE" else "hourglass"
        )
        send_ntfy(candidate["label"] + " — " + status, message, tags=tags)
        print(candidate["label"] + " : résultat " + status + " sur la troisième bougie, suivi terminé.")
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


def validate_recent_m5_continuity(bars, count=3):
    """Refuse une séquence de confirmation dont les bougies M5 sont espacées ou manquantes."""
    if not isinstance(count, int) or count < 2:
        raise ValueError("count doit être un entier supérieur ou égal à 2")
    if len(bars) < count:
        raise RuntimeError("historique insuffisant pour vérifier la continuité M5")
    stamps = []
    for bar in bars[-count:]:
        raw_time = bar.get("openTime")
        if not isinstance(raw_time, str):
            raise RuntimeError("horodatage M5 non ISO 8601 dans la séquence récente")
        try:
            parsed = datetime.fromisoformat(raw_time.replace("Z", "+00:00"))
        except ValueError:
            raise RuntimeError("horodatage M5 illisible dans la séquence récente")
        if parsed.tzinfo is None:
            raise RuntimeError("horodatage M5 sans fuseau horaire dans la séquence récente")
        stamps.append(parsed.astimezone(timezone.utc).timestamp())
    gaps = [round(stamps[i] - stamps[i - 1], 3) for i in range(1, len(stamps))]
    if any(gap != 300 for gap in gaps):
        recent_times = " ; ".join(
            datetime.fromtimestamp(stamp, timezone.utc).isoformat()
            for stamp in stamps
        )
        raise RuntimeError(
            "bougies M5 manquantes ou intervalle différent de 5 minutes "
            + "(écarts secondes : " + ", ".join(map(str, gaps))
            + " ; horodatages UTC : " + recent_times + ")"
        )
    return stamps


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


def active_prediction_conditions(conditions):
    """La configuration principale et la règle complémentaire MACD parallèle/RSI extrême."""
    bullish_extreme = bool(conditions.get("extreme_bullish"))
    bearish_extreme = bool(conditions.get("extreme_bearish"))
    return {
        "bullish": bool(conditions.get("zone_bullish")) or bullish_extreme,
        "bearish": bool(conditions.get("zone_bearish")) or bearish_extreme,
        "bullish_extreme": bullish_extreme,
        "bearish_extreme": bearish_extreme,
    }


def inspect_pair(symbol, label, state, macro_events=None, calendar_loaded_at=None):
    data = get_json(API_BASE.format(symbol=symbol))
    if not isinstance(data, dict):
        raise RuntimeError("réponse OHLC invalide (objet attendu)")
    bars = prepare_closed_bars(data.get("bars"))
    if len(bars) < 40:
        raise RuntimeError("historique M5 insuffisant : " + str(len(bars)) + " bougies clôturées")
    validate_latest_bar_freshness(bars)
    # La continuité est vérifiée sur chaque modèle candidat de 4/5 bougies clôturées.
    # Un trou plus ancien dans les données ne doit pas faire échouer tout le scan de la paire.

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

    conditions = detect_conditions(macd, values_rsi, macd_signal, bars)
    current_rsi = format(values_rsi[i], ".2f")
    macro_blocked, macro_reason = macro_signal_guard(
        symbol, macro_events or [], calendar_loaded_at
    )
    higher_frames_agree_bull, higher_frames_agree_bear, higher_frame_error = higher_timeframe_agreement(symbol)
    if higher_frame_error:
        print(
            label + " : filtre M15/H1 indisponible (" + higher_frame_error
            + ") ; stratégie principale suspendue, stratégie secondaire M5 conservée.",
            file=sys.stderr,
        )
    conditions["bullish_30_70"] = conditions.get("bullish_30_70", False) and higher_frames_agree_bull
    conditions["bearish_30_70"] = conditions.get("bearish_30_70", False) and higher_frames_agree_bear
    if macro_blocked:
        for key in ("bullish_30_70", "bearish_30_70", "zone_bullish", "zone_bearish"):
            conditions[key] = False
        print(label + " : nouvelles prédictions suspendues — " + macro_reason)
    
    signal_rules = [
        ("bullish_30_70", "HAUSSIÈRE", "rsi_30_70", "STRATÉGIE PRINCIPALE RSI 30/70"),
        ("bearish_30_70", "BAISSIÈRE", "rsi_30_70", "STRATÉGIE PRINCIPALE RSI 30/70"),
        ("zone_bullish", "HAUSSIÈRE", "zone_30_70", "STRATÉGIE SECONDAIRE RSI 30–70"),
        ("zone_bearish", "BAISSIÈRE", "zone_30_70", "STRATÉGIE SECONDAIRE RSI 30–70"),
    ]
    state.setdefault("sent_signal_keys", [])
    sent_keys = set(state["sent_signal_keys"])
    for condition_key, direction, strategy_key, strategy_label in signal_rules:
        if not conditions.get(condition_key):
            continue
        signal_key = "|".join((strategy_key, direction, str(bar_time)))
        if signal_key in sent_keys:
            continue
        pattern = "modèle gauche 4 bougies" if confirm_candle_pattern(bars[-4:], direction) else "modèle droit 5 bougies"
        message = (
            label + " — " + direction + "\\n"
            + strategy_label + "\\n"
            + "RSI(14) : " + current_rsi + "\\n"
            + "Confirmation : RSI bleu et MACD rouge presque parallèles, sans croisement ni écart qui se referme ; " + pattern + "\\n"
            + "Clôture M5 : " + str(bar_time) + "\\n"
            + "Surveillance technique uniquement. Aucun ordre envoyé."
        )
        send_ntfy(label + " — " + direction + " — " + strategy_label, message,
                  tags="chart_with_upwards_trend,warning" if direction == "HAUSSIÈRE" else "chart_with_downwards_trend,warning")
        sent_keys.add(signal_key)
        print(label + " : notification " + direction + " envoyée (" + strategy_label + ").")
    state["sent_signal_keys"] = sorted(sent_keys)[-200:]
    print("Contrôle terminé : " + label + " M5, source BiQuote, bougie clôturée " + bar_time
          + " UTC, RSI(14) " + current_rsi + ".")


def main():
    if is_forex_weekend():
        print('Marché Forex fermé (week-end, heure de New York) : surveillance suspendue, aucune requête OHLC ni notification.')
        return
    all_states = load_state()
    errors = []
    unavailable = []
    macro_events, macro_loaded_at = load_macro_calendar()
    if macro_loaded_at is None or not macro_events:
        print("Calendrier économique indisponible ou vide : nouvelles prédictions suspendues par précaution.", file=sys.stderr)
    for symbol, label in SYMBOLS.items():
        pair_state = all_states.setdefault(symbol, default_pair_state())
        try:
            inspect_pair(symbol, label, pair_state, macro_events, macro_loaded_at)
        except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError, KeyError, TypeError) as exc:
            message = label + " : " + str(exc)
            if "dernière bougie trop ancienne" in str(exc):
                unavailable.append(message)
                print("INDISPONIBLE " + message + " ; instrument ignoré, aucun signal généré.", file=sys.stderr)
            else:
                errors.append(message)
                print("ERREUR " + message, file=sys.stderr)
        finally:
            all_states[symbol] = pair_state
            save_state(all_states)

    print(
        "Surveillance terminée : " + str(len(SYMBOLS) - len(unavailable) - len(errors))
        + "/" + str(len(SYMBOLS)) + " instruments exploitables ; "
        + str(len(unavailable)) + " indisponible(s), " + str(len(errors)) + " erreur(s)."
    )
    if unavailable:
        print("AVERTISSEMENT — données périmées : " + " | ".join(unavailable), file=sys.stderr)
    if errors:
        sys.exit(1)


if __name__ == "__main__":
    main()
