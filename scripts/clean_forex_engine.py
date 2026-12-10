"""Moteur cloud indépendant aligné sur engine.js : aucune règle RSI historique."""
from datetime import datetime, timezone
import math

M5_SECONDS = 300
M15_SECONDS = 900


def _stamp_ms(value):
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return int(parsed.astimezone(timezone.utc).timestamp() * 1000)


def _last_three(bars, step_seconds):
    if not isinstance(bars, list) or len(bars) < 3:
        return None
    seq = bars[-3:]
    stamps = [_stamp_ms(bar.get("openTime")) for bar in seq]
    if any(stamp is None for stamp in stamps):
        return None
    step = step_seconds * 1000
    if stamps[1] - stamps[0] != step or stamps[2] - stamps[1] != step:
        return None
    return seq


def candle_pattern(bars, direction, step_seconds):
    seq = _last_three(bars, step_seconds)
    if seq is None or direction not in ("HAUSSIÈRE", "BAISSIÈRE"):
        return False
    sign = 1 if direction == "HAUSSIÈRE" else -1

    def body_direction(bar):
        op, close = float(bar["open"]), float(bar["close"])
        return 1 if close > op else -1 if close < op else 0

    try:
        first, second, third = seq
        size1 = abs(float(first["close"]) - float(first["open"]))
        size2 = abs(float(second["close"]) - float(second["open"]))
        if (body_direction(first) != -sign or body_direction(second) != sign
                or body_direction(third) != sign or size1 <= 0 or size2 < size1 * 2):
            return False
        edge1 = min(float(first["open"]), float(first["close"])) if sign > 0 else max(float(first["open"]), float(first["close"]))
        edge2 = min(float(second["open"]), float(second["close"])) if sign > 0 else max(float(second["open"]), float(second["close"]))
        return abs(edge1 - edge2) <= min(size1, size2) * 0.15
    except (KeyError, TypeError, ValueError):
        return False


def ema(values, period):
    out = [None] * len(values)
    if len(values) < period:
        return out
    current = sum(values[:period]) / period
    out[period - 1] = current
    factor = 2.0 / (period + 1)
    for index in range(period, len(values)):
        current = values[index] * factor + current * (1.0 - factor)
        out[index] = current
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


def macd_main(values):
    fast, slow = ema(values, 12), ema(values, 26)
    return [None if fast[i] is None or slow[i] is None else fast[i] - slow[i] for i in range(len(values))]


def normalized_parallel(macd_values, rsi_values, direction):
    pairs = []
    for macd_value, rsi_value in zip(macd_values, rsi_values):
        if macd_value is None or rsi_value is None:
            continue
        try:
            m, r = float(macd_value), float(rsi_value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(m) and math.isfinite(r):
            pairs.append((m, r))
    pairs = pairs[-20:]
    if len(pairs) != 20 or direction not in ("HAUSSIÈRE", "BAISSIÈRE"):
        return False
    sign = 1 if direction == "HAUSSIÈRE" else -1
    normalized = []
    for column in (0, 1):
        values = [item[column] for item in pairs]
        mean = sum(values) / len(values)
        std = math.sqrt(sum((value - mean) ** 2 for value in values) / len(values))
        if std <= 1e-12:
            return False
        normalized.append([(value - mean) / std for value in values])
    macd, rsi_series = normalized
    for index in (18, 19):
        dm = macd[index] - macd[index - 1]
        dr = rsi_series[index] - rsi_series[index - 1]
        if sign * dm <= 0 or sign * dr <= 0 or abs(dm - dr) > 0.35 * max(abs(dm), abs(dr)):
            return False
    return True


def analyze_pair(m5_bars, m15_bars, now_ms=None):
    """Retourne un signal seulement si les corps, l'alignement, la synchro et les indicateurs passent."""
    now_ms = now_ms if now_ms is not None else int(datetime.now(timezone.utc).timestamp() * 1000)
    if not isinstance(m15_bars, list):
        return None, "Historique M15 indisponible"
    m5 = _last_three(m5_bars, M5_SECONDS)
    if m5 is None:
        return None, "Trois bougies M5 clôturées et consécutives requises"
    m5_stamps = [_stamp_ms(bar.get("openTime")) for bar in m5]
    confirmation_close = m5_stamps[2] + M5_SECONDS * 1000
    if confirmation_close > now_ms:
        return None, "La troisième bougie M5 n'est pas clôturée"
    target_close = m5_stamps[1] + M5_SECONDS * 1000
    if m5_stamps[2] != target_close:
        return None, "La troisième bougie M5 ne suit pas la deuxième"

    m15_index = next((index for index, bar in enumerate(m15_bars)
                      if _stamp_ms(bar.get("openTime")) is not None
                      and _stamp_ms(bar.get("openTime")) + M15_SECONDS * 1000 == target_close), -1)
    if m15_index < 2:
        target = datetime.fromtimestamp(target_close / 1000, timezone.utc).isoformat()
        closes = [_stamp_ms(bar.get("openTime")) + M15_SECONDS * 1000
                  for bar in m15_bars if _stamp_ms(bar.get("openTime")) is not None]
        if closes:
            nearest = min(closes, key=lambda stamp: abs(stamp - target_close))
            delta = (nearest - target_close) / 1000
            detail = datetime.fromtimestamp(nearest / 1000, timezone.utc).isoformat() + " · écart " + format(delta, ".3f") + " s"
        else:
            detail = "aucune clôture M15 exploitable"
        return None, "Synchronisation refusée · cible M5 bougie 2 " + target + " · clôture M15 la plus proche " + detail
    m15 = m15_bars[m15_index - 2:m15_index + 1]
    if _last_three(m15, M15_SECONDS) is None:
        return None, "Trois bougies M15 non consécutives à la frontière M5/M15"

    bullish = candle_pattern(m5, "HAUSSIÈRE", M5_SECONDS) and candle_pattern(m15, "HAUSSIÈRE", M15_SECONDS)
    bearish = candle_pattern(m5, "BAISSIÈRE", M5_SECONDS) and candle_pattern(m15, "BAISSIÈRE", M15_SECONDS)
    if bullish == bearish:
        b5 = candle_pattern(m5, "HAUSSIÈRE", M5_SECONDS)
        s5 = candle_pattern(m5, "BAISSIÈRE", M5_SECONDS)
        b15 = candle_pattern(m15, "HAUSSIÈRE", M15_SECONDS)
        s15 = candle_pattern(m15, "BAISSIÈRE", M15_SECONDS)
        return None, f"Modèle non confirmé · M5 haussier={b5} baissier={s5} · M15 haussier={b15} baissier={s15}"
    direction = "HAUSSIÈRE" if bullish else "BAISSIÈRE"
    closes = [float(bar["close"]) for bar in m5_bars]
    if not normalized_parallel(macd_main(closes), rsi(closes), direction):
        return None, "Parallélisme RSI bleu / MACD rouge non confirmé"
    return {
        "direction": direction,
        "bar_time": m5[2]["openTime"],
        "target_close_ms": target_close,
        "confirmation_close_ms": confirmation_close,
        "reason": "M5 et M15 confirmés · synchronisation exacte · RSI/MACD parallèles",
    }, ""
