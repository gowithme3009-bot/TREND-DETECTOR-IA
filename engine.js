// Moteur neuf TREND-DETECTOR-IA — aucune dépendance à l'ancien app.js.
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
    // BiQuote renvoie des bougies brutes avec epoch (secondes) et sans isOpen.
    // Une bougie n'est retenue que si le fournisseur ne la marque pas ouverte
    // et si sa période complète est terminée selon l'horloge UTC.
    if (item.isOpen === true) continue;
    const openMs = timestampMs(item.openTime ?? item.time ?? item.epoch);
    const open = Number(item.open), high = Number(item.high), low = Number(item.low), close = Number(item.close);
    if (openMs === null || ![open, high, low, close].every(Number.isFinite) ||
        open <= 0 || high <= 0 || low <= 0 || close <= 0 ||
        high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
      throw new Error("Bougie clôturée invalide — signal suspendu");
    }
    if (openMs + intervalMs > now) continue;
    bars.push({ time: new Date(openMs).toISOString(), openMs, closeMs: openMs + intervalMs, open, high, low, close });
  }
  bars.sort((a, b) => a.openMs - b.openMs);
  for (let i = 1; i < bars.length; i++) {
    if (bars[i].openMs === bars[i - 1].openMs) throw new Error("Bougies dupliquées");
  }
  return bars;
}
export function validateLastConsecutive(bars, intervalMs, count = 3) {
  if (!Array.isArray(bars) || bars.length < count) throw new Error("Historique insuffisant");
  const tail = bars.slice(-count);
  for (let i = 1; i < tail.length; i++) {
    if (tail[i].openMs !== tail[i - 1].closeMs) throw new Error("Bougies manquantes ou non consécutives");
  }
  if (tail.some(bar => bar.closeMs - bar.openMs !== intervalMs)) throw new Error("Durée de bougie incohérente");
  return tail;
}

