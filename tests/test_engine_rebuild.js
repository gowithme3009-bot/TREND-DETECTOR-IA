import test from "node:test";
import assert from "node:assert/strict";
import { normalizeClosedBars, validateIndicatorHistory, candlePattern, analyzePair, M5_MS, M15_MS, H1_MS, normalizedParallel, macdComponents, h1BodyPattern, analyzeThreeTimeframes, analyzeBullishThreeCandleResult, createPrediction, evaluatePrediction, m5CycleState } from "../engine.js";
const base=Date.parse("2026-12-10T10:00:00Z");
function bar(openMs,duration,open,close,wick=0.01){
 return {isOpen:false,openTime:new Date(openMs).toISOString(),time:new Date(openMs).toISOString(),openMs,closeMs:openMs+duration,open,close,high:Math.max(open,close)+wick,low:Math.min(open,close)-wick};
}
function bullish(start,step){
 return [bar(start,step,1.1050,1.1048,0.02),bar(start+step,step,1.1048,1.1054,0.03),bar(start+2*step,step,1.1054,1.1055,0.08)];
}
test("closed candles: ignores open candle and rejects malformed closed candle",()=>{
 const raw=[...bullish(base,M5_MS),{...bar(base+3*M5_MS,M5_MS,1.1,1.2),isOpen:true}];
 assert.equal(normalizeClosedBars(raw,M5_MS,base+4*M5_MS).length,3);
 assert.throws(()=>normalizeClosedBars([{...bar(base,M5_MS,1.1,1.2),high:1.0}],M5_MS,base+M5_MS),/invalide/);
});
test("raw BiQuote epoch candles without isOpen are retained only after full close",()=>{
 const raw=[
  {epoch:Math.floor(base/1000),open:1.1,high:1.2,low:1.0,close:1.15},
  {epoch:Math.floor((base+M5_MS)/1000),open:1.15,high:1.2,low:1.1,close:1.16}
 ];
 const bars=normalizeClosedBars(raw,M5_MS,base+2*M5_MS);
 assert.equal(bars.length,2);
 assert.equal(bars[0].openMs,base);
 assert.equal(bars[1].closeMs,base+2*M5_MS);
});
test("bullish and bearish patterns use bodies only; wicks do not affect direction",()=>{
 assert.equal(candlePattern(bullish(base,M5_MS),"HAUSSIÈRE",M5_MS).ok,true);
 const bear=[bar(base,M5_MS,1.1050,1.1052,0.04),bar(base+M5_MS,M5_MS,1.1052,1.1046,0.04),bar(base+2*M5_MS,M5_MS,1.1046,1.1045,0.09)];
 assert.equal(candlePattern(bear,"BAISSIÈRE",M5_MS).ok,true);
});
test("M5/M15 synchronization is exact and prediction waits for M5 candle 3 close",()=>{
 const m5Start=base+2*M15_MS,m5=bullish(m5Start,M5_MS),m15=bullish(m5Start-35*60*1000,M15_MS);
 const result=analyzePair(m5,m15,m5[2].closeMs);
 assert.equal(result.targetCloseMs,m5[1].closeMs);
 assert.equal(result.confirmationCloseMs,m5[2].closeMs);
 assert.equal(analyzePair(m5,m15,m5[2].closeMs-1).direction,null);
});
test("a one-millisecond timestamp mismatch is rejected",()=>{
 const m5Start=base+2*M15_MS,m5=bullish(m5Start,M5_MS),m15=bullish(m5Start-35*60*1000+1,M15_MS);
 assert.match(analyzePair(m5,m15,m5[2].closeMs).reason,/Synchronisation refusée/);
});
test("indicator history keeps real candles across old session gaps but requires the latest three to be consecutive",()=>{
 const rows=Array.from({length:60},(_,i)=>{
  const index=i<30?i:i+36; // interruption historique de six périodes, sans bougies inventées
  return bar(base+index*M5_MS,M5_MS,1.1+i*0.00001,1.1001+i*0.00001);
 });
 assert.equal(validateIndicatorHistory(rows,M5_MS,60).length,60);
 const broken=rows.map(x=>({...x}));
 broken[59]={...broken[59],openMs:broken[59].openMs+1000,closeMs:broken[59].closeMs+1000};
 assert.throws(()=>validateIndicatorHistory(broken,M5_MS,60),/non consécutives/);
 assert.throws(()=>validateIndicatorHistory(rows.slice(0,35),M5_MS,60),/35\/60 bougies réelles/);
});
test("missing candles are rejected; RSI/MACD parallelism needs 20 valid values",()=>{
 const broken=bullish(base,M5_MS);broken[2].openMs+=1000;
 assert.equal(candlePattern(broken,"HAUSSIÈRE",M5_MS).ok,false);
 assert.equal(normalizedParallel(Array(19).fill(1),Array(19).fill(1),"HAUSSIÈRE"),false);
});

