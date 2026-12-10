import unittest
from datetime import datetime, timezone, timedelta
from scripts.clean_forex_engine import candle_pattern, normalized_parallel, analyze_pair, M5_SECONDS, M15_SECONDS


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat().replace("+00:00", "Z")


def bar(ms, step, op, close, wick=0.01):
    return {"openTime": iso(ms), "open": op, "close": close,
            "high": max(op, close) + wick, "low": min(op, close) - wick}


class CleanForexEngineTests(unittest.TestCase):
    def setUp(self):
        self.base = int(datetime(2026, 12, 10, 10, tzinfo=timezone.utc).timestamp() * 1000)

    def bullish(self, start, step):
        return [bar(start, step, 1.1050, 1.1048, 0.02),
                bar(start + step * 1000, step, 1.1048, 1.1054, 0.03),
                bar(start + step * 2000, step, 1.1054, 1.1055, 0.08)]

    def test_bullish_and_bearish_body_patterns_ignore_wicks(self):
        self.assertTrue(candle_pattern(self.bullish(self.base, M5_SECONDS), "HAUSSIÈRE", M5_SECONDS))
        bearish = [bar(self.base, 300, 1.1050, 1.1052, 0.04),
                   bar(self.base + 300000, 300, 1.1052, 1.1046, 0.04),
                   bar(self.base + 600000, 300, 1.1046, 1.1045, 0.09)]
        self.assertTrue(candle_pattern(bearish, "BAISSIÈRE", M5_SECONDS))

    def test_parallelism_requires_20_values_and_same_direction(self):
        rising = list(range(20))
        falling = list(range(20, 0, -1))
        self.assertTrue(normalized_parallel(rising, rising, "HAUSSIÈRE"))
        self.assertTrue(normalized_parallel(falling, falling, "BAISSIÈRE"))
        self.assertFalse(normalized_parallel(rising[:-1], rising[:-1], "HAUSSIÈRE"))
        self.assertFalse(normalized_parallel(rising, falling, "HAUSSIÈRE"))

    def test_exact_boundary_is_mandatory(self):
        m5_start = self.base + 2 * M15_SECONDS * 1000
        m5 = self.bullish(m5_start, M5_SECONDS * 1000)
        m15 = self.bullish(m5_start - 35 * 60 * 1000, M15_SECONDS * 1000)
        result, reason = analyze_pair(m5, m15, m5[-1]["openTime"] and int(datetime.fromisoformat(m5[-1]["openTime"].replace("Z","+00:00")).timestamp()*1000)+300000)
        self.assertIsNone(result)
        self.assertEqual(reason, "Parallélisme RSI bleu / MACD rouge non confirmé")
        shifted = self.bullish(m5_start - 35 * 60 * 1000 + 1, M15_SECONDS * 1000)
        result, reason = analyze_pair(m5, shifted, self.base + 24 * 60 * 60 * 1000)
        self.assertIsNone(result)
        self.assertIn("Aucune clôture M15 exactement", reason)

    def test_open_or_missing_m5_sequence_is_rejected(self):
        m5 = self.bullish(self.base, M5_SECONDS * 1000)
        m5[2]["openTime"] = iso(self.base + 2 * M5_SECONDS * 1000 + 1000)
        result, reason = analyze_pair(m5, [], self.base + 3600000)
        self.assertIsNone(result)
        self.assertIn("consécutives", reason)


if __name__ == "__main__":
    unittest.main()
