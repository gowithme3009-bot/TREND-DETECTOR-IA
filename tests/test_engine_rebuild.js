import test from "node:test";
import assert from "node:assert/strict";
import {normalizeClosedBars,candlePattern,M5_MS,normalizedParallel} from "../engine.js";

const base=Date.parse("2026-12-10T10:00:00Z");
function bar(openMs,duration,open,close,wick=0.01){
 return {isOpen:false,openTime:new Date(openMs).toISOString(),time:new Date(openMs).toISOString(),openMs,closeMs:openMs+duration,open,close,high:Math.max(open,close)+wick,low:Math.min(open,close)-wick};
}
function bullish(start,step){
 return [bar(start,step,1.1050,1.1048,0.02),bar(start+step,step,1.1048,1.1051,0.03),bar(start+2*step,step,1.1051,1.1052,0.08)];
}
test("closed candles ignore open bars and reject malformed closed bars",()=>{
 const raw=[...bullish(base,M5_MS),{...bar(base+3*M5_MS,M5_MS,1.1,1.2),isOpen:true}];
 assert.equal(normalizeClosedBars(raw,M5_MS,base+4*M5_MS).length,3);
 assert.throws(()=>normalizeClosedBars([{...bar(base,M5_MS,1.1,1.2),high:1.0}],M5_MS,base+M5_MS),/invalide/);
});
test("epoch candles are kept only after their full period closes",()=>{
 const raw=[
  {epoch:Math.floor(base/1000),open:1.1,high:1.2,low:1.0,close:1.15},
  {epoch:Math.floor((base+M5_MS)/1000),open:1.15,high:1.2,low:1.1,close:1.16}
 ];
 assert.equal(normalizeClosedBars(raw,M5_MS,base+2*M5_MS).length,2);
});
test("M5 bullish and bearish candle patterns use bodies only",()=>{
 assert.equal(candlePattern(bullish(base,M5_MS),"HAUSSIÈRE",M5_MS).ok,true);
 const bear=[bar(base,M5_MS,1.1050,1.1052,0.04),bar(base+M5_MS,M5_MS,1.1052,1.1049,0.04),bar(base+2*M5_MS,M5_MS,1.1049,1.1048,0.09)];
 assert.equal(candlePattern(bear,"BAISSIÈRE",M5_MS).ok,true);
});
test("second body must be larger than first, without an arbitrary x2 requirement",()=>{
 const pattern=bullish(base,M5_MS);
 assert.equal(candlePattern(pattern,"HAUSSIÈRE",M5_MS).ok,true);
 const equal=[bar(base,M5_MS,1.1050,1.1048),bar(base+M5_MS,M5_MS,1.1048,1.1050),bar(base+2*M5_MS,M5_MS,1.1050,1.1051)];
 assert.equal(candlePattern(equal,"HAUSSIÈRE",M5_MS).ok,false);
});
test("RSI/MACD parallelism uses 20 valid points, same direction and 35 percent tolerance",()=>{
 const rising=Array.from({length:20},(_,i)=>i),falling=Array.from({length:20},(_,i)=>20-i);
 const weak=Array.from({length:20},(_,i)=>i%2?0.01:0);
 assert.equal(normalizedParallel(rising,rising,"HAUSSIÈRE"),true);
 assert.equal(normalizedParallel(falling,falling,"BAISSIÈRE"),true);
 assert.equal(normalizedParallel(rising,falling,"HAUSSIÈRE"),false);
 assert.equal(normalizedParallel(weak,weak,"HAUSSIÈRE"),false);
 assert.equal(normalizedParallel(rising.slice(1),rising.slice(1),"HAUSSIÈRE"),false);
});
test("strong parallel slopes are required in the signal direction",()=>{
 const rising=Array.from({length:20},(_,i)=>i);
 const falling=Array.from({length:20},(_,i)=>20-i);
 const shallow=Array.from({length:20},(_,i)=>i*0.001);
 assert.equal(normalizedParallel(rising,rising,"HAUSSIÈRE"),true);
 assert.equal(normalizedParallel(falling,falling,"BAISSIÈRE"),true);
 assert.equal(normalizedParallel(rising,falling,"HAUSSIÈRE"),false);
 assert.equal(normalizedParallel(shallow,shallow,"HAUSSIÈRE"),false);
});
test("MACD strength is measured in pips per candle, RSI in points per candle",()=>{
 const macdTrend=Array.from({length:20},(_,i)=>i*0.00001);
 const rsiTrend=Array.from({length:20},(_,i)=>i*0.1);
 const tooShallowMacd=Array.from({length:20},(_,i)=>i*0.000001);
 assert.equal(normalizedParallel(macdTrend,rsiTrend,"HAUSSIÈRE",10000),true);
 assert.equal(normalizedParallel(tooShallowMacd,rsiTrend,"HAUSSIÈRE",10000),false);
});
