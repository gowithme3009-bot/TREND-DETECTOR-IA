import unittest
from unittest.mock import patch
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo

from scripts.forex_alerts import SYMBOLS, active_prediction_conditions, active_signal_rules, candidate_confirmation_status, candidate_result, confirm_candle_pattern, detect_conditions, higher_timeframe_agreement, is_forex_weekend, normalized_macd_rsi_parallel, macd_lines_parallel, prepare_closed_bars, validate_latest_bar_freshness, validate_recent_m5_continuity



class TestTrendPullbackMacdLinesParallel(unittest.TestCase):
    def test_parallel_rising_macd_lines_are_accepted(self):
        self.assertTrue(macd_lines_parallel([1.0, 1.2, 1.4], [0.5, 0.7, 0.9], "HAUSSIÈRE"))

    def test_parallel_falling_macd_lines_are_accepted(self):
        self.assertTrue(macd_lines_parallel([1.4, 1.2, 1.0], [0.9, 0.7, 0.5], "BAISSIÈRE"))

    def test_crossing_macd_lines_are_rejected(self):
        self.assertFalse(macd_lines_parallel([1.0, 1.2, 1.4], [1.1, 1.19, 1.3], "HAUSSIÈRE"))

    def test_diverging_macd_lines_are_rejected(self):
        self.assertFalse(macd_lines_parallel([1.0, 1.3, 1.8], [0.5, 0.6, 0.7], "HAUSSIÈRE"))

    def test_opposite_slopes_are_rejected(self):
        self.assertFalse(macd_lines_parallel([1.0, 1.2, 1.4], [0.5, 0.4, 0.3], "HAUSSIÈRE"))


class TestSevenForexPairs(unittest.TestCase):
    def test_only_the_seven_requested_forex_pairs_are_monitored(self):
        expected = {"EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCHF", "USDCAD", "NZDUSD"}
        self.assertEqual(set(SYMBOLS), expected)
        self.assertEqual(len(SYMBOLS), 7)


class TestHigherTimeframeAgreement(unittest.TestCase):
    @patch("scripts.forex_alerts.timeframe_bias", side_effect=["HAUSSIÈRE", "HAUSSIÈRE"])
    @patch("scripts.forex_alerts.fetch_timeframe_bars", side_effect=[[], []])
    def test_requires_both_m15_and_h1_for_main_strategy(self, _fetch, _bias):
        self.assertEqual(higher_timeframe_agreement("EURUSD"), (True, False, ""))

    @patch("scripts.forex_alerts.fetch_timeframe_bars", side_effect=RuntimeError("historique 1h insuffisant"))
    def test_m15_h1_failure_disables_only_main_filter(self, _fetch):
        self.assertEqual(
            higher_timeframe_agreement("EURUSD"),
            (False, False, "historique 1h insuffisant"),
        )


class TestSixActiveRsiRules(unittest.TestCase):
    def test_all_six_directional_rsi_triggers_are_routed_to_alerts(self):
        conditions = {
            "bullish_30_70": True, "bearish_30_70": True,
            "extreme_bullish": True, "extreme_bearish": True,
            "zone_bullish_30_50": True, "zone_bullish_50_70": True,
            "zone_bearish_50_70": True, "zone_bearish_30_50": True,
        }
        rules = active_signal_rules(conditions)
        self.assertEqual(len(rules), 8)
        self.assertEqual(
            {rule[0] for rule in rules},
            {"bullish_30_70", "bearish_30_70", "extreme_bullish",
             "extreme_bearish", "zone_bullish_30_50", "zone_bullish_50_70",
             "zone_bearish_50_70", "zone_bearish_30_50"},
        )

    def test_inactive_rsi_rules_do_not_create_alerts(self):
        self.assertEqual(active_signal_rules({}), [])