test("MACD exposes both MAIN and SIGNAL series with aligned candle indexes",()=>{
 const closes=Array.from({length:120},(_,i)=>1.1+Math.sin(i/7)*0.001+i*0.000002);
 const result=macdComponents(closes);
 assert.equal(result.line.length,closes.length);
 assert.equal(result.signal.length,closes.length);
 assert.equal(result.line.slice(0,25).every(value=>value===null),true);
 assert.equal(result.signal.slice(0,33).every(value=>value===null),true);
 assert.equal(Number.isFinite(result.line.at(-1)),true);
 assert.equal(Number.isFinite(result.signal.at(-1)),true);
 const expected=result.line.slice(25,34).reduce((sum,value)=>sum+value,0)/9;
 assert.ok(Math.abs(result.signal[33]-expected)<1e-12,"SIGNAL doit être la SMA des 9 valeurs MAIN (calcul standard MT5)");
});
test("parallelism compares regression slopes across all 20 normalized values",()=>{
 const rising=Array.from({length:20},(_,i)=>i);
 const risingClose=Array.from({length:20},(_,i)=>i*1.1);
 const falling=Array.from({length:20},(_,i)=>20-i);
 const diverging=Array.from({length:20},(_,i)=>20-i);
 const sameTailDifferentWindow=Array.from({length:20},(_,i)=>i<18?100-i*8:100-i*8+((i-17)*8));
 assert.equal(normalizedParallel(rising,rising,"HAUSSIÈRE"),true);
 assert.equal(normalizedParallel(rising,risingClose,"HAUSSIÈRE"),true);
 assert.equal(normalizedParallel(falling,falling,"BAISSIÈRE"),true);
 assert.equal(normalizedParallel(rising,diverging,"HAUSSIÈRE"),false);
 assert.equal(normalizedParallel(rising,sameTailDifferentWindow,"HAUSSIÈRE"),false);
});


function h1bar(index,open,close) {
 const openMs=base+index*H1_MS;
 return {openMs,closeMs:openMs+H1_MS,open,close,high:Math.max(open,close)+0.05,low:Math.min(open,close)-0.05};
}
test("H1 bullish 4- and 5-candle models validate bodies only",()=>{
 const four=[h1bar(0,1.1002,1.1000),h1bar(1,1.1000,1.1007),h1bar(2,1.1007,1.1004),h1bar(3,1.1004,1.1006)];
 const five=[...four.slice(0,3),h1bar(3,1.1007,1.1005),h1bar(4,1.1005,1.1008)];
 assert.equal(h1BodyPattern(four,"HAUSSIÈRE"),"4 bougies");
 assert.equal(h1BodyPattern(five,"HAUSSIÈRE"),"5 bougies");
});
test("H1 bearish model aligns upper body edges and is the bullish inverse",()=>{
 const bear=[h1bar(0,1.1000,1.1002),h1bar(1,1.1002,1.0995),h1bar(2,1.0995,1.0998),h1bar(3,1.0998,1.0996)];
 assert.equal(h1BodyPattern(bear,"BAISSIÈRE"),"4 bougies");
 assert.equal(h1BodyPattern(bear,"HAUSSIÈRE"),null);
});
test("three-timeframe strategy refuses insufficient or unclosed data",()=>{
 const short=Array.from({length:20},(_,i)=>h1bar(i,1.1+i*0.0001,1.1001+i*0.0001));
 const result=analyzeThreeTimeframes(short,short,short,short.at(-1).closeMs);
 assert.equal(result.direction,null);
 assert.match(result.reason,/insuffisant/);
});

test("Deriv M5 timer reaches zero at candle close and schedules after seven seconds",()=>{
 const boundary=Date.parse("2026-12-11T10:05:00Z");
 const atClose=m5CycleState(boundary);
 assert.equal(atClose.remainingMs,0);
 assert.equal(atClose.progressPct,100);
 assert.equal(atClose.nextScanAt,boundary+7000);
 const after=m5CycleState(boundary+1000);
 assert.equal(after.remainingMs, M5_MS-1000);
 assert.ok(after.progressPct>0 && after.progressPct<1);
});
test("Deriv M5 timer rejects an invalid server clock",()=>{
 assert.throws(()=>m5CycleState(NaN),/Horloge Deriv invalide/);
});

