import importlib.util
import unittest
from datetime import datetime, timezone, timedelta
from pathlib import Path

MODULE = Path(__file__).resolve().parents[1] / "research" / "rsi_macd_h1_m15_m5_backtest.py"
spec = importlib.util.spec_from_file_location("rsi_macd_strategy", MODULE)
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)


def make_bars(n=80, seconds=300, base=1.1):
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    out = []
    for i in range(n):
        p = base + i*0.0001
        out.append({"openTime": (start+timedelta(seconds=i*seconds)).isoformat().replace("+00:00","Z"),
                    "open":p, "high":p+0.0002, "low":p-0.0002, "close":p+0.00005})
    return out


class TestRsiMacdStrategy(unittest.TestCase):
    def test_rsi_is_bounded_and_warmup(self):
        values = [1+i*0.001 for i in range(40)]
        out = engine.rsi(values)
        self.assertIsNone(out[13])
        self.assertEqual(out[14], 100.0)

    def test_macd_indicator_is_calculated_after_warmup(self):
        ind = engine.indicators(make_bars())
        self.assertIsNone(ind["macd"][24])
        self.assertIsNotNone(ind["macd"][25])

    def test_latest_closed_excludes_forming_candle(self):
        bars = make_bars(4, 900)
        times = [engine.epoch(b) for b in bars]
        self.assertEqual(engine.latest_closed(times, times[1]+900, 900), 1)
        self.assertEqual(engine.latest_closed(times, times[1]+899, 900), 0)

    def test_gap_detection(self):
        bars = make_bars(10)
        times = [engine.epoch(b) for b in bars]
        self.assertTrue(engine.contiguous(times, 1, 8, 300))
        times[5] += 300
        self.assertFalse(engine.contiguous(times, 1, 8, 300))

    def test_two_of_three_accepts_two_matching_candles(self):
        ind = {"open":[1,1,1], "close":[2,0,2]}
        self.assertTrue(engine.two_of_three(ind, 2, "LONG"))
        self.assertFalse(engine.two_of_three(ind, 2, "SHORT"))

    def test_normalized_slope_requires_rsi_steeper_same_direction(self):
        rsi_values = [float(i*i) for i in range(30)]
        macd_values = [float(i) for i in range(30)]
        ind = {"rsi":rsi_values, "macd":macd_values}
        self.assertEqual(engine.indicator_direction(ind, 29, 5), "LONG")

    def test_body_pattern_ignores_wicks(self):
        # Bullish 4-bar: small red, larger green, unrestricted third, green final.
        opens = [1.0010, 1.0000, 1.0020, 1.0030]
        closes= [1.0000, 1.0020, 1.0010, 1.0040]
        ind={"open":opens,"close":closes}
        self.assertTrue(engine.h1_pattern(ind,3,"LONG"))

    def test_next_bar_direction_costs(self):
        trades=[{"gross_pips":2.0,"raw_win":True}]
        result=engine.summarize(trades,1.2)
        self.assertEqual(result["net_win_rate_pct"],100.0)
        self.assertAlmostEqual(result["net_expectancy_pips"],0.8)
        self.assertEqual(result["trades"], 1)


if __name__ == "__main__":
    unittest.main()
