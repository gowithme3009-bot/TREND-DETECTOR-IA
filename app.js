import { PAIRS, M5_MS, M15_MS, H1_MS, analyzeThreeTimeframes, analyzeBullishThreeCandleResult, validateIndicatorHistory, rsi, macd, createPrediction, evaluatePrediction, m5CycleState } from "./engine.js?v=deriv-session-gap-v3";
import { detectLiquiditySweep } from "./liquidity.js";
const WS_URL="wss://api.derivws.com/trading/v1/options/ws/public";
const $=id=>document.getElementById(id), STORE="tdia-rebuild-predictions-v1", THEME="tdia-theme-v1";
let busy=false,results=[],pending=[],history=[],tab="pending",offset=0,nextCycle=0,ready=false,retryAt=0;
const serverNow=()=>Date.now()+offset;
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const utc=ms=>new Date(ms).toISOString().replace("T"," ").replace(".000Z"," UTC");
const local=ms=>new Intl.DateTimeFormat("fr-FR",{timeZone:"Indian/Antananarivo",hour:"2-digit",minute:"2-digit",second:"2-digit"}).format(new Date(ms));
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
   const q=await Promise.all([c.request({ticks_history:symbol,count:5000,end:"latest",style:"candles",granularity:300}),c.request({ticks_history:symbol,count:5000,end:"latest",style:"candles",granularity:900}),c.request({ticks_history:symbol,count:5000,end:"latest",style:"candles",granularity:3600})]);
   const n=serverNow();return {pair:p,m5:candles(q[0].candles,M5_MS,n),m15:candles(q[1].candles,M15_MS,n),h1:candles(q[2].candles,H1_MS,n)};
  });
  const settled=await Promise.allSettled(tasks);return {now:serverNow(),items:settled.map((x,i)=>x.status==="fulfilled"?x.value:{pair:PAIRS[i],error:x.reason?.message||"Erreur Deriv"})};
 }finally{c.close();}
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
   const last=bars.at(-1),closes=bars.map(b=>b.close),rv=rsi(closes,14).filter(Number.isFinite),mv=macd(closes).filter(Number.isFinite);
   const age=serverNow()-last.closeMs,valid=last.closeMs<=serverNow()&&age<=duration+120000;
   return '<div class="audit-row"><b>'+tf+'</b><span>'+esc(utc(last.closeMs))+'</span><span>O '+last.open.toFixed(digits)+' · H '+last.high.toFixed(digits)+' · L '+last.low.toFixed(digits)+' · C '+last.close.toFixed(digits)+'</span><span>RSI 14 : '+(rv.length?rv.at(-1).toFixed(2):"—")+' · MACD 12,26,9 : '+(mv.length?mv.at(-1).toFixed(6):"—")+'</span><span class="audit-state '+(valid?"ok":"bad")+'">'+(valid?"CLÔTURE DERIV VALIDE":"HORODATAGE À CONTRÔLER")+'</span></div>';
  }).join("")+'</div></article>';
 }).join("")||'<div class="empty">En attente des données Deriv.</div>';
 $("pullback-results").innerHTML=results.map(x=>{
  if(x.error)return '<article class="pair-card"><strong>'+esc(x.pair.label)+'</strong><p class="reason">'+esc(x.error)+'</p></article>';
  const s=x.pullbackSignal;
  return '<article class="pair-card"><div class="pair-top"><strong>'+esc(x.pair.label)+'</strong><span class="pill '+(s?.direction==="HAUSSIÈRE"?"up":"")+'">'+(s?.direction?"CONFIRMÉE":"EN ATTENTE")+'</span></div><p class="reason">'+esc(s?.reason||"Conditions de la stratégie 3 non réunies.")+'</p></article>';
 }).join("")||'<div class="empty">En attente des données Deriv.</div>';
 $("pairs").innerHTML=results.map(x=>{if(x.error)return '<article class="pair-card"><strong>'+esc(x.pair.label)+'</strong><p class="reason">'+esc(x.error)+'</p></article>';const d=x.signal?.direction||"AUCUNE DÉTECTION",last=x.m5.at(-1);return '<article class="pair-card"><div class="pair-top"><strong>'+esc(x.pair.label)+'</strong><span class="pill '+(d==="HAUSSIÈRE"?"up":d==="BAISSIÈRE"?"down":"")+'">'+esc(d)+'</span></div><p>Clôture M5 : '+esc(utc(last.closeMs))+'</p><p>Prix : '+last.close.toFixed(x.pair.symbol.includes("JPY")?3:5)+'</p><p class="reason">'+esc(x.signal?.reason||"Conditions complètes non réunies.")+'</p></article>';}).join("")||'<div class="empty">Aucun résultat.</div>';
 $("pairs-count").textContent=results.filter(x=>!x.error).length+" / 7";$("signals-count").textContent=results.filter(x=>x.signal?.direction||x.pullbackSignal?.direction).length;
 const list=tab==="pending"?pending:history;$("list-title").textContent=tab==="pending"?"Prédictions en cours":"Historique des résultats";
 $("signal-list").innerHTML=list.length?list.slice(0,80).map(x=>'<article class="item"><strong>'+esc(x.pair)+' · '+esc(x.strategy==="PULLBACK_3_BOUGIES"?"STRATÉGIE 3":"STRATÉGIE PRINCIPALE")+' · '+esc(x.direction)+' · '+esc(x.status)+'</strong><span class="muted">Confirmation : '+esc(utc(x.confirmationCloseMs))+'</span><p class="muted">'+esc(x.reason||"")+'</p></article>').join(""):'<div class="empty">'+(tab==="pending"?"Aucune prédiction en cours.":"Aucun résultat terminé.")+'</div>';
 $("pending-count").textContent=pending.length;$("history-count").textContent=history.length;
}
function schedule(now=serverNow()){nextCycle=m5CycleState(now).nextScanAt;ready=true;}
async function runScan(){
 if(busy)return;busy=true;$("scan").disabled=true;$("status").textContent="Connexion à Deriv · synchronisation serveur…";progress(0);
 try{const data=await snapshot();progress(7);retryAt=0;if(data.marketClosed){results=data.items.map(x=>({...x,liquidity:null}));save();render();$("status").textContent="Marché Forex fermé · Deriv confirme la suspension";$("source-status").textContent="DERIV · MARCHÉ FERMÉ";$("last-scan").textContent=utc(serverNow());schedule(data.now);return;}results=data.items.map(x=>{if(x.error)return x;evaluate(x.pair,x.m5);const signal=analyzeThreeTimeframes(x.m5,x.m15,x.h1,data.now);addSignal(x.pair,signal);const pullbackSignal=analyzeBullishThreeCandleResult(x.m5,x.m15,x.h1,data.now);addSignal(x.pair,pullbackSignal);const liquidity=detectLiquiditySweep(x.m5);return {...x,signal,pullbackSignal,liquidity};});save();render();const ok=results.filter(x=>!x.error).length,n=results.filter(x=>x.signal?.direction||x.pullbackSignal?.direction).length;$("status").textContent=ok===7?"Deriv synchronisé · "+n+" détection(s)":"Données Deriv partielles · "+ok+"/7 paires";$("source-status").textContent=ok===7?"DERIV · 7/7 CONNECTÉ":"DERIV · CONTRÔLE PARTIEL";$("last-scan").textContent=utc(serverNow());schedule(data.now);}
 catch(e){$("status").textContent="Connexion Deriv indisponible · analyse suspendue";$("source-status").textContent="DERIV · HORS LIGNE";$("pairs").innerHTML='<div class="empty">'+esc(e?.message||"Erreur de connexion")+'. Aucune prédiction créée.</div>';ready=false;retryAt=Date.now()+30000;$("cycle-label").textContent="Reconnexion Deriv automatique dans 30 secondes.";}
 finally{busy=false;$("scan").disabled=false;}
}
function tick(){const n=serverNow();if(!busy&&((ready&&n>=nextCycle)||(!ready&&retryAt&&Date.now()>=retryAt))){schedule(n);void runScan();}const cycle=m5CycleState(n),rem=ready?cycle.remainingMs:M5_MS,s=Math.ceil(rem/1000);$("countdown").textContent=String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0");$("cycle-progress").style.width=(ready?cycle.progressPct:0)+"%";$("cycle-label").textContent=ready?"Clôture M5 selon l’horloge Deriv · scan 7 secondes après.":"Synchronisation Deriv en attente."; }
try{const t=localStorage.getItem(THEME);theme(t==="light"?"light":"dark");}catch{theme("dark");}
$("theme").addEventListener("click",()=>{const t=document.body.classList.contains("light")?"dark":"light";theme(t);try{localStorage.setItem(THEME,t);}catch{}});
$("scan").addEventListener("click",()=>void runScan());
$("tab-pending").addEventListener("click",()=>{tab="pending";$("tab-pending").classList.add("active");$("tab-history").classList.remove("active");render();});
$("tab-history").addEventListener("click",()=>{tab="history";$("tab-history").classList.add("active");$("tab-pending").classList.remove("active");render();});
try{const d=JSON.parse(localStorage.getItem(STORE)||"{}");pending=Array.isArray(d.pending)?d.pending:[];history=Array.isArray(d.history)?d.history:[];}catch{}
render();tick();setInterval(tick,250);void runScan();
