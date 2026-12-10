#!/usr/bin/env python3
"""ADX-filtered comparison runner; reuses the audited EMA pullback engine."""
import importlib.util, json, sys
from pathlib import Path

BASE=Path(__file__).with_name("ema_trend_pullback_backtest.py")
spec=importlib.util.spec_from_file_location("ema_base", BASE)
engine=importlib.util.module_from_spec(spec); spec.loader.exec_module(engine)

def adx14(bars, period=14):
    high=[float(b["high"]) for b in bars]; low=[float(b["low"]) for b in bars]; close=[float(b["close"]) for b in bars]
    n=len(bars); tr=[0.0]*n; plus=[0.0]*n; minus=[0.0]*n
    for i in range(1,n):
        up=high[i]-high[i-1]; down=low[i-1]-low[i]
        plus[i]=up if up>down and up>0 else 0.0
        minus[i]=down if down>up and down>0 else 0.0
        tr[i]=max(high[i]-low[i],abs(high[i]-close[i-1]),abs(low[i]-close[i-1]))
    out=[None]*n
    if n <= 2*period: return out
    st=sum(tr[1:period+1]); sp=sum(plus[1:period+1]); sm=sum(minus[1:period+1])
    dx=[]
    for i in range(period,n):
        if i>period:
            st=st-st/period+tr[i]; sp=sp-sp/period+plus[i]; sm=sm-sm/period+minus[i]
        pdi=100*sp/st if st else 0.0; mdi=100*sm/st if st else 0.0
        denom=pdi+mdi
        dx.append(100*abs(pdi-mdi)/denom if denom else 0.0)
        if len(dx)==period:
            out[i]=sum(dx)/period
        elif len(dx)>period:
            prev=out[i-1]
            out[i]=(prev*(period-1)+dx[-1])/period if prev is not None else None
    return out

original_indicators=engine.indicators
def indicators_with_adx(bars):
    result=original_indicators(bars)
    result["adx14"]=adx14(bars)
    return result
engine.indicators=indicators_with_adx
original_signal=engine.signal_at
ADX_MIN=22.0
def signal_with_adx(m5,h1,m15,i):
    direction=original_signal(m5,h1,m15,i)
    if direction is None: return None
    close_time=m5["times"][i]+engine.SECONDS["M5"]
    mi=engine.latest_closed(m15,close_time,engine.SECONDS["M15"])
    value=m15["adx14"][mi] if 0 <= mi < len(m15["adx14"]) else None
    if value is None or value < ADX_MIN: return None
    return direction
engine.signal_at=signal_with_adx
if __name__=="__main__":
    engine.main()
    output=Path("ema-trend-pullback-report.json")
    if "--output" in sys.argv:
        output=Path(sys.argv[sys.argv.index("--output")+1])
    report=json.loads(output.read_text(encoding="utf-8"))
    report["strategy"]="TREND PULLBACK EMA v1 + ADX14 >= 22 — EXPÉRIMENTAL"
    report["rules"]["M15"] += "; ADX14 >= 22 (filtre de force de tendance)"
    report["adx_filter"]={"timeframe":"M15","period":14,"minimum":22.0,"calculation":"Wilder","directional_use":"ADX force only; direction remains EMA20/EMA50 + RSI"}
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
