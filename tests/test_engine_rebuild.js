import test from "node:test";
import assert from "node:assert/strict";
import {normalizeClosedBars,candlePattern,analyzePair,M5_MS,M15_MS,normalizedParallel,findM15Pattern} from "../engine.js";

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
test("M15 uses the same three-candle model and exact M5 candle-2 / M15 candle-3 close sync",()=>{
 const m5=bullish(base+20*60*1000,M5_MS);
 const m15=bullish(base-15*60*1000,M15_MS);
 assert.equal(m5[1].closeMs,m15[2].closeMs);
 assert.equal(findM15Pattern(m15,m5[1].closeMs).length,3);
 const result=analyzePair(m5,m15,m5[2].closeMs);
 assert.match(result.reason,/Parallélisme RSI bleu/);
 const shifted=bullish(base-15*60*1000+1000,M15_MS);
 assert.match(analyzePair(m5,shifted,m5[2].closeMs).reason,/Synchronisation refusée/);
});
test("M15 candle pattern must match M5 direction",()=>{
 const m5=bullish(base+20*60*1000,M5_MS);
 const m15Bear=[bar(base-15*60*1000,M15_MS,1.1050,1.1052),bar(base,M15_MS,1.1052,1.1049),bar(base+15*60*1000,M15_MS,1.1049,1.1048)];
 const result=analyzePair(m5,m15Bear,m5[2].closeMs);
 assert.match(result.reason,/même sens/);
});
test("prediction waits for the third M5 candle close",()=>{
 const m5=bullish(base+20*60*1000,M5_MS),m15=bullish(base-15*60*1000,M15_MS);
 const result=analyzePair(m5,m15,m5[2].closeMs-1);
 assert.equal(result.direction,null);
 assert.match(result.reason,/pas clôturée/);
});
