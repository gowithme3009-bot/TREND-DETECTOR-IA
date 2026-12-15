import { PAIRS, M5_MS, M15_MS, H1_MS, analyzeThreeTimeframes, analyzeBullishThreeCandleResult, validateIndicatorHistory, rsi, macd, macdComponents, createPrediction, evaluatePrediction, m5CycleState } from "./engine.js?v=deriv-session-gap-v3";
import { detectLiquiditySweep } from "./liquidity.js";
const WS_URL="wss://api.derivws.com/trading/v1/options/ws/public";
const $=id=>document.getElementById(id), STORE="tdia-rebuild-predictions-v1", THEME="tdia-theme-v1";
let busy=false,results=[],pending=[],history=[],tab="pending",offset=0,nextCycle=0,ready=false,retryAt=0;
const serverNow=()=>Date.now()+offset;
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const utc=ms=>new Date(ms).toISOString().replace("T"," ").replace(".000Z"," UTC");
const local=ms=>new Intl.DateTimeFormat("fr-FR",{timeZone:"Indian/Antananarivo",dateStyle:"short",timeStyle:"medium",hourCycle:"h23"}).format(new Date(ms));
const dualTime=ms=>utc(ms)+" · Madagascar "+local(ms)+" (UTC+3)";
function theme(t){document.body.classList.toggle("light",t==="light");$("theme").textContent=t==="light"?"Mode sombre":"Mode clair";}
function save(){try{localStorage.setItem(STORE,JSON.stringify({pending:pending.slice(0,100),history:history.slice(0,300)}));}catch{}}
function progress(n){$("progress").style.width=Math.round(n/7*100)+"%";$("progress-label").textContent="Requêtes terminées · "+Math.round(n/7*100)+" % · "+n+"/7 tentatives (validation des données séparée)";}
class DerivSocket{
 constructor(){this.ws=null;this.seq=1;this.wait=new Map();}
 connect(){return new Promise((resolve,reject)=>{const ws=new WebSocket(WS_URL);this.ws=ws;const timer=setTimeout(()=>{ws.close();reject(Error("Délai de connexion Deriv dépassé"));},12000);ws.onopen=()=>{clearTimeout(timer);resolve();};ws.onerror=()=>{clearTimeout(timer);reject(Error("Connexion WebSocket Deriv impossible"));};ws.onclose=()=>{for(const w of this.wait.values()){clearTimeout(w.t);w.reject(Error("Connexion Deriv interrompue"));}this.wait.clear();};ws.onmessage=e=>{let d;try{d=JSON.parse(e.data);}catch{return;}const w=this.wait.get(d.req_id);if(!w)return;clearTimeout(w.t);this.wait.delete(d.req_id);d.error?w.reject(Error(d.error.message||"Erreur Deriv")):w.resolve(d);};});}
 request(payload){if(!this.ws||this.ws.readyState!==WebSocket.OPEN)return Promise.reject(Error("WebSocket Deriv non connecté"));const id=this.seq++;return new Promise((resolve,reject)=>{const t=setTimeout(()=>{this.wait.delete(id);reject(Error("Délai de réponse Deriv dépassé"));},16000);this.wait.set(id,{resolve,reject,t});try{this.ws.send(JSON.stringify({...payload,req_id:id}));}catch(e){clearTimeout(t);this.wait.delete(id);reject(e);}});}
 close(){try{this.ws?.close();}catch{}this.ws=null;}
}
function candles(raw,period,now){
 if(!Array.isArray(raw))throw Error("OHLC Deriv absent");
 const a=raw.map(c=>{const openMs=Number(c.epoch)*1000,o=Number(c.open),h=Number(c.high),l=Number(c.low),cl=Number(c.close);if(!Number.isFinite(openMs)||![o,h,l,cl].every(Number.isFinite)||o<=0||h<Math.max(o,cl,l)||l>Math.min(o,cl,h))throw Error("Bougie Deriv incohérente");return {time:new Date(openMs).toISOString(),openMs,closeMs:openMs+period,open:o,high:h,low:l,close:cl};}).filter(b=>b.closeMs<=now).sort((x,y)=>x.openMs-y.openMs);
 for(let i=1;i<a.length;i++)if(a[i].openMs===a[i-1].openMs)throw Error("Bougies Deriv dupliquées");
 // Les interruptions anciennes (fermeture de marché / pause du flux) ne
 // suppriment pas les bougies réelles : elles restent utiles aux indicateurs.
 // On exige 60 bougies clôturées réelles et les 3 dernières consécutives.
 // Aucun trou n'est comblé et aucune bougie artificielle n'est ajoutée.
 validateIndicatorHistory(a,period,60);
 const age=now-a.at(-1).closeMs;if(age< -1000||age>period+120000)throw Error("Dernière clôture Deriv trop ancienne ("+Math.round(age/1000)+" s)");
 return a;
}
async function snapshot(){
 const c=new DerivSocket();try{
  await c.connect();const clockStart=Date.now();const pair=await Promise.all([c.request({time:1}),c.request({active_symbols:"brief"})]);
  const clockReceived=Date.now(),epoch=Number(pair[0].time)*1000;if(!Number.isFinite(epoch)||epoch<1e12)throw Error("Horloge serveur Deriv invalide");offset=epoch-((clockStart+clockReceived)/2);
  const map=new Map();for(const s of pair[1].active_symbols||[]){const code=String(s.underlying_symbol||s.symbol||"").toUpperCase();if(code)map.set(code,{symbol:String(s.underlying_symbol||s.symbol),open:s.exchange_is_open!==0&&s.exchange_is_open!==false&&s.is_trading_suspended!==1});}
  if(!PAIRS.some(p=>map.get("FRX"+p.symbol)?.open))return {now:serverNow(),marketClosed:true,items:PAIRS.map(pair=>({pair,error:"Marché Forex fermé ou suspendu selon Deriv"}))};
  const tasks=PAIRS.map(async p=>{const entry=map.get("FRX"+p.symbol);if(!entry)throw Error("Symbole Deriv absent : FRX"+p.symbol);if(!entry.open)throw Error("Marché fermé ou suspendu pour "+p.label);const symbol=entry.symbol;
   const q=await Promise.all([c.request({ticks_history:symbol,count:1000,end:"latest",style:"candles",granularity:300}),c.request({ticks_history:symbol,count:1000,end:"latest",style:"candles",granularity:900}),c.request({ticks_history:symbol,count:1000,end:"latest",style:"candles",granularity:3600})]);
   const n=serverNow();return {pair:p,m5:candles(q[0].candles,M5_MS,n),m15:candles(q[1].candles,M15_MS,n),h1:candles(q[2].candles,H1_MS,n)};
  });
  const settled=await Promise.allSettled(tasks);return {now:serverNow(),items:settled.map((x,i)=>x.status==="fulfilled"?x.value:{pair:PAIRS[i],error:x.reason?.message||"Erreur Deriv"})};
 }finally{c.close();}
}
function compareMt5WithDeriv(){
 const out=$("mt5-compare-result"),code=$("mt5-pair").value,rawOffset=$("mt5-offset").value,tf=$("mt5-timeframe").value;
 const periods={M5:M5_MS,M15:M15_MS,H1:H1_MS},duration=periods[tf];
 if(!code){out.textContent="Choisis la paire MT5 à comparer.";return;}
 const rawTime=$("mt5-datetime").value;
 if(!rawTime){out.textContent="Choisis l’heure d’ouverture de la bougie "+tf+" sur MT5.";return;}
 const mt5OpenMs=Date.parse(rawTime+"Z");
 if(!Number.isFinite(mt5OpenMs)){out.textContent="Date/heure MT5 invalide.";return;}
 const item=results.find(x=>x.pair?.symbol===code),bars=item?.[tf.toLowerCase()];
 if(!item||item.error||!Array.isArray(bars)){out.textContent="Données "+tf+" Deriv indisponibles pour cette paire. Lance d’abord « Analyser maintenant ».";return;}
 const names=["open","high","low","close"],labels=["O","H","L","C"],mt5={};
 for(const k of names){const raw=$("mt5-"+k).value;if(raw===""){out.textContent="Valeur MT5 manquante : "+k;return;}const v=Number(raw);if(!Number.isFinite(v)){out.textContent="Valeur MT5 invalide : "+k;return;}mt5[k]=v;}
 const mt5RsiRaw=$("mt5-rsi").value,mt5MacdRaw=$("mt5-macd").value,mt5SignalRaw=$("mt5-signal").value;
 if(mt5RsiRaw===""||mt5MacdRaw===""||mt5SignalRaw===""){out.textContent="Saisis le RSI 14, la ligne MACD MAIN et la ligne SIGNAL affichés dans MT5.";return;}
 const mt5Rsi=Number(mt5RsiRaw),mt5Macd=Number(mt5MacdRaw),mt5Signal=Number(mt5SignalRaw);
 if(!Number.isFinite(mt5Rsi)||mt5Rsi<0||mt5Rsi>100||!Number.isFinite(mt5Macd)||!Number.isFinite(mt5Signal)){out.textContent="Valeurs RSI/MACD MT5 invalides.";return;}
 if(mt5.high<Math.max(mt5.open,mt5.close)||mt5.low>Math.min(mt5.open,mt5.close)||mt5.high<mt5.low){out.textContent="OHLC MT5 incohérent : vérifie le plus haut et le plus bas.";return;}
 const pip=code.endsWith("JPY")?0.01:0.0001,digits=code.endsWith("JPY")?3:5;
 const score=bar=>Math.max(...names.map(k=>Math.abs(mt5[k]-bar[k])/pip));
 let offsetHours=rawOffset==="auto"?null:Number(rawOffset),ref=null,autoNote="";
 if(rawOffset==="auto"){
  const candidates=[];
  for(let z=-12;z<=14;z++){const utcOpen=mt5OpenMs-z*3600000;if(utcOpen%duration!==0)continue;const bar=bars.find(b=>b.openMs===utcOpen);if(bar)candidates.push({offset:z,bar,error:score(bar)});}
  const matches=candidates.filter(c=>c.error<0.05);
  if(matches.length===1){offsetHours=matches[0].offset;ref=matches[0].bar;autoNote="Décalage MT5 détecté automatiquement : UTC"+(offsetHours>=0?"+":"")+offsetHours+" (OHLC concordants).";}
  else if(matches.length>1){out.textContent="Fuseau non déterminé : plusieurs décalages donnent les mêmes valeurs OHLC. Compare une autre bougie.";return;}
  else{const nearest=candidates.sort((x,y)=>x.error-y.error)[0];out.textContent=nearest?"Aucun fuseau confirmé parmi les bougies Deriv clôturées. Si la bougie MT5 est encore en formation, attends sa clôture puis relance la comparaison. Meilleur candidat UTC"+(nearest.offset>=0?"+":"")+nearest.offset+" · écart maximal "+nearest.error.toFixed(2)+" pip. Vérifie la paire, l’unité, la date, l’heure et les OHLC MT5.":"Aucune bougie Deriv "+tf+" ne correspond à cette heure pour les décalages UTC−12 à UTC+14. Vérifie la date et l’heure MT5.";return;}
 }else{
  if(!Number.isInteger(offsetHours)||offsetHours< -12||offsetHours>14){out.textContent="Décalage manuel invalide.";return;}
  const target=mt5OpenMs-offsetHours*3600000;ref=bars.find(b=>b.openMs===target);
  if(!ref){out.textContent="Aucune bougie Deriv "+tf+" à l’heure UTC convertie. Vérifie le fuseau et la date.";return;}
 }
 const index=bars.findIndex(b=>b.openMs===ref.openMs),closes=bars.map(b=>b.close),rsiValues=rsi(closes,14),macdValues=macdComponents(closes);
  const refRsi=rsiValues[index],refMacd=macdValues.line[index],refSignal=macdValues.signal[index];
  if(!Number.isFinite(refRsi)||!Number.isFinite(refMacd)||!Number.isFinite(refSignal)){out.textContent="Historique Deriv insuffisant pour recalculer le RSI/MACD MAIN et SIGNAL sur cette bougie.";return;}
 const diffs=names.map((k,i)=>labels[i]+" "+(Math.abs(mt5[k]-ref[k])/pip).toFixed(2)+" pips");
 const wick=b=>({body:Math.abs(b.close-b.open),upper:b.high-Math.max(b.open,b.close),lower:Math.min(b.open,b.close)-b.low});
 const m=wick(mt5),d=wick(ref),delta=(x,y)=>(Math.abs(x-y)/pip).toFixed(2);
 const direction=b=>b.close>b.open?"HAUSSIÈRE":b.close<b.open?"BAISSIÈRE":"DOJI";
 const exact=names.every(k=>Math.abs(mt5[k]-ref[k])<pip*0.05);
 const rsiDelta=Math.abs(mt5Rsi-refRsi),macdDeltaPips=Math.abs(mt5Macd-refMacd)/pip,signalDeltaPips=Math.abs(mt5Signal-refSignal)/pip;
  const indicatorsMatch=rsiDelta<=0.05&&macdDeltaPips<=0.05&&signalDeltaPips<=0.05,fullMatch=exact&&indicatorsMatch;
 const intro=rawOffset==="auto"?autoNote:"Décalage MT5 sélectionné manuellement : UTC"+(offsetHours>=0?"+":"")+offsetHours+".";
 out.innerHTML='<b>Référence Deriv '+tf+' · '+esc(dualTime(ref.closeMs))+'</b><span>'+esc(intro)+'</span><span>Ouverture UTC : '+esc(new Date(ref.openMs).toISOString())+' · clôture UTC : '+esc(new Date(ref.closeMs).toISOString())+' · ÉTAT : CLÔTURÉE</span><span>Deriv O '+ref.open.toFixed(digits)+' · H '+ref.high.toFixed(digits)+' · L '+ref.low.toFixed(digits)+' · C '+ref.close.toFixed(digits)+'</span><span>MT5 O '+mt5.open.toFixed(digits)+' · H '+mt5.high.toFixed(digits)+' · L '+mt5.low.toFixed(digits)+' · C '+mt5.close.toFixed(digits)+'</span><span>Écarts OHLC : '+diffs.join(' · ')+'</span><span>Corps MT5/Deriv : '+m.body.toFixed(digits)+' / '+d.body.toFixed(digits)+' · écart '+delta(m.body,d.body)+' pips</span><span>Mèche haute MT5/Deriv : '+m.upper.toFixed(digits)+' / '+d.upper.toFixed(digits)+' · écart '+delta(m.upper,d.upper)+' pips</span><span>Mèche basse MT5/Deriv : '+m.lower.toFixed(digits)+' / '+d.lower.toFixed(digits)+' · écart '+delta(m.lower,d.lower)+' pips</span><span>Direction MT5/Deriv : '+direction(mt5)+' / '+direction(ref)+'</span><span>RSI 14 MT5 / Deriv : '+mt5Rsi.toFixed(2)+' / '+refRsi.toFixed(2)+' · écart '+rsiDelta.toFixed(2)+' point</span><span>MACD MAIN MT5 / Deriv : '+mt5Macd.toFixed(6)+' / '+refMacd.toFixed(6)+' · écart '+macdDeltaPips.toFixed(3)+' pip</span><span>MACD SIGNAL MT5 / Deriv : '+mt5Signal.toFixed(6)+' / '+refSignal.toFixed(6)+' · écart '+signalDeltaPips.toFixed(3)+' pip</span><strong class="audit-state '+(exact?"ok":"bad")+'">'+(exact?"OHLC CONFORMES":"DIVERGENCE OHLC")+'</strong><strong class="audit-state '+(indicatorsMatch?"ok":"bad")+'">'+(indicatorsMatch?"RSI + MACD CONFORMES":"DIVERGENCE RSI / MACD")+'</strong><strong class="audit-state '+(fullMatch?"ok":"bad")+'">'+(fullMatch?"CONCORDANCE COMPLÈTE MT5 ↔ DERIV":"CONCORDANCE COMPLÈTE NON VALIDÉE")+'</strong><span>Tolérances strictes : OHLC 0,05 pip · RSI 0,05 point · MACD MAIN et SIGNAL 0,05 pip. Comparaison limitée aux bougies clôturées. Historique Deriv demandé : 1 000 bougies par unité pour réduire l’écart d’initialisation des indicateurs.</span>';
}
function evaluate(pair,bars){const keep=[];for(const p of pending){if(p.pair!==pair.label){keep.push(p);continue;}const result=evaluatePrediction(p,bars);if(result)history.unshift({...p,...result});else keep.push(p);}pending=keep;}
function addSignal(pair,s){const prediction=createPrediction(pair,s);if(!prediction||pending.some(x=>x.id===prediction.id)||history.some(x=>x.id===prediction.id))return;pending.unshift(prediction);}
function render(){
 $("liquidity-results").innerHTML=results.map(x=>{
  if(x.error)return '<article class="liquidity-card"><strong>'+esc(x.pair.label)+'</strong><span class="pill">INDISPONIBLE</span><p>'+esc(x.error)+'</p></article>';
  const d=x.liquidity||{status:"NEUTRE",direction:null,reason:"En attente des données M5."};
  const cls=d.status==="CONFIRMÉ"?(d.direction==="HAUSSIÈRE"?"up":"down"):d.status==="ATTENTION"?"warn":"";
  const relation=!d.direction?"Aucun balayage confirmé · filtre indépendant":!x.signal?.direction?(d.direction==="HAUSSIÈRE"?"Liquidité haussière détectée · stratégie principale non confirmée · attendre H1, M15 et M5.":"Liquidité baissière détectée · stratégie principale non confirmée · attendre H1, M15 et M5."):x.signal.direction===d.direction?"Accord liquidité + stratégie principale · direction "+d.direction.toLowerCase()+".":"Désaccord : liquidité "+d.direction.toLowerCase()+", stratégie principale "+x.signal.direction.toLowerCase()+" · aucune confirmation globale.";
  return '<article class="liquidity-card"><div class="pair-top"><strong>'+esc(x.pair.label)+'</strong><span class="pill '+cls+'">'+esc(d.status)+(d.direction?" · "+esc(d.direction):"")+'</span></div><p>'+esc(d.reason)+'</p><small>'+esc(relation)+'</small></article>';
 }).join("")||'<div class="empty">Aucun résultat de liquidité.</div>';
 $("concordance-results").innerHTML=results.map(x=>{
  if(x.error)return '<article class="pair-card"><strong>'+esc(x.pair.label)+'</strong><p class="reason">Référence Deriv indisponible : '+esc(x.error)+'</p></article>';
  const rows=[["H1",x.h1,H1_MS],["M15",x.m15,M15_MS],["M5",x.m5,M5_MS]];
  const digits=x.pair.symbol.includes("JPY")?3:5;
  return '<article class="pair-card"><strong>'+esc(x.pair.label)+'</strong><div class="audit-grid">'+rows.map(([tf,bars,duration])=>{
   const last=bars.at(-1),closes=bars.map(b=>b.close),rsiSeries=rsi(closes,14),macdSeries=macdComponents(closes),rv=rsiSeries.filter(Number.isFinite),mv=macdSeries.line.filter(Number.isFinite),sv=macdSeries.signal.filter(Number.isFinite);
   const age=serverNow()-last.closeMs,valid=last.closeMs<=serverNow()&&age<=duration+120000;
   return '<div class="audit-row"><b>'+tf+'</b><span>'+esc(dualTime(last.closeMs))+'</span><span>O '+last.open.toFixed(digits)+' · H '+last.high.toFixed(digits)+' · L '+last.low.toFixed(digits)+' · C '+last.close.toFixed(digits)+'</span><span>RSI 14 : '+(rv.length?rv.at(-1).toFixed(2):"—")+' · MACD MAIN : '+(mv.length?mv.at(-1).toFixed(6):"—")+' · SIGNAL : '+(sv.length?sv.at(-1).toFixed(6):"—")+'</span><span class="audit-state '+(valid?"ok":"bad")+'">'+(valid?"CLÔTURE DERIV VALIDE":"HORODATAGE À CONTRÔLER")+'</span></div>';
  }).join("")+'</div></article>';
 }).join("")||'<div class="empty">En attente des données Deriv.</div>';
 $("pullback-results").innerHTML=results.map(x=>{
  if(x.error)return '<article class="pair-card"><strong>'+esc(x.pair.label)+'</strong><p class="reason">'+esc(x.error)+'</p></article>';
  const s=x.pullbackSignal;
  return '<article class="pair-card"><div class="pair-top"><strong>'+esc(x.pair.label)+'</strong><span class="pill '+(s?.direction==="HAUSSIÈRE"?"up":"")+'">'+(s?.direction?"CONFIRMÉE":"EN ATTENTE")+'</span></div><p class="reason">'+esc(s?.reason||"Conditions de la stratégie 3 non réunies.")+'</p></article>';
 }).join("")||'<div class="empty">En attente des données Deriv.</div>';
 $("pairs").innerHTML=results.map(x=>{if(x.error)return '<article class="pair-card"><strong>'+esc(x.pair.label)+'</strong><p class="reason">'+esc(x.error)+'</p></article>';const d=x.signal?.direction||"AUCUNE DÉTECTION",last=x.m5.at(-1);return '<article class="pair-card"><div class="pair-top"><strong>'+esc(x.pair.label)+'</strong><span class="pill '+(d==="HAUSSIÈRE"?"up":d==="BAISSIÈRE"?"down":"")+'">'+esc(d)+'</span></div><p>Clôture M5 : '+esc(dualTime(last.closeMs))+'</p><p>Prix : '+last.close.toFixed(x.pair.symbol.includes("JPY")?3:5)+'</p><p class="reason">'+esc(x.signal?.reason||"Conditions complètes non réunies.")+'</p></article>';}).join("")||'<div class="empty">Aucun résultat.</div>';
 $("pairs-count").textContent=results.filter(x=>!x.error).length+" / 7";$("signals-count").textContent=results.filter(x=>x.signal?.direction||x.pullbackSignal?.direction).length;
 const list=tab==="pending"?pending:history;$("list-title").textContent=tab==="pending"?"Prédictions en cours":"Historique des résultats";
 $("signal-list").innerHTML=list.length?list.slice(0,80).map(x=>'<article class="item"><strong>'+esc(x.pair)+' · '+esc(x.strategy==="PULLBACK_3_BOUGIES"?"STRATÉGIE 3":"STRATÉGIE PRINCIPALE")+' · '+esc(x.direction)+' · '+esc(x.status)+'</strong><span class="muted">Confirmation : '+esc(dualTime(x.confirmationCloseMs))+'</span><p class="muted">'+esc(x.reason||"")+'</p></article>').join(""):'<div class="empty">'+(tab==="pending"?"Aucune prédiction en cours.":"Aucun résultat terminé.")+'</div>';
 $("pending-count").textContent=pending.length;$("history-count").textContent=history.length;
}
function schedule(now=serverNow()){nextCycle=m5CycleState(now).nextScanAt;ready=true;}
async function runScan(){
 if(busy)return;busy=true;$("scan").disabled=true;$("status").textContent="Connexion à Deriv · synchronisation serveur…";progress(0);
 try{const data=await snapshot();progress(7);retryAt=0;if(data.marketClosed){results=data.items.map(x=>({...x,liquidity:null}));save();render();$("status").textContent="Marché Forex fermé · Deriv confirme la suspension";$("source-status").textContent="DERIV · MARCHÉ FERMÉ";$("last-scan").textContent=dualTime(serverNow());schedule(data.now);return;}results=data.items.map(x=>{if(x.error)return x;evaluate(x.pair,x.m5);const signal=analyzeThreeTimeframes(x.m5,x.m15,x.h1,data.now);addSignal(x.pair,signal);const pullbackSignal=analyzeBullishThreeCandleResult(x.m5,x.m15,x.h1,data.now);addSignal(x.pair,pullbackSignal);const liquidity=detectLiquiditySweep(x.m5);return {...x,signal,pullbackSignal,liquidity};});save();render();const ok=results.filter(x=>!x.error).length,n=results.filter(x=>x.signal?.direction||x.pullbackSignal?.direction).length;$("status").textContent=ok===7?"Deriv synchronisé · "+n+" détection(s)":"Données Deriv partielles · "+ok+"/7 paires";$("source-status").textContent=ok===7?"DERIV · 7/7 CONNECTÉ":"DERIV · CONTRÔLE PARTIEL";$("last-scan").textContent=dualTime(serverNow());schedule(data.now);}
 catch(e){$("status").textContent="Connexion Deriv indisponible · analyse suspendue";$("source-status").textContent="DERIV · HORS LIGNE";$("pairs").innerHTML='<div class="empty">'+esc(e?.message||"Erreur de connexion")+'. Aucune prédiction créée.</div>';ready=false;retryAt=Date.now()+30000;$("cycle-label").textContent="Reconnexion Deriv automatique dans 30 secondes.";}
 finally{busy=false;$("scan").disabled=false;}
}
function tick(){const n=serverNow();if(!busy&&((ready&&n>=nextCycle)||(!ready&&retryAt&&Date.now()>=retryAt))){schedule(n);void runScan();}const cycle=m5CycleState(n),rem=ready?cycle.remainingMs:M5_MS,s=Math.ceil(rem/1000);$("countdown").textContent=String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0");$("cycle-progress").style.width=(ready?cycle.progressPct:0)+"%";$("cycle-label").textContent=ready?"Clôture M5 selon l’horloge Deriv · scan 7 secondes après.":"Synchronisation Deriv en attente."; }
try{const t=localStorage.getItem(THEME);theme(t==="light"?"light":"dark");}catch{theme("dark");}
$("theme").addEventListener("click",()=>{const t=document.body.classList.contains("light")?"dark":"light";theme(t);try{localStorage.setItem(THEME,t);}catch{}});
$("scan").addEventListener("click",()=>void runScan());
$("mt5-compare").addEventListener("click",compareMt5WithDeriv);
$("tab-pending").addEventListener("click",()=>{tab="pending";$("tab-pending").classList.add("active");$("tab-history").classList.remove("active");render();});
$("tab-history").addEventListener("click",()=>{tab="history";$("tab-history").classList.add("active");$("tab-pending").classList.remove("active");render();});
try{const d=JSON.parse(localStorage.getItem(STORE)||"{}");pending=Array.isArray(d.pending)?d.pending:[];history=Array.isArray(d.history)?d.history:[];}catch{}
render();tick();setInterval(tick,250);void runScan();
