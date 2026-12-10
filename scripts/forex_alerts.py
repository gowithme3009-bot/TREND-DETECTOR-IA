#!/usr/bin/env python3
"""Surveillance ntfy Forex — moteur M5/M15 synchronisé, sans exécution d'ordres."""
import json
import math
import sys
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

try:
    from .clean_forex_engine import analyze_pair, rsi
except ImportError:
    from clean_forex_engine import analyze_pair, rsi

SYMBOLS = {
    "EURUSD": "EUR/USD", "GBPUSD": "GBP/USD", "USDJPY": "USD/JPY",
    "AUDUSD": "AUD/USD", "USDCHF": "USD/CHF", "USDCAD": "USD/CAD",
    "NZDUSD": "NZD/USD",
}
API_ROOT = "https://biquote.io/api"
NTFY_TOPIC = "trend-detector-eurusd-a3719549093ab95ffe114547e230a247"
STATE_PATH = Path("data/ntfy-alert-state.json")
MAX_M5_AGE_SECONDS = 15 * 60
MAX_M15_AGE_SECONDS = 40 * 60
MAX_FUTURE_SECONDS = 120


def is_forex_weekend(now=None):
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        raise ValueError("now doit inclure un fuseau horaire")
    market = current.astimezone(ZoneInfo("America/New_York"))
    minutes = market.hour * 60 + market.minute
    return (market.weekday() == 5 or
            (market.weekday() == 4 and minutes >= 17 * 60) or
            (market.weekday() == 6 and minutes < 17 * 60))


def get_json(url):
    request = urllib.request.Request(url, headers={"User-Agent": "TREND-DETECTOR-IA/2.0"})
    with urllib.request.urlopen(request, timeout=25) as response:
        return json.loads(response.read().decode("utf-8"))


def prepare_closed_bars(raw):
    if not isinstance(raw, list):
        raise RuntimeError("réponse OHLC invalide : tableau bars absent")
    bars, seen = [], set()
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise RuntimeError("bougie OHLC invalide à l'index " + str(index))
        if item.get("isOpen") is not False:
            continue
        if not isinstance(item.get("openTime"), str):
            raise RuntimeError("horodatage OHLC invalide à l'index " + str(index))
        try:
            stamp = datetime.fromisoformat(item["openTime"].replace("Z", "+00:00"))
        except ValueError as exc:
            raise RuntimeError("horodatage OHLC illisible") from exc
        if stamp.tzinfo is None:
            raise RuntimeError("horodatage OHLC sans fuseau horaire")
        stamp_ms = int(stamp.astimezone(timezone.utc).timestamp() * 1000)
        if stamp_ms in seen:
            raise RuntimeError("bougie OHLC dupliquée")
        seen.add(stamp_ms)
        prices = {}
        for field in ("open", "high", "low", "close"):
            try:
                prices[field] = float(item[field])
            except (KeyError, TypeError, ValueError) as exc:
                raise RuntimeError("prix OHLC invalide : " + field) from exc
            if not math.isfinite(prices[field]) or prices[field] <= 0:
                raise RuntimeError("prix OHLC non fini ou non positif")
        if (prices["high"] < max(prices["open"], prices["close"], prices["low"])
                or prices["low"] > min(prices["open"], prices["close"], prices["high"])):
            raise RuntimeError("géométrie OHLC incohérente")
        bars.append({**item, **prices})
    bars.sort(key=lambda bar: datetime.fromisoformat(bar["openTime"].replace("Z", "+00:00")).timestamp())
    return bars


