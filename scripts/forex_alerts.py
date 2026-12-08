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
from zoneinfo import ZoneInfo

SYMBOLS = {
    "EURUSD": "EUR/USD",
    "AUDUSD": "AUD/USD",
    "GBPUSD": "GBP/USD",
    "USDJPY": "USD/JPY",
    "USDCHF": "USD/CHF",
    "USDCAD": "USD/CAD",
    "NZDUSD": "NZD/USD",
}
API_BASE = "https://biquote.io/api/{symbol}/ohlc?interval=5m&limit=500"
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


# Synchronisation des filtres M15/H1 et des règles RSI/MACD avec le moniteur du navigateur.
API_ROOT = "https://biquote.io/api"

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


def normalized_macd_rsi_parallel(macd_values, rsi_values, direction, require_visible_gap=True):
    """Compare les deux courbes normalisées : même sens, parallélisme et écart stable."""
    pairs = []
    for macd_value, rsi_value in zip(macd_values, rsi_values):
        try:
            macd_value, rsi_value = float(macd_value), float(rsi_value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(macd_value) and math.isfinite(rsi_value):
            pairs.append((macd_value, rsi_value))
    pairs = pairs[-20:]
    minimum_pairs = 5 if require_visible_gap else 3
    if len(pairs) < minimum_pairs or direction not in ("HAUSSIÈRE", "BAISSIÈRE"):
        return False
    macd = [item[0] for item in pairs]
    rsi_series = [item[1] for item in pairs]
    macd_mean = sum(macd) / len(macd)
    rsi_mean = sum(rsi_series) / len(rsi_series)
    macd_std = math.sqrt(sum((value - macd_mean) ** 2 for value in macd) / len(macd))
    rsi_std = math.sqrt(sum((value - rsi_mean) ** 2 for value in rsi_series) / len(rsi_series))
    if macd_std <= 1e-12 or rsi_std <= 1e-12:
        return False
    macd_norm = [(value - macd_mean) / macd_std for value in macd]
    rsi_norm = [(value - rsi_mean) / rsi_std for value in rsi_series]
    gaps = [m - r for m, r in zip(macd_norm, rsi_norm)]
    last_gaps = gaps[-3:]
    same_side = all(gap != 0 and (gap > 0) == (last_gaps[0] > 0) for gap in last_gaps)
    visible_gap = all(abs(gap) >= 0.08 for gap in last_gaps)
    gap_stable = all(
        abs(last_gaps[index] - last_gaps[index - 1]) <= 0.08
        for index in (1, 2)
    )
    macd_slopes = [macd_norm[-2] - macd_norm[-3], macd_norm[-1] - macd_norm[-2]]
    rsi_slopes = [rsi_norm[-2] - rsi_norm[-3], rsi_norm[-1] - rsi_norm[-2]]
    sign = 1 if direction == "HAUSSIÈRE" else -1
    parallel = all(
        sign * macd_slope > 0 and sign * rsi_slope > 0
        and abs(macd_slope - rsi_slope) <= 0.35 * max(abs(macd_slope), abs(rsi_slope))
        for macd_slope, rsi_slope in zip(macd_slopes, rsi_slopes)
    )
    return parallel and (not require_visible_gap or (same_side and visible_gap and gap_stable))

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
        # Les tests synthétiques sans aucune date restent neutres ; une séquence partiellement datée est refusée.
        raw_times = [bar.get("openTime") for bar in candidate]
        if all(value in (None, "") for value in raw_times):
            return True
        if not all(isinstance(value, str) and value for value in raw_times):
            return False
        try:
            parsed = [datetime.fromisoformat(value.replace("Z", "+00:00")) for value in raw_times]
            if any(value.tzinfo is None for value in parsed):
                return False
            stamps = [value.astimezone(timezone.utc).timestamp() for value in parsed]
        except (ValueError, TypeError):
            return False
        return all(stamps[i] - stamps[i - 1] == 300 for i in range(1, len(stamps)))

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
    """Évalue les deux stratégies M5 avec RSI bleu et MACD rouge comme seules courbes comparées."""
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
        "extreme_bullish": parallel_up and current_rsi < 30 and bullish_pattern,
        "extreme_bearish": parallel_down and current_rsi > 70 and bearish_pattern,
        "bullish_pattern": bullish_pattern,
        "bearish_pattern": bearish_pattern,
        "bullish_30_70": previous_rsi <= 30 < current_rsi and parallel_up and bullish_pattern,
        "bearish_30_70": previous_rsi >= 70 > current_rsi and parallel_down and bearish_pattern,
        "zone_bullish_30_50": 30 <= current_rsi < 50 and parallel_up and bullish_pattern,
        "zone_bullish_50_70": 50 <= current_rsi < 70 and parallel_up and bullish_pattern,
        "zone_bearish_50_70": 50 < current_rsi <= 70 and parallel_down and bearish_pattern,
        "zone_bearish_30_50": 30 < current_rsi <= 50 and parallel_down and bearish_pattern,
        # Alias de compatibilité pour les anciens rapports et tests ; le routage utilise les quatre bandes distinctes.
        "zone_bullish": (30 <= current_rsi < 50 or 50 <= current_rsi < 70) and parallel_up and bullish_pattern,
        "zone_bearish": (50 < current_rsi <= 70 or 30 < current_rsi <= 50) and parallel_down and bearish_pattern,
    }
    return result


