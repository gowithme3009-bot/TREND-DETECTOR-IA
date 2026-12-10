import test from "node:test";
import assert from "node:assert/strict";
import {normalizeClosedBars,candlePattern,analyzePair,M5_MS,M15_MS,normalizedParallel} from "../engine.js";

const base=Date.parse("2026-12-10T10:00:00Z");
function bar(openMs,duration,open,close,wick=0.01){
  return {isOpen:false,openTime:new Date(openMs).toISOString(),openMs,closeMs:openMs+duration,open,close,high:Math.max(open,close)+wick,low:Math.min(open,close)-wick};
}
function bullish(start,step){
  return [bar(start,step,1.1050,1.1048,0.02),bar(start+step,step,1.1048,1.1051,0.03),bar(start+2*step,step,1.1051,1.1052,0.08)];
}
test("closed candles: ignores open candle and rejects malformed closed candle",()=>{
  const raw=[...bullish(base,M5_MS),{...bar(base+3*M5_MS,M5_MS,1.1,1.2),isOpen:true}];
  assert.equal(normalizeClosedBars(raw,M5_MS,base+4*M5_MS).length,3);
  assert.throws(()=>normalizeClosedBars([{...bar(base,M5_MS,1.1,1.2),high:1.0}],M5_MS,base+M5_MS),/invalide/);
});
test("epoch candles are retained only after their full period closes",()=>{
  const raw=[
    {epoch:Math.floor(base/1000),open:1.1,high:1.2,low:1.0,close:1.15},
    {epoch:Math.floor((base+M5_MS)/1000),open:1.15,high:1.2,low:1.1,close:1.16}
  ];
  assert.equal(normalizeClosedBars(raw,M5_MS,base+2*M5_MS).length,2);
});
test("M5 bullish and bearish patterns use only candle bodies",()=>{
  assert.equal(candlePattern(bullish(base,M5_MS),"HAUSSIÈRE",M5_MS).ok,true);
  const bear=[bar(base,M5_MS,1.1050,1.1052,0.04),bar(base+M5_MS,M5_MS,1.1052,1.1049,0.04),bar(base+2*M5_MS,M5_MS,1.1049,1.1048,0.09)];
  assert.equal(candlePattern(bear,"BAISSIÈRE",M5_MS).ok,true);
});
test("second M5 body must be strictly larger, not twice as large",()=>{
  const pattern=bullish(base,M5_MS);
  assert.equal(candlePattern(pattern,"HAUSSIÈRE",M5_MS).ok,true);
  const equal=[bar(base,M5_MS,1.1050,1.1048),bar(base+M5_MS,M5_MS,1.1048,1.1050),bar(base+2*M5_MS,M5_MS,1.1050,1.1051)];
  assert.equal(candlePattern(equal,"HAUSSIÈRE",M5_MS).ok,false);
});
test("RSI and MACD require 20 valid points, same direction, parallel and strong slopes",()=>{
  const rising=Array.from({length:20},(_,i)=>i);
  const falling=Array.from({length:20},(_,i)=>20-i);
  const weak=Array.from({length:20},(_,i)=>i%2?0.01:0);
  assert.equal(normalizedParallel(rising,rising,"HAUSSIÈRE"),true);
  assert.equal(normalizedParallel(falling,falling,"BAISSIÈRE"),true);
  assert.equal(normalizedParallel(rising,falling,"HAUSSIÈRE"),false);
  assert.equal(normalizedParallel(weak,weak,"HAUSSIÈRE"),false);
  assert.equal(normalizedParallel(rising.slice(1),rising.slice(1),"HAUSSIÈRE"),false);
});
test("M15 must be fresh and cannot use a future candle",()=>{
  const m5=bullish(base+2*M15_MS,M5_MS);
  const oldM15=Array.from({length:50},(_,i)=>bar(m5[2].closeMs-65*M15_MS+i*M15_MS,M15_MS,1.1+i*0.00001,1.10001+i*0.00001));
  const stale=analyzePair(m5,oldM15,m5[2].closeMs);
  assert.match(stale.reason,/périmée/);
  const future=oldM15.map(item=>({...item}));
  future[49]=bar(m5[2].closeMs+1,M15_MS,1.1,1.1001);
  assert.match(analyzePair(m5,future,m5[2].closeMs).reason,/postérieure/);
});
test("M5 confirmation waits for the third candle close",()=>{
  const m5=bullish(base+2*M15_MS,M5_MS);
  const m15=Array.from({length:50},(_,i)=>bar(base+i*M15_MS,M15_MS,1.1+i*0.00001,1.10001+i*0.00001));
  const result=analyzePair(m5,m15,m5[2].closeMs-1);
  assert.equal(result.direction,null);
  assert.match(result.reason,/pas clôturée/);
});
