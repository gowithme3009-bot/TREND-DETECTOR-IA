#!/usr/bin/env python3
"""Research-only EMA Trend Pullback backtest. No live lab or order integration."""
from __future__ import annotations
import argparse, json, math
from datetime import datetime
from pathlib import Path

PAIRS = ("EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCHF", "USDCAD", "NZDUSD")
PIP = {p: (0.01 if p.endswith("JPY") else 0.0001) for p in PAIRS}
SECONDS = {"M5": 300, "M15": 900, "H1": 3600}
RR_VARIANTS = (0.7, 1.0, 1.2)

def epoch(bar):
    value = datetime.fromisoformat(bar["openTime"].replace("Z", "+00:00"))
    if value.tzinfo is None:
        raise ValueError("Timestamp sans fuseau horaire")
    return value.timestamp()

def indicators(bars):
    close = [float(b["close"]) for b in bars]
    high = [float(b["high"]) for b in bars]
    low = [float(b["low"]) for b in bars]
    if any(not all(math.isfinite(x) and x > 0 for x in (float(b["open"]), high[i], low[i], close[i]))
           for i, b in enumerate(bars)):
        raise ValueError("OHLC invalide")
    if any(high[i] < max(float(bars[i]["open"]), close[i], low[i]) or
           low[i] > min(float(bars[i]["open"]), close[i], high[i]) for i in range(len(bars))):
        raise ValueError("Bougie OHLC incohérente")
    times = [epoch(b) for b in bars]
    if times != sorted(times) or len(set(times)) != len(times):
        raise ValueError("Horodatages non triés ou doublons")
    def ema(period):
        out = [None] * len(close)
        if len(close) < period: return out
        value = sum(close[:period]) / period
        out[period - 1] = value
        alpha = 2 / (period + 1)
        for i in range(period, len(close)):
            value = alpha * close[i] + (1-alpha) * value
            out[i] = value
        return out
    def rsi(period=14):
        out = [None] * len(close)
        if len(close) <= period: return out
        gains = sum(max(close[i]-close[i-1], 0) for i in range(1, period+1))/period
        losses = sum(max(close[i-1]-close[i], 0) for i in range(1, period+1))/period
        out[period] = 100.0 if losses == 0 else 100 - 100/(1+gains/losses)
        for i in range(period+1, len(close)):
            delta = close[i]-close[i-1]
            gains = (gains*(period-1)+max(delta,0))/period
            losses = (losses*(period-1)+max(-delta,0))/period
            out[i] = 100.0 if losses == 0 else 100-100/(1+gains/losses)
        return out
    tr = []
    for i in range(len(close)):
        prev = close[i-1] if i else close[i]
        tr.append(max(high[i]-low[i], abs(high[i]-prev), abs(low[i]-prev)))
    atr = [None]*len(close)
    if len(close) > 14:
        value = sum(tr[1:15])/14
        atr[14] = value
        for i in range(15, len(close)):
            value = (value*13+tr[i])/14
            atr[i] = value
    return {"times":times, "close":close, "high":high, "low":low,
            "ema20":ema(20), "ema50":ema(50), "ema200":ema(200),
            "rsi14":rsi(), "atr14":atr}

def contiguous(ind, start, end, seconds):
    """Require every adjacent candle in a signal window to be consecutive."""
    if start < 0 or end >= len(ind["times"]) or end < start:
        return False
    return all(ind["times"][k] - ind["times"][k-1] == seconds
               for k in range(start + 1, end + 1))

def latest_closed(ind, signal_close, tf_seconds):
    # A candle is usable only when its full interval has ended by signal_close.
    lo, hi = 0, len(ind["times"])
    while lo < hi:
        mid=(lo+hi)//2
        if ind["times"][mid]+tf_seconds <= signal_close: lo=mid+1
        else: hi=mid
    return lo-1

def higher_bias(ind, idx, timeframe):
    if idx < 0: return None
    if timeframe == "H1":
        f,s=ind["ema50"][idx],ind["ema200"][idx]
        if f is None or s is None or idx < 3 or ind["ema50"][idx-3] is None: return None
        slope=f-ind["ema50"][idx-3]
        if f>s and slope>0: return "LONG"
        if f<s and slope<0: return "SHORT"
        return "FLAT"
    f,s,r=ind["ema20"][idx],ind["ema50"][idx],ind["rsi14"][idx]
    if f is None or s is None or r is None: return None
    if f>s and r>52: return "LONG"
    if f<s and r<48: return "SHORT"
    return "FLAT"