def atr_volatility_score(bars, period=14, lookback=100):
    """Score de volatilité ATR% relatif à son historique récent, sans seuil de prix fixe."""
    if not isinstance(bars, list) or len(bars) < period + 20:
        return 5, None
    true_ranges = []
    previous_close = None
    for bar in bars:
        try:
            high, low, close = (float(bar[key]) for key in ("high", "low", "close"))
        except (KeyError, TypeError, ValueError):
            return 5, None
        if not all(math.isfinite(value) for value in (high, low, close)) or close <= 0:
            return 5, None
        true_ranges.append(high - low if previous_close is None else max(
            high - low, abs(high - previous_close), abs(low - previous_close)
        ))
        previous_close = close
    atr_percentages = []
    for end in range(period - 1, len(bars)):
        atr_value = sum(true_ranges[end - period + 1:end + 1]) / period
        close = float(bars[end]["close"])
        atr_percentages.append(atr_value / close * 100)
    sample = atr_percentages[-lookback:]
    if len(sample) < 20:
        return 5, None
    current = sample[-1]
    percentile = sum(value <= current for value in sample) / len(sample)
    score = 10 if 0.20 <= percentile <= 0.80 else 5 if 0.10 <= percentile <= 0.90 else 0
    return score, round(percentile * 100, 1)