test("prediction lifecycle: create one next-M5 prediction and evaluate its exact candle",()=>{
 const pair={label:"EUR/USD"};
 const signal={direction:"HAUSSIÈRE",confirmationCloseMs:base+M5_MS,targetCloseMs:base+2*M5_MS,reason:"H1/M15/M5 confirmés"};
 const prediction=createPrediction(pair,signal);
 assert.equal(prediction.targetOpenMs,signal.confirmationCloseMs);
 assert.equal(prediction.targetCloseMs,signal.targetCloseMs);
 assert.equal(evaluatePrediction(prediction,[bar(base,M5_MS,1.1,1.101)]),null);
 const target=bar(signal.confirmationCloseMs,M5_MS,1.101,1.102);
 assert.deepEqual(evaluatePrediction(prediction,[target]),{status:"GAGNÉE",evaluatedAt:target.closeMs});
 assert.equal(createPrediction(pair,{...signal,direction:null}),null);
});
test("prediction lifecycle: bearish, losing, neutral and missing target outcomes",()=>{
 const pair={label:"GBP/USD"};
 const baseSignal={confirmationCloseMs:base+M5_MS,targetCloseMs:base+2*M5_MS,reason:"test"};
 const bearish=createPrediction(pair,{...baseSignal,direction:"BAISSIÈRE"});
 const down=bar(baseSignal.confirmationCloseMs,M5_MS,1.2,1.19);
 assert.equal(evaluatePrediction(bearish,[down]).status,"GAGNÉE");
 const up=bar(baseSignal.confirmationCloseMs,M5_MS,1.2,1.21);
 assert.equal(evaluatePrediction(bearish,[up]).status,"PERDUE");
 const flat=bar(baseSignal.confirmationCloseMs,M5_MS,1.2,1.2);
 assert.equal(evaluatePrediction(bearish,[flat]).status,"NEUTRE");
 const skipped=bar(baseSignal.confirmationCloseMs+M5_MS,M5_MS,1.2,1.21);
 assert.deepEqual(evaluatePrediction(bearish,[skipped]),{status:"ANNULÉE",reason:"Bougie cible absente"});
});
test("prediction lifecycle: invalid prediction and not-yet-reached target stay unresolved",()=>{
 assert.equal(evaluatePrediction(null,[]),null);
 const prediction=createPrediction({label:"USD/JPY"},{direction:"HAUSSIÈRE",confirmationCloseMs:base+M5_MS,targetCloseMs:base+2*M5_MS});
 assert.equal(evaluatePrediction(prediction,[bar(base,M5_MS,1.1,1.11)]),null);
});

test("new bullish three-candle strategy requires a visible H1 and M15 uptrend",()=>{
 const makeSeries=(count,duration,start,step)=>Array.from({length:count},(_,i)=>{
  const openMs=start+i*duration,open=1.1+i*0.00001,close=open+0.000005;
  return {openMs,closeMs:openMs+duration,open,close,high:close+0.00001,low:open-0.00001};
 });
 const m5=makeSeries(70,M5_MS,base,1),m15=makeSeries(70,M15_MS,base,1),h1=makeSeries(70,H1_MS,base,1);
 // Dernières bougies M5 : rouge petite, verte au moins 2x plus grande,
 // verte de confirmation ; bases des corps alignées.
 const start=m5.at(-3).openMs;
 m5.splice(-3,3,
  bar(start,M5_MS,1.10100,1.10098,0.00001),
  bar(start+M5_MS,M5_MS,1.10098,1.10104,0.00001),
  bar(start+2*M5_MS,M5_MS,1.10104,1.10106,0.00001)
 );
 const now=Math.max(m5.at(-1).closeMs,m15.at(-1).closeMs,h1.at(-1).closeMs);
 const failed=analyzeBullishThreeCandleResult(m5,m15,h1,now);
 assert.equal(failed.direction,null);
 assert.match(failed.reason,/RSI bleu|MACD rouge/);
 const bearishH1=h1.slice();
 bearishH1.splice(-3,
  3,
  bar(bearishH1.at(-3).openMs,H1_MS,1.1010,1.1011),
  bar(bearishH1.at(-2).openMs,H1_MS,1.1011,1.1010),
  bar(bearishH1.at(-1).openMs,H1_MS,1.1010,1.1009)
 );
 const trendFailed=analyzeBullishThreeCandleResult(m5,m15,bearishH1,now);
 assert.equal(trendFailed.direction,null);
 assert.match(trendFailed.reason,/H1 non clairement haussière/);
});
test("new strategy prediction is tagged separately and evaluates the fourth M5 candle only",()=>{
 const signal={direction:"HAUSSIÈRE",strategy:"PULLBACK_3_BOUGIES",confirmationCloseMs:base+3*M5_MS,targetCloseMs:base+4*M5_MS};
 const prediction=createPrediction({label:"EUR/USD"},signal);
 assert.equal(prediction.strategy,"PULLBACK_3_BOUGIES");
 assert.equal(prediction.targetOpenMs,base+3*M5_MS);
 const result=bar(base+3*M5_MS,M5_MS,1.1000,1.1002);
 assert.equal(evaluatePrediction(prediction,[result]).status,"GAGNÉE");
 const ordinary=createPrediction({label:"EUR/USD"},{...signal,strategy:"PRINCIPALE"});
 assert.notEqual(prediction.id,ordinary.id);
});
