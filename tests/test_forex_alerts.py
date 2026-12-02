import unittest
from datetime import datetime, timezone, timedelta

from scripts.forex_alerts import confirmation_status, detect_conditions, prepare_closed_bars, validate_latest_bar_freshness



class TestClosedBarFreshness(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)

    def test_accepts_recent_closed_candle(self):
        bars = [{"openTime": "2026-12-02T11:50:00Z"}]
        self.assertEqual(validate_latest_bar_freshness(bars, self.now), 300)

    def test_rejects_stale_closed_candle(self):
        bars = [{"openTime": "2026-12-02T11:39:00Z"}]
        with self.assertRaisesRegex(RuntimeError, "trop ancienne"):
            validate_latest_bar_freshness(bars, self.now)

    def test_rejects_future_candle(self):
        bars = [{"openTime": "2026-12-02T11:58:00Z"}]
        with self.assertRaisesRegex(RuntimeError, "futur"):
            validate_latest_bar_freshness(bars, self.now)


    def test_uses_actual_five_minute_close_time(self):
        # Bougie ouverte à 11:50, clôturée à 11:55 : à midi elle a 5 min.
        bars = [{"openTime": "2026-12-02T11:50:00Z"}]
        self.assertEqual(validate_latest_bar_freshness(bars, self.now), 300)

    def test_accepts_close_time_within_two_minute_future_tolerance(self):
        bars = [{"openTime": "2026-12-02T11:57:00Z"}]
        self.assertEqual(validate_latest_bar_freshness(bars, self.now), -120)

    def test_rejects_timestamp_without_timezone(self):
        bars = [{"openTime": "2026-12-02T11:59:00"}]
        with self.assertRaisesRegex(RuntimeError, "sans fuseau"):
            validate_latest_bar_freshness(bars, self.now)

    def test_rejects_unreadable_timestamp(self):
        bars = [{"openTime": "not-a-date"}]
        with self.assertRaisesRegex(RuntimeError, "illisible"):
            validate_latest_bar_freshness(bars, self.now)


class TestClosedBarValidation(unittest.TestCase):
    def test_keeps_only_closed_bars_and_sorts_them(self):
        bars = [
            {"openTime": "2026-12-02T01:10:00Z", "open": 1.15, "high": 1.25, "low": 1.10, "close": "1.2", "isOpen": False},
            {"openTime": "2026-12-02T01:15:00Z", "open": 1.2, "high": 1.35, "low": 1.1, "close": 1.3, "isOpen": True},
            {"openTime": "2026-12-02T01:05:00Z", "open": 1.05, "high": 1.15, "low": 1.0, "close": 1.1, "isOpen": False},
        ]
        result = prepare_closed_bars(bars)
        self.assertEqual([bar["close"] for bar in result], [1.1, 1.2])
        self.assertEqual(len(result), 2)

    def test_rejects_missing_ohlc_field(self):
        bar = {"openTime": "t1", "open": 1.2, "high": 1.3, "close": 1.25, "isOpen": False}
        with self.assertRaisesRegex(RuntimeError, "incomplète"):
            prepare_closed_bars([bar])

    def test_rejects_inconsistent_high_low(self):
        cases = [
            {"openTime": "t1", "open": 1.2, "high": 1.1, "low": 1.0, "close": 1.15, "isOpen": False},
            {"openTime": "t1", "open": 1.2, "high": 1.3, "low": 1.25, "close": 1.15, "isOpen": False},
        ]
        for bar in cases:
            with self.subTest(bar=bar):
                with self.assertRaisesRegex(RuntimeError, "incohérent"):
                    prepare_closed_bars([bar])

    def test_accepts_valid_ohlc_prices(self):
        bar = {"openTime": "t1", "open": "1.20", "high": "1.30", "low": "1.10", "close": "1.25", "isOpen": False}
        result = prepare_closed_bars([bar])
        self.assertEqual(result[0]["close"], 1.25)
        self.assertEqual(result[0]["high"], 1.30)

    def test_rejects_missing_bars_list(self):
        with self.assertRaises(RuntimeError):
            prepare_closed_bars(None)

    def test_rejects_closed_bar_missing_required_fields(self):
        with self.assertRaises(RuntimeError):
            prepare_closed_bars([{"isOpen": False, "openTime": "t1", "close": 1.2}])

    def test_rejects_non_numeric_or_invalid_close(self):
        for close in ("bad", 0, -1, float("nan"), float("inf")):
            with self.subTest(close=close):
                with self.assertRaises(RuntimeError):
                    prepare_closed_bars([{"openTime": "t1", "open": 1.1, "high": 1.3, "low": 1.0, "close": close, "isOpen": False}])

    def test_rejects_duplicate_timestamps(self):
        bars = [
            {"openTime": "t1", "open": 1.1, "high": 1.3, "low": 1.0, "close": 1.2, "isOpen": False},
            {"openTime": "t1", "open": 1.2, "high": 1.4, "low": 1.1, "close": 1.3, "isOpen": False},
        ]
        with self.assertRaises(RuntimeError):
            prepare_closed_bars(bars)

    def test_rejects_mixed_timestamp_types(self):
        bars = [
            {"openTime": "t1", "open": 1.1, "high": 1.3, "low": 1.0, "close": 1.2, "isOpen": False},
            {"openTime": 123, "open": 1.2, "high": 1.4, "low": 1.1, "close": 1.3, "isOpen": False},
        ]
        with self.assertRaises(RuntimeError):
            prepare_closed_bars(bars)


