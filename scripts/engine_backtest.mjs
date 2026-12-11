#!/usr/bin/env node
/**
 * Backtest sans anticipation du moteur réellement appelé par laboratoire.html.
 * Chaque signal est recalculé à la clôture M5 avec les seules bougies déjà clôturées
 * sur M5, M15 et H1, puis évalué sur l'unique bougie M5 suivante.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { PAIRS, M5_MS, M15_MS, H1_MS, normalizeClosedBars, analyzeThreeTimeframes } from "../engine.js";

const COST_PIPS = 1.2;
const WARMUP = 60;

function summarize(trades) {
  const wins = trades.filter(t => t.net_pips > 0);
  const losses = trades.filter(t => t.net_pips < 0);
  const neutral = trades.filter(t => t.net_pips === 0);
  const net = trades.reduce((s,t)=>s+t.net_pips,0);
  let equity=0,peak=0,maxDrawdown=0;
  for(const trade of trades){equity+=trade.net_pips;peak=Math.max(peak,equity);maxDrawdown=Math.max(maxDrawdown,peak-equity);}
  return {
    signals:trades.length,wins:wins.length,losses:losses.length,neutral:neutral.length,
    win_rate_percent:wins.length+losses.length?Number((100*wins.length/(wins.length+losses.length)).toFixed(2)):null,
    estimated_cost_pips:Number((trades.length*COST_PIPS).toFixed(2)),
    net_pips_after_assumed_costs:Number(net.toFixed(2)),
    expectancy_net_pips_per_signal:trades.length?Number((net/trades.length).toFixed(3)):null,
    max_drawdown_net_pips:Number(maxDrawdown.toFixed(2))
  };
}
function group(trades,key){
  const map=new Map();
  for(const t of trades){const k=key(t);if(!map.has(k))map.set(k,[]);map.get(k).push(t);}
  return [...map].map(([name,items])=>({group:name,...summarize(items)}));
}
function runPair(pair,raw){
  for(const tf of ["M5","M15","H1"]) if(!Array.isArray(raw?.[tf])) throw Error("Historique "+tf+" absent");
  const now=Date.now();
  const m5=normalizeClosedBars(raw.M5,M5_MS,now);
  const m15=normalizeClosedBars(raw.M15,M15_MS,now);
  const h1=normalizeClosedBars(raw.H1,H1_MS,now);
  if(m5.length< WARMUP+2||m15.length< WARMUP||h1.length<WARMUP) throw Error("Historique insuffisant (M5="+m5.length+", M15="+m15.length+", H1="+h1.length+")");
  const trades=[];let eligible=0,signals=0;
  let i15=0,i1=0;
  for(let i=WARMUP-1;i<m5.length-1;i++){
    const closeMs=m5[i].closeMs;
    while(i15+1<m15.length&&m15[i15+1].closeMs<=closeMs)i15++;
    while(i1+1<h1.length&&h1[i1+1].closeMs<=closeMs)i1++;
    const m15Past=m15.slice(0,i15+1);
    const h1Past=h1.slice(0,i1+1);
    if(m15Past.length<WARMUP||h1Past.length<WARMUP)continue;
    eligible++;
    const signal=analyzeThreeTimeframes(m5.slice(0,i+1),m15Past,h1Past,closeMs);
    if(!signal.direction)continue;
    signals++;
    const next=m5[i+1];
    if(next.openMs!==closeMs)continue;
    const pip=pair.symbol.endsWith("JPY")?0.01:0.0001;
    const sign=signal.direction==="HAUSSIÈRE"?1:-1;
    const gross=sign*(next.close-next.open)/pip;
    const net=gross-COST_PIPS;
    trades.push({
      pair:pair.label,symbol:pair.symbol,direction:signal.direction,
      signal_time_utc:new Date(closeMs).toISOString(),
      evaluation_time_utc:new Date(next.closeMs).toISOString(),
      entry_reference:next.open,next_candle_close:next.close,
      gross_pips:Number(gross.toFixed(2)),assumed_cost_pips:COST_PIPS,
      net_pips:Number(net.toFixed(2)),result:net>0?"GAGNÉE":net<0?"PERDUE":"NEUTRE"
    });
  }
  return {
    pair:pair.label,symbol:pair.symbol,status:"OK",
    m5_closed_bars:m5.length,m15_closed_bars:m15.length,h1_closed_bars:h1.length,
    period_start_utc:m5[0].time,period_end_utc:m5.at(-1).time,
    replayed_m5_closes:eligible,engine_signals:signals,summary:summarize(trades),
    by_direction:group(trades,t=>t.direction),trades
  };
}
function main(){
 const input=process.argv[2]||"deriv-history.json",output=process.argv[3]||"engine-backtest-report.json";
 const payload=JSON.parse(readFileSync(input,"utf8"));
 if(payload.source!=="Deriv public WebSocket candles"||!payload.pairs)throw Error("Export historique Deriv non reconnu.");
 const reports=[],all=[];
 for(const pair of PAIRS){
  try{const data=payload.pairs[pair.symbol];if(!data||data.status!=="OK")throw Error(data?.reason||"Paire absente");const report=runPair(pair,data);reports.push(report);all.push(...report.trades);console.log(pair.label+" : "+report.summary.signals+" signaux · "+(report.summary.win_rate_percent??"—")+" % gagnants · "+report.summary.net_pips_after_assumed_costs+" pips nets estimés");}
  catch(error){reports.push({pair:pair.label,symbol:pair.symbol,status:"INDISPONIBLE",reason:error.message});console.error(pair.label+" : "+error.message);}
 }
 const good=reports.filter(x=>x.status==="OK");
 if(good.length!==PAIRS.length)throw Error("Backtest incomplet : "+good.length+"/7 paires.");
 const start=Math.min(...good.map(x=>Date.parse(x.period_start_utc))),end=Math.max(...good.map(x=>Date.parse(x.period_end_utc))),split=start+(end-start)*0.7;
 const report={
  title:"Backtest de la stratégie active H1-M15-M5 TREND DETECTOR IA",
  generated_at_utc:new Date().toISOString(),data_source:payload.source,
  period_start_utc:new Date(start).toISOString(),period_end_utc:new Date(end).toISOString(),
  pairs_tested:good.length,strategy_source:"engine.js — analyzeThreeTimeframes, fonction appelée par app.js",
  rules:{
   timeframes:["H1","M15","M5"],h1_pattern:"3 bougies clôturées : petite bougie opposée, deuxième plus grande dans le sens du signal, troisième dans le même sens; alignement des corps à 15 %; mèches ignorées",
   m15_m5_confirmation:"direction majoritaire sur les 3 dernières bougies clôturées, selon le moteur actif",
   indicators:"RSI bleu et MACD rouge même sens; pente RSI supérieure sur H1, M15 et M5",
   evaluation:"une seule bougie M5 suivante; entrée à son ouverture et résultat à sa clôture",
   assumed_transaction_cost:COST_PIPS+" pips fixes par signal; hypothèse, pas spread historique observé"
  },
  overall:summarize(all),
  first_70_percent:summarize(all.filter(t=>Date.parse(t.signal_time_utc)<split)),
  last_30_percent_out_of_sample:summarize(all.filter(t=>Date.parse(t.signal_time_utc)>=split)),
  by_pair:reports,
  caveats:["La précision win-rate exclut les résultats neutres du dénominateur.","Le coût fixe de 1,2 pip est une hypothèse; slippage et spreads variables ne sont pas modélisés.","Les signaux sont recalculés sans utiliser de bougies futures.","Un taux historique ne garantit pas les résultats futurs."]
 };
 writeFileSync(output,JSON.stringify(report,null,2)+"\n","utf8");
 console.log("Rapport enregistré : "+output+" | "+report.overall.signals+" signaux | "+(report.overall.win_rate_percent??"—")+" %");
}
main();
