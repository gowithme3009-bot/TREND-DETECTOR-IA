import unittest
from datetime import datetime, timedelta, timezone

from scripts.forex_backtest import closed_bars_at, directional_outcome, summarize


class TestForexBacktestHelpers(unittest.TestCase):
    def test_m15_bar_is_not_used_before_its_close(self):
        bars = [
            {"openTime": "2026-12-07T12:00:00Z"},
            {"openTime": "2026-12-07T12:15:00Z"},
        ]
        cutoff = datetime(2026, 12, 7, 12, 10, tzinfo=timezone.utc)
        self.assertEqual(closed_bars_at(bars, cutoff, 15 * 60), [])
        cutoff = datetime(2026, 12, 7, 12, 15, tzinfo=timezone.utc)
        self.assertEqual(closed_bars_at(bars, cutoff, 15 * 60), bars[:1])

    def test_h1_bar_is_not_used_before_its_close(self):
        bars = [{"openTime": "2026-12-07T12:00:00+00:00"}]
        cutoff = datetime(2026, 12, 7, 12, 59, tzinfo=timezone.utc)
        self.assertEqual(closed_bars_at(bars, cutoff, 60 * 60), [])
        cutoff = datetime(2026, 12, 7, 13, 0, tzinfo=timezone.utc)
        self.assertEqual(closed_bars_at(bars, cutoff, 60 * 60), bars)

    def test_bullish_outcome_uses_directional_movement(self):
        self.assertEqual(directional_outcome("HAUSSIÈRE", 1.1000, 1.1010, 0.0001), ("GAGNÉE", 10.0))

    def test_bearish_outcome_uses_directional_movement(self):
        self.assertEqual(directional_outcome("BAISSIÈRE", 1.1000, 1.0990, 0.0001), ("GAGNÉE", 10.0))

    def test_neutral_outcome_is_not_counted_as_win_or_loss(self):
        self.assertEqual(directional_outcome("HAUSSIÈRE", 1.1000, 1.1000, 0.0001), ("NEUTRE", 0.0))

    def test_summary_marks_win_rate_as_descriptive_and_before_costs(self):
        records = [
            {"pair": "EUR/USD", "strategy": "zone_30_50", "result": "GAGNÉE",
             "directional_movement_pips_before_costs": 5.0, "quality_score": 80},
            {"pair": "EUR/USD", "strategy": "zone_30_50", "result": "PERDUE",
             "directional_movement_pips_before_costs": -3.0, "quality_score": 75},
            {"pair": "EUR/USD", "strategy": "zone_30_50", "result": "NEUTRE",
             "directional_movement_pips_before_costs": 0.0, "quality_score": 72},
        ]
        summary = summarize(records)[0]
        self.assertEqual(summary["signals"], 3)
        self.assertEqual(summary["wins"], 1)
        self.assertEqual(summary["losses"], 1)
        self.assertEqual(summary["neutral"], 1)
        self.assertEqual(summary["descriptive_win_rate_before_costs_percent"], 50.0)
        self.assertEqual(summary["gross_directional_movement_pips_before_costs"], 2.0)


if __name__ == "__main__":
    unittest.main()