def signal_at(m5, h1, m15, i):
    close_time=m5["times"][i]+SECONDS["M5"]
    hi=latest_closed(h1,close_time,SECONDS["H1"])
    mi=latest_closed(m15,close_time,SECONDS["M15"])
    hb=higher_bias(h1,hi,"H1")
    mb=higher_bias(m15,mi,"M15")
    if hb not in ("LONG","SHORT") or hb != mb: return None
    # Do not calculate slope or confirmation across weekend/data gaps.
    if hi < 3 or not contiguous(h1, hi-3, hi, SECONDS["H1"]): return None
    if mi < 1 or not contiguous(m15, mi-1, mi, SECONDS["M15"]): return None
    direction=hb
    if i < 205 or m5["ema20"][i] is None or m5["atr14"][i] is None: return None
    atr=m5["atr14"][i]
    # Pullback must have occurred before the trigger candle, in the preceding 5 closed bars.
    start=max(0,i-5)
    if i-start < 5 or not contiguous(m5, start, i, SECONDS["M5"]): return None
    if direction=="LONG":
        touched=any(m5["low"][k] <= m5["ema20"][k]+0.25*m5["atr14"][k] and m5["high"][k] >= m5["ema20"][k]-0.25*m5["atr14"][k]
                    for k in range(start,i) if m5["ema20"][k] is not None and m5["atr14"][k] is not None)
        body=m5["close"][i]-float_bars_open(m5,i)
        trigger=m5["close"][i]>m5["high"][i-1] and body>=0.35*atr and m5["close"][i]>m5["ema20"][i]
    else:
        touched=any(m5["low"][k] <= m5["ema20"][k]+0.25*m5["atr14"][k] and m5["high"][k] >= m5["ema20"][k]-0.25*m5["atr14"][k]
                    for k in range(start,i) if m5["ema20"][k] is not None and m5["atr14"][k] is not None)
        body=float_bars_open(m5,i)-m5["close"][i]
        trigger=m5["close"][i]<m5["low"][i-1] and body>=0.35*atr and m5["close"][i]<m5["ema20"][i]
    return direction if touched and trigger else None

def float_bars_open(ind,i):
    # Kept separately so signal calculations always use the raw, completed candle open.
    return ind["_open"][i]

def simulate(m5bars, m5, signal_i, direction, rr, horizon):
    entry_i=signal_i+1
    if entry_i>=len(m5bars): return None
    entry=float(m5bars[entry_i]["open"])
    # Stop beyond the preceding five-bar swing, plus a 0.10 ATR buffer.
    atr=m5["atr14"][signal_i]
    swing_low=min(float(m5bars[k]["low"]) for k in range(signal_i-4,signal_i+1))
    swing_high=max(float(m5bars[k]["high"]) for k in range(signal_i-4,signal_i+1))
    stop=swing_low-0.10*atr if direction=="LONG" else swing_high+0.10*atr
    risk=entry-stop if direction=="LONG" else stop-entry
    if not math.isfinite(risk) or risk<=0: return None
    target=entry+rr*risk if direction=="LONG" else entry-rr*risk
    last=min(len(m5bars)-1,entry_i+horizon-1)
    for j in range(entry_i,last+1):
        hi,lo=float(m5bars[j]["high"]),float(m5bars[j]["low"])
        sl=(lo<=stop) if direction=="LONG" else (hi>=stop)
        tp=(hi>=target) if direction=="LONG" else (lo<=target)
        if sl: return {"result":"LOSS","r":-1.0,"exit_i":j,"entry":entry,"stop":stop,"target":target,"risk":risk}
        if tp: return {"result":"WIN","r":rr,"exit_i":j,"entry":entry,"stop":stop,"target":target,"risk":risk}
    exit_price=float(m5bars[last]["close"])
    raw_r=((exit_price-entry)/risk) if direction=="LONG" else ((entry-exit_price)/risk)
    return {"result":"TIMEOUT","r":raw_r,"exit_i":last,"entry":entry,"stop":stop,"target":target,"risk":risk}

def run_pair(symbol, data, rr, horizon):
    bars={tf:data[tf] for tf in SECONDS}
    if any(len(bars[tf])<220 for tf in SECONDS): return [], "HISTORIQUE_INSUFFISANT"
    ind={tf:indicators(bars[tf]) for tf in SECONDS}
    ind["M5"]["_open"]=[float(b["open"]) for b in bars["M5"]]
    trades=[]; next_allowed=205
    for i in range(205,len(bars["M5"])-horizon-1):
        if i<next_allowed: continue
        direction=signal_at(ind["M5"],ind["H1"],ind["M15"],i)
        if not direction: continue
        sim=simulate(bars["M5"],ind["M5"],i,direction,rr,horizon)
        if not sim: continue
        trades.append({"pair":symbol,"direction":direction,"signal_time":bars["M5"][i]["openTime"],
                       "entry_time":bars["M5"][i+1]["openTime"],"exit_time":bars["M5"][sim["exit_i"]]["openTime"],
                       **sim})
        next_allowed=sim["exit_i"]+1
    return trades,"OK"