def strategy_quality_score(macd_values, rsi_values, bars, direction, timeframe_points):
    """Score explicable /100 ; indicateur de qualité, jamais une probabilité de gain."""
    sign = 1 if direction == "HAUSSIÈRE" else -1 if direction == "BAISSIÈRE" else 0
    pairs = []
    for macd_value, rsi_value in zip(macd_values, rsi_values):
        try:
            m_value, r_value = float(macd_value), float(rsi_value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(m_value) and math.isfinite(r_value):
            pairs.append((m_value, r_value))
    pairs = pairs[-5:]
    macd_points = 0
    if sign and len(pairs) == 5:
        m_values = [item[0] for item in pairs]
        r_values = [item[1] for item in pairs]
        m_mean, r_mean = sum(m_values) / 5, sum(r_values) / 5
        m_std = math.sqrt(sum((value - m_mean) ** 2 for value in m_values) / 5)
        r_std = math.sqrt(sum((value - r_mean) ** 2 for value in r_values) / 5)
        if m_std > 1e-12 and r_std > 1e-12:
            m_norm = [(value - m_mean) / m_std for value in m_values]
            r_norm = [(value - r_mean) / r_std for value in r_values]
            aligned_steps = 0
            for index in range(1, 5):
                dm, dr = m_norm[index] - m_norm[index - 1], r_norm[index] - r_norm[index - 1]
                if sign * dm > 0 and sign * dr > 0 and abs(dm - dr) <= 0.35 * max(abs(dm), abs(dr)):
                    aligned_steps += 1
            macd_points = 30 if aligned_steps == 4 else 20 if aligned_steps == 3 else 10 if aligned_steps == 2 else 0
    recent_rsi = []
    for value in rsi_values:
        try:
            numeric = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(numeric):
            recent_rsi.append(numeric)
    recent_rsi = recent_rsi[-4:]
    directional_steps = sum(
        sign * (recent_rsi[index] - recent_rsi[index - 1]) > 0
        for index in range(1, len(recent_rsi))
    ) if sign else 0
    rsi_points = 20 if len(recent_rsi) == 4 and directional_steps == 3 else 10 if directional_steps >= 2 else 0
    candle_points = 20 if confirm_candle_pattern(bars, direction) else 0
    timeframe_points = max(0, min(20, int(timeframe_points)))
    volatility_points, volatility_percentile = atr_volatility_score(bars)
    breakdown = {
        "macd": macd_points, "rsi": rsi_points, "bougies": candle_points,
        "contexte": timeframe_points, "volatilite": volatility_points,
    }
    return {
        "score": sum(breakdown.values()),
        "breakdown": breakdown,
        "atr_percentile": volatility_percentile,
        "level": "ÉLEVÉE" if sum(breakdown.values()) >= 85 else "ACCEPTABLE" if sum(breakdown.values()) >= 70 else "INSUFFISANTE",
        "accepted": sum(breakdown.values()) >= 70 and (volatility_percentile is None or volatility_points > 0),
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
        return "VALID" if normalized_macd_rsi_parallel(macd[:start+2], rsi_values[:start+2], direction, require_visible_gap=False) else "INVALID"
    if strategy == "parallele_extreme":
        if start < 1:
            return "INVALID"
        try:
            signal_rsi = float(candidate.get("rsi"))
        except (TypeError, ValueError):
            return "INVALID"
        if not ((direction == "BAISSIÈRE" and signal_rsi > 70) or (direction == "HAUSSIÈRE" and signal_rsi < 30)):
            return "INVALID"
        return "VALID" if normalized_macd_rsi_parallel(macd[:start+2], rsi_values[:start+2], direction, require_visible_gap=False) else "INVALID"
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
    return "VALID" if normalized_macd_rsi_parallel(macd[:start+3], rsi_values[:start+3], direction, require_visible_gap=False) else "INVALID"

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
        if not isinstance(open_time, str) or not open_time.strip():
            raise RuntimeError("horodatage OHLC invalide à l'index " + str(index))
        try:
            parsed_time = datetime.fromisoformat(open_time.replace("Z", "+00:00"))
        except ValueError:
            raise RuntimeError("horodatage OHLC illisible à l'index " + str(index))
        if parsed_time.tzinfo is None:
            raise RuntimeError("horodatage OHLC sans fuseau horaire à l'index " + str(index))
        timestamp = parsed_time.astimezone(timezone.utc).timestamp()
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
        if timestamp in seen_times:
            raise RuntimeError("horodatage OHLC dupliqué : " + str(open_time))
        seen_times.add(timestamp)
        bars.append((timestamp, {**bar, **prices}))

    bars.sort(key=lambda item: item[0])
    return [bar for _, bar in bars]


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


def active_signal_rules(conditions):
    """Retourne les déclencheurs RSI actifs ; les six zones sont indépendantes."""
    rules = [
        ("bullish_30_70", "HAUSSIÈRE", "rsi_30_70", "STRATÉGIE PRINCIPALE RSI 30/70"),
        ("bearish_30_70", "BAISSIÈRE", "rsi_30_70", "STRATÉGIE PRINCIPALE RSI 30/70"),
        ("extreme_bullish", "HAUSSIÈRE", "rsi_extreme", "STRATÉGIE PRINCIPALE RSI extrême sous 30"),
        ("extreme_bearish", "BAISSIÈRE", "rsi_extreme", "STRATÉGIE PRINCIPALE RSI extrême au-dessus de 70"),
        ("zone_bullish_30_50", "HAUSSIÈRE", "zone_30_50", "STRATÉGIE SECONDAIRE RSI 30–50 haussière"),
        ("zone_bullish_50_70", "HAUSSIÈRE", "zone_50_70", "STRATÉGIE SECONDAIRE RSI 50–70 haussière"),
        ("zone_bearish_50_70", "BAISSIÈRE", "zone_50_70", "STRATÉGIE SECONDAIRE RSI 50–70 baissière"),
        ("zone_bearish_30_50", "BAISSIÈRE", "zone_30_50", "STRATÉGIE SECONDAIRE RSI 30–50 baissière"),
    ]
    return [rule for rule in rules if conditions.get(rule[0])]



def macd_lines_parallel(main, signal, direction):
    """Exige deux lignes MACD orientées ensemble, proches du parallélisme et à écart stable."""
    sign = 1 if direction == "HAUSSIÈRE" else -1 if direction == "BAISSIÈRE" else 0
    if not sign or len(main) < 3 or len(signal) < 3:
        return False
    try:
        macd = [float(value) for value in main[-3:]]
        signal_line = [float(value) for value in signal[-3:]]
    except (TypeError, ValueError):
        return False
    if not all(math.isfinite(value) for value in macd + signal_line):
        return False
    macd_slopes = [macd[1]-macd[0], macd[2]-macd[1]]
    signal_slopes = [signal_line[1]-signal_line[0], signal_line[2]-signal_line[1]]
    for macd_slope, signal_slope in zip(macd_slopes, signal_slopes):
        scale = max(abs(macd_slope), abs(signal_slope))
        if scale <= 0 or sign*macd_slope <= 0 or sign*signal_slope <= 0:
            return False
        if abs(macd_slope-signal_slope) > 0.35*scale:
            return False
    signed_gaps = [a-b for a, b in zip(macd, signal_line)]
    gaps = [abs(gap) for gap in signed_gaps]
    if any(gap == 0 for gap in signed_gaps) or not all(
        (gap > 0) == (signed_gaps[0] > 0) for gap in signed_gaps
    ):
        return False
    return (
        all(gap > 1e-12 for gap in gaps)
        and abs(gaps[2]-gaps[1]) <= 0.25*max(gaps[1], gaps[2])
        and gaps[2] <= gaps[1]*1.25
    )


def trend_pullback_signal(bars, higher_bull, higher_bear):
    """Signal strict Trend Pullback : tendance M15/H1, repli EMA20, reprise RSI/MACD et modèle validé."""
    if not isinstance(bars, list) or len(bars) < 120:
        return None
    try:
        validate_recent_m5_continuity(bars, 5)
    except (RuntimeError, ValueError, TypeError):
        return None
    if bool(higher_bull) == bool(higher_bear):
        return None
    direction = "HAUSSIÈRE" if higher_bull else "BAISSIÈRE"
    sign = 1 if direction == "HAUSSIÈRE" else -1
    closes = [float(bar["close"]) for bar in bars]
    highs = [float(bar["high"]) for bar in bars]
    lows = [float(bar["low"]) for bar in bars]
    e20, e50, values_rsi = ema(closes, 20), ema(closes, 50), rsi(closes, 14)
    fast, slow = ema(closes, 12), ema(closes, 26)
    macd = [None if fast[i] is None or slow[i] is None else fast[i] - slow[i] for i in range(len(closes))]
    valid_macd = [(i, value) for i, value in enumerate(macd) if value is not None]
    signal_values = ema([value for _, value in valid_macd], 9)
    macd_signal = [None] * len(macd)
    for (index, _), value in zip(valid_macd, signal_values):
        macd_signal[index] = value
    i = len(bars) - 1
    required = (e20[i], e20[i-1], e20[i-3], e50[i], values_rsi[i], values_rsi[i-1],
                macd[i], macd[i-1], macd[i-2], macd_signal[i])
    if any(value is None or not math.isfinite(value) for value in required):
        return None
    true_ranges = []
    for index, bar in enumerate(bars):
        high, low = highs[index], lows[index]
        true_ranges.append(high-low if index == 0 else max(
            high-low, abs(high-closes[index-1]), abs(low-closes[index-1])))
    atr = sum(true_ranges[-14:]) / 14
    if not math.isfinite(atr) or atr <= 0:
        return None
    atr_percentages = []
    for end in range(13, len(true_ranges)):
        atr_value = sum(true_ranges[end-13:end+1]) / 14
        if closes[end] <= 0:
            return None
        atr_percentages.append(atr_value / closes[end])
    sample = atr_percentages[-100:]
    if len(sample) < 20:
        return None
    percentile = sum(value <= sample[-1] for value in sample) / len(sample)
    if percentile < 0.10 or percentile > 0.90:
        return None
    if sign * (e20[i]-e50[i]) <= 0:
        return None
    pullback = any(
        bar["low"] <= e20[i-4+j] + atr*0.25 if sign > 0
        else bar["high"] >= e20[i-4+j] - atr*0.25
        for j, bar in enumerate(bars[-5:-1])
    )
    if not pullback:
        return None
    reclaim = (
        bars[i-1]["close"] <= e20[i-1] + atr*0.10 and bars[i]["close"] > e20[i]
        if sign > 0 else
        bars[i-1]["close"] >= e20[i-1] - atr*0.10 and bars[i]["close"] < e20[i]
    )
    if not reclaim:
        return None
    rsi_confirm = values_rsi[i-1] <= 50 < values_rsi[i] if sign > 0 else values_rsi[i-1] >= 50 > values_rsi[i]
    if not rsi_confirm:
        return None
    macd_confirm = (
        macd[i] > macd[i-1] > macd[i-2] and macd[i] > macd_signal[i]
        if sign > 0 else
        macd[i] < macd[i-1] < macd[i-2] and macd[i] < macd_signal[i]
    )
    if not macd_confirm:
        return None
    if not macd_lines_parallel(macd, macd_signal, direction):
        return None
    if not (confirm_candle_pattern(bars[-4:], direction) or confirm_candle_pattern(bars[-5:], direction)):
        return None
    return {
        "direction": direction,
        "rsi": values_rsi[i],
        "atr": atr,
        "atr_percentile": round(percentile*100, 1),
        "bar_time": bars[i]["openTime"],
        "entry": closes[i],
        "model_bars": 4 if confirm_candle_pattern(bars[-4:], direction) else 5,
    }


def inspect_pair(symbol, label, state):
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

    current_rsi = format(values_rsi[i], ".2f")
    higher_frames_agree_bull, higher_frames_agree_bear, higher_frame_error = higher_timeframe_agreement(symbol)
    if higher_frame_error:
        print(label + " : contexte M15/H1 indisponible ; aucun signal Trend Pullback ne sera créé.", file=sys.stderr)
    state.setdefault("sent_signal_keys", [])
    sent_keys = set(state["sent_signal_keys"])

    # Les règles RSI/MACD secondaires doivent être exécutées par le moniteur,
    # pas seulement calculées par detect_conditions() pour les tests.
    conditions = detect_conditions(macd, values_rsi, macd_signal, bars)
    for rule_key, rule_direction, _strategy_key, rule_label in active_signal_rules(conditions):
        rule_signal_key = "|".join(("rsi_macd", rule_key, rule_direction, str(bar_time)))
        if rule_signal_key in sent_keys:
            continue
        rule_message = (
            label + " — " + rule_direction + "\\n"
            + rule_label + "\\n"
            + "RSI(14) : " + current_rsi + " · MACD parallèle confirmé\\n"
            + "Modèle de bougies validé sur bougies M5 clôturées\\n"
            + "Prévision : direction de la prochaine bougie M5 uniquement\\n"
            + "Clôture de confirmation UTC : " + str(bar_time) + "\\n"
            + "Surveillance technique uniquement. Aucun ordre envoyé."
        )
        send_ntfy(
            label + " — " + rule_direction + " — " + rule_label,
            rule_message,
            tags="chart_with_upwards_trend,warning" if rule_direction == "HAUSSIÈRE" else "chart_with_downwards_trend,warning",
        )
        sent_keys.add(rule_signal_key)
        print(label + " : signal RSI/MACD " + rule_key + " " + rule_direction + " envoyé.")

    candidate = trend_pullback_signal(bars, higher_frames_agree_bull, higher_frames_agree_bear)
    if candidate:
        direction = candidate["direction"]
        signal_key = "|".join(("trend_pullback", direction, str(candidate["bar_time"])))
        if signal_key not in sent_keys:
            message = (
                label + " — " + direction + "\\n"
                + "TREND PULLBACK · tendance M15/H1 alignée · repli EMA20 puis reprise\\n"
                + "RSI(14) : " + format(candidate["rsi"], ".2f") + " · MACD confirmé\\n"
                + "Modèle validé : " + str(candidate["model_bars"]) + " bougies M5 clôturées\\n"
                + "Prévision : direction de la prochaine bougie M5 uniquement\\n"
                + "Clôture de confirmation UTC : " + str(candidate["bar_time"]) + "\\n"
                + "Surveillance technique uniquement. Aucun ordre envoyé."
            )
            send_ntfy(label + " — " + direction + " — Trend Pullback", message,
                      tags="chart_with_upwards_trend,warning" if direction == "HAUSSIÈRE" else "chart_with_downwards_trend,warning")
            sent_keys.add(signal_key)
            print(label + " : prédiction " + direction + " envoyée pour une seule bougie M5 suivante.")
    else:
        print(label + " : aucun signal Trend Pullback suffisamment confirmé.")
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
    for symbol, label in SYMBOLS.items():
        pair_state = all_states.setdefault(symbol, default_pair_state())
        try:
            inspect_pair(symbol, label, pair_state)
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