class TestForexAlertConditions(unittest.TestCase):
    def test_bearish_two_step_decline_above_70(self):
        result = detect_conditions([3, 2, 1], [82, 78, 74])
        self.assertTrue(result["bearish_start"])
        self.assertFalse(result["bearish_cross"])

    def test_bearish_cross_below_70_with_falling_macd(self):
        result = detect_conditions([3, 2, 1], [74, 71, 69])
        self.assertTrue(result["bearish_cross"])
        self.assertFalse(result["bearish_start"])

    def test_bullish_two_step_rise_below_30(self):
        result = detect_conditions([1, 2, 3], [18, 22, 26])
        self.assertTrue(result["bullish_start"])
        self.assertFalse(result["bullish_cross"])

    def test_bullish_cross_above_30_with_rising_macd(self):
        result = detect_conditions([1, 2, 3], [26, 29, 31])
        self.assertTrue(result["bullish_cross"])
        self.assertFalse(result["bullish_start"])

    def test_no_signal_outside_thresholds(self):
        result = detect_conditions([3, 2, 1], [65, 64, 63])
        self.assertFalse(result["bearish_start"])
        self.assertFalse(result["bearish_cross"])
        self.assertFalse(result["bullish_start"])
        self.assertFalse(result["bullish_cross"])

    def test_no_bearish_cross_when_macd_rises(self):
        result = detect_conditions([1, 2, 3], [74, 71, 69])
        self.assertFalse(result["bearish_cross"])


    def _series(self, main_tail, signal_tail):
        return ([-0.5] * 17 + main_tail, [-0.6] * 17 + signal_tail)

    def test_parallel_bullish_in_all_three_rsi_zones(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        for values in ([18, 22, 26], [32, 40, 48], [52, 60, 68]):
            with self.subTest(rsi=values):
                self.assertTrue(detect_conditions(main, values, signal)["parallel_bullish"])

    def test_parallel_bearish_in_all_three_rsi_zones(self):
        main, signal = self._series([0.4, 0.2, 0.0], [0.6, 0.4, 0.2])
        for values in ([82, 78, 74], [68, 60, 52], [48, 40, 32]):
            with self.subTest(rsi=values):
                self.assertTrue(detect_conditions(main, values, signal)["parallel_bearish"])

    def test_parallel_rule_requires_rsi_to_move_in_macd_direction(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        self.assertFalse(detect_conditions(main, [48, 44, 46], signal)["parallel_bullish"])
        self.assertFalse(detect_conditions(main, [68, 64, 66], signal)["parallel_bearish"])

    def test_parallel_macd_rising_with_visible_stable_gap(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        result = detect_conditions(main, [42, 44, 46], signal)
        self.assertTrue(result["parallel_bullish"])
        self.assertFalse(result["parallel_bearish"])

    def test_parallel_macd_falling_with_visible_stable_gap(self):
        main, signal = self._series([0.4, 0.2, 0.0], [0.6, 0.4, 0.2])
        result = detect_conditions(main, [65, 63, 61], signal)
        self.assertTrue(result["parallel_bearish"])
        self.assertFalse(result["parallel_bullish"])

    def test_parallel_rule_rejects_curve_touch_or_crossover(self):
        # Les courbes se croisent entre les trois points : aucune alerte parallèle.
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.2, -0.4, -0.6])
        result = detect_conditions(main, [42, 44, 46], signal)
        self.assertFalse(result["parallel_bullish"])
        self.assertFalse(result["parallel_bearish"])

    def test_parallel_rule_rejects_curves_touching(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.2, 0.2])
        result = detect_conditions(main, [42, 44, 46], signal)
        self.assertFalse(result["parallel_bullish"])
        self.assertFalse(result["parallel_bearish"])

    def test_parallel_rule_rejects_gap_too_small(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.401, -0.201, -0.001])
        result = detect_conditions(main, [42, 44, 46], signal)
        self.assertFalse(result["parallel_bullish"])

    def test_parallel_rule_rejects_closing_gap(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.7, -0.45, -0.2])
        result = detect_conditions(main, [42, 44, 46], signal)
        self.assertFalse(result["parallel_bullish"])

    def test_parallel_rule_rejects_rsi_outside_30_70(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        result = detect_conditions(main, [72, 73, 74], signal)
        self.assertFalse(result["parallel_bullish"])

    def test_parallel_rule_rejects_different_slopes(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.8, -0.4, 0.0])
        result = detect_conditions(main, [42, 44, 46], signal)
        self.assertFalse(result["parallel_bullish"])

    def test_requires_three_values(self):
        with self.assertRaises(ValueError):
            detect_conditions([1, 2], [20, 25])


