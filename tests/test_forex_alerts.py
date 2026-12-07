import unittest
from unittest.mock import patch
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo

from scripts.forex_alerts import active_prediction_conditions, candidate_confirmation_status, candidate_result, confirm_candle_pattern, detect_conditions, higher_timeframe_agreement, is_forex_weekend, normalized_macd_rsi_parallel, prepare_closed_bars, validate_latest_bar_freshness, validate_recent_m5_continuity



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
        self.assertTrue(normalized_macd_rsi_parallel([1, 2, 3], [20, 40, 60], "HAUSSIÈRE"))
        self.assertFalse(normalized_macd_rsi_parallel([1, 2, 1], [20, 40, 60], "HAUSSIÈRE"))

    def test_active_strategy_uses_rsi_macd_parallelism_even_when_signal_line_disagrees(self):
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        result = detect_conditions([-0.3, -0.2, -0.1, 0.0], [20, 24, 28, 32],
                                   [0.0, 0.1, 0.2, 0.15], bars)
        self.assertTrue(result["bullish_30_70"])

    def test_strategy_signals_require_full_pattern_and_rsi_cross(self):
        macd = [-0.3, -0.2, -0.1, 0.0]
        rsi_values = [20, 24, 28, 32]
        bars = [
            self._bar(10, 9.9, low=9.7), self._bar(9.9, 11, low=9.71),
            self._bar(11, 11.1), self._bar(11.1, 11.2),
        ]
        result = detect_conditions(macd, rsi_values, [0, 0.1, 0.2, 0.3], bars)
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

    def test_parallel_macd_rsi_extremes_activate_matching_rules(self):
        main_down, signal_down = [3, 2, 1], [4, 3, 2]
        bars_down = [{"open": 1.1, "close": 1.2}, {"open": 1.2, "close": 1.05}, {"open": 1.05, "close": 1.0}]
        bearish = detect_conditions(main_down, [76, 74, 72], signal_down, bars_down)
        self.assertTrue(bearish["parallel_bearish"])
        self.assertTrue(bearish["extreme_bearish"])

        main_up, signal_up = [1, 2, 3], [0, 1, 2]
        bars_up = [{"open": 1.2, "close": 1.1}, {"open": 1.1, "close": 1.25}, {"open": 1.25, "close": 1.3}]
        bullish = detect_conditions(main_up, [24, 26, 28], signal_up, bars_up)
        self.assertTrue(bullish["parallel_bullish"])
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



class TestSixRsiZones(unittest.TestCase):
    @patch("scripts.forex_alerts.confirm_candle_pattern", return_value=True)
    @patch("scripts.forex_alerts.normalized_macd_rsi_parallel", side_effect=lambda m, r, d: d == "HAUSSIÈRE")
    def test_each_bullish_rsi_zone_has_its_own_condition(self, _parallel, _pattern):
        for value, key in ((25, "zone_below_30_bullish"), (40, "zone_30_50_bullish"), (60, "zone_50_70_bullish")):
            with self.subTest(rsi=value):
                result = detect_conditions([1, 2, 3], [value-2, value-1, value])
                self.assertTrue(result[key])
                self.assertFalse(result[key.replace("_bullish", "_bearish")])

    @patch("scripts.forex_alerts.confirm_candle_pattern", return_value=True)
    @patch("scripts.forex_alerts.normalized_macd_rsi_parallel", side_effect=lambda m, r, d: d == "BAISSIÈRE")
    def test_each_bearish_rsi_zone_has_its_own_condition(self, _parallel, _pattern):
        for value, key in ((25, "zone_below_30_bearish"), (40, "zone_30_50_bearish"), (60, "zone_50_70_bearish")):
            with self.subTest(rsi=value):
                result = detect_conditions([3, 2, 1], [value+2, value+1, value])
                self.assertTrue(result[key])
                self.assertFalse(result[key.replace("_bearish", "_bullish")])

    @patch("scripts.forex_alerts.confirm_candle_pattern", return_value=True)
    @patch("scripts.forex_alerts.normalized_macd_rsi_parallel", return_value=True)
    def test_rsi_boundaries_belong_to_one_zone_only(self, _parallel, _pattern):
        self.assertTrue(detect_conditions([1,2,3], [28,29,30])["zone_30_50_bullish"])
        self.assertFalse(detect_conditions([1,2,3], [48,49,50])["zone_30_50_bullish"])
        self.assertTrue(detect_conditions([1,2,3], [48,49,50])["zone_50_70_bullish"])
        self.assertFalse(detect_conditions([1,2,3], [68,69,70])["zone_50_70_bullish"])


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


