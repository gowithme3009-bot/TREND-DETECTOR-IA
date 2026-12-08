import unittest
from datetime import datetime, timedelta, timezone

from scripts.trend_pullback_backtest import (
    build_bias_cache, bias_at_close, candle_pattern, classify_next_candle, contiguous
)


def bar(open_price, close_price, stamp):
    return {
        "openTime": stamp.isoformat().replace("+00:00", "Z"),
        "open": open_price,
        "high": max(open_price, close_price) + 0.2,
        "low": min(open_price, close_price) - 0.2,
        "close": close_price,
    }


class TestTrendPullbackBacktest(unittest.TestCase):
    def setUp(self):
        self.start = datetime(2026, 11, 2, 10, 0, tzinfo=timezone.utc)

    def test_four_candle_bullish_and_bearish_patterns(self):
        up = [bar(10, 9.9, self.start),
              bar(9.9, 11, self.start + timedelta(minutes=5)),
              bar(11, 11.1, self.start + timedelta(minutes=10)),
              bar(11.1, 11.2, self.start + timedelta(minutes=15))]
        down = [{**b, "open": 22-b["open"], "high": 22-b["low"],
                 "low": 22-b["high"], "close": 22-b["close"]} for b in up]
        self.assertTrue(candle_pattern(up, "HAUSSIÈRE"))
        self.assertTrue(candle_pattern(down, "BAISSIÈRE"))

    def test_five_candle_pattern(self):
        up = [bar(10, 9.9, self.start),
              bar(9.9, 11, self.start + timedelta(minutes=5)),
              bar(11, 11.1, self.start + timedelta(minutes=10)),
              bar(11.1, 10.8, self.start + timedelta(minutes=15)),
              bar(10.8, 11.2, self.start + timedelta(minutes=20))]
        self.assertTrue(candle_pattern(up, "HAUSSIÈRE"))

    def test_pattern_rejects_missing_candle(self):
        bars = [bar(10, 9.9, self.start),
                bar(9.9, 11, self.start + timedelta(minutes=5)),
                bar(11, 11.1, self.start + timedelta(minutes=15)),
                bar(11.1, 11.2, self.start + timedelta(minutes=20))]
        self.assertFalse(contiguous(bars))
        self.assertFalse(candle_pattern(bars, "HAUSSIÈRE"))

    def test_next_candle_is_the_only_outcome(self):
        self.assertEqual(classify_next_candle("HAUSSIÈRE", 1.1, 1.1001), "GAGNÉE")
        self.assertEqual(classify_next_candle("BAISSIÈRE", 1.1, 1.0999), "GAGNÉE")
        self.assertEqual(classify_next_candle("HAUSSIÈRE", 1.1, 1.0999), "PERDUE")
        self.assertEqual(classify_next_candle("BAISSIÈRE", 1.1, 1.1001), "PERDUE")
        self.assertEqual(classify_next_candle("HAUSSIÈRE", 1.1, 1.1), "NEUTRE")

    def test_higher_timeframe_bias_never_uses_unclosed_bar(self):
        bars = []
        for i in range(70):
            close = 1.0 + i * 0.001
            bars.append({
                "openTime": (self.start + timedelta(hours=i)).isoformat().replace("+00:00", "Z"),
                "open": close - 0.0001, "high": close + 0.0002,
                "low": close - 0.0002, "close": close,
            })
        cache = build_bias_cache(bars, 3600)
        before_close = self.start + timedelta(hours=69, minutes=59)
        bias_at_close(cache, before_close)
        self.assertEqual(cache["pointer"], 68, "La dernière bougie H1 encore ouverte doit être ignorée")
        at_close = self.start + timedelta(hours=70)
        self.assertEqual(bias_at_close(cache, at_close), "HAUSSIÈRE")
        self.assertEqual(cache["pointer"], 69, "La bougie H1 n'est intégrée qu'après sa clôture")


if __name__ == "__main__":
    unittest.main()
