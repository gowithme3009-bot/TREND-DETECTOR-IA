import unittest
from unittest.mock import patch
from datetime import datetime, timezone, timedelta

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


    @patch("scripts.forex_alerts.confirm_candle_pattern", return_value=True)
    @patch("scripts.forex_alerts.macd_lines_parallel", return_value=True)
    @patch("scripts.forex_alerts.validate_recent_m5_continuity", return_value=None)
    @patch("scripts.forex_alerts.rsi")
    @patch("scripts.forex_alerts.ema")
    def test_emits_bullish_signal_when_all_confirmations_are_present(
        self, mock_ema, mock_rsi, _continuity, _parallel, _pattern
    ):
        count = 120
        start = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)
        bars = []
        for index in range(count):
            width = 0.01 + index * 0.00012 if index < 106 else 0.016
            open_price = close_price = 1.1
            if index == count - 2:
                open_price, close_price, width = 1.1, 1.099, 0.018
            elif index == count - 1:
                open_price, close_price, width = 1.099, 1.101, 0.020
            bars.append({
                "openTime": (start + timedelta(minutes=5 * index)).isoformat(),
                "open": open_price,
                "high": max(open_price, close_price) + width / 2,
                "low": min(open_price, close_price) - width / 2,
                "close": close_price,
            })

        def fake_ema(values, period):
            length = len(values)
            if period == 20:
                return [1.1] * length
            if period == 50:
                return [1.0] * length
            if period == 12:
                return [0.0] * (length - 3) + [0.1, 0.2, 0.3]
            if period == 26:
                return [0.0] * length
            if period == 9:
                return [0.0] * length
            raise AssertionError("Période EMA inattendue : " + str(period))

        def fake_rsi(values, period=14):
            result = [45.0] * len(values)
            result[-2], result[-1] = 49.0, 51.0
            return result

        mock_ema.side_effect = fake_ema
        mock_rsi.side_effect = fake_rsi

        result = trend_pullback_signal(bars, True, False)

        self.assertIsNotNone(result)
        self.assertEqual(result["direction"], "HAUSSIÈRE")
        self.assertEqual(result["bar_time"], bars[-1]["openTime"])
        self.assertIn(result["model_bars"], (4, 5))


if __name__ == "__main__":
    unittest.main()
