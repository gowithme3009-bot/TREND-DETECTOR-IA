import unittest
from datetime import datetime, timezone, timedelta

from scripts.forex_alerts import candidate_result, detect_conditions, prepare_closed_bars, validate_latest_bar_freshness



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

    def test_bearish_cross_is_detected_even_before_macd_confirmation(self):
        result = detect_conditions([1, 2, 3], [74, 71, 69])
        self.assertTrue(result["bearish_cross"])

    def test_bullish_cross_is_detected_even_before_macd_confirmation(self):
        result = detect_conditions([3, 2, 1], [26, 29, 31])
        self.assertTrue(result["bullish_cross"])


    def _series(self, main_tail, signal_tail):
        return ([-0.5] * 17 + main_tail, [-0.6] * 17 + signal_tail)

    def test_parallel_bullish_in_all_three_rsi_zones(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        for values in ([32, 40, 48], [52, 60, 68]):
            with self.subTest(rsi=values):
                self.assertTrue(detect_conditions(main, values, signal)["parallel_bullish"])

    def test_parallel_bearish_in_all_three_rsi_zones(self):
        main, signal = self._series([0.4, 0.2, 0.0], [0.6, 0.4, 0.2])
        for values in ([68, 60, 52], [48, 40, 32]):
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


class TestThirdCandleOutcome(unittest.TestCase):
    def setUp(self):
        self.bars = [
            {"open": 1.1000, "high": 1.1015, "low": 1.0995, "close": 1.1010},
            {"open": 1.1010, "high": 1.1020, "low": 1.0995, "close": 1.1025},  # 1re : même bas, haut supérieur
            {"open": 1.1025, "high": 1.1037, "low": 1.1023, "close": 1.1035},  # 2e bougie verte
            {"open": 1.1035, "high": 1.1042, "low": 1.1033, "close": 1.1040},  # 3e bougie : résultat
        ]
        self.macd = [0.001, 0.002, 0.003, 0.004]
        self.signal = [0.000, 0.001, 0.002, 0.003]
        self.rsi = [29, 31, 35, 38]

    def test_bullish_main_strategy_wins_only_on_third_candle_close(self):
        candidate = {
            "direction": "HAUSSIÈRE", "strategy": "principale",
            "start_index": 0, "entry_price": 1.1010,
        }
        self.assertEqual(
            candidate_result(candidate, self.bars, self.macd, self.rsi, self.signal),
            ("GAGNÉE", 1.1040),
        )

    def test_bullish_main_strategy_loses_if_third_close_is_below_entry(self):
        bars = [dict(bar) for bar in self.bars]
        bars[3]["close"] = 1.1005
        candidate = {
            "direction": "HAUSSIÈRE", "strategy": "principale",
            "start_index": 0, "entry_price": 1.1010,
        }
        self.assertEqual(
            candidate_result(candidate, bars, self.macd, self.rsi, self.signal)[0],
            "PERDUE",
        )

    def test_bearish_main_strategy_wins_if_third_close_is_below_entry(self):
        bars = [
            {"open": 1.1000, "high": 1.1015, "low": 1.0995, "close": 1.1010},
            {"open": 1.1010, "high": 1.1015, "low": 1.0985, "close": 1.0990},  # même haut, bas inférieur
            {"open": 1.0990, "high": 1.0992, "low": 1.0978, "close": 1.0980},
            {"open": 1.0980, "high": 1.0982, "low": 1.0968, "close": 1.0970},
        ]
        candidate = {
            "direction": "BAISSIÈRE", "strategy": "principale",
            "start_index": 0, "entry_price": 1.1000,
        }
        self.assertEqual(
            candidate_result(candidate, bars, [4, 3, 2, 1], [71, 68, 65, 62], [5, 4, 3, 2]),
            ("GAGNÉE", 1.0970),
        )

    def test_secondary_strategy_uses_third_close_vs_entry(self):
        candidate = {
            "direction": "BAISSIÈRE", "strategy": "secondaire",
            "start_index": 0, "entry_price": 1.1010,
        }
        self.assertEqual(
            candidate_result(candidate, self.bars, self.macd, self.rsi, self.signal),
            ("PERDUE", 1.1040),
        )

    def test_waits_until_third_candle_is_closed(self):
        candidate = {
            "direction": "HAUSSIÈRE", "strategy": "secondaire",
            "start_index": 0, "entry_price": 1.1010,
        }
        self.assertEqual(
            candidate_result(candidate, self.bars[:3], self.macd[:3], self.rsi[:3], self.signal[:3]),
            ("WAIT", None),
        )

    def test_invalidates_if_first_candle_body_is_not_larger(self):
        bars = [dict(bar) for bar in self.bars]
        bars[1] = {"open": 1.1010, "high": 1.1018, "low": 1.0990, "close": 1.1015}
        candidate = {
            "direction": "HAUSSIÈRE", "strategy": "principale",
            "start_index": 0, "entry_price": 1.1010,
        }
        self.assertEqual(
            candidate_result(candidate, bars, self.macd, self.rsi, self.signal),
            ("INVALID", None),
        )

    def test_parallel_secondary_strategy_is_limited_to_rsi_30_70(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        self.assertTrue(detect_conditions(main, [32, 40, 48], signal)["parallel_bullish"])
        self.assertFalse(detect_conditions(main, [18, 22, 26], signal)["parallel_bullish"])
        self.assertFalse(detect_conditions(main, [72, 73, 74], signal)["parallel_bullish"])

    def _series(self, main_tail, signal_tail):
        return ([-0.5] * 17 + main_tail, [-0.6] * 17 + signal_tail)


if __name__ == "__main__":
    unittest.main()