class TestActivePredictionStrategy(unittest.TestCase):
    def test_rsi_cross_alone_never_activates_prediction(self):
        active = active_prediction_conditions({
            "bullish_cross": True,
            "bearish_cross": True,
            "zone_bullish": False,
            "zone_bearish": False,
        })
        self.assertEqual(active, {"bullish": False, "bearish": False, "bullish_extreme": False, "bearish_extreme": False})

    def test_only_complete_safer_bullish_pattern_activates(self):
        active = active_prediction_conditions({
            "bullish_cross": False,
            "zone_bullish": True,
            "zone_bearish": False,
        })
        self.assertEqual(active, {"bullish": True, "bearish": False, "bullish_extreme": False, "bearish_extreme": False})

    def test_only_complete_safer_bearish_pattern_activates(self):
        active = active_prediction_conditions({
            "bearish_cross": False,
            "zone_bullish": False,
            "zone_bearish": True,
        })
        self.assertEqual(active, {"bullish": False, "bearish": True, "bullish_extreme": False, "bearish_extreme": False})

    def test_parallel_extreme_rules_activate_only_their_direction(self):
        bearish = active_prediction_conditions({"extreme_bearish": True})
        bullish = active_prediction_conditions({"extreme_bullish": True})
        self.assertEqual(bearish, {"bullish": False, "bearish": True, "bullish_extreme": False, "bearish_extreme": True})
        self.assertEqual(bullish, {"bullish": True, "bearish": False, "bullish_extreme": True, "bearish_extreme": False})


class TestRecentM5Continuity(unittest.TestCase):
    def test_accepts_three_consecutive_closed_m5_bars(self):
        bars = [
            {"openTime": "2026-12-03T11:45:00Z"},
            {"openTime": "2026-12-03T11:50:00Z"},
            {"openTime": "2026-12-03T11:55:00Z"},
        ]
        self.assertEqual(len(validate_recent_m5_continuity(bars)), 3)

    def test_rejects_gap_inside_five_candle_pattern_even_if_last_three_are_contiguous(self):
        bars = [
            {"openTime": "2026-12-03T11:30:00Z"},
            {"openTime": "2026-12-03T11:40:00Z"},
            {"openTime": "2026-12-03T11:45:00Z"},
            {"openTime": "2026-12-03T11:50:00Z"},
            {"openTime": "2026-12-03T11:55:00Z"},
        ]
        with self.assertRaisesRegex(RuntimeError, "bougies M5 manquantes"):
            validate_recent_m5_continuity(bars, 5)

    def test_rejects_missing_m5_interval(self):
        bars = [
            {"openTime": "2026-12-03T11:40:00Z"},
            {"openTime": "2026-12-03T11:50:00Z"},
            {"openTime": "2026-12-03T11:55:00Z"},
        ]
        with self.assertRaisesRegex(RuntimeError, "bougies M5 manquantes"):
            validate_recent_m5_continuity(bars)

    def test_rejects_timezone_missing_in_recent_bars(self):
        bars = [
            {"openTime": "2026-12-03T11:45:00Z"},
            {"openTime": "2026-12-03T11:50:00Z"},
            {"openTime": "2026-12-03T11:55:00"},
        ]
        with self.assertRaisesRegex(RuntimeError, "sans fuseau horaire"):
            validate_recent_m5_continuity(bars)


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
        bar = {"openTime": "2026-12-02T01:10:00Z", "open": 1.2, "high": 1.3, "close": 1.25, "isOpen": False}
        with self.assertRaisesRegex(RuntimeError, "incomplète"):
            prepare_closed_bars([bar])

    def test_rejects_inconsistent_high_low(self):
        cases = [
            {"openTime": "2026-12-02T01:10:00Z", "open": 1.2, "high": 1.1, "low": 1.0, "close": 1.15, "isOpen": False},
            {"openTime": "2026-12-02T01:10:00Z", "open": 1.2, "high": 1.3, "low": 1.25, "close": 1.15, "isOpen": False},
        ]
        for bar in cases:
            with self.subTest(bar=bar):
                with self.assertRaisesRegex(RuntimeError, "incohérent"):
                    prepare_closed_bars([bar])

    def test_accepts_valid_ohlc_prices(self):
        bar = {"openTime": "2026-12-02T01:10:00Z", "open": "1.20", "high": "1.30", "low": "1.10", "close": "1.25", "isOpen": False}
        result = prepare_closed_bars([bar])
        self.assertEqual(result[0]["close"], 1.25)
        self.assertEqual(result[0]["high"], 1.30)

    def test_rejects_missing_bars_list(self):
        with self.assertRaises(RuntimeError):
            prepare_closed_bars(None)

    def test_rejects_closed_bar_missing_required_fields(self):
        with self.assertRaises(RuntimeError):
            prepare_closed_bars([{"isOpen": False, "openTime": "2026-12-02T01:10:00Z", "close": 1.2}])

    def test_rejects_non_numeric_or_invalid_close(self):
        for close in ("bad", 0, -1, float("nan"), float("inf")):
            with self.subTest(close=close):
                with self.assertRaises(RuntimeError):
                    prepare_closed_bars([{"openTime": "2026-12-02T01:10:00Z", "open": 1.1, "high": 1.3, "low": 1.0, "close": close, "isOpen": False}])

    def test_rejects_duplicate_timestamps(self):
        bars = [
            {"openTime": "2026-12-02T01:10:00Z", "open": 1.1, "high": 1.3, "low": 1.0, "close": 1.2, "isOpen": False},
            {"openTime": "2026-12-02T03:10:00+02:00", "open": 1.2, "high": 1.4, "low": 1.1, "close": 1.3, "isOpen": False},
        ]
        with self.assertRaises(RuntimeError):
            prepare_closed_bars(bars)

    def test_rejects_timezone_naive_ohlc_timestamp(self):
        bar = {"openTime": "2026-12-02T01:10:00", "open": 1.1, "high": 1.3, "low": 1.0, "close": 1.2, "isOpen": False}
        with self.assertRaisesRegex(RuntimeError, "sans fuseau"):
            prepare_closed_bars([bar])

    def test_rejects_mixed_timestamp_types(self):
        bars = [
            {"openTime": "2026-12-02T01:10:00Z", "open": 1.1, "high": 1.3, "low": 1.0, "close": 1.2, "isOpen": False},
            {"openTime": 123, "open": 1.2, "high": 1.4, "low": 1.1, "close": 1.3, "isOpen": False},
        ]
        with self.assertRaises(RuntimeError):
            prepare_closed_bars(bars)


