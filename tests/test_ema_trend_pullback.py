import importlib.util
import unittest
from pathlib import Path

MODULE = Path(__file__).resolve().parents[1] / "research" / "ema_trend_pullback_backtest.py"
spec = importlib.util.spec_from_file_location("ema_pullback", MODULE)
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)

def bars(n=240, step=300, base=1.1):
    out=[]
    for i in range(n):
        p=base+i*0.00001
        out.append({"openTime":__import__("datetime").datetime.fromtimestamp(1767225600+i*step,__import__("datetime").timezone.utc).isoformat().replace("+00:00","Z"),
                    "open":p,"high":p+0.0002,"low":p-0.0002,"close":p+0.00005})
    return out

class TestEmaPullback(unittest.TestCase):
    def test_ema200_warmup(self):
        x=engine.indicators(bars())
        self.assertIsNone(x["ema200"][198])
        self.assertIsNotNone(x["ema200"][199])

    def test_rsi_and_atr_warmup(self):
        x=engine.indicators(bars())
        self.assertIsNotNone(x["rsi14"][14])
        self.assertIsNotNone(x["atr14"][14])

    def test_only_closed_higher_timeframe_candles(self):
        x=engine.indicators(bars(5,900))
        # At 00:15, the candle opened 00:00 has closed; 00:15 has not.
        idx=engine.latest_closed(x,1767226500,900)
        self.assertEqual(idx,0)

    def test_h1_up_bias_requires_ema50_over_ema200_and_positive_slope(self):
        x=engine.indicators(bars(260,3600))
        self.assertEqual(engine.higher_bias(x,259,"H1"),"LONG")

    def test_stop_first_when_both_levels_hit(self):
        m5bars=[
          {"open":1.1000,"high":1.1020,"low":1.0980,"close":1.1000},
          {"open":1.1000,"high":1.1030,"low":1.0970,"close":1.1010}
        ]
        ind={"atr14":[0.001,0.001],"low":[1.099,1.099],"high":[1.101,1.101]}
        # Construct a valid 5-bar swing by duplicating the signal candle.
        m5bars=[{"open":1.1,"high":1.101,"low":1.099,"close":1.1} for _ in range(5)]+m5bars
        ind={"atr14":[0.001]*7,"low":[1.099]*7,"high":[1.101]*7}
        result=engine.simulate(m5bars,ind,4,"LONG",1.0,2)
        self.assertEqual(result["result"],"LOSS")

    def test_cost_conversion_respects_pair_pip(self):
        trade={"pair":"USDJPY","r":1.0,"risk":0.01,"result":"WIN"}
        m=engine.metrics([trade],1.0)
        self.assertAlmostEqual(m["net_total_R"],0.0,places=6)

    def test_contiguous_rejects_missing_candle_interval(self):
        x=engine.indicators(bars(8,300))
        self.assertTrue(engine.contiguous(x,1,7,300))
        x["times"][5] += 300
        self.assertFalse(engine.contiguous(x,1,7,300))

    def test_win_rate_counts_net_profitable_timeouts_only(self):
        trades=[
            {"pair":"EURUSD","r":0.5,"risk":0.001,"result":"TIMEOUT","exit_time":"2026-01-01T00:00:00Z"},
            {"pair":"EURUSD","r":0.05,"risk":0.001,"result":"TIMEOUT","exit_time":"2026-01-01T00:05:00Z"}
        ]
        m=engine.metrics(trades,1.2)
        self.assertEqual(m["wins"],1)
        self.assertEqual(m["win_rate_pct"],50.0)

if __name__=="__main__":
    unittest.main()