// L'historique d'indicateurs peut traverser une fermeture de marché ou une
// interruption ancienne : on utilise les vraies bougies clôturées disponibles.
// Seules les trois dernières doivent être strictement consécutives pour
// autoriser la détection immédiate. Aucune bougie n'est créée ou interpolée.
export function validateIndicatorHistory(bars, intervalMs, minimum = 60) {
  if (!Array.isArray(bars) || bars.length < minimum) {
    throw new Error("Historique clôturé insuffisant (" + (Array.isArray(bars) ? bars.length : 0) + "/" + minimum + " bougies réelles)");
  }
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    if (!Number.isFinite(bar.openMs) || !Number.isFinite(bar.closeMs) ||
        bar.closeMs - bar.openMs !== intervalMs) {
      throw new Error("Durée ou horodatage de bougie incohérent");
    }
    if (i && bar.openMs <= bars[i - 1].openMs) {
      throw new Error("Bougies Deriv dupliquées ou désordonnées");
    }
  }
  validateLastConsecutive(bars, intervalMs, 3);
  return bars;
}
function bodyDirection(bar) {
  return bar.close > bar.open ? 1 : bar.close < bar.open ? -1 : 0;
}
export function candlePattern(bars, direction, intervalMs) {
  if (!Array.isArray(bars) || bars.length !== 3) return { ok: false, reason: "Trois bougies requises" };
  try { validateLastConsecutive(bars, intervalMs, 3); } catch (error) { return { ok: false, reason: error.message }; }
  const sign = direction === "HAUSSIÈRE" ? 1 : direction === "BAISSIÈRE" ? -1 : 0;
  if (!sign) return { ok: false, reason: "Direction invalide" };
  const [one, two, three] = bars;
  const d1 = bodyDirection(one), d2 = bodyDirection(two), d3 = bodyDirection(three);
  const size1 = Math.abs(one.close - one.open), size2 = Math.abs(two.close - two.open);
  if (d1 !== -sign || d2 !== sign || d3 !== sign || size1 <= 0 || size2 < size1 * 2) {
    return { ok: false, reason: "Direction ou ratio des corps non confirmé" };
  }
  // Alignement des bases (hausse) ou des sommets (baisse) : les mèches ne sont jamais lues.
  const edgeOne = sign === 1 ? Math.min(one.open, one.close) : Math.max(one.open, one.close);
  const edgeTwo = sign === 1 ? Math.min(two.open, two.close) : Math.max(two.open, two.close);
  const alignmentTolerance = Math.min(size1, size2) * 0.15;
  if (Math.abs(edgeOne - edgeTwo) > alignmentTolerance) {
    return { ok: false, reason: "Bases/sommets des corps trop éloignés" };
  }
  return { ok: true, direction, bodySizes: [size1, size2, Math.abs(three.close - three.open)] };
}
export function findM15Pattern(m15Bars, targetCloseMs) {
  const index = m15Bars.findIndex(bar => bar.closeMs === targetCloseMs);
  if (index < 2) return null;
  const pattern = m15Bars.slice(index - 2, index + 1);
  try { validateLastConsecutive(pattern, M15_MS, 3); } catch { return null; }
  return pattern;
}
export function ema(values, period) {
  const out = Array(values.length).fill(null);
  if (values.length < period) return out;
  const alpha = 2 / (period + 1);
  let current = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period - 1] = current;
  for (let i = period; i < values.length; i++) {
    current = values[i] * alpha + current * (1 - alpha);
    out[i] = current;
  }
  return out;
}
export function rsi(values, period = 14) {
  const out = Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = values[i] - values[i - 1];
    gain += Math.max(delta, 0); loss += Math.max(-delta, 0);
  }
  gain /= period; loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < values.length; i++) {
    const delta = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(delta, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-delta, 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}
export function macd(values) {
  const fast = ema(values, 12), slow = ema(values, 26);
  const line = values.map((_, i) => fast[i] === null || slow[i] === null ? null : fast[i] - slow[i]);
  const first = line.findIndex(Number.isFinite);
  const signal = Array(values.length).fill(null);
  if (first >= 0) {
    const calculated = ema(line.slice(first), 9);
    calculated.forEach((value, index) => { signal[first + index] = value; });
  }
  return line;
}
export function normalizedParallel(macdValues, rsiValues, direction) {
  const values = macdValues.map((m, i) => ({ m: Number(m), r: Number(rsiValues[i]) }))
    .filter(point => Number.isFinite(point.m) && Number.isFinite(point.r)).slice(-20);
  if (values.length !== 20) return false;
  const sign = direction === "HAUSSIÈRE" ? 1 : direction === "BAISSIÈRE" ? -1 : 0;
  if (!sign) return false;
  const normalize = key => {
    const list = values.map(point => point[key]);
    const mean = list.reduce((a, b) => a + b, 0) / list.length;
    const sd = Math.sqrt(list.reduce((a, b) => a + (b - mean) ** 2, 0) / list.length);
    return sd > 1e-12 ? list.map(value => (value - mean) / sd) : null;
  };
  const m = normalize("m"), r = normalize("r");
  if (!m || !r) return false;
  // Compare les pentes de régression sur les 20 points normalisés,
  // et non seulement les deux dernières variations.
  const regressionSlope = series => {
    const n = series.length;
    const meanX = (n - 1) / 2;
    const meanY = series.reduce((sum, value) => sum + value, 0) / n;
    let numerator = 0, denominator = 0;
    for (let i = 0; i < n; i++) {
      numerator += (i - meanX) * (series[i] - meanY);
      denominator += (i - meanX) ** 2;
    }
    return denominator > 0 ? numerator / denominator : 0;
  };
  const ms = regressionSlope(m), rs = regressionSlope(r);
  if (sign * ms <= 0 || sign * rs <= 0) return false;
  return Math.abs(ms - rs) <= 0.35 * Math.max(Math.abs(ms), Math.abs(rs));
}
export function analyzePair(m5Bars, m15Bars, now = Date.now()) {
  const none = (reason, extra = {}) => ({ direction: null, reason, ...extra });
  let m5, m15;
  try {
    m5 = validateLastConsecutive(m5Bars, M5_MS, 3);
    m15 = m15Bars;
    if (!Array.isArray(m15) || m15.length < 3) return none("Historique M15 insuffisant");
  } catch (error) { return none(error.message); }
  if (m5[2].closeMs > now) return none("La troisième bougie M5 n'est pas clôturée");
  const target = m5[1].closeMs;
  if (m5[2].openMs !== target) return none("La troisième bougie M5 ne suit pas la deuxième");
  const m15Pattern = findM15Pattern(m15, target);
  if (!m15Pattern) {
    const closes = m15.map(bar => bar.closeMs).filter(Number.isFinite);
    const nearest = closes.length ? closes.reduce((best, stamp) => Math.abs(stamp - target) < Math.abs(best - target) ? stamp : best, closes[0]) : null;
    const delta = nearest === null ? "indisponible" : ((nearest - target) / 1000).toFixed(3) + " s";
    const detail = nearest === null ? "aucune clôture M15 exploitable" : "clôture M15 la plus proche " + new Date(nearest).toISOString() + " · écart " + delta;
    return none("Synchronisation refusée · cible M5 bougie 2 " + new Date(target).toISOString() + " · " + detail, { targetCloseMs: target });
  }
  const bullish5 = candlePattern(m5, "HAUSSIÈRE", M5_MS).ok;
  const bearish5 = candlePattern(m5, "BAISSIÈRE", M5_MS).ok;
  const bullish15 = candlePattern(m15Pattern, "HAUSSIÈRE", M15_MS).ok;
  const bearish15 = candlePattern(m15Pattern, "BAISSIÈRE", M15_MS).ok;
  const bullish = bullish5 && bullish15, bearish = bearish5 && bearish15;
  if (bullish === bearish) return none(
    "Modèle non confirmé · M5 haussier=" + bullish5 + " baissier=" + bearish5
    + " · M15 haussier=" + bullish15 + " baissier=" + bearish15,
    { targetCloseMs: target, confirmationCloseMs: m5[2].closeMs }
  );
  const direction = bullish ? "HAUSSIÈRE" : "BAISSIÈRE";
  const closes = m5Bars.map(bar => bar.close);
  const r = rsi(closes), m = macd(closes);
  const alignedM = m.slice(-20), alignedR = r.slice(-20);
  if (!normalizedParallel(alignedM, alignedR, direction)) {
    return none("Parallélisme RSI bleu / MACD rouge non confirmé", { targetCloseMs: target, confirmationCloseMs: m5[2].closeMs });
  }
  return {
    direction, reason: "M5 et M15 confirmés · synchronisation exacte · parallélisme RSI/MACD confirmé",
    targetCloseMs: target, confirmationCloseMs: m5[2].closeMs,
    m5: m5.map(bar => ({ time: bar.time, open: bar.open, close: bar.close })),
    m15: m15Pattern.map(bar => ({ time: bar.time, open: bar.open, close: bar.close }))
  };
}


export const H1_MS = 3600000;
function slope(series, window = 5) {
  const values = series.slice(-20).map(Number);
  if (values.length !== 20 || values.some(v => !Number.isFinite(v))) return null;
  const mean = values.reduce((a,b)=>a+b,0)/values.length;
  const sd = Math.sqrt(values.reduce((s,v)=>s+(v-mean)**2,0)/values.length);
  if (sd < 1e-12) return null;
  const normalized = values.map(v=>(v-mean)/sd).slice(-window);
  const n=normalized.length, mx=(n-1)/2, my=normalized.reduce((a,b)=>a+b,0)/n;
  let num=0,den=0;
  for(let i=0;i<n;i++){num+=(i-mx)*(normalized[i]-my);den+=(i-mx)**2;}
  return den ? num/den : null;
}
export function rsiMacdDirection(bars, direction) {
  if (!Array.isArray(bars) || bars.length < 60) return false;
  const closes=bars.slice(-60).map(b=>b.close), rv=rsi(closes,14), mv=macd(closes);
  const rs=slope(rv.filter(Number.isFinite)), ms=slope(mv.filter(Number.isFinite));
  const sign=direction==="HAUSSIÈRE"?1:direction==="BAISSIÈRE"?-1:0;
  return !!sign && rs!==null && ms!==null && sign*rs>0 && sign*ms>0 && Math.abs(rs)>Math.abs(ms);
}
export function h1BodyPattern(bars, direction) {
  const sign=direction==="HAUSSIÈRE"?1:-1;
  const test=(seq,five)=>{
    const [a,b,c,d,e]=seq;
    const body=x=>Math.abs(x.close-x.open);
    const dir=x=>bodyDirection(x);
    if(dir(a)!==-sign || dir(b)!==sign || body(a)<=0 || body(b)<=body(a)) return false;
    const edge=x=>sign===1?Math.min(x.open,x.close):Math.max(x.open,x.close);
    if(Math.abs(edge(a)-edge(b))>Math.min(body(a),body(b))*0.15) return false;
    if(five) return dir(d)===-sign && dir(e)===sign;
    return dir(d)===sign;
  };
  const last5=bars.slice(-5), last4=bars.slice(-4);
  if(last5.length===5 && last5.every((b,i)=>i===0||b.openMs===last5[i-1].closeMs) && test(last5,true)) return "5 bougies";
  if(last4.length===4 && last4.every((b,i)=>i===0||b.openMs===last4[i-1].closeMs) && test(last4,false)) return "4 bougies";
  return null;
}
function majorityDirection(bars,direction) {
  if(!Array.isArray(bars)||bars.length<3) return false;
  const tail=bars.slice(-3);
  try { validateLastConsecutive(tail,tail[0].closeMs-tail[0].openMs,3); } catch { return false; }
  const sign=direction==="HAUSSIÈRE"?1:-1;
  return tail.filter(b=>bodyDirection(b)===sign).length>=2;
}
export function analyzeThreeTimeframes(m5,m15,h1,now=Date.now()) {
  const none=(reason,extra={})=>({direction:null,reason,...extra});
  for(const [bars,duration,label] of [[m5,M5_MS,"M5"],[m15,M15_MS,"M15"],[h1,H1_MS,"H1"]]){
    if(!Array.isArray(bars)||bars.length<60) return none("Historique "+label+" insuffisant ("+(Array.isArray(bars)?bars.length:0)+"/60 bougies)");
    try { validateLastConsecutive(bars,duration,3); } catch(e) { return none(label+" : "+e.message); }
    if(bars.at(-1).closeMs>now) return none(label+" : dernière bougie non clôturée");
  }
  const last=m5.at(-1), targetCloseMs=last.closeMs, targetOpenMs=targetCloseMs;
  const diagnostics=[];
  for(const direction of ["HAUSSIÈRE","BAISSIÈRE"]){
    const failures=[];
    const pattern=h1BodyPattern(h1,direction);
    if(!pattern) failures.push("modèle de corps H1 absent (4/5 bougies)");
    else failures.push("modèle H1 "+pattern+" validé");
    const m15ok=majorityDirection(m15,direction);
    if(!m15ok) failures.push("majorité M15 absente (moins de 2 corps sur 3)");
    else failures.push("majorité M15 validée");
    const m5ok=majorityDirection(m5,direction);
    if(!m5ok) failures.push("majorité M5 absente (moins de 2 corps sur 3)");
    else failures.push("majorité M5 validée");
    for(const [bars,label] of [[h1,"H1"],[m15,"M15"],[m5,"M5"]]){
      if(!rsiMacdDirection(bars,direction)) failures.push("pentes RSI bleu / MACD rouge non conformes sur "+label);
      else failures.push("pentes RSI/MACD conformes sur "+label);
    }
    if(pattern&&m15ok&&m5ok&&["H1","M15","M5"].every(label=>rsiMacdDirection(({H1:h1,M15:m15,M5:m5})[label],direction))){
      return {direction,reason:"H1 "+pattern+" validé · majorité M15/M5 validée · RSI plus pentu que MACD sur H1/M15/M5",confirmationCloseMs:targetCloseMs,targetCloseMs:targetOpenMs+M5_MS};
    }
    diagnostics.push(direction+" : "+failures.join(" ; "));
  }
  return none(diagnostics.join(" || "), {confirmationCloseMs:targetCloseMs,targetCloseMs:targetOpenMs+M5_MS});
}


export function analyzeBullishThreeCandleResult(m5,m15,h1,now=Date.now()) {
  const none=(reason,extra={})=>({direction:null,strategy:"PULLBACK_3_BOUGIES",reason,...extra});
  for(const [bars,duration,label] of [[m5,M5_MS,"M5"],[m15,M15_MS,"M15"],[h1,H1_MS,"H1"]]){
    if(!Array.isArray(bars)||bars.length<60) return none("Historique "+label+" insuffisant");
    try { validateLastConsecutive(bars,duration,3); } catch(e) { return none(label+" : "+e.message); }
    if(bars.at(-1).closeMs>now) return none(label+" : dernière bougie non clôturée");
  }
  // La tendance de fond doit être visiblement haussière sur H1 et M15 :
  // au moins deux des trois derniers corps clôturés sont verts.
  if(!majorityDirection(h1,"HAUSSIÈRE")) return none("Tendance H1 non clairement haussière");
  if(!majorityDirection(m15,"HAUSSIÈRE")) return none("Tendance M15 non alignée à la hausse");
  const lastThree=m5.slice(-3);
  const pattern=candlePattern(lastThree,"HAUSSIÈRE",M5_MS);
  if(!pattern.ok) return none("Modèle M5 de trois bougies non confirmé · "+pattern.reason);
  // RSI bleu et MACD rouge montent ensemble ; le RSI doit avoir la pente
  // normalisée la plus forte, sur chacune des trois unités de temps.
  for(const [bars,label] of [[h1,"H1"],[m15,"M15"],[m5,"M5"]]){
    if(!rsiMacdDirection(bars,"HAUSSIÈRE")) return none("RSI bleu / MACD rouge : pente haussière ou RSI plus pentu non confirmé sur "+label);
  }
  const confirmationCloseMs=lastThree[2].closeMs;
  return {
    direction:"HAUSSIÈRE",strategy:"PULLBACK_3_BOUGIES",
    reason:"Tendance H1 et M15 haussière · modèle M5 3 bougies validé · RSI bleu monte plus fortement que MACD rouge sur H1/M15/M5",
    confirmationCloseMs,targetCloseMs:confirmationCloseMs+M5_MS,
    candleTimes:lastThree.map(bar=>bar.closeMs)
  };
}

export function createPrediction(pair, signal) {
  if (!pair?.label || !signal?.direction ||
      !Number.isFinite(signal.confirmationCloseMs) ||
      !Number.isFinite(signal.targetCloseMs)) return null;
  const strategy = signal.strategy || "PRINCIPALE";
  const id = pair.label + "|" + strategy + "|" + signal.confirmationCloseMs + "|" + signal.direction;
  return {
    id, pair: pair.label, direction: signal.direction, strategy,
    confirmationCloseMs: signal.confirmationCloseMs,
    targetOpenMs: signal.confirmationCloseMs,
    targetCloseMs: signal.targetCloseMs,
    reason: signal.reason || "", status: "EN COURS"
  };
}

// null signifie que la bougie cible n'est pas encore disponible.
export function evaluatePrediction(prediction, bars) {
  if (!prediction || !Number.isFinite(prediction.targetOpenMs) ||
      !Array.isArray(bars) || !bars.length) return null;
  const target = bars.find(bar => bar.openMs === prediction.targetOpenMs);
  if (target) {
    const delta = target.close - target.open;
    const won = prediction.direction === "HAUSSIÈRE" ? delta > 0 : delta < 0;
    const lost = prediction.direction === "HAUSSIÈRE" ? delta < 0 : delta > 0;
    return { status: won ? "GAGNÉE" : lost ? "PERDUE" : "NEUTRE", evaluatedAt: target.closeMs };
  }
  if (bars.at(-1).openMs > prediction.targetOpenMs) {
    return { status: "ANNULÉE", reason: "Bougie cible absente" };
  }
  return null;
}

export function m5CycleState(serverNow) {
  if (!Number.isFinite(serverNow)) throw new Error("Horloge Deriv invalide");
  const closeAt = Math.ceil(serverNow / M5_MS) * M5_MS;
  return { closeAt, nextScanAt: closeAt + 7000, remainingMs: closeAt - serverNow,
    progressPct: Math.min(100, Math.max(0, (serverNow - (closeAt - M5_MS)) / M5_MS * 100)) };
}
