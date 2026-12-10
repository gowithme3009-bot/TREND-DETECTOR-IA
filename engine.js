// Moteur TREND-DETECTOR-IA — règles M5 + filtre de tendance M15.
export const PAIRS = Object.freeze([
  {label:"EUR/USD",symbol:"EURUSD"},
  {label:"GBP/USD",symbol:"GBPUSD"},
  {label:"USD/JPY",symbol:"USDJPY"},
  {label:"AUD/USD",symbol:"AUDUSD"},
  {label:"USD/CHF",symbol:"USDCHF"},
  {label:"USD/CAD",symbol:"USDCAD"},
  {label:"NZD/USD",symbol:"NZDUSD"}
]);
export const M5_MS = 300000;
export const M15_MS = 900000;
const PARALLEL_WINDOW = 20;
export const MIN_NORMALIZED_SLOPE = 0.05;
const finite = value => Number.isFinite(Number(value));

export function timestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (Math.abs(value) >= 1e12 && Math.abs(value) < 1e14) return Math.trunc(value);
    if (Math.abs(value) >= 1e9 && Math.abs(value) < 1e11) return Math.trunc(value * 1000);
    return null;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  if (/^\d{10}(?:\.\d+)?$/.test(raw)) return Math.trunc(Number(raw) * 1000);
  if (/^\d{13}$/.test(raw)) return Number(raw);
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeClosedBars(raw, intervalMs, now = Date.now()) {
  if (!Array.isArray(raw)) throw new Error("Réponse OHLC invalide");
  const bars = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Bougie invalide");
    if (item.isOpen === true) continue;
    const openMs = timestampMs(item.openTime ?? item.time ?? item.epoch);
    const open = Number(item.open), high = Number(item.high), low = Number(item.low), close = Number(item.close);
    if (openMs === null || ![open, high, low, close].every(Number.isFinite) ||
        open <= 0 || high <= 0 || low <= 0 || close <= 0 ||
        high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
      throw new Error("Bougie clôturée invalide — signal suspendu");
    }
    if (openMs + intervalMs > now) continue;
    bars.push({time:new Date(openMs).toISOString(),openMs,closeMs:openMs+intervalMs,open,high,low,close});
  }
  bars.sort((a,b)=>a.openMs-b.openMs);
  for(let i=1;i<bars.length;i++) if(bars[i].openMs===bars[i-1].openMs) throw new Error("Bougies dupliquées");
  return bars;
}

export function validateLastConsecutive(bars, intervalMs, count=3) {
  if(!Array.isArray(bars)||bars.length<count) throw new Error("Historique insuffisant");
  const tail=bars.slice(-count);
  for(let i=1;i<tail.length;i++) if(tail[i].openMs!==tail[i-1].closeMs) throw new Error("Bougies manquantes ou non consécutives");
  if(tail.some(bar=>bar.closeMs-bar.openMs!==intervalMs)) throw new Error("Durée de bougie incohérente");
  return tail;
}

function bodyDirection(bar){return bar.close>bar.open?1:bar.close<bar.open?-1:0;}

export function candlePattern(bars,direction,intervalMs) {
  if(!Array.isArray(bars)||bars.length!==3) return {ok:false,reason:"Trois bougies M5 requises"};
  try{validateLastConsecutive(bars,intervalMs,3);}catch(error){return {ok:false,reason:error.message};}
  const sign=direction==="HAUSSIÈRE"?1:direction==="BAISSIÈRE"?-1:0;
  if(!sign) return {ok:false,reason:"Direction invalide"};
  const [one,two,three]=bars;
  const d1=bodyDirection(one),d2=bodyDirection(two),d3=bodyDirection(three);
  const size1=Math.abs(one.close-one.open),size2=Math.abs(two.close-two.open);
  // Bougie 1 opposée et petite; bougie 2 plus grande; bougie 3 confirme.
  // Les mèches sont volontairement ignorées.
  if(d1!==-sign||d2!==sign||d3!==sign||size1<=0||size2<=size1)
    return {ok:false,reason:"Séquence ou taille des corps non confirmée"};
  const edgeOne=sign===1?Math.min(one.open,one.close):Math.max(one.open,one.close);
  const edgeTwo=sign===1?Math.min(two.open,two.close):Math.max(two.open,two.close);
  const tolerance=Math.min(size1,size2)*0.15;
  if(Math.abs(edgeOne-edgeTwo)>tolerance) return {ok:false,reason:"Bases/sommets des corps trop éloignés"};
  return {ok:true,direction,bodySizes:[size1,size2,Math.abs(three.close-three.open)]};
}

export function ema(values,period) {
  const out=Array(values.length).fill(null);
  if(values.length<period) return out;
  const alpha=2/(period+1);
  let current=values.slice(0,period).reduce((sum,value)=>sum+value,0)/period;
  out[period-1]=current;
  for(let i=period;i<values.length;i++){current=values[i]*alpha+current*(1-alpha);out[i]=current;}
  return out;
}

