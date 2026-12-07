import unittest

from scripts.forex_trend_pullback_research import evaluate_trade, ema, rsi


class TrendPullbackResearchTests(unittest.TestCase):
    def test_ema_returns_none_before_warmup(self):
        values = ema([1, 2, 3, 4, 5], 3)
        self.assertEqual(values[:2], [None, None])
        self.assertIsNotNone(values[2])

    def test_rsi_is_bounded(self):
        values = rsi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
        self.assertTrue(0 <= values[-1] <= 100)

    def test_long_take_profit_is_win(self):
        bars = [
            {"close": 1.0, "high": 1.01, "low": 0.99},
            {"close": 1.01, "high": 1.013, "low": 1.005},
        ]
        result, r_multiple, _ = evaluate_trade(bars, 0, "UP", 0.01, rr=1.2, horizon=3)
        self.assertEqual(result, "WIN")
        self.assertEqual(r_multiple, 1.2)

    def test_same_bar_stop_and_target_is_conservative_loss(self):
        bars = [
            {"close": 1.0, "high": 1.01, "low": 0.99},
            {"close": 1.0, "high": 1.02, "low": 0.98},
        ]
        result, r_multiple, _ = evaluate_trade(bars, 0, "UP", 0.01, rr=1.2, horizon=3)
        self.assertEqual(result, "LOSS")
        self.assertEqual(r_multiple, -1.0)


if __name__ == "__main__":
    unittest.main()