class TestMultiTimeframeAndMacroParity(unittest.TestCase):
    def test_timeframe_bias_returns_bullish_when_web_conditions_match(self):
        from scripts.forex_alerts import timeframe_bias
        bars = [{"openTime": (datetime(2026, 12, 1, tzinfo=timezone.utc) + timedelta(hours=i)).isoformat(),
                 "open": 1 + i * 0.001, "high": 1.01 + i * 0.001,
                 "low": 0.99 + i * 0.001, "close": 1 + i * 0.001}
                for i in range(80)]
        self.assertEqual(timeframe_bias(bars), "HAUSSIÈRE")

    def test_macro_guard_blocks_if_calendar_is_stale_or_empty(self):
        from scripts.forex_alerts import macro_signal_guard
        now = datetime(2026, 12, 7, 12, tzinfo=timezone.utc)
        self.assertTrue(macro_signal_guard("EURUSD", [], now, now)[0])
        self.assertTrue(macro_signal_guard("EURUSD", [{"importance": "high"}], now - timedelta(minutes=21), now)[0])

    def test_macro_guard_blocks_exact_high_impact_event_for_pair_currency(self):
        from scripts.forex_alerts import macro_signal_guard
        now = datetime(2026, 12, 7, 12, tzinfo=timezone.utc)
        events = [{"importance": "high", "currency": "USD", "timeMode": "exact",
                   "time": (now + timedelta(minutes=20)).isoformat(), "name": "Test event"}]
        self.assertTrue(macro_signal_guard("EURUSD", events, now, now)[0])
        later = now + timedelta(hours=2)
        self.assertFalse(macro_signal_guard("EURUSD", events, later, later)[0])

    def test_macro_guard_does_not_block_unrelated_currency(self):
        from scripts.forex_alerts import macro_signal_guard
        now = datetime(2026, 12, 7, 12, tzinfo=timezone.utc)
        events = [{"importance": "high", "currency": "JPY", "timeMode": "exact",
                   "time": (now + timedelta(minutes=20)).isoformat(), "name": "JPY event"}]
        self.assertFalse(macro_signal_guard("EURUSD", events, now, now)[0])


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

class TestMacroCalendarFallback(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 7, 12, tzinfo=timezone.utc)
        self.events = [{
            "name": "Test USD event", "currency": "USD",
            "importance": "high", "timeMode": "exact",
            "time": "2026-12-07T13:00:00Z",
        }]

    @patch("scripts.forex_alerts.get_json")
    def test_uses_fallback_when_primary_request_raises(self, get_json_mock):
        from scripts.forex_alerts import load_macro_calendar
        get_json_mock.side_effect = [RuntimeError("primary unavailable"), self.events]
        events, loaded_at = load_macro_calendar(self.now)
        self.assertEqual(events, self.events)
        self.assertEqual(loaded_at, self.now)
        self.assertEqual(get_json_mock.call_count, 2)
        self.assertIn("/calendar/upcoming?", get_json_mock.call_args_list[1].args[0])

    @patch("scripts.forex_alerts.get_json")
    def test_uses_fallback_when_primary_has_no_usable_major_events(self, get_json_mock):
        from scripts.forex_alerts import load_macro_calendar
        get_json_mock.side_effect = [[{"name": "low impact", "currency": "USD", "importance": "low"}], self.events]
        events, loaded_at = load_macro_calendar(self.now)
        self.assertEqual(events, self.events)
        self.assertEqual(loaded_at, self.now)

    @patch("scripts.forex_alerts.get_json")
    def test_fails_closed_when_both_calendar_sources_fail(self, get_json_mock):
        from scripts.forex_alerts import load_macro_calendar
        get_json_mock.side_effect = [RuntimeError("primary unavailable"), RuntimeError("fallback unavailable")]
        events, loaded_at = load_macro_calendar(self.now)
        self.assertEqual(events, [])
        self.assertIsNone(loaded_at)

