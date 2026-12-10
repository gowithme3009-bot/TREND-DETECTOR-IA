// Moteur TREND-DETECTOR-IA — confirmation M5 + filtre de tendance M15.
export const PAIRS=Object.freeze([
 {label:"EUR/USD",symbol:"EURUSD"},{label:"GBP/USD",symbol:"GBPUSD"},{label:"USD/JPY",symbol:"USDJPY"},
 {label:"AUD/USD",symbol:"AUDUSD"},{label:"USD/CHF",symbol:"USDCHF"},{label:"USD/CAD",symbol:"USDCAD"},{label:"NZD/USD",symbol:"NZDUSD"}
]);
export const M5_MS=300000;
export const M15_MS=900000;
const WINDOW=20;
const MIN_NORMALIZED_SLOPE=0.05;

export function timestampMs(value){
 if(typeof value==="number"&&Number.isFinite(value)){
  if(Math.abs(value)>=1e12&&Math.abs(value)<1e14)return Math.trunc(value);
  if(Math.abs(value)>=1e9&&Math.abs(value)<1e11)return Math.trunc(value*1000);
  return null;
 }
 if(typeof value!=="string"||!value.trim())return null;
 const raw=value.trim();
 if(/^\d{10}(?:\.\d+)?$/.test(raw))return Math.trunc(Number(raw)*1000);
 if(/^\d{13}$/.test(raw))return Number(raw);
 if(!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw))return null;
 const parsed=Date.parse(raw);
 return Number.isFinite(parsed)?parsed:null;
}
export function normalizeClosedBars(raw,intervalMs,now=Date.now()){
 if(!Array.isArray(raw))throw new Error("Réponse OHLC invalide");
 const bars=[];
 for(const item of raw){
  if(!item||typeof item!=="object"||Array.isArray(item))throw new Error("Bougie invalide");
  if(item.isOpen===true)continue;
  const openMs=timestampMs(item.openTime??item.time??item.epoch);
  const open=Number(item.open),high=Number(item.high),low=Number(item.low),close=Number(item.close);
  if(openMs===null||![open,high,low,close].every(Number.isFinite)||open<=0||high<=0||low<=0||close<=0||
     high<Math.max(open,close,low)||low>Math.min(open,close,high))throw new Error("Bougie clôturée invalide — signal suspendu");
  if(openMs+intervalMs>now)continue;
  bars.push({time:new Date(openMs).toISOString(),openMs,closeMs:openMs+intervalMs,open,high,low,close});
 }
 bars.sort((a,b)=>a.openMs-b.openMs);
 for(let i=1;i<bars.length;i++)if(bars[i].openMs===bars[i-1].openMs)throw new Error("Bougies dupliquées");
 return bars;
}
export function validateLastConsecutive(bars,intervalMs,count=3){
 if(!Array.isArray(bars)||bars.length<count)throw new Error("Historique insuffisant");
 const tail=bars.slice(-count);
 for(let i=1;i<tail.length;i++)if(tail[i].openMs!==tail[i-1].closeMs)throw new Error("Bougies manquantes ou non consécutives");
 if(tail.some(bar=>bar.closeMs-bar.openMs!==intervalMs))throw new Error("Durée de bougie incohérente");
 return tail;
}
function bodyDirection(bar){return bar.close>bar.open?1:bar.close<bar.open?-1:0;}
export function candlePattern(bars,direction,intervalMs){
 if(!Array.isArray(bars)||bars.length!==3)return {ok:false,reason:"Trois bougies requises"};
 try{validateLastConsecutive(bars,intervalMs,3);}catch(error){return {ok:false,reason:error.message};}
 const sign=direction==="HAUSSIÈRE"?1:direction==="BAISSIÈRE"?-1:0;
 if(!sign)return {ok:false,reason:"Direction invalide"};
 const [one,two,three]=bars;
 const d1=bodyDirection(one),d2=bodyDirection(two),d3=bodyDirection(three);
 const size1=Math.abs(one.close-one.open),size2=Math.abs(two.close-two.open);
 if(d1!==-sign||d2!==sign||d3!==sign||size1<=0||size2<=size1)
  return {ok:false,reason:"Séquence ou taille des corps non confirmée"};
 const edgeOne=sign===1?Math.min(one.open,one.close):Math.max(one.open,one.close);
 const edgeTwo=sign===1?Math.min(two.open,two.close):Math.max(two.open,two.close);
 if(Math.abs(edgeOne-edgeTwo)>Math.min(size1,size2)*0.15)
  return {ok:false,reason:"Bases/sommets des corps trop éloignés"};
 return {ok:true,direction,bodySizes:[size1,size2,Math.abs(three.close-three.open)]};
}
export function ema(values,period){
 const out=Array(values.length).fill(null);
 if(values.length<period)return out;
 const alpha=2/(period+1);
 let current=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
 out[period-1]=current;
 for(let i=period;i<values.length;i++){current=values[i]*alpha+current*(1-alpha);out[i]=current;}
 return out;
}
export function rsi(values,period=14){
 const out=Array(values.length).fill(null);
 if(values.length<=period)return out;
 let gain=0,loss=0;
 for(let i=1;i<=period;i++){const d=values[i]-values[i-1];gain+=Math.max(d,0);loss+=Math.max(-d,0);}
 gain/=period;loss/=period;
 out[period]=loss===0?100:100-100/(1+gain/loss);
 for(let i=period+1;i<values.length;i++){
  const d=values[i]-values[i-1];gain=(gain*(period-1)+Math.max(d,0))/period;loss=(loss*(period-1)+Math.max(-d,0))/period;
  out[i]=loss===0?100:100-100/(1+gain/loss);
 }
 return out;
}
export function macd(values){
 const fast=ema(values,12),slow=ema(values,26);
 return values.map((_,i)=>fast[i]===null||slow[i]===null?null:fast[i]-slow[i]);
}
function slope(series){
 const n=series.length,mx=(n-1)/2,my=series.reduce((a,b)=>a+b,0)/n;
 let num=0,den=0;
 for(let i=0;i<n;i++){num+=(i-mx)*(series[i]-my);den+=(i-mx)**2;}
 return den?num/den:0;
}
export function normalizedParallel(macdValues,rsiValues,direction,macdPipFactor=1,minSlope=MIN_NORMALIZED_SLOPE){
 const values=macdValues.map((m,i)=>({m:Number(m),r:Number(rsiValues[i])}))
  .filter(p=>Number.isFinite(p.m)&&Number.isFinite(p.r)).slice(-WINDOW);
 if(values.length!==WINDOW||!Number.isFinite(macdPipFactor)||macdPipFactor<=0)return false;
 const normalize=key=>{
  const a=values.map(p=>p[key]),mean=a.reduce((x,y)=>x+y,0)/a.length;
  const sd=Math.sqrt(a.reduce((x,y)=>x+(y-mean)**2,0)/a.length);
  return sd>1e-12?a.map(v=>(v-mean)/sd):null;
 };
 const m=normalize("m"),r=normalize("r");
 if(!m||!r)return false;
 const normalizedMacdSlope=slope(m),normalizedRsiSlope=slope(r);
 const rawMacdSlope=slope(values.map(p=>p.m))*macdPipFactor;
 const rawRsiSlope=slope(values.map(p=>p.r));
 const sign=direction==="HAUSSIÈRE"?1:direction==="BAISSIÈRE"?-1:0;
 // Le z-score sert uniquement à comparer les formes; il ne mesure pas la force.
 // La force est vérifiée séparément en pips/barre pour MACD et points RSI/barre.
 if(!sign||sign*rawMacdSlope<minSlope||sign*rawRsiSlope<minSlope)return false;
 return Math.abs(normalizedMacdSlope-normalizedRsiSlope)<=
  0.35*Math.max(Math.abs(normalizedMacdSlope),Math.abs(normalizedRsiSlope));
}
export function analyzePair(m5Bars,m15Bars,now=Date.now()){
 const none=(reason,extra={})=>({direction:null,reason,...extra});
 let m5;
 try{
  m5=validateLastConsecutive(m5Bars,M5_MS,3);
  validateLastConsecutive(m5Bars,M5_MS,45);
 }catch(error){return none("Historique M5 insuffisant ou discontinu pour RSI/MACD : "+error.message);}
 if(!Array.isArray(m15Bars)||m15Bars.length<60)return none("Historique M15 insuffisant pour calculer RSI/MACD");
 const confirmationCloseMs=m5[2].closeMs;
 if(confirmationCloseMs>now)return none("La troisième bougie M5 n'est pas clôturée");
 const bull5=candlePattern(m5,"HAUSSIÈRE",M5_MS).ok;
 const bear5=candlePattern(m5,"BAISSIÈRE",M5_MS).ok;
 if(bull5===bear5)return none("Modèle trois bougies M5 non confirmé",{confirmationCloseMs});
 const direction=bull5?"HAUSSIÈRE":"BAISSIÈRE";
 const freshM15=m15Bars.filter(bar=>Number.isFinite(bar.closeMs)&&bar.closeMs<=confirmationCloseMs);
 if(freshM15.length<60)return none("Historique M15 clôturé insuffisant",{confirmationCloseMs});
 try{validateLastConsecutive(freshM15,M15_MS,45);}
 catch(error){return none("Historique M15 insuffisant ou discontinu pour RSI/MACD : "+error.message,{confirmationCloseMs});}
 const latestM15=freshM15.at(-1);
 const m15Age=confirmationCloseMs-latestM15.closeMs;
 if(m15Age<0||m15Age>M15_MS+120000)return none("Filtre M15 périmé ou désynchronisé",{confirmationCloseMs,m15CloseMs:latestM15.closeMs});
 const m5Closes=m5Bars.filter(bar=>bar.closeMs<=confirmationCloseMs).map(bar=>bar.close);
 const m15Closes=freshM15.map(bar=>bar.close);
 const macdPipFactor=m5[2].close>=20?100:10000;
 if(!normalizedParallel(macd(m5Closes),rsi(m5Closes),direction,macdPipFactor))
  return none("Pente/parallélisme RSI bleu et MACD rouge insuffisant sur M5",{confirmationCloseMs,m15CloseMs:latestM15.closeMs});
 if(!normalizedParallel(macd(m15Closes),rsi(m15Closes),direction,macdPipFactor))
  return none("Pente/parallélisme RSI bleu et MACD rouge insuffisant sur M15",{confirmationCloseMs,m15CloseMs:latestM15.closeMs});
 return {
  direction,reason:"Trois bougies M5 confirmées · tendance RSI/MACD forte et parallèle sur M5 et M15 · données clôturées",
  targetCloseMs:m5[2].closeMs+M5_MS,confirmationCloseMs,m15CloseMs:latestM15.closeMs,
  m5:m5.map(bar=>({time:bar.time,open:bar.open,close:bar.close}))
 };
}