def metrics(trades, cost_pips):
    if not trades: return {"trades":0,"win_rate_pct":None,"net_expectancy_R":None,"net_total_R":0,"profit_factor":None,"max_drawdown_R":0}
    eq=peak=dd=0.0; gross_win=gross_loss=0.0; wins=0; net=[]
    # Portfolio drawdown must follow exit chronology, not pair-by-pair grouping.
    ordered=sorted(trades, key=lambda t: t.get("exit_time", t.get("entry_time", "")))
    for t in ordered:
        cost=cost_pips*PIP[t["pair"]]/t["risk"]
        value=t["r"]-cost
        net.append(value); eq+=value; peak=max(peak,eq); dd=max(dd,peak-eq)
        # Count a win only when the trade is profitable after the selected cost.
        if value>0: wins+=1; gross_win+=value
        elif value<0: gross_loss+=abs(value)
    return {"trades":len(trades),"wins":wins,"win_rate_pct":round(100*wins/len(trades),2),
            "net_expectancy_R":round(sum(net)/len(net),4),"net_total_R":round(sum(net),3),
            "profit_factor":round(gross_win/gross_loss,3) if gross_loss else None,
            "max_drawdown_R":round(dd,3),"timeouts":sum(t["result"]=="TIMEOUT" for t in trades)}

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--data-file",required=True)
    ap.add_argument("--output",default="ema-trend-pullback-report.json")
    ap.add_argument("--split",type=float,default=0.70)
    ap.add_argument("--horizon",type=int,default=12)
    ap.add_argument("--cost-pips",default="0,1.2,2.0")
    args=ap.parse_args()
    if not 0.5<=args.split<=0.9: raise SystemExit("--split doit être entre 0.5 et 0.9")
    payload=json.loads(Path(args.data_file).read_text(encoding="utf-8"))
    if payload.get("source")!="Deriv public WebSocket candles": raise SystemExit("Source Deriv non reconnue")
    costs=[float(x) for x in args.cost_pips.split(",")]
    report={"strategy":"TREND PULLBACK EMA v1 — EXPÉRIMENTAL","source":payload["source"],
            "split_chronologique_in_sample":args.split,"rules":{
              "H1":"EMA50 vs EMA200; EMA50 slope over 3 completed H1 bars",
              "M15":"EMA20 vs EMA50; RSI14 >52 long, <48 short",
              "M5":"prior 5-bar pullback within 0.25 ATR of EMA20; completed trigger body >=0.35 ATR and close beyond prior high/low",
              "entry":"next M5 open after completed trigger","stop":"prior 5-bar swing +/-0.10 ATR",
              "targets_R":list(RR_VARIANTS),"max_holding_M5_bars":args.horizon,
              "same_bar_SL_TP":"stop first","timeouts":"marked to market at last close",
              "costs":"scenario-based pips; historical spread/commission/slippage not supplied by candle archive"},
            "pairs":{},"warnings":["No guarantee of future performance.",
              "A 65% win rate is not claimed; judge untouched out-of-sample net expectancy and sample size."]}
    for rr in RR_VARIANTS:
        pooled={"in_sample":[],"out_of_sample":[]}; per_pair={}
        for pair in PAIRS:
            data=payload.get("pairs",{}).get(pair,{})
            if data.get("status")!="OK":
                per_pair[pair]={"status":"UNAVAILABLE"}; continue
            trades,status=run_pair(pair,data,rr,args.horizon)
            if status!="OK": per_pair[pair]={"status":status}; continue
            # Fixed chronological boundary from the candle history, not from trade outcomes.
            first_time=epoch(data["M5"][0])
            final_time=epoch(data["M5"][-1])+SECONDS["M5"]
            cutoff=first_time+(final_time-first_time)*args.split
            ins=[t for t in trades if epoch({"openTime":t["signal_time"]}) < cutoff]
            out=[t for t in trades if epoch({"openTime":t["signal_time"]}) >= cutoff]
            per_pair[pair]={"status":"OK","in_sample_trades":len(ins),"out_of_sample_trades":len(out),
                "in_sample":[{"cost_pips":c,**metrics(ins,c)} for c in costs],
                "out_of_sample":[{"cost_pips":c,**metrics(out,c)} for c in costs]}
            pooled["in_sample"].extend(ins); pooled["out_of_sample"].extend(out)
        report["pairs"][str(rr)+"R"]=per_pair
        report.setdefault("pooled",{})[str(rr)+"R"]={
            "in_sample_trades":len(pooled["in_sample"]),"out_of_sample_trades":len(pooled["out_of_sample"]),
            "in_sample":[{"cost_pips":c,**metrics(pooled["in_sample"],c)} for c in costs],
            "out_of_sample":[{"cost_pips":c,**metrics(pooled["out_of_sample"],c)} for c in costs],
            "note":"Pooled costs use each trade instrument's correct pip size."}
    Path(args.output).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps({"strategy":report["strategy"],"pooled":report["pooled"]},ensure_ascii=False,indent=2))

if __name__=="__main__": main()
