// Détecteur indépendant de balayage de liquidité sur bougies M5 clôturées.
export function detectLiquiditySweep(bars, lookback = 20) {
  const neutral = (reason = "Aucun balayage confirmé sur la dernière clôture M5.") => ({ status: "NEUTRE", direction: null, reason });
  if (!Array.isArray(bars) || bars.length < lookback + 15) return neutral("Historique M5 insuffisant pour comparer les 20 bougies précédentes.");
  const last = bars.at(-1), previous = bars.slice(-(lookback + 1), -1);
  if (!last || previous.length !== lookback || !Number.isFinite(last.closeMs) || previous.at(-1).closeMs !== last.openMs) return neutral("Clôtures M5 manquantes ou non consécutives.");
  if (![last.open,last.high,last.low,last.close,...previous.flatMap(b=>[b.high,b.low])].every(Number.isFinite)) return neutral("Données OHLC invalides.");
  const support=Math.min(...previous.map(b=>b.low)), resistance=Math.max(...previous.map(b=>b.high));
  const recent=bars.slice(-15), ranges=recent.map((b,i)=>{const pc=i?recent[i-1].close:b.open;return Math.max(b.high-b.low,Math.abs(b.high-pc),Math.abs(b.low-pc));});
  const atr=ranges.reduce((a,b)=>a+b,0)/ranges.length, threshold=Math.max(atr*0.05,Math.abs(last.close)*0.000001);
  const sweptLow=last.low<support-threshold, sweptHigh=last.high>resistance+threshold;
  if(sweptLow&&last.close>support&&last.close>last.open) return {status:"CONFIRMÉ",direction:"HAUSSIÈRE",level:support,closeMs:last.closeMs,reason:"Le creux des 20 bougies précédentes a été dépassé, puis le cours a clôturé au-dessus du niveau avec un corps haussier."};
  if(sweptHigh&&last.close<resistance&&last.close<last.open) return {status:"CONFIRMÉ",direction:"BAISSIÈRE",level:resistance,closeMs:last.closeMs,reason:"Le sommet des 20 bougies précédentes a été dépassé, puis le cours a clôturé sous le niveau avec un corps baissier."};
  if(sweptLow||sweptHigh) return {status:"ATTENTION",direction:null,closeMs:last.closeMs,reason:sweptLow?"Dépassement sous le support sans réintégration haussière confirmée.":"Dépassement au-dessus de la résistance sans réintégration baissière confirmée."};
  return neutral();
}