class TestThreeCandleConfirmation(unittest.TestCase):
    def test_waits_until_three_additional_closed_candles(self):
        self.assertEqual(confirmation_status("HAUSSIÈRE", [1, 2, 3], [40, 41, 42], 0), "WAIT")

    def test_confirms_bullish_after_three_rising_candles(self):
        self.assertEqual(
            confirmation_status("HAUSSIÈRE", [1, 2, 3, 4], [40, 41, 42, 43], 0),
            "CONFIRMED",
        )

    def test_invalidates_bullish_when_macd_or_rsi_turns_down(self):
        self.assertEqual(
            confirmation_status("HAUSSIÈRE", [1, 2, 1.5, 2, 3], [40, 41, 42, 43, 44], 0),
            "INVALID",
        )

    def test_confirms_bearish_after_three_falling_candles(self):
        self.assertEqual(
            confirmation_status("BAISSIÈRE", [5, 4, 3, 2], [60, 59, 58, 57], 0),
            "CONFIRMED",
        )

    def test_parallel_confirmation_requires_both_macd_lines_to_rise_together(self):
        self.assertEqual(
            confirmation_status(
                "HAUSSIÈRE", [1, 2, 3, 4], [40, 41, 42, 43], 0,
                [0, 1, 2, 3], require_parallel=True,
            ),
            "CONFIRMED",
        )
        self.assertEqual(
            confirmation_status(
                "HAUSSIÈRE", [1, 2, 3, 4], [40, 41, 42, 43], 0,
                [0, 1, 0.5, 1.5], require_parallel=True,
            ),
            "INVALID",
        )


if __name__ == "__main__":
    unittest.main()