def validate_freshness(bars, interval_seconds, max_age_seconds, now=None):
    if not bars:
        raise RuntimeError("aucune bougie clôturée disponible")
    stamp = datetime.fromisoformat(bars[-1]["openTime"].replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise RuntimeError("horodatage sans fuseau horaire")
    close_time = stamp.astimezone(timezone.utc) + timedelta(seconds=interval_seconds)
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        raise ValueError("now doit inclure un fuseau horaire")
    age = (current.astimezone(timezone.utc) - close_time).total_seconds()
    if age < -MAX_FUTURE_SECONDS:
        raise RuntimeError("dernière bougie datée dans le futur")
    if age > max_age_seconds:
        raise RuntimeError("dernière bougie trop ancienne : " + str(int(age // 60)) + " min")
    return age


def fetch_bars(symbol, interval, interval_seconds, max_age):
    payload = get_json(f"{API_ROOT}/{symbol}/ohlc?interval={interval}&limit=500")
    if not isinstance(payload, dict):
        raise RuntimeError("réponse fournisseur invalide")
    bars = prepare_closed_bars(payload.get("bars"))
    if len(bars) < 50:
        raise RuntimeError("historique " + interval + " insuffisant")
    validate_freshness(bars, interval_seconds, max_age)
    return bars


def send_ntfy(title, message, tags):
    request = urllib.request.Request(
        "https://ntfy.sh/" + NTFY_TOPIC,
        data=message.encode("utf-8"),
        headers={
            "Title": unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii"),
            "Priority": "default", "Tags": tags,
            "Content-Type": "text/plain; charset=utf-8",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        if response.status < 200 or response.status >= 300:
            raise RuntimeError("ntfy HTTP " + str(response.status))


def load_state():
    if not STATE_PATH.exists():
        return {}
    try:
        state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        return state if isinstance(state, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(state):
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def inspect_pair(symbol, label, state):
    m5 = fetch_bars(symbol, "5m", 300, MAX_M5_AGE_SECONDS)
    m15 = fetch_bars(symbol, "15m", 900, MAX_M15_AGE_SECONDS)
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    candidate, reason = analyze_pair(m5, m15, now_ms)
    sent = set(state.get("sent_signal_keys", []))
    current_rsi = rsi([bar["close"] for bar in m5], 14)[-1]
    rsi_text = "—" if current_rsi is None else format(current_rsi, ".2f")
    if candidate:
        key = "|".join(("m5_m15_clean", candidate["direction"], str(candidate["confirmation_close_ms"])))
        if key not in sent:
            direction = candidate["direction"]
            message = (
                label + " — " + direction + "\n"
                + "Trois bougies clôturées confirmées en M5 et M15.\n"
                + "Clôture M5 bougie 2 = clôture M15 bougie 3, sans tolérance.\n"
                + "RSI(14) : " + rsi_text + " · parallélisme RSI bleu / MACD rouge confirmé.\n"
                + "Prévision : prochaine bougie M5 uniquement.\n"
                + "Confirmation UTC : " + candidate["bar_time"] + "\n"
                + "Surveillance technique uniquement. Aucun ordre envoyé."
            )
            tags = "chart_with_upwards_trend,warning" if direction == "HAUSSIÈRE" else "chart_with_downwards_trend,warning"
            send_ntfy(label + " — " + direction + " — M5/M15", message, tags)
            sent.add(key)
            print(label + " : signal " + direction + " notifié.")
    else:
        print(label + " : aucun signal — " + (reason or "conditions non réunies"))
    state["sent_signal_keys"] = sorted(sent)[-200:]
    print("Contrôle terminé : " + label + " · M5/M15 · " + m5[-1]["openTime"] + " UTC.")


def main():
    if is_forex_weekend():
        print("Marché Forex fermé (week-end, heure de New York) : surveillance suspendue, aucune requête OHLC ni notification.")
        return
    state = load_state()
    errors = []
    for symbol, label in SYMBOLS.items():
        pair_state = state.setdefault(symbol, {})
        try:
            inspect_pair(symbol, label, pair_state)
        except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError, KeyError, TypeError) as exc:
            errors.append(label + " : " + str(exc))
            print("INDISPONIBLE " + errors[-1] + " ; aucun signal généré.", file=sys.stderr)
        finally:
            save_state(state)
    print("Surveillance terminée : " + str(len(SYMBOLS) - len(errors)) + "/7 paires exploitables.")
    if errors:
        sys.exit(1)


if __name__ == "__main__":
    main()