class TestCanonicalStrategyParity(unittest.TestCase):
    def _bar(self, opening, closing, low=None, high=None):
        return {"open": opening, "close": closing,
                "low": min(opening, closing)-0.2 if low is None else low,
                "high": max(opening, closing)+0.2 if high is None else high}

    def test_candle_pattern_rejects_nonconsecutive_m5_timestamps(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        start = datetime(2026, 12, 7, 0, 0, tzinfo=timezone.utc)
        for index, bar in enumerate(bars):
            bar["openTime"] = (start + timedelta(minutes=5 * (index + (1 if index >= 2 else 0)))).isoformat()
        self.assertFalse(confirm_candle_pattern(bars, "HAUSSIÈRE"))

    def test_candle_pattern_rejects_partially_missing_timestamps(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        start = datetime(2026, 12, 7, 0, 0, tzinfo=timezone.utc)
        for index, bar in enumerate(bars[:3]):
            bar["openTime"] = (start + timedelta(minutes=5 * index)).isoformat()
        self.assertFalse(confirm_candle_pattern(bars, "HAUSSIÈRE"))

    def test_candle_pattern_rejects_timezone_naive_timestamps(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        for index, bar in enumerate(bars):
            bar["openTime"] = (datetime(2026, 12, 7, 0, 5 * index)).isoformat()
        self.assertFalse(confirm_candle_pattern(bars, "HAUSSIÈRE"))

    def test_candle_pattern_accepts_timezone_aware_consecutive_timestamps(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        start = datetime(2026, 12, 7, 0, 0, tzinfo=timezone.utc)
        for index, bar in enumerate(bars):
            bar["openTime"] = (start + timedelta(minutes=5 * index)).isoformat()
        self.assertTrue(confirm_candle_pattern(bars, "HAUSSIÈRE"))

    def test_bullish_four_candle_pattern_matches_web_rule(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        self.assertTrue(confirm_candle_pattern(bars, "HAUSSIÈRE"))

    def test_bullish_five_candle_right_pattern(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.2), self._bar(11.2, 11.0), self._bar(11.0, 11.3),
        ]
        self.assertTrue(confirm_candle_pattern(bars, "HAUSSIÈRE"))

    def test_bearish_five_candle_right_pattern(self):
        bars = [
            self._bar(10, 10.1, high=10.3), self._bar(10.1, 9, high=10.29),
            self._bar(9, 8.8), self._bar(8.8, 9.0), self._bar(9.0, 8.7),
        ]
        self.assertTrue(confirm_candle_pattern(bars, "BAISSIÈRE"))

    def test_incomplete_three_candle_model_never_confirms(self):
        bullish = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1),
        ]
        self.assertFalse(confirm_candle_pattern(bullish, "HAUSSIÈRE"))

    def test_bearish_four_candle_pattern_is_inverse(self):
        bars = [
            self._bar(10, 10.1, high=10.3), self._bar(10.1, 9, high=10.29),
            self._bar(9, 8.9), self._bar(8.9, 8.8),
        ]
        self.assertTrue(confirm_candle_pattern(bars, "BAISSIÈRE"))

    def test_rejects_pattern_with_unaligned_first_two_wicks(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.95),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        self.assertFalse(confirm_candle_pattern(bars, "HAUSSIÈRE"))

    def test_normalized_macd_rsi_parallel_matches_shared_rule(self):
        macd = [5.5747, 6.4911, 8.4260, 9.1113, 10.2442]
        rsi_values = [6.4305, 19.8652, 22.9241, 26.6002, 32.3881]
        self.assertTrue(normalized_macd_rsi_parallel(macd, rsi_values, "HAUSSIÈRE"))
        self.assertFalse(normalized_macd_rsi_parallel(macd[:4], rsi_values[:4], "HAUSSIÈRE"))
        self.assertFalse(normalized_macd_rsi_parallel(macd[:3], rsi_values[:3], "HAUSSIÈRE"))
        self.assertTrue(
            normalized_macd_rsi_parallel(
                [-value for value in macd], [100-value for value in rsi_values], "BAISSIÈRE"
            )
        )
        self.assertFalse(normalized_macd_rsi_parallel([1, 2, 1], [20, 40, 60], "HAUSSIÈRE"))
        self.assertFalse(
            normalized_macd_rsi_parallel(
                [0.3694, 1.1834, 2.7071, 3.6230, 4.6876], [12, 20, 24, 28, 32], "HAUSSIÈRE"
            ), "Un écart qui s’ouvre brutalement doit être rejeté"
        )

    def test_active_strategy_uses_rsi_macd_parallelism_even_when_signal_line_disagrees(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        result = detect_conditions([5.5747, 6.4911, 8.4260, 9.1113, 10.2442], [6.4305, 19.8652, 22.9241, 26.6002, 32.3881],
                                   [0.0, 0.1, 0.2, 0.15, 0.18], bars)
        self.assertTrue(result["bullish_30_70"])

    def test_strategy_signals_require_full_pattern_and_rsi_cross(self):
        macd = [5.5747, 6.4911, 8.4260, 9.1113, 10.2442]
        rsi_values = [6.4305, 19.8652, 22.9241, 26.6002, 32.3881]
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        result = detect_conditions(macd, rsi_values, [0, 0.1, 0.2, 0.3, 0.4], bars)
        self.assertTrue(result["bullish_30_70"])
        self.assertFalse(result["bearish_30_70"])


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

    def test_zone_bullish_requires_red_then_larger_green_then_green(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        bars = [
            {"open": 1.20, "close": 1.10},
            {"open": 1.10, "close": 1.25},
            {"open": 1.25, "close": 1.30},
        ]
        result = detect_conditions(main, [42, 45, 48], signal, bars)
        self.assertFalse(result["zone_bullish"], "Trois bougies ne suffisent pas pour un modèle validé")
        self.assertFalse(result["zone_bearish"])

    def test_zone_bearish_requires_green_then_larger_red_then_red(self):
        main, signal = self._series([0.4, 0.2, 0.0], [0.6, 0.4, 0.2])
        bars = [
            {"open": 1.10, "close": 1.20},
            {"open": 1.20, "close": 1.05},
            {"open": 1.05, "close": 1.00},
        ]
        result = detect_conditions(main, [58, 55, 52], signal, bars)
        self.assertFalse(result["zone_bearish"], "Trois bougies ne suffisent pas pour un modèle validé")
        self.assertFalse(result["zone_bullish"])

    def test_zone_pattern_rejects_rsi_outside_30_70(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        bars = [
            {"open": 1.20, "close": 1.10},
            {"open": 1.10, "close": 1.25},
            {"open": 1.25, "close": 1.30},
        ]
        self.assertFalse(detect_conditions(main, [72, 73, 74], signal, bars)["zone_bullish"])

    def test_parallel_macd_rsi_extremes_also_require_validated_candle_model(self):
        main_down, signal_down = [-5.5671, -5.1244, 6.1299, 3.3329, 1.3911], [-1, -2, -3, -4, -5]
        bars_down = [
            {"open": 1.10, "high": 1.30, "low": 1.09, "close": 1.20},
            {"open": 1.20, "high": 1.30, "low": 1.00, "close": 1.05},
            {"open": 1.05, "high": 1.06, "low": 0.99, "close": 1.00},
            {"open": 1.00, "high": 1.01, "low": 0.94, "close": 0.95},
        ]
        no_pattern = detect_conditions(main_down, [90, 82, 78, 74, 71], signal_down, bars_down[:3])
        self.assertFalse(no_pattern["extreme_bearish"], "Trois bougies ne suffisent pas pour une prédiction extrême")
        bearish = detect_conditions(main_down, [90, 82, 78, 74, 71], signal_down, bars_down)
        self.assertTrue(bearish["parallel_bearish"])
        self.assertTrue(bearish["bearish_pattern"])
        self.assertTrue(bearish["extreme_bearish"])

        main_up, signal_up = [1.2162, -8.0350, 0.4938, 3.5080, 5.8617], [0, 1, 2, 3, 4]
        bars_up = [
            {"open": 1.20, "high": 1.21, "low": 1.00, "close": 1.10},
            {"open": 1.10, "high": 1.26, "low": 1.00, "close": 1.25},
            {"open": 1.25, "high": 1.31, "low": 1.24, "close": 1.30},
            {"open": 1.30, "high": 1.36, "low": 1.29, "close": 1.35},
        ]
        bullish = detect_conditions(main_up, [10, 18, 22, 26, 29], signal_up, bars_up)
        self.assertTrue(bullish["parallel_bullish"])
        self.assertTrue(bullish["bullish_pattern"])
        self.assertTrue(bullish["extreme_bullish"])

    def test_zone_pattern_rejects_first_green_not_longer_than_previous_red(self):
        main, signal = self._series([-0.4, -0.2, 0.0], [-0.6, -0.4, -0.2])
        bars = [
            {"open": 1.20, "close": 1.10},
            {"open": 1.10, "close": 1.15},
            {"open": 1.15, "close": 1.20},
        ]
        self.assertFalse(detect_conditions(main, [42, 45, 48], signal, bars)["zone_bullish"])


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

    def test_parallel_extreme_candidate_requires_rsi_threshold_and_two_parallel_intervals(self):
        bars = [
            {"open": 1.1, "close": 1.2},
            {"open": 1.2, "close": 1.1},
            {"open": 1.1, "close": 1.0},
        ]
        candidate = {"direction": "BAISSIÈRE", "strategy": "parallele_extreme", "start_index": 1, "entry_price": 1.0, "rsi": 75}
        macd = [0.004, 0.003, 0.002]
        signal = [0.005, 0.004, 0.003]
        self.assertEqual(candidate_confirmation_status(candidate, bars, macd, signal), "VALID")
        candidate["rsi"] = 70
        self.assertEqual(candidate_confirmation_status(candidate, bars, macd, signal), "INVALID")

    def test_main_strategy_accepts_small_wick_alignment_tolerance(self):
        bars = [
            {"open": 1.1000, "high": 1.1015, "low": 1.0995, "close": 1.1010},
            {"open": 1.1010, "high": 1.1020, "low": 1.0997, "close": 1.1018},
            {"open": 1.1018, "high": 1.1030, "low": 1.1016, "close": 1.1028},
        ]
        candidate = {"direction": "HAUSSIÈRE", "strategy": "principale", "start_index": 0}
        self.assertEqual(candidate_confirmation_status(candidate, bars, [0.001, 0.002, 0.003], [0.0, 0.001, 0.002]), "VALID")

    def test_main_strategy_rejects_wick_extremes_too_far_apart(self):
        bars = [
            {"open": 1.1000, "high": 1.1015, "low": 1.0995, "close": 1.1010},
            {"open": 1.1010, "high": 1.1020, "low": 1.1005, "close": 1.1018},
            {"open": 1.1018, "high": 1.1030, "low": 1.1016, "close": 1.1028},
        ]
        candidate = {"direction": "HAUSSIÈRE", "strategy": "principale", "start_index": 0}
        self.assertEqual(candidate_confirmation_status(candidate, bars, [0.001, 0.002, 0.003], [0.0, 0.001, 0.002]), "INVALID")

    def test_main_strategy_does_not_require_previous_candle_polarity_inversion(self):
        # La bougie précédente est déjà haussière : cela ne doit pas bloquer le signal.
        bars = [
            {"open": 1.1000, "high": 1.1015, "low": 1.0995, "close": 1.1010},
            {"open": 1.1010, "high": 1.1020, "low": 1.0995, "close": 1.1018},
            {"open": 1.1018, "high": 1.1030, "low": 1.1016, "close": 1.1028},
        ]
        candidate = {"direction": "HAUSSIÈRE", "strategy": "principale", "start_index": 0}
        macd = [0.001, 0.002, 0.003]
        signal = [0.000, 0.001, 0.002]
        self.assertEqual(candidate_confirmation_status(candidate, bars, macd, signal), "VALID")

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

    def test_zone_main_strategy_uses_third_candle_after_second_confirmation(self):
        bars = [
            {"open": 1.20, "high": 1.21, "low": 1.09, "close": 1.10},
            {"open": 1.10, "high": 1.26, "low": 1.09, "close": 1.25},
            {"open": 1.25, "high": 1.31, "low": 1.24, "close": 1.30},
            {"open": 1.30, "high": 1.36, "low": 1.29, "close": 1.34},
        ]
        candidate = {
            "direction": "HAUSSIÈRE", "strategy": "principale_zone",
            "start_index": 1, "entry_price": 1.30, "rsi": 50,
        }
        self.assertEqual(
            candidate_result(candidate, bars, [-0.6, -0.4, -0.2, 0.0],
                             [35, 40, 45, 48], [-0.8, -0.6, -0.4, -0.2]),
            ("GAGNÉE", 1.34),
        )

    def test_waits_until_third_candle_is_closed(self):
        candidate = {
            "direction": "HAUSSIÈRE", "strategy": "principale_zone",
            "start_index": 1, "entry_price": 1.1035, "rsi": 50,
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



if __name__ == "__main__":
    unittest.main()




class TestWeekendSessionGap(unittest.TestCase):
    def test_accepts_gap_from_friday_close_to_sunday_reopen(self):
        from scripts.forex_alerts import is_weekend_session_gap
        friday = datetime(2026, 12, 4, 20, 0, tzinfo=timezone.utc).timestamp()
        sunday = datetime(2026, 12, 6, 22, 0, tzinfo=timezone.utc).timestamp()
        self.assertTrue(is_weekend_session_gap(friday, sunday, 3600))
        self.assertTrue(is_weekend_session_gap(friday, sunday, 900))

    def test_rejects_gap_during_weekday_session(self):
        from scripts.forex_alerts import is_weekend_session_gap
        monday = datetime(2026, 12, 7, 10, 0, tzinfo=timezone.utc).timestamp()
        monday_later = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc).timestamp()
        self.assertFalse(is_weekend_session_gap(monday, monday_later, 3600))

    def test_rejects_gap_that_starts_after_friday_close(self):
        from scripts.forex_alerts import is_weekend_session_gap
        friday_after_close = datetime(2026, 12, 4, 22, 0, tzinfo=timezone.utc).timestamp()
        sunday = datetime(2026, 12, 6, 22, 0, tzinfo=timezone.utc).timestamp()
        self.assertFalse(is_weekend_session_gap(friday_after_close, sunday, 3600))


class TestMultiTimeframe(unittest.TestCase):
    def test_timeframe_bias_returns_bullish_when_web_conditions_match(self):
        from scripts.forex_alerts import timeframe_bias
        bars = [{"openTime": (datetime(2026, 12, 1, tzinfo=timezone.utc) + timedelta(hours=i)).isoformat(),
                 "open": 1 + i * 0.001, "high": 1.01 + i * 0.001,
                 "low": 0.99 + i * 0.001, "close": 1 + i * 0.001}
                for i in range(80)]
        self.assertEqual(timeframe_bias(bars), "HAUSSIÈRE")

class TestForexWeekendSchedule(unittest.TestCase):
    def test_friday_before_1700_new_york_is_open(self):
        now = datetime(2026, 12, 4, 16, 59, tzinfo=ZoneInfo("America/New_York"))
        self.assertFalse(is_forex_weekend(now))

    def test_friday_at_1700_new_york_is_closed(self):
        now = datetime(2026, 12, 4, 17, 0, tzinfo=ZoneInfo("America/New_York"))
        self.assertTrue(is_forex_weekend(now))

    def test_saturday_is_closed(self):
        now = datetime(2026, 12, 5, 12, 0, tzinfo=ZoneInfo("America/New_York"))
        self.assertTrue(is_forex_weekend(now))

    def test_sunday_before_1700_new_york_is_closed(self):
        now = datetime(2026, 12, 6, 16, 59, tzinfo=ZoneInfo("America/New_York"))
        self.assertTrue(is_forex_weekend(now))

    def test_sunday_at_1700_new_york_reopens(self):
        now = datetime(2026, 12, 6, 17, 0, tzinfo=ZoneInfo("America/New_York"))
        self.assertFalse(is_forex_weekend(now))

    def test_monday_is_open(self):
        now = datetime(2026, 12, 7, 9, 0, tzinfo=ZoneInfo("America/New_York"))
        self.assertFalse(is_forex_weekend(now))


class TestSixSeparateRsiBands(unittest.TestCase):
    def _conditions(self, values, direction):
        from scripts.forex_alerts import detect_conditions
        macd_by_rsi = {
            (36, 40, 42, 44, 46): [9.9921, 0.1276, -5.9436, -3.2348, -0.0521],
            (56, 60, 62, 64, 66): [7.4867, 1.8688, -9.0440, -5.4564, -1.7069],
            (70, 66, 64, 62, 60): [3.2342, -9.9799, 7.1163, 3.9462, 0.6556],
            (50, 46, 44, 42, 40): [6.9340, -6.2281, 9.0477, 6.1134, 2.8073],
        }
        macd = macd_by_rsi[tuple(values)]
        signal = [0.0, 0.1, 0.2, 0.3, 0.4]
        if direction == "HAUSSIÈRE":
            bars = [
                {"open": 1.10, "high": 1.11, "low": 1.09, "close": 1.095},
                {"open": 1.095, "high": 1.105, "low": 1.09, "close": 1.102},
                {"open": 1.102, "high": 1.115, "low": 1.101, "close": 1.112},
                {"open": 1.112, "high": 1.125, "low": 1.111, "close": 1.122},
            ]
        else:
            bars = [
                {"open": 1.095, "high": 1.11, "low": 1.09, "close": 1.10},
                {"open": 1.10, "high": 1.11, "low": 1.09, "close": 1.093},
                {"open": 1.093, "high": 1.10, "low": 1.08, "close": 1.083},
                {"open": 1.083, "high": 1.09, "low": 1.07, "close": 1.073},
            ]
        return detect_conditions(macd, values, signal, bars)

    def test_bullish_30_50_is_separate(self):
        result = self._conditions([36, 40, 42, 44, 46], "HAUSSIÈRE")
        self.assertTrue(result["zone_bullish_30_50"])
        self.assertFalse(result["zone_bullish_50_70"])

    def test_bullish_50_70_is_separate(self):
        result = self._conditions([56, 60, 62, 64, 66], "HAUSSIÈRE")
        self.assertTrue(result["zone_bullish_50_70"])
        self.assertFalse(result["zone_bullish_30_50"])

    def test_bearish_50_70_is_separate(self):
        result = self._conditions([70, 66, 64, 62, 60], "BAISSIÈRE")
        self.assertTrue(result["zone_bearish_50_70"])
        self.assertFalse(result["zone_bearish_30_50"])

    def test_bearish_30_50_is_separate(self):
        result = self._conditions([50, 46, 44, 42, 40], "BAISSIÈRE")
        self.assertTrue(result["zone_bearish_30_50"])
        self.assertFalse(result["zone_bearish_50_70"])



class TestStrategyQualityScore(unittest.TestCase):
    def test_score_is_bounded_and_has_explainable_components(self):
        from scripts.forex_alerts import strategy_quality_score
        bars = [
            {"open": 1.1000, "high": 1.1010, "low": 1.0990, "close": 1.0995},
            {"open": 1.0995, "high": 1.1010, "low": 1.0994, "close": 1.1008},
            {"open": 1.1008, "high": 1.1020, "low": 1.1007, "close": 1.1017},
            {"open": 1.1017, "high": 1.1030, "low": 1.1016, "close": 1.1027},
            {"open": 1.1027, "high": 1.1040, "low": 1.1026, "close": 1.1037},
        ]
        result = strategy_quality_score([1, 2, 3, 4, 5], [20, 25, 30, 35, 40], bars, "HAUSSIÈRE", 20)
        self.assertGreaterEqual(result["score"], 0)
        self.assertLessEqual(result["score"], 100)
        self.assertEqual(set(result["breakdown"]), {"macd", "rsi", "bougies", "contexte", "volatilite"})
        self.assertEqual(result["breakdown"]["contexte"], 20)


    def test_extreme_atr_percentile_blocks_candidate(self):
        from scripts.forex_alerts import atr_volatility_score, strategy_quality_score
        bars = []
        for index in range(60):
            close = 1.0 + index * 0.0001
            spread = 0.0001 if index < 58 else 0.02
            bars.append({"open": close, "high": close + spread, "low": close - spread, "close": close})
        atr_score, percentile = atr_volatility_score(bars)
        self.assertEqual(atr_score, 0)
        self.assertGreater(percentile, 90)
        result = strategy_quality_score([1, 2, 3, 4, 5], [20, 25, 30, 35, 40], bars, "HAUSSIÈRE", 20)
        self.assertFalse(result["accepted"])

    def test_opposite_direction_cannot_receive_directional_momentum_points(self):
        from scripts.forex_alerts import strategy_quality_score
        bars = [
            {"open": 1.10, "high": 1.11, "low": 1.09, "close": 1.105},
            {"open": 1.105, "high": 1.12, "low": 1.10, "close": 1.115},
            {"open": 1.115, "high": 1.13, "low": 1.11, "close": 1.125},
            {"open": 1.125, "high": 1.14, "low": 1.12, "close": 1.135},
            {"open": 1.135, "high": 1.15, "low": 1.13, "close": 1.145},
        ]
        result = strategy_quality_score([5, 4, 3, 2, 1], [60, 55, 50, 45, 40], bars, "HAUSSIÈRE", 0)
        self.assertEqual(result["breakdown"]["macd"], 0)
        self.assertEqual(result["breakdown"]["rsi"], 0)
        self.assertFalse(result["accepted"])

class TestActiveRsiPredictionRouting(unittest.TestCase):
    def test_all_rsi_prediction_rules_are_routed_to_notifications(self):
        expected = {
            "bullish_30_70": "HAUSSIÈRE",
            "bearish_30_70": "BAISSIÈRE",
            "extreme_bullish": "HAUSSIÈRE",
            "extreme_bearish": "BAISSIÈRE",
            "zone_bullish_30_50": "HAUSSIÈRE",
            "zone_bullish_50_70": "HAUSSIÈRE",
            "zone_bearish_50_70": "BAISSIÈRE",
            "zone_bearish_30_50": "BAISSIÈRE",
        }
        for rule_key, direction in expected.items():
            with self.subTest(rule=rule_key):
                rules = active_signal_rules({rule_key: True})
                self.assertEqual(len(rules), 1)
                self.assertEqual(rules[0][0], rule_key)
                self.assertEqual(rules[0][1], direction)

    def test_inactive_or_unconfirmed_rsi_rules_do_not_route(self):
        self.assertEqual(active_signal_rules({}), [])
        self.assertEqual(active_signal_rules({
            "zone_bullish_30_50": False,
            "zone_bearish_50_70": False,
        }), [])