export function rsi(values,period=14) {
  const out=Array(values.length).fill(null);
  if(values.length<=period) return out;
  let gain=0,loss=0;
  for(let i=1;i<=period;i++){const delta=values[i]-values[i-1];gain+=Math.max(delta,0);loss+=Math.max(-delta,0);}
  gain/=period;loss/=period;
  out[period]=loss===0?100:100-100/(1+gain/loss);
  for(let i=period+1;i<values.length;i++){
    const delta=values[i]-values[i-1];
    gain=(gain*(period-1)+Math.max(delta,0))/period;
    loss=(loss*(period-1)+Math.max(-delta,0))/period;
    out[i]=loss===0?100:100-100/(1+gain/loss);
  }
  return out;
}

export function macd(values) {
  const fast=ema(values,12),slow=ema(values,26);
  return values.map((_,i)=>fast[i]===null||slow[i]===null?null:fast[i]-slow[i]);
}

function regressionSlope(series) {
  const n=series.length,meanX=(n-1)/2,meanY=series.reduce((a,b)=>a+b,0)/n;
  let numerator=0,denominator=0;
  for(let i=0;i<n;i++){numerator+=(i-meanX)*(series[i]-meanY);denominator+=(i-meanX)**2;}
  return denominator>0?numerator/denominator:0;
}

function normalizedSlopes(macdValues,rsiValues) {
  const values=macdValues.map((m,i)=>({m:Number(m),r:Number(rsiValues[i])}))
    .filter(point=>Number.isFinite(point.m)&&Number.isFinite(point.r)).slice(-PARALLEL_WINDOW);
  if(values.length!==PARALLEL_WINDOW) return null;
  const normalize=key=>{
    const list=values.map(point=>point[key]);
    const mean=list.reduce((a,b)=>a+b,0)/list.length;
    const sd=Math.sqrt(list.reduce((a,b)=>a+(b-mean)**2,0)/list.length);
    return sd>1e-12?list.map(value=>(value-mean)/sd):null;
  };
  const m=normalize("m"),r=normalize("r");
  return m&&r?{macd:regressionSlope(m),rsi:regressionSlope(r)}:null;
}

export function normalizedParallel(macdValues,rsiValues,direction) {
  const slopes=normalizedSlopes(macdValues,rsiValues);
  const sign=direction==="HAUSSIÈRE"?1:direction==="BAISSIÈRE"?-1:0;
  if(!slopes||!sign) return false;
  const ms=slopes.macd,rs=slopes.rsi;
  if(sign*ms<MIN_NORMALIZED_SLOPE||sign*rs<MIN_NORMALIZED_SLOPE) return false;
  return Math.abs(ms-rs)<=0.35*Math.max(Math.abs(ms),Math.abs(rs));
}

function indicatorTrend(bars,direction) {
  if(!Array.isArray(bars)||bars.length<50) return false;
  try { validateLastConsecutive(bars,M15_MS,PARALLEL_WINDOW); } catch { return false; }
  const closes=bars.map(bar=>bar.close);
  return normalizedParallel(macd(closes),rsi(closes),direction);
}

export function analyzePair(m5Bars,m15Bars,now=Date.now()) {
  const none=(reason,extra={})=>({direction:null,reason,...extra});
  let m5;
  try{
    m5=validateLastConsecutive(m5Bars,M5_MS,3);
  }catch(error){return none(error.message);}
  if(!Array.isArray(m15Bars)||m15Bars.length<50) return none("Historique M15 insuffisant pour les indicateurs");
  const confirmationCloseMs=m5[2].closeMs;
  if(confirmationCloseMs>now) return none("La troisième bougie M5 n'est pas clôturée");
  const latestM15=m15Bars[m15Bars.length-1];
  if(!latestM15||latestM15.closeMs>confirmationCloseMs) return none("Donnée M15 postérieure à la confirmation M5");
  const m15Age=confirmationCloseMs-latestM15.closeMs;
  if(m15Age<0||m15Age>=M15_MS) return none("Confirmation M15 trop ancienne ou périmée");
  const bullish5=candlePattern(m5,"HAUSSIÈRE",M5_MS).ok;
  const bearish5=candlePattern(m5,"BAISSIÈRE",M5_MS).ok;
  if(bullish5===bearish5) return none("Modèle de trois bougies M5 non confirmé",{confirmationCloseMs});
  const direction=bullish5?"HAUSSIÈRE":"BAISSIÈRE";
  try { validateLastConsecutive(m5Bars,M5_MS,PARALLEL_WINDOW); }
  catch { return none("Historique M5 discontinu pour calculer les indicateurs"); }
  const closes5=m5Bars.map(bar=>bar.close);
  if(!normalizedParallel(macd(closes5),rsi(closes5),direction))
    return none("Parallélisme ou force de pente RSI/MACD M5 insuffisant",{confirmationCloseMs});
  if(!indicatorTrend(m15Bars,direction))
    return none("Filtre de tendance RSI/MACD M15 absent, faible ou opposé",{confirmationCloseMs,m15CloseMs:latestM15.closeMs});
  return {
    direction,
    reason:"Modèle M5 confirmé · RSI/MACD parallèles et suffisamment inclinés en M5 et M15 · données clôturées",
    confirmationCloseMs,
    targetCloseMs:m5[2].closeMs,
    m15CloseMs:latestM15.closeMs,
    m5:m5.map(bar=>({time:bar.time,open:bar.open,close:bar.close})),
    m15Trend:"CONFIRMÉE"
  };
}
