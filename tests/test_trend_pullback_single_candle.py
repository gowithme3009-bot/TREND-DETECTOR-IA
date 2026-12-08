import unittest

from scripts.forex_alerts import trend_pullback_signal


class TrendPullbackSingleCandleTests(unittest.TestCase):
    def test_rejects_missing_higher_timeframe_alignment(self):
        bars = [{"open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15} for _ in range(120)]
        self.assertIsNone(trend_pullback_signal(bars, False, False))

    def test_rejects_conflicting_higher_timeframe_directions(self):
        bars = [{"open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15} for _ in range(120)]
        self.assertIsNone(trend_pullback_signal(bars, True, True))

    def test_rejects_insufficient_m5_history(self):
        bars = [{"open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15} for _ in range(40)]
        self.assertIsNone(trend_pullback_signal(bars, True, False))


if __name__ == "__main__":
    unittest.main()
