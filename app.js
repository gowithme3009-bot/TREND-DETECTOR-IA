const $=id=>document.getElementById(id),API='https://biquote.io/api';
// Contrats strategies : parallélisme commun inchangé ; détections indépendantes par stratégie.
// État du compte à rebours distinct du temps d’analyse pour éviter l’affichage 00:00 figé.
const pairs={'EUR/USD':'EURUSD','GBP/USD':'GBPUSD','USD/JPY':'USDJPY','AUD/USD':'AUDUSD','USD/CHF':'USDCHF','USD/CAD':'USDCAD','NZD/USD':'NZDUSD'};
const MAX_HTTP_CONCURRENCY=5,httpWaiters=[],inflightJsonRequests=new Map();let activeHttpRequests=0;
async function acquireHttpSlot(){if(activeHttpRequests<MAX_HTTP_CONCURRENCY){activeHttpRequests++;return;}await new Promise(resolve=>httpWaiters.push(resolve));}
function releaseHttpSlot(){if(httpWaiters.length){httpWaiters.shift()();return;}activeHttpRequests=Math.max(0,activeHttpRequests-1);}
async function fetchJsonDedup(url,options={},timeoutMs=20000){
 const key=(options.method||'GET')+' '+url;
 if(inflightJsonRequests.has(key))return inflightJsonRequests.get(key);
 const request=(async()=>{
  await acquireHttpSlot();
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   // Le délai couvre aussi la lecture du corps JSON, pas seulement l'arrivée des en-têtes.
   const response=await fetch(url,{...options,signal:controller.signal});
   const data=await response.json();
   return {response,data};
  }catch(error){
   if(controller.signal.aborted)throw new Error('Délai de réponse dépassé ('+Math.round(timeoutMs/1000)+' s) · requête interrompue pour libérer le scan');
   throw error;
  }finally{clearTimeout(timer);releaseHttpSlot();}
 })();
 inflightJsonRequests.set(key,request);
 try{return await request;}finally{if(inflightJsonRequests.get(key)===request)inflightJsonRequests.delete(key);}
}
function isForexWeekendSessionGap(previousStamp,currentStamp,stepMs){
 const format=stamp=>Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(stamp)).map(part=>[part.type,part.value]));
 const previous=format(previousStamp),current=format(currentStamp);
 const previousMinutes=Number(previous.hour)*60+Number(previous.minute)+Number(previous.second)/60;
 const currentMinutes=Number(current.hour)*60+Number(current.minute)+Number(current.second)/60;
 return previous.weekday==='Fri'&&current.weekday==='Sun'&&previousMinutes+stepMs/60000<=17*60&&currentMinutes>=17*60;
}
function isValidMarketBarGap(previousStamp,currentStamp,stepMs){
 const gap=currentStamp-previousStamp;
 return gap===stepMs||(gap>stepMs&&isForexWeekendSessionGap(previousStamp,currentStamp,stepMs));
}
function validateRecentM5Continuity(bars,count=3){if(!Array.isArray(bars)||bars.length<count)throw new Error('Historique M5 insuffisant pour contrôler la continuité');const stamps=bars.slice(-count).map(x=>new Date(x.time).getTime());if(stamps.some(x=>!Number.isFinite(x)))throw new Error('Horodatage M5 invalide');for(let i=1;i<stamps.length;i++)if(!isValidMarketBarGap(stamps[i-1],stamps[i],300000))throw new Error('Bougies M5 manquantes ou intervalle différent de 5 minutes sur la séquence de confirmation');return stamps;}
let derivRequestSequence=0;
async function fetchDerivM5Candles(code){
 const ws=new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');
 const pending=new Map();
 let opened=false;
 const timeout=(promise,ms,label)=>Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error(label)),ms))]);
 try{
  await timeout(new Promise((resolve,reject)=>{
   ws.addEventListener('open',()=>{opened=true;resolve();},{once:true});
   ws.addEventListener('error',()=>reject(new Error('Connexion Deriv impossible')),{once:true});
  }),12000,'Connexion Deriv dépassée');
  ws.addEventListener('message',event=>{
   let data;try{data=JSON.parse(event.data);}catch{return;}
   const waiter=pending.get(data.req_id);if(!waiter)return;
   pending.delete(data.req_id);clearTimeout(waiter.timer);
   if(data.error)waiter.reject(new Error(data.error.message||'Erreur Deriv'));
   else if(data.msg_type!==waiter.expected)waiter.reject(new Error('Réponse Deriv inattendue : '+data.msg_type));
   else waiter.resolve(data);
  });
  const request=(payload,expected,ms=15000)=>new Promise((resolve,reject)=>{
   const req_id=++derivRequestSequence;
   const timer=setTimeout(()=>{pending.delete(req_id);reject(new Error('Délai Deriv dépassé : '+expected));},ms);
   pending.set(req_id,{resolve,reject,expected,timer});
   ws.send(JSON.stringify({...payload,req_id}));
  });
  const active=await request({active_symbols:'brief'},'active_symbols');
  const symbols=active.active_symbols||[];
  const found=symbols.find(item=>String(item.underlying_symbol||item.symbol||'').toUpperCase()==='FRX'+code)
   ||symbols.find(item=>String(item.underlying_symbol_name||item.display_name||'').toUpperCase().replace(/[^A-Z]/g,'')===code);
  if(!found)throw new Error('Paire absente des symboles Deriv');
  const symbol=found.underlying_symbol||found.symbol;
  const response=await request({ticks_history:symbol,count:500,end:'latest',style:'candles',granularity:300},'candles');
  const now=Date.now();
  const raw=(response.candles||[]).filter(c=>Number.isFinite(Number(c.epoch))&&[c.open,c.high,c.low,c.close].every(v=>Number.isFinite(Number(v)))&&Number(c.high)>=Math.max(Number(c.open),Number(c.close))&&Number(c.low)<=Math.min(Number(c.open),Number(c.close))&&Number(c.epoch)+300<=Math.floor(now/1000))
   .map(c=>({openTime:new Date(Number(c.epoch)*1000).toISOString(),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),isOpen:false}));
  const bars=prepareClosedOHLCBars(raw);
  if(bars.length<230)throw new Error('Historique Deriv M5 insuffisant');
  validateRecentM5Continuity(bars,5);
  const closeTime=Date.parse(bars.at(-1).time)+300000;
  if(now-closeTime>900000||closeTime-now>120000)throw new Error('Dernière clôture Deriv M5 trop ancienne ou future');
  return bars;
 }finally{
  for(const item of pending.values()){clearTimeout(item.timer);item.reject(new Error('Connexion Deriv fermée'));}
  pending.clear();
  if(opened||ws.readyState===WebSocket.CONNECTING)try{ws.close();}catch{}
 }
}
function compareDerivWithBiQuote(biquote,deriv,pair){
 const byTime=new Map(deriv.map(bar=>[Date.parse(bar.time),bar]));
 const aligned=biquote.map(bar=>({epoch:Date.parse(bar.time),biquote:bar,deriv:byTime.get(Date.parse(bar.time))})).filter(row=>row.deriv);
 let start=0;for(let i=1;i<aligned.length;i++)if(aligned[i].epoch-aligned[i-1].epoch!==300000)start=i;
 const rows=aligned.slice(start);
 if(rows.length<80)throw new Error('Moins de 80 bougies M5 communes et consécutives');
 const b=rows.map(row=>row.biquote),d=rows.map(row=>row.deriv);
 const bi=calc(b),de=calc(d),lastB=b.at(-1),lastD=d.at(-1),idx=b.length-1;
 const pip=pair.includes('JPY') ? 0.01 : 0.0001;
 const mean=rows.reduce((sum,row)=>sum+Math.abs(row.deriv.close-row.biquote.close)/pip,0)/rows.length;
 const lastClose=Math.abs(lastD.close-lastB.close)/pip;
 const rsiDelta=Math.abs(bi.r[idx]-de.r[idx]);
 const macdDelta=Math.abs(bi.line[idx]-de.line[idx]);
 return {bars:rows.length,closeTime:new Date(Date.parse(lastB.time)+300000).toISOString(),rsiDelta,macdDelta,meanClosePips:mean,lastClosePips:lastClose};
}
async function fetchDerivComparison(code,pair,biquote){
 const bars=await fetchDerivM5Candles(code);
 return compareDerivWithBiQuote(biquote,bars,pair);
}
function parseOHLCOpenTime(value){if(typeof value!=='string'||!/(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(value))return null;const stamp=Date.parse(value);return Number.isFinite(stamp)?stamp:null;}
function isValidOHLCBar(q){if(!q||parseOHLCOpenTime(q.openTime)===null)return false;const o=Number(q.open),h=Number(q.high),l=Number(q.low),c=Number(q.close);return [o,h,l,c].every(Number.isFinite)&&o>0&&h>0&&l>0&&c>0&&h>=l&&h>=Math.max(o,c)&&l<=Math.min(o,c);}
function prepareClosedOHLCBars(raw){
 if(!Array.isArray(raw))throw Error('Format OHLC invalide');
 if(raw.some(q=>!q||typeof q!=='object'||Array.isArray(q)))throw Error('Entrée OHLC invalide · analyse refusée');
 const closed=raw.filter(q=>q.isOpen===false);
 const invalidIndex=closed.findIndex(q=>!isValidOHLCBar(q));
 if(invalidIndex>=0)throw Error('Bougie OHLC clôturée invalide à l’index '+invalidIndex+' · analyse refusée');
 const bars=closed.map(q=>({time:q.openTime,open:Number(q.open),high:Number(q.high),low:Number(q.low),close:Number(q.close)}));
 bars.sort((a,b)=>parseOHLCOpenTime(a.time)-parseOHLCOpenTime(b.time));
 const stamps=bars.map(q=>parseOHLCOpenTime(q.time));
 if(new Set(stamps).size!==stamps.length)throw Error('Bougies OHLC dupliquées · analyse refusée');
 return bars;
}
const avg=a=>a.reduce((s,v)=>s+v,0)/a.length;
const REFRESH_MS=5*60*1000,M5_CLOSE_GRACE_MS=7000;
// Horaires Forex basés sur New York (17:00 vendredi -> 17:00 dimanche),
// avec prise en compte automatique de l'heure d'été et d'hiver.
function isForexWeekend(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
 const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));
 const minutes=Number(values.hour)*60+Number(values.minute);
 return values.weekday==='Sat'||(values.weekday==='Fri'&&minutes>=17*60)||(values.weekday==='Sun'&&minutes<17*60);
}
const WEEKEND_PAUSE_MESSAGE='Marché Forex fermé · laboratoire en pause jusqu’à dimanche 17 h (heure de New York). Reprise automatique à la réouverture.';
function nextM5CheckAt(now=Date.now()){return (Math.floor(now/REFRESH_MS)+1)*REFRESH_MS+M5_CLOSE_GRACE_MS;}
function scheduleM5(callback,scheduledAt=nextM5CheckAt()){
 const runAt=scheduledAt;let timer=null,done=false;
 const cleanup=()=>{if(timer!==null)clearTimeout(timer);document.removeEventListener('visibilitychange',onVisibility);};
 const cancel=()=>{if(done)return;done=true;cleanup();};
 const check=()=>{
  if(done)return;
  if(document.hidden){timer=setTimeout(check,1000);return;}
  if(Date.now()<runAt){timer=setTimeout(check,Math.max(250,runAt-Date.now()));return;}
  done=true;cleanup();callback();
 };
 const onVisibility=()=>{if(!document.hidden)check();};
 timer=setTimeout(check,Math.max(250,runAt-Date.now()));
 document.addEventListener('visibilitychange',onVisibility);
 return cancel;
}
let autoRefreshTimer=null,analysisBusy=false,manualScanQueued=false,autoRefreshPending=false,autoRefreshEnabled=false,nextScanAt=0,currentScanProgress={done:0,total:Object.keys(pairs).length};
function runDueAutoRefresh(){
 if(!autoRefreshEnabled||!nextScanAt||Date.now()<nextScanAt||isForexWeekend())return false;
 const cancel=autoRefreshTimer;
 autoRefreshTimer=null;nextScanAt=0;
 if(typeof cancel==='function')cancel();
 if(analysisBusy){autoRefreshPending=true;return true;}
 autoRefreshPending=false;
 analyze();
 return true;
}
function ensureAutoRefreshScheduled(){
 if(!autoRefreshEnabled||isForexWeekend())return;
 // Une échéance arrivée pendant une analyse est lancée dès que celle-ci libère le verrou.
 if(autoRefreshPending){
  if(analysisBusy)return;
  autoRefreshPending=false;
  if(autoRefreshTimer!==null&&typeof autoRefreshTimer==='function')autoRefreshTimer();
  autoRefreshTimer=null;nextScanAt=0;
  setTimeout(()=>{if(!analysisBusy&&!isForexWeekend())analyze();else if(analysisBusy)autoRefreshPending=true;},0);
  return;
 }
 if(autoRefreshTimer!==null&&nextScanAt===0){
  if(typeof autoRefreshTimer==='function')autoRefreshTimer();
  autoRefreshTimer=null;
 }
 if(nextScanAt>0&&Date.now()>=nextScanAt){runDueAutoRefresh();return;}
 if(autoRefreshTimer!==null)return;
 if(!nextScanAt)nextScanAt=nextM5CheckAt();
 const scheduledAt=nextScanAt;
 autoRefreshTimer=scheduleM5(()=>{
  autoRefreshTimer=null;nextScanAt=0;
  if(analysisBusy){autoRefreshPending=true;return;}
  autoRefreshPending=false;
  analyze();
 },scheduledAt);
}
function updateScanCountdown(){
 const el=$('scan-countdown'),clock=$('scan-countdown-time'),fill=$('scan-countdown-fill');if(!el)return;
 const showState=(message,time='--:--',percent=0)=>{el.textContent=message;if(clock)clock.textContent=time;if(fill)fill.style.width=Math.max(0,Math.min(100,percent))+'%';};
 if(isForexWeekend()){showState('Pause week-end · reprise automatique à la réouverture','PAUSE',0);return;}
 if(!navigator.onLine){showState('Connexion réseau indisponible','HORS LIGNE',0);return;}
 ensureAutoRefreshScheduled();
 if(autoRefreshPending&&analysisBusy){showState('Scan M5 en cours · prochain cycle en attente de fin d’analyse','ANALYSE',0);return;}
 if(!nextScanAt&&analysisBusy){showState('Scan M5 en cours · '+currentScanProgress.done+'/'+currentScanProgress.total+' paires','ANALYSE',0);return;}
 if(!nextScanAt){showState('Réarmement du programmateur automatique…','--:--',0);return;}
 const remainingMs=Math.max(0,nextScanAt-Date.now()),left=Math.ceil(remainingMs/1000);
 const minutes=Math.floor(left/60),seconds=left%60;
 const remainingPercent=Math.max(0,Math.min(100,Math.ceil(remainingMs/REFRESH_MS*100)));showState(left===0?'Prochain scan : démarrage…':'Temps restant · '+remainingPercent+' %',String(minutes).padStart(2,'0')+':'+String(seconds).padStart(2,'0'),remainingPercent);
}
setInterval(updateScanCountdown,1000);
document.addEventListener('visibilitychange',()=>{
 if(!document.hidden){if(runDueAutoRefresh())return;ensureAutoRefreshScheduled();updateScanCountdown();}
});
window.addEventListener('offline',updateScanCountdown);
window.addEventListener('online',updateScanCountdown);
function ema(v,n){let o=Array(v.length).fill(null);if(v.length<n)return o;let p=avg(v.slice(0,n));o[n-1]=p;let k=2/(n+1);for(let i=n;i<v.length;i++){p=v[i]*k+p*(1-k);o[i]=p;}return o;}
function rsi(v,n=14){let o=Array(v.length).fill(null),g=0,l=0;if(v.length<=n)return o;for(let i=1;i<=n;i++){let d=v[i]-v[i-1];g+=Math.max(d,0);l+=Math.max(-d,0);}g/=n;l/=n;o[n]=l===0?100:100-100/(1+g/l);for(let i=n+1;i<v.length;i++){let d=v[i]-v[i-1];g=(g*(n-1)+Math.max(d,0))/n;l=(l*(n-1)+Math.max(-d,0))/n;o[i]=l===0?100:100-100/(1+g/l);}return o;}
function calc(b){const c=b.map(x=>x.close),r=rsi(c),m12=ema(c,12),m26=ema(c,26),line=c.map((_,i)=>m12[i]===null||m26[i]===null?null:m12[i]-m26[i]),first=line.findIndex(x=>x!==null),sigPart=ema(line.slice(first).map(Number),9),sig=Array(c.length).fill(null);sigPart.forEach((v,j)=>sig[first+j]=v);return {r,line,sig};}
function price(v,p){return Number(v).toFixed(p.includes('JPY')?3:5);}
function updateScanProgress(done,total,state='Analyse automatique en cours'){
 currentScanProgress={done:Math.max(0,Number(done)||0),total:Math.max(0,Number(total)||0)};
 const bar=$('scan-progress-bar'),label=$('scan-progress-label');if(!bar||!label)return;
 const percent=total?Math.max(0,Math.min(100,Math.round(done/total*100))):0;
 bar.value=percent;bar.setAttribute('aria-valuenow',String(percent));
 label.textContent=state+' · '+percent+' % · '+done+'/'+total+' paires';
}
async function analyze(manual=false){
 if(isForexWeekend()){$('status').textContent=WEEKEND_PAUSE_MESSAGE;$('scan-countdown').textContent='Pause week-end · aucune analyse ni requête de marché';return;}
 if(analysisBusy){if(manual){manualScanQueued=true;$('status').textContent='Analyse en cours · nouvelle analyse complète demandée, elle démarrera juste après.';}return;}
 analysisBusy=true;
 let completedPairs=0;
 const total=Object.keys(pairs).length;
 currentScanProgress={done:0,total};
 updateScanProgress(0,total);
 
 $('status').textContent='Analyse des '+total+' paires Forex M5…';
 try{
  const scans=await Promise.all(Object.entries(pairs).map(async([pair,symbol])=>{
   try{
    const {response,data}=await fetchJsonDedup(API+'/'+symbol+'/ohlc?interval=5m&limit=500',{cache:'no-store'});
    if(!response.ok)throw Error('HTTP '+response.status);
    const b=prepareClosedOHLCBars(data.bars);
    validateRecentM5Continuity(b,5);
    if(b.length<230)throw Error('Historique insuffisant');
    const latestCloseTime=new Date(b[b.length-1].time).getTime()+300000;
    if(!Number.isFinite(latestCloseTime))throw Error('Horodatage de bougie M5 invalide');
    if(latestCloseTime-Date.now()>120000)throw Error('Horodatage M5 dans le futur · analyse refusée');
    if(Date.now()-latestCloseTime>900000)throw Error('Données M5 trop anciennes · dernier cours clôturé indisponible');
    const [m15Result,h1Result]=await Promise.allSettled([fetchMonitorTimeframe(symbol,'15m',900000),fetchMonitorTimeframe(symbol,'1h',3600000)]);
    let m15={direction:'INDISPONIBLE'},h1={direction:'INDISPONIBLE'},higherFrameError='';
    if(m15Result.status==='fulfilled'){try{m15=timeframeBias(m15Result.value,900000,true);}catch(e){higherFrameError='M15 : '+e.message;}}else higherFrameError='M15 : '+m15Result.reason.message;
    if(h1Result.status==='fulfilled'){try{h1=timeframeBias(h1Result.value,3600000,false);}catch(e){higherFrameError+=(higherFrameError?' · ':'')+'H1 : '+e.message;}}else higherFrameError+=(higherFrameError?' · ':'')+'H1 : '+h1Result.reason.message;
    const higherBull=!higherFrameError&&m15.direction==='HAUSSIÈRE'&&h1.direction==='HAUSSIÈRE';
    const higherBear=!higherFrameError&&m15.direction==='BAISSIÈRE'&&h1.direction==='BAISSIÈRE';
    const derivCheck=null,derivCheckError='';const x=calc(b),i=b.length-1,last=b[i],signal=trendPullbackSignal(b,m15Result.status==='fulfilled'?m15Result.value:[],h1Result.status==='fulfilled'?h1Result.value:[]);const strategySignal=rsiMacdStrategySignal(b,m15,h1,higherFrameError),activeSignal=strategySignal.direction?strategySignal:signal;
    const s=activeSignal.direction==='HAUSSIÈRE'?1:activeSignal.direction==='BAISSIÈRE'?-1:0;
    const labels=activeSignal.direction?[activeSignal.label||'TREND PULLBACK · repli EMA20 puis reprise · RSI/MACD confirmés · modèle '+activeSignal.modelBars+' bougies · une seule bougie suivante']:[];
    const rules={},quality=null,conflict=false;
    return {pair,b,x,i,last,rules,s,labels,filterNote:activeSignal.reason,m15,h1,higherFrameError,quality,conflict,signal:activeSignal,derivCheck,derivCheckError,error:null};
   }catch(e){return {pair,error:e.message};}
   finally{completedPairs++;updateScanProgress(completedPairs,total);$('status').textContent='Analyse des '+total+' paires Forex · '+completedPairs+'/'+total+' terminée(s)…';}
  }));
  const valid=scans.filter(x=>!x.error),signals=valid.filter(x=>x.labels.length),errors=scans.filter(x=>x.error);
  $('auto-results').innerHTML=scans.map(x=>{
   const hasSignal=!x.error&&x.labels.length>0,cls=x.error?'unavailable':!hasSignal?'neutral':x.s===1?'bullish':x.s===-1?'bearish':'mixed';
   const status=x.error?'DONNÉES INDISPONIBLES':!hasSignal?'AUCUNE DÉTECTION':x.s===1?'CONDITIONS HAUSSIÈRES PRÉSENTES':x.s===-1?'CONDITIONS BAISSIÈRES PRÉSENTES':'CONDITIONS MIXTES';
   const candleClose=!x.error?new Date(x.last.time).getTime()+300000:0,candleAge=!x.error?Math.max(0,Math.floor((Date.now()-candleClose)/60000)):null;
   const candleCloseUtc=!x.error?new Date(candleClose).toISOString().replace('T',' ').replace('.000Z',' UTC'):'';
   const rsiValue=!x.error&&x.x.r[x.i]!==null?x.x.r[x.i].toFixed(2):'—';
   const qualityText=x.error?'Contrôle impossible':x.conflict?'Conditions haussières et baissières contradictoires · signal refusé':hasSignal?(x.signal?.label||'Signal confirmé')+' · résultat limité à la prochaine bougie M5':'Clôture M5 confirmée · '+(x.signal?.reason||'aucune condition complète');
   const diagnostic=!x.error?(x.signal?.reason||'Aucune condition complète'):'';
   const extra=!x.error?(x.labels.length?'':' · '+diagnostic):'';
   return '<article class="detection-row '+cls+'"><div class="detection-top"><b>'+x.pair+'</b><strong>'+status+'</strong></div><div class="detection-detail">'+(x.error?x.error:'RSI '+rsiValue+(x.labels.length?' · '+x.labels.join(' ; '):extra))+'</div><small class="detection-quality">'+qualityText+(!x.error?' · clôture UTC '+candleCloseUtc+' · clôturée il y a '+candleAge+' min':'')+(hasSignal?' · Sens '+(x.s===1?'haussier':x.s===-1?'baissier':'mixte'):' · Pas de signal confirmé')+(x.derivCheck?' · Contrôle Deriv : '+x.derivCheck.bars+' bougies communes · Δ RSI '+x.derivCheck.rsiDelta.toFixed(2)+' · Δ MACD '+x.derivCheck.macdDelta.toFixed(8)+' · clôture moyenne '+x.derivCheck.meanClosePips.toFixed(2)+' pip · dernière clôture '+x.derivCheck.lastClosePips.toFixed(2)+' pip':x.derivCheckError?' · Contrôle Deriv indisponible : '+x.derivCheckError:'')+'</small></article>';
  }).join('');
  renderDetectorTimers();$('bars').textContent=valid.length+'/'+total;$('updated').textContent='Scan UTC : '+new Date().toISOString().slice(11,19);
  $('source').textContent='Source d’analyse : BiQuote · M5 UTC | Contrôle indépendant : Deriv public';$('pair-label').textContent=signals.length+' paire(s) avec condition détectée(s)';
  $('signal-note').textContent=signals.length?signals.length+' signal(aux) technique(s) détecté(s)':'Aucun signal confirmé · stratégies RSI/MACD et Trend Pullback contrôlées';
  $('direction').textContent=signals.length?(signals.length===1?(signals[0].s===1?'HAUSSIÈRE':signals[0].s===-1?'BAISSIÈRE':'MIXTE'):'VOIR LES RÉSULTATS'):'NEUTRE';
  $('direction').style.color=signals.some(x=>x.s===1)?'var(--green)':signals.some(x=>x.s===-1)?'var(--red)':'var(--amber)';
  const chosen=signals[0]||valid[0];
  $('price').textContent=chosen?price(chosen.last.close,chosen.pair):'—';
  if(errors.length===total)throw Error('Aucune paire Forex n’a pu être analysée.');
  $('status').textContent='Scan terminé : '+valid.length+'/'+total+' paires Forex analysées, '+signals.length+' condition(s) détectée(s).'+(errors.length?' '+errors.length+' paire(s) indisponible(s).':'');
 }catch(e){$('status').textContent='Erreur : '+e.message+' Aucun cours fictif ne sera affiché.';}
 finally{updateScanProgress(completedPairs,total,completedPairs===total?'Scan automatique terminé':'Scan interrompu');btn.disabled=false;analysisBusy=false;currentScanProgress={done:completedPairs,total};
 // Si l’échéance M5 survient pendant une analyse, celle-ci compte comme le cycle : ne pas lancer un second scan en boucle.
// Le prochain cycle est toujours réarmé après libération du verrou d’analyse.
 autoRefreshPending=false;
 if(manualScanQueued){manualScanQueued=false;setTimeout(()=>analyze(true),0);}
 else{ensureAutoRefreshScheduled();if(autoRefreshEnabled)$('status').textContent+=' Prochain contrôle aligné sur la clôture M5 (+7 s).';}
 updateScanCountdown();}
}

const DETECTOR_CANDLE_MS=5*60*1000;
function renderDetectorTimers(){
 document.querySelectorAll('.flash-window[data-signal-close]').forEach(row=>{
  const close=Number(row.dataset.signalClose);
  if(!Number.isFinite(close))return;
  const elapsed=Math.max(0,Date.now()-close);
  const phase=elapsed<DETECTOR_CANDLE_MS?1:elapsed<2*DETECTOR_CANDLE_MS?2:elapsed<3*DETECTOR_CANDLE_MS?3:4;
  row.classList.remove('signal-phase-1','signal-phase-2','signal-phase-3','signal-phase-4','flash-active');
  row.classList.add('signal-phase-'+phase);
  const timer=row.querySelector('.detection-timer');
  if(timer){
   const labels={1:'1re bougie : aucune animation',2:'2e bougie : couleur modifiée',3:'3e bougie : clignotement',4:'4e bougie : animation arrêtée'};
   timer.textContent=labels[phase]+' · détectée il y a '+Math.floor(elapsed/60000)+' min';
  }
 });
}
setInterval(renderDetectorTimers,1000);

const DETECTION_HISTORY_KEY='trend-detector-detection-history-v1';
let detectionHistory=[],historyNeedsNormalization=false;
try{const saved=JSON.parse(localStorage.getItem(DETECTION_HISTORY_KEY)||'[]');if(Array.isArray(saved)){const normalized=normalizeDetectionHistory(saved);detectionHistory=normalized.items.slice(0,100);historyNeedsNormalization=normalized.changed;}}catch(e){}
function detectionIdentity(item){
 const raw=item.candleTime??item.time,stamp=new Date(raw).getTime();
 // Regroupe les timestamps différents appartenant à la même bougie M5.
 const candleBucket=Number.isFinite(stamp)?Math.floor(stamp/300000):String(raw).trim();
 return [String(item.pair||'').trim().toUpperCase(),candleBucket,String(item.direction||'').trim().toUpperCase(),String(item.strategy||'').trim()].join('|');
}
function detectionRules(item){
 const values=[...(Array.isArray(item.rules)?item.rules:[])];
 if(item.rule)values.push(...String(item.rule).split(' + '));
 return [...new Set(values.map(x=>String(x).trim()).filter(Boolean))];
}
function normalizeDetectionHistory(items){
 const byKey=new Map();let changed=false;
 const rank={'EN COURS':1,'NEUTRE':2,'PERDUE':3,'GAGNÉE':3};
 for(const source of items){
  if(!source||!source.pair||!source.direction)continue;
  if(source.status==='EN COURS'&&!source.strategy){changed=true;continue;}
  const item={...source},key=detectionIdentity(item),existing=byKey.get(key);
  if(!existing){item.key=key;item.rules=detectionRules(item);item.rule=item.rules.join(' + ');byKey.set(key,item);if(source.key!==key||!Array.isArray(source.rules))changed=true;continue;}
  changed=true;
  const rules=[...new Set([...detectionRules(existing),...detectionRules(item)])];
  existing.rules=rules;existing.rule=rules.join(' + ');
  if(!existing.snapshot&&item.snapshot)existing.snapshot=item.snapshot;
  if(!existing.strategy&&item.strategy)existing.strategy=item.strategy;
  if((rank[item.status]??0)>(rank[existing.status]??0)){existing.status=item.status;existing.closedAt=item.closedAt;}
  if(!existing.closedAt&&item.closedAt)existing.closedAt=item.closedAt;
 }
 return {items:[...byKey.values()].sort((a,b)=>new Date(b.time)-new Date(a.time)),changed};
}
function appendHistorySchematic(row,item){
 const snap=item.snapshot;if(!snap||!Array.isArray(snap.bars)||!snap.bars.length)return;
 const wrap=document.createElement('div');wrap.className='history-schematic';
 const heading=document.createElement('b');heading.textContent='Schéma OHLC réel · bougies de confirmation';wrap.append(heading);
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 320 132');svg.setAttribute('role','img');svg.setAttribute('aria-label','Schéma en chandeliers calculé à partir des cours OHLC enregistrés au moment du signal');
 const lows=snap.bars.map(c=>c.low),highs=snap.bars.map(c=>c.high),lo=Math.min(...lows),hi=Math.max(...highs),span=Math.max(hi-lo,Number.EPSILON);
 snap.bars.forEach((c,j)=>{const x=34+j*58,cY=v=>112-(v-lo)/span*92,up=c.close>=c.open,color=up?'#35d49a':'#ff7185';
  const wick=document.createElementNS(svg.namespaceURI,'line');wick.setAttribute('x1',x+12);wick.setAttribute('x2',x+12);wick.setAttribute('y1',cY(c.high));wick.setAttribute('y2',cY(c.low));wick.setAttribute('stroke',color);wick.setAttribute('stroke-width','2');svg.append(wick);
  const body=document.createElementNS(svg.namespaceURI,'rect');body.setAttribute('x',x+5);body.setAttribute('y',Math.min(cY(c.open),cY(c.close)));body.setAttribute('width','14');body.setAttribute('height',Math.max(2,Math.abs(cY(c.open)-cY(c.close))));body.setAttribute('rx','2');body.setAttribute('fill',color);svg.append(body);
  const label=document.createElementNS(svg.namespaceURI,'text');label.setAttribute('x',x+12);label.setAttribute('y','127');label.setAttribute('text-anchor','middle');label.setAttribute('class','history-candle-label');label.textContent=String(j+1);svg.append(label);
 });
 wrap.append(svg);
 const score=document.createElement('p');score.className='history-score';score.textContent='Contexte confirmé · H1 '+(snap.timeframes?.H1||snap.timeframes?.h1||'—')+' · M15 '+(snap.timeframes?.M15||snap.timeframes?.m15||'—')+' · Modèle '+(snap.bars.length)+' bougies · résultat sur la prochaine bougie M5 uniquement.';wrap.append(score);
 const values=document.createElement('p');values.className='history-indicators';values.textContent='RSI bleu (14) : '+(snap.rsi?.length?snap.rsi[snap.rsi.length-1].toFixed(2):'—')+' · MACD rouge : '+(snap.macdMain?.length?snap.macdMain[snap.macdMain.length-1].toFixed(6):'—');wrap.append(values);
 const checks=document.createElement('p');checks.className='history-checks';checks.textContent=(snap.checks||[]).map(c=>(c[1]===true?'✓ ':c[1]===false?'○ ':'— ')+c[0]+(typeof c[1]==='string'?' · '+c[1]:'')).join(' · ');wrap.append(checks);
 const result=document.createElement('p');result.className='history-five-result';result.textContent=item.status==='EN COURS'?'Résultat : en attente de la clôture de la prochaine bougie M5':item.status+' · clôture de la prochaine bougie : '+(Number.isFinite(item.finalClose)?item.finalClose:'—');wrap.append(result);
 row.append(wrap);
}
function strategyLabel(key){
 if(key==='trend_pullback')return 'TREND PULLBACK · EMA20/EMA50 · M15/H1';
 if(key==='principale')return 'STRATÉGIE PRINCIPALE · RSI franchit 30/70 · M15/H1';
 if(key==='principale_zone')return 'STRATÉGIE SECONDAIRE · RSI 30–70';
 if(key==='rsi_30_70')return 'Ancienne stratégie · RSI 30/70';
 if(key==='zone_30_70')return 'Ancienne stratégie · RSI 30–70';
 return 'Stratégie non identifiée · '+(key||'non précisée');
}
function appendSafetyBadge(top,item){
 const labels={principale:'STRATÉGIE PRINCIPALE',principale_zone:'STRATÉGIE SECONDAIRE',trend_pullback:'TREND PULLBACK',rsi_30_70:'ANCIENNE RÈGLE',zone_30_70:'ANCIENNE RÈGLE'};
 const label=labels[item.strategy];if(!label)return;
 const badge=document.createElement('span');
 badge.className='safety-badge';
 badge.textContent=label;
 badge.title='Identification de la stratégie ayant généré cette prédiction ; ne représente pas une probabilité de gain.';
 top.append(badge);
}
function renderPredictionHistory(){
 const root=$('predictions-list');if(!root)return;
 root.replaceChildren();
 const activeAll=detectionHistory.filter(x=>x.status==='EN COURS'&&['trend_pullback','principale','principale_zone'].includes(x.strategy));
 // Une seule prédiction très confirmée par paire ; les autres restent conservées et évaluées dans l'historique.
 const active=activeAll.sort((a,b)=>new Date(b.time)-new Date(a.time));
 const nonEvaluable=[];
 const count=$('predictions-count');if(count)count.textContent=String(active.length);
 if(!active.length&&!nonEvaluable.length){root.textContent='Aucune prédiction confirmée pour le moment. La stratégie principale exige l’accord M15/H1 ; la secondaire et Trend Pullback suivent leurs propres filtres.';return;}
 [...active,...nonEvaluable].slice(0,50).forEach(item=>{
  const row=document.createElement('article');row.className='history-entry '+(item.direction==='HAUSSIÈRE'?'bullish':item.direction==='BAISSIÈRE'?'bearish':'mixed')+(['principale','principale_zone','rsi_30_70','zone_30_70'].includes(item.strategy)?' zone-30-70 flash-window':'');
  if(['principale','principale_zone','rsi_30_70','zone_30_70'].includes(item.strategy)){const candleStamp=new Date(item.candleTime??item.time).getTime();if(Number.isFinite(candleStamp))row.dataset.signalClose=String(candleStamp+300000);}
  const top=document.createElement('div');top.className='history-entry-top';
  const pair=document.createElement('b');pair.textContent=item.pair;
  const direction=document.createElement('strong');direction.textContent=item.direction+' · '+(item.status||'EN COURS');top.append(pair,direction);appendSafetyBadge(top,item);
  const detail=document.createElement('p');detail.textContent=(item.rule||'Signal technique')+' · RSI '+(item.rsi??'—')+' · '+strategyLabel(item.strategy);
  const levels=document.createElement('p');levels.textContent='Clôture de confirmation : '+(Number.isFinite(item.entry)?item.entry:'—')+' · évaluation limitée à la prochaine bougie M5';
  const time=document.createElement('small');time.textContent='Détecté : '+new Date(item.time).toLocaleString('fr-FR');
  row.append(top,detail,levels,time);
  if(['principale','principale_zone','rsi_30_70','zone_30_70'].includes(item.strategy)){const timer=document.createElement('small');timer.className='detection-timer';timer.textContent='1re bougie : aucune animation';row.append(timer);}
  appendHistorySchematic(row,item);root.append(row);
 });
 renderDetectorTimers();
}
function renderDetectionHistory(){
 const root=$('detection-history-list');if(!root)return;
 root.replaceChildren();
 const completed=detectionHistory.filter(x=>['GAGNÉE','PERDUE','NEUTRE','ANNULÉE'].includes(x.status));
 const measured=completed.filter(x=>['GAGNÉE','PERDUE','NEUTRE'].includes(x.status));
 const wins=measured.filter(x=>x.status==='GAGNÉE').length,losses=measured.filter(x=>x.status==='PERDUE').length,neutral=measured.filter(x=>x.status==='NEUTRE').length,closed=wins+losses,rate=closed?100*wins/closed:null;
 const count=$('completed-count');if(count)count.textContent=String(completed.length);
 const summary=$('reliability-summary');
 if(summary){
  summary.replaceChildren();
  const strategies=[['principale','STRATÉGIE PRINCIPALE'],['principale_zone','STRATÉGIE SECONDAIRE'],['trend_pullback','TREND PULLBACK']];
  strategies.forEach(([strategy,label])=>{
   const sample=completed.filter(x=>x.strategy===strategy&&['GAGNÉE','PERDUE','NEUTRE'].includes(x.status));
   const strategyWins=sample.filter(x=>x.status==='GAGNÉE').length;
   const strategyLosses=sample.filter(x=>x.status==='PERDUE').length;
   const strategyNeutral=sample.filter(x=>x.status==='NEUTRE').length;
   const evaluated=strategyWins+strategyLosses;
   const percentage=evaluated>=30?100*strategyWins/evaluated:null;
   const card=document.createElement('div');card.className='reliability-card';
   const small=document.createElement('small');small.textContent=label;
   const strong=document.createElement('b');strong.textContent=percentage===null?'—':percentage.toFixed(1)+' %';
   const detail=document.createElement('small');detail.textContent=evaluated+' résultat(s) évalué(s) · '+strategyWins+' gagnée(s) · '+strategyLosses+' perdue(s) · '+strategyNeutral+' neutre(s) exclue(s)';
   card.append(small,strong,detail);summary.append(card);
  });
 }
 const chart=$('evaluation-chart');
 if(chart){
  const values=[['Gagnées',wins,'#22c55e'],['Perdues',losses,'#ef4444'],['Neutres',neutral,'#f59e0b']];
  const max=Math.max(1,...values.map(x=>x[1]));chart.replaceChildren();
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 600 140');svg.setAttribute('role','presentation');
  values.forEach((v,i)=>{const y=8+i*44;const label=document.createElementNS(svg.namespaceURI,'text');label.setAttribute('x','0');label.setAttribute('y',String(y+14));label.setAttribute('class','chart-label');label.textContent=v[0];svg.append(label);const bg=document.createElementNS(svg.namespaceURI,'rect');bg.setAttribute('x','105');bg.setAttribute('y',String(y));bg.setAttribute('width','430');bg.setAttribute('height','22');bg.setAttribute('rx','6');bg.setAttribute('class','chart-track');svg.append(bg);const bar=document.createElementNS(svg.namespaceURI,'rect');bar.setAttribute('x','105');bar.setAttribute('y',String(y));bar.setAttribute('width',String(430*v[1]/max));bar.setAttribute('height','22');bar.setAttribute('rx','6');bar.setAttribute('fill',v[2]);svg.append(bar);const value=document.createElementNS(svg.namespaceURI,'text');value.setAttribute('x','550');value.setAttribute('y',String(y+16));value.setAttribute('class','chart-count');value.textContent=String(v[1]);svg.append(value);});
  chart.append(svg);const note=document.createElement('p');note.className='chart-caption';note.textContent=closed>=30?('Taux descriptif combiné : '+rate.toFixed(1)+' % sur '+closed+' résultats gagnés ou perdus. Les résultats neutres sont exclus ; ce taux ne garantit pas les performances futures.'):'Échantillon insuffisant : taux global masqué jusqu’à 30 résultats gagnés ou perdus ('+closed+'/30). Les statistiques détaillées restent séparées par stratégie.';chart.append(note);
 }
 if(!completed.length){root.textContent='Aucun résultat terminé pour le moment. Les prédictions en cours sont affichées dans Prédictions.';return;}
 completed.slice(0,50).forEach(item=>{const row=document.createElement('article');row.className='history-entry '+(item.direction==='HAUSSIÈRE'?'bullish':item.direction==='BAISSIÈRE'?'bearish':'mixed');const top=document.createElement('div');top.className='history-entry-top';const pair=document.createElement('b');pair.textContent=item.pair;const direction=document.createElement('strong');direction.textContent=item.direction+' · '+item.status;top.append(pair,direction);appendSafetyBadge(top,item);const detail=document.createElement('p');detail.textContent=(item.rule||'Signal technique')+' · RSI '+(item.rsi??'—')+' · '+strategyLabel(item.strategy)+' · clôture de confirmation '+(item.entry??'—')+' · clôture suivante '+(item.finalClose??'—')+(item.resultReason?' · '+item.resultReason:'');const time=document.createElement('small');time.textContent='Détecté : '+new Date(item.time).toLocaleString('fr-FR')+(item.closedAt?' · Terminé : '+new Date(item.closedAt).toLocaleString('fr-FR'):'');row.append(top,detail,time);appendHistorySchematic(row,item);root.append(row);});
}
function renderSignalTabs(show='predictions'){
 const predictions=show==='predictions',p=$('predictions-panel'),h=$('history-panel'),pt=$('predictions-tab'),ht=$('history-tab');
 if(p)p.hidden=!predictions;if(h)h.hidden=predictions;
 if(pt){pt.classList.toggle('active',predictions);pt.setAttribute('aria-selected',String(predictions));}
 if(ht){ht.classList.toggle('active',!predictions);ht.setAttribute('aria-selected',String(!predictions));}
}

function persistDetectionHistory(){try{localStorage.setItem(DETECTION_HISTORY_KEY,JSON.stringify(detectionHistory));}catch(e){}}
if(historyNeedsNormalization){persistDetectionHistory();historyNeedsNormalization=false;}
function evaluateDetectionHistory(pair,bars,macd,signal,rsiValues){
 let changed=false;
 const keep=[];
 for(const item of detectionHistory){
  if(item.pair!==pair||item.status!=='EN COURS'||(item.strategy!=='trend_pullback'&&item.strategy!=='principale'&&item.strategy!=='principale_zone')){keep.push(item);continue;}
  const start=bars.findIndex(bar=>new Date(bar.time).getTime()===new Date(item.candleTime).getTime());
  if(start<0){const latest=bars.length?new Date(bars[bars.length-1].time).getTime():NaN,signalTime=new Date(item.candleTime).getTime();if(Number.isFinite(latest)&&Number.isFinite(signalTime)&&latest>signalTime+300000){item.status='ANNULÉE';item.resultReason='Bougie suivante absente des données';item.closedAt=bars[bars.length-1].time;changed=true;}keep.push(item);continue;}
  // Toutes les stratégies sont évaluées sur l'unique bougie M5 suivante.
  const resultIndex=start+1;
  if(resultIndex>=bars.length){keep.push(item);continue;}
  const signalStamp=new Date(bars[start].time).getTime(),resultStamp=new Date(bars[resultIndex].time).getTime();
  if(!Number.isFinite(signalStamp)||resultStamp-signalStamp!==300000){item.status='ANNULÉE';item.resultReason='Lacune dans la séquence M5 · résultat non calculable';item.closedAt=bars[resultIndex].time;changed=true;keep.push(item);continue;}
  const sign=item.direction==='HAUSSIÈRE'?1:-1;
  const finalBar=bars[resultIndex],movement=sign*(finalBar.close-finalBar.open);
  item.status=movement>0?'GAGNÉE':movement<0?'PERDUE':'NEUTRE';
  item.closedAt=finalBar.time;item.finalClose=finalBar.close;item.resultCandle=1;
  item.resultCandleDirection=finalBar.close>finalBar.open?'HAUSSIÈRE':finalBar.close<finalBar.open?'BAISSIÈRE':'DOJI';
  changed=true;keep.push(item);
 }
 if(changed){detectionHistory=keep.slice(0,100);persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();}
}

function saveDetection(pair,rule,direction,rsiValue,candleTime,entry,strategy,snapshot){
 const stamp=new Date(candleTime).getTime();if(!Number.isFinite(stamp)||!Number.isFinite(entry))return;
 const key=[String(pair).trim().toUpperCase(),Math.floor(stamp/300000),String(direction).trim().toUpperCase(),String(strategy||'').trim()].join('|');
 const existing=detectionHistory.find(x=>x.key===key);
 if(existing){if(!existing.rules.includes(String(rule).trim())){existing.rules.push(String(rule).trim());existing.rule=existing.rules.join(' + ');persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();}return;}
 detectionHistory.unshift({key,pair,rule,rules:[String(rule).trim()],direction,rsi:Number(rsiValue).toFixed(2),
  strategy,time:new Date(stamp).toISOString(),candleTime,status:'EN COURS',entry:Number(entry),...(snapshot?{snapshot}:{})});
 detectionHistory=detectionHistory.slice(0,100);persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();
}

$('clear-detection-history')?.addEventListener('click',()=>{
 detectionHistory=detectionHistory.filter(x=>!['GAGNÉE','PERDUE','NEUTRE','ANNULÉE'].includes(x.status));
 persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();
});
$('predictions-tab')?.addEventListener('click',()=>renderSignalTabs('predictions'));
$('history-tab')?.addEventListener('click',()=>renderSignalTabs('history'));
renderSignalTabs('predictions');renderPredictionHistory();renderDetectionHistory();
$('export-history')?.addEventListener('click',()=>{
 const rows=[['Date UTC','Paire','Stratégie','Règle','Direction prévue','RSI','Clôture de confirmation','Clôture bougie suivante','Résultat']];
 detectionHistory.slice().reverse().forEach(x=>rows.push([x.time,x.pair,strategyLabel(x.strategy),x.rule,x.direction,x.rsi,x.entry??'',x.finalClose??'',x.status||'EN COURS']));
 const csv='\uFEFF'+rows.map(row=>row.map(value=>'"'+String(value??'').replace(/"/g,'""')+'"').join(';')).join('\r\n');
 const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'}),url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download='trend-detector-historique.csv';document.body.append(link);link.click();link.remove();URL.revokeObjectURL(url);
});
$('analyze').addEventListener('click',()=>analyze(true));
// Après le premier chargement manuel, réactualiser les données et recalculer les indicateurs toutes les 5 minutes.
autoRefreshEnabled=true;
// Le premier scan des 7 paires Forex démarre automatiquement à l'ouverture du laboratoire.

// --- Stratégie MACD + RSI synchronisée avec le détecteur GitHub ---
const monitorPairs = {
  'EUR/USD':'EURUSD','AUD/USD':'AUDUSD','GBP/USD':'GBPUSD',
  'USD/JPY':'USDJPY','USD/CHF':'USDCHF','USD/CAD':'USDCAD','NZD/USD':'NZDUSD'
};
const MONITOR_STATE_KEY='trend-detector-monitor-state-v1';
function loadMonitorPairs(){try{const saved=JSON.parse(localStorage.getItem(MONITOR_STATE_KEY)||'{}');const pairs=saved&&saved.pairs&&typeof saved.pairs==='object'?saved.pairs:{};delete pairs['XAU/USD'];return pairs;}catch(e){return {};}}
function persistMonitorPairs(){try{localStorage.setItem(MONITOR_STATE_KEY,JSON.stringify({pairs:monitorState.pairs}));}catch(e){monitorStatus('Surveillance active · mémoire locale indisponible : les doublons peuvent réapparaître après fermeture.');}}
const monitorState = {timer:null,active:false,pairs:loadMonitorPairs()};
function monitorStatus(message){$('monitor-status').textContent=message;}
function monitorNotify(title,body){
  if('Notification' in window && Notification.permission==='granted'){
    try{new Notification(title,{body});}catch(e){}
  }
  $('monitor-log').textContent=new Date().toLocaleTimeString('fr-FR')+' — '+title+' : '+body;
}
function monitorMacdSignal(closes){
  const fast=ema(closes,12),slow=ema(closes,26);
  const main=closes.map((_,i)=>fast[i]===null||slow[i]===null?null:fast[i]-slow[i]);
  const valid=main.map((v,i)=>({v,i})).filter(x=>x.v!==null);
  const sigValues=ema(valid.map(x=>x.v),9),signal=Array(main.length).fill(null);
  valid.forEach((x,j)=>signal[x.i]=sigValues[j]);
  return {main,signal};
}
function timeframeBias(bars,stepMs=900000,requireCandlePattern=true){
 const closes=bars.map(x=>x.close),e20=ema(closes,20),e50=ema(closes,50),rv=rsi(closes,14),i=bars.length-1;
 if(i<50||e20[i]===null||e50[i]===null||rv[i]===null)throw new Error('indicateurs multi-unités insuffisants');
 const up=e20[i]>e50[i]&&bars[i].close>e20[i]&&rv[i]>=50&&(!requireCandlePattern||confirmCandlePattern(bars.slice(-3),'HAUSSIÈRE',stepMs));
 const down=e20[i]<e50[i]&&bars[i].close<e20[i]&&rv[i]<=50&&(!requireCandlePattern||confirmCandlePattern(bars.slice(-3),'BAISSIÈRE',stepMs));
 return {direction:up?'HAUSSIÈRE':down?'BAISSIÈRE':'NEUTRE',rsi:rv[i],close:bars[i].close,candlePattern:!requireCandlePattern||up||down};
}

function macdLinesParallel(main,signal,direction){
 const sign=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0;
 if(!sign||!Array.isArray(main)||!Array.isArray(signal)||main.length<3||signal.length<3)return false;
 const m=main.slice(-3).map(Number),s=signal.slice(-3).map(Number);
 if([...m,...s].some(v=>!Number.isFinite(v)))return false;
 const ms=[m[1]-m[0],m[2]-m[1]],ss=[s[1]-s[0],s[2]-s[1]];
 if(!ms.every((v,i)=>sign*v>0&&sign*ss[i]>0&&Math.abs(v-ss[i])<=.35*Math.max(Math.abs(v),Math.abs(ss[i]))))return false;
 const gaps=m.map((v,i)=>v-s[i]);
 if(!gaps.every(g=>g!==0&&Math.sign(g)===Math.sign(gaps[0])))return false;
 const abs=gaps.map(Math.abs);
 return abs.every(v=>v>1e-12)&&Math.abs(abs[2]-abs[1])<=.25*Math.max(abs[1],abs[2])&&abs[2]<=abs[1]*1.25;
}
function trendPullbackSignal(m5,m15,h1){
 const noSignal={direction:'',reason:'AUCUN SIGNAL'};
 if(!Array.isArray(m5)||m5.length<120)return {...noSignal,reason:'Historique M5 insuffisant'};
 let bias;
 try{bias={m15:timeframeBias(m15,900000,true).direction,h1:timeframeBias(h1,3600000,false).direction};}catch(e){return {...noSignal,reason:'Contexte M15/H1 indisponible'};}
 if(bias.m15!==bias.h1||!['HAUSSIÈRE','BAISSIÈRE'].includes(bias.h1))return {...noSignal,reason:'Tendances M15 et H1 non alignées'};
 const closes=m5.map(x=>x.close),highs=m5.map(x=>x.high),lows=m5.map(x=>x.low);
 const e20=ema(closes,20),e50=ema(closes,50),rv=rsi(closes,14),mac=monitorMacdSignal(closes),i=m5.length-1;
 if([e20[i],e20[i-1],rv[i],rv[i-1],mac.main[i],mac.main[i-1],mac.main[i-2],mac.signal[i],mac.signal[i-1]].some(v=>!Number.isFinite(v)))return {...noSignal,reason:'Indicateurs M5 incomplets'};
 const tr=m5.map((bar,j)=>j?Math.max(bar.high-bar.low,Math.abs(bar.high-m5[j-1].close),Math.abs(bar.low-m5[j-1].close)):bar.high-bar.low);
 const atr=avg(tr.slice(-14));if(!(atr>0))return {...noSignal,reason:'Volatilité M5 nulle'};
 const atrSeries=[];for(let end=13;end<tr.length;end++)atrSeries.push(avg(tr.slice(end-13,end+1))/closes[end]);
 const sample=atrSeries.slice(-100);if(sample.length<20)return {...noSignal,reason:'Historique de volatilité insuffisant'};
 const percentile=sample.filter(v=>v<=sample.at(-1)).length/sample.length;
 if(percentile<.10||percentile>.90)return {...noSignal,reason:'Volatilité anormale · signal écarté'};
 const direction=bias.h1,sign=direction==='HAUSSIÈRE'?1:-1;
 if(sign*(e20[i]-e50[i])<=0)return {...noSignal,reason:'Tendance M5 non cohérente'};
 const pullback=m5.slice(-5,-1).some((bar,j)=>sign>0?bar.low<=e20[i-4+j]+atr*.25:bar.high>=e20[i-4+j]-atr*.25);
 const reclaim=sign>0?m5[i-1].close<=e20[i-1]+atr*.10&&m5[i].close>e20[i]:m5[i-1].close>=e20[i-1]-atr*.10&&m5[i].close<e20[i];
 const rsiConfirm=sign>0?rv[i-1]<=50&&rv[i]>50:rv[i-1]>=50&&rv[i]<50;
 const macdConfirm=sign>0?mac.main[i]>mac.main[i-1]&&mac.main[i-1]>mac.main[i-2]&&mac.main[i]>mac.signal[i]:mac.main[i]<mac.main[i-1]&&mac.main[i-1]<mac.main[i-2]&&mac.main[i]<mac.signal[i];
 const pattern=confirmCandlePattern(m5.slice(-3),direction);
 if(!pullback)return {...noSignal,reason:'Retour vers EMA20 non confirmé'};
 if(!reclaim)return {...noSignal,reason:'Reprise après repli non confirmée'};
 if(!rsiConfirm)return {...noSignal,reason:'RSI(14) ne confirme pas le retour au-dessus/au-dessous de 50'};
 if(!macdConfirm)return {...noSignal,reason:'MACD ne confirme pas la reprise'};
 if(!macdLinesParallel(mac.main,mac.signal,direction))return {...noSignal,reason:'Lignes MACD non parallèles ou écart instable'};
 if(!pattern)return {...noSignal,reason:'Modèle de 3 bougies absent'};
 return {direction,reason:'Trend Pullback confirmé',rsi:rv[i],atr,atrPercentile:Number((percentile*100).toFixed(1)),timeframes:bias,modelBars:3,barTime:m5[i].time,entry:m5[i].close};
}

async function fetchMonitorTimeframe(symbol,interval,stepMs,limit=220){
 const {response,data}=await fetchJsonDedup(API+'/'+symbol+'/ohlc?interval='+interval+'&limit='+limit,{cache:'no-store'});
 if(!response.ok)throw new Error(interval+' HTTP '+response.status);
 if(!Array.isArray(data.bars))throw new Error(interval+' : format OHLC invalide');
 const bars=prepareClosedOHLCBars(data.bars);
 if(bars.length<60)throw new Error(interval+' : historique insuffisant');
 const stamps=bars.slice(-3).map(x=>new Date(x.time).getTime());
 if(stamps.some(x=>!Number.isFinite(x)))throw new Error(interval+' : horodatage invalide');
 const gaps=[stamps[1]-stamps[0],stamps[2]-stamps[1]];
 if(gaps.some((gap,index)=>!isValidMarketBarGap(stamps[index],stamps[index+1],stepMs)))throw new Error(interval+' : continuité des bougies invalide');
 const closeStamp=stamps[2]+stepMs,age=(Date.now()-closeStamp)/1000;
 if(closeStamp-Date.now()>120000||age>stepMs/1000*2.5)throw new Error(interval+' : dernière clôture trop ancienne');
 return bars;
}
function resolveSignalDirection(bullish,bearish){return bullish===bearish?0:bullish?1:-1;}
function multiTimeframeScore(h1,m15,m5){
 const direction=h1.direction!=='NEUTRE'?h1.direction:m15.direction!=='NEUTRE'?m15.direction:m5.direction;
 if(direction==='NEUTRE')return {direction,score:0,detail:'Aucune direction commune'};
 const points=(bias,max)=>bias.direction===direction?max:bias.direction==='NEUTRE'?max/2:0;
 const h=points(h1,40),m=points(m15,35),l=points(m5,25);
 return {direction,score:Math.round(h+m+l),detail:'H1 '+h+'/40 · M15 '+m+'/35 · M5 '+l+'/25'};
}
function normalizedMacdRsiParallel(macdValues,rsiValues,direction){
 const pairs=macdValues.map((v,i)=>({m:Number(v),r:Number(rsiValues[i])}))
  .filter(x=>Number.isFinite(x.m)&&Number.isFinite(x.r)).slice(-20);
 if(pairs.length<5)return false;
 const m=pairs.map(x=>x.m),r=pairs.map(x=>x.r);
 const mMean=avg(m),rMean=avg(r),mStd=Math.sqrt(avg(m.map(v=>(v-mMean)**2))),rStd=Math.sqrt(avg(r.map(v=>(v-rMean)**2)));
 const sign=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0;
 if(!sign||mStd<=1e-12||rStd<=1e-12)return false;
 const mn=m.map(v=>(v-mMean)/mStd),rn=r.map(v=>(v-rMean)/rStd);
 const ms=[mn.at(-2)-mn.at(-3),mn.at(-1)-mn.at(-2)];
 const rs=[rn.at(-2)-rn.at(-3),rn.at(-1)-rn.at(-2)];
 // Comparaison des pentes normalisées sur une fenêtre de 20 valeurs.
 // Aucun contrôle de croisement ou d'écart vertical n'est requis.
 return ms.every((v,i)=>sign*v>0&&sign*rs[i]>0&&Math.abs(v-rs[i])<=.35*Math.max(Math.abs(v),Math.abs(rs[i])));
}
function confirmCandlePattern(bars,direction,stepMs=300000){
 if(!Array.isArray(bars)||bars.length<3)return false;
 const sign=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0;
 if(!sign)return false;
 const [a,b,c]=bars.slice(-3);
 const body=x=>sign*(Number(x.close)-Number(x.open));
 const valid=x=>x&&[x.open,x.high,x.low,x.close].every(v=>Number.isFinite(Number(v)))&&Number(x.high)>=Math.max(Number(x.open),Number(x.close))&&Number(x.low)<=Math.min(Number(x.open),Number(x.close))&&Number(x.high)>=Number(x.low);
 const contiguous=candidate=>{
  const present=candidate.map(x=>typeof x.time==='string'&&x.time.length>0);
  if(present.every(value=>!value))return true;
  if(!present.every(Boolean))return false;
  const stamps=candidate.map(x=>/(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(x.time)?new Date(x.time).getTime():NaN);
  return stamps.every(Number.isFinite)&&stamps.slice(1).every((stamp,i)=>stamp-stamps[i]===stepMs);
 };
 if(![a,b,c].every(valid)||!contiguous([a,b,c]))return false;
 // Validation à la clôture de la 3e bougie : 1re opposée et petite,
 // 2e dans le sens du signal et plus grande ; 3e libre.
 const first=body(a),second=body(b),third=body(c);
 if(!(first<0&&second>0&&third>0&&Math.abs(first)<=Math.abs(second)*0.5))return false;
 // Les mèches des deux premières bougies doivent presque toucher la même ligne.
 const rangeA=Number(a.high)-Number(a.low),rangeB=Number(b.high)-Number(b.low);
 const priceScale=Math.max(Math.abs(Number(a.close)),Math.abs(Number(b.close)),1);
 const tolerance=Math.max(Math.min(rangeA,rangeB)*0.15,priceScale*1e-8);
 const difference=sign>0?Math.abs(Number(a.low)-Number(b.low)):Math.abs(Number(a.high)-Number(b.high));
 return difference<=tolerance;
}
function monitorConditions(macdMain,macdSignal,r,bars=[]){
 const n=r.length,last=r[n-1],before=r[n-2];
 const result={bullish_30_70:false,bearish_30_70:false,extreme_bullish:false,extreme_bearish:false,
  zone_bullish_30_50:false,zone_bullish_50_70:false,zone_bearish_50_70:false,zone_bearish_30_50:false,
  parallel_bullish:false,parallel_bearish:false,bullish_pattern:false,bearish_pattern:false};
 if(n<3||macdMain.length!==n||macdSignal.length!==n||bars.length<3||![last,before].every(Number.isFinite))return result;
 const parallelUp=normalizedMacdRsiParallel(macdMain,r,'HAUSSIÈRE');
 const parallelDown=normalizedMacdRsiParallel(macdMain,r,'BAISSIÈRE');
 const crossedUp=before<=30&&last>30;
 const crossedDown=before>=70&&last<70;
 const bullishCandles=confirmCandlePattern(bars.slice(-3),'HAUSSIÈRE');
 const bearishCandles=confirmCandlePattern(bars.slice(-3),'BAISSIÈRE');
 result.parallel_bullish=parallelUp;result.parallel_bearish=parallelDown;
 result.extreme_bullish=last<30&&parallelUp&&bullishCandles;
 result.extreme_bearish=last>70&&parallelDown&&bearishCandles;
 result.bullish_pattern=bullishCandles;result.bearish_pattern=bearishCandles;
 result.bullish_30_70=crossedUp&&parallelUp&&bullishCandles;
 result.bearish_30_70=crossedDown&&parallelDown&&bearishCandles;
 result.zone_bullish_30_50=last>30&&last<=50&&parallelUp&&bullishCandles;
 result.zone_bullish_50_70=last>50&&last<70&&parallelUp&&bullishCandles;
 result.zone_bearish_50_70=last>50&&last<70&&parallelDown&&bearishCandles;
 result.zone_bearish_30_50=last>30&&last<=50&&parallelDown&&bearishCandles;
 return result;
}

function rsiMacdStrategySignal(bars,m15,h1,higherFrameError=''){
 const none={direction:'',strategy:'',reason:'Aucune stratégie RSI/MACD confirmée'};
 if(!Array.isArray(bars)||bars.length<30)return {...none,reason:'Historique M5 insuffisant'};
 const closes=bars.map(x=>x.close),r=rsi(closes,14),mac=monitorMacdSignal(closes),i=bars.length-1;
 if([r[i],r[i-1],...mac.main.slice(-20)].some(v=>!Number.isFinite(v)))return {...none,reason:'Indicateurs RSI/MACD M5 incomplets'};
 const conditions=monitorConditions(mac.main,mac.signal,r,bars.slice(-3));
 const mainDirection=conditions.bullish_30_70?'HAUSSIÈRE':conditions.bearish_30_70?'BAISSIÈRE':'';
 if(mainDirection&&!higherFrameError&&m15?.direction===mainDirection&&h1?.direction===mainDirection)return {direction:mainDirection,strategy:'principale',label:'PRINCIPALE · RSI croise 30/70 · RSI/MACD parallèles',reason:'Stratégie principale confirmée · M15/H1 alignés',rsi:r[i],barTime:bars[i].time,entry:bars[i].close,modelBars:3,timeframes:{m15:m15.direction,h1:h1.direction}};
 const secondaryDirection=conditions.zone_bullish_30_50||conditions.zone_bullish_50_70?'HAUSSIÈRE':conditions.zone_bearish_50_70||conditions.zone_bearish_30_50?'BAISSIÈRE':'';
 if(secondaryDirection&&m15?.direction!==secondaryDirection)return {...none,reason:'Signal secondaire refusé · direction M15 '+(m15?.direction||'indisponible')+' opposée ou non confirmée'};
 if(secondaryDirection)return {direction:secondaryDirection,strategy:'principale_zone',label:'SECONDAIRE · RSI entre 30 et 70 · RSI/MACD parallèles · M15 aligné',reason:'Stratégie secondaire confirmée · RSI 30–70 et M15 aligné',rsi:r[i],barTime:bars[i].time,entry:bars[i].close,modelBars:3,timeframes:{m15:m15.direction,h1:h1?.direction||'indisponible'}};
 return {...none,reason:mainDirection?'Signal principal détecté mais filtre M15/H1 non aligné':'RSI/MACD, parallélisme ou modèle de bougies non confirmés'};
}

function atrVolatilityScore(bars,period=14,lookback=100){
 if(!Array.isArray(bars)||bars.length<period+20)return {score:5,percentile:null};
 const tr=[];let previous=null;
 for(const bar of bars){
  const h=Number(bar.high),l=Number(bar.low),c=Number(bar.close);
  if(![h,l,c].every(Number.isFinite)||c<=0)return {score:5,percentile:null};
  tr.push(previous===null?h-l:Math.max(h-l,Math.abs(h-previous),Math.abs(l-previous)));previous=c;
 }
 const values=[];
 for(let end=period-1;end<bars.length;end++){
  const atr=avg(tr.slice(end-period+1,end+1)),close=Number(bars[end].close);
  values.push(atr/close*100);
 }
 const sample=values.slice(-lookback);if(sample.length<20)return {score:5,percentile:null};
 const percentile=sample.filter(v=>v<=sample.at(-1)).length/sample.length*100;
 return {score:percentile>=20&&percentile<=80?10:percentile>=10&&percentile<=90?5:0,percentile:Number(percentile.toFixed(1))};
}
function strategyQualityScore(macdValues,rsiValues,bars,direction,timeframePoints){
 const sign=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0;
 const pairs=macdValues.map((m,i)=>({m:Number(m),r:Number(rsiValues[i])})).filter(x=>Number.isFinite(x.m)&&Number.isFinite(x.r)).slice(-5);
 let macdPoints=0;
 if(sign&&pairs.length===5){
  const m=pairs.map(x=>x.m),r=pairs.map(x=>x.r),mm=avg(m),rm=avg(r);
  const ms=Math.sqrt(avg(m.map(v=>(v-mm)**2))),rs=Math.sqrt(avg(r.map(v=>(v-rm)**2)));
  if(ms>1e-12&&rs>1e-12){
   const mn=m.map(v=>(v-mm)/ms),rn=r.map(v=>(v-rm)/rs);let aligned=0;
   for(let i=1;i<5;i++){const dm=mn[i]-mn[i-1],dr=rn[i]-rn[i-1];if(sign*dm>0&&sign*dr>0&&Math.abs(dm-dr)<=.35*Math.max(Math.abs(dm),Math.abs(dr)))aligned++;}
   macdPoints=aligned===4?30:aligned===3?20:aligned===2?10:0;
  }
 }
 const recent=rsiValues.map(Number).filter(Number.isFinite).slice(-4);
 const steps=sign?recent.slice(1).filter((v,i)=>sign*(v-recent[i])>0).length:0;
 const rsiPoints=recent.length===4&&steps===3?20:steps>=2?10:0;
 const candlePoints=confirmCandlePattern(bars,direction)?20:0;
 const contextPoints=Math.max(0,Math.min(20,Number(timeframePoints)||0));
 const volatility=atrVolatilityScore(bars),breakdown={macd:macdPoints,rsi:rsiPoints,bougies:candlePoints,contexte:contextPoints,volatilite:volatility.score};
 const score=Object.values(breakdown).reduce((sum,value)=>sum+value,0);
 return {score,breakdown,atrPercentile:volatility.percentile,level:score>=85?'ÉLEVÉE':score>=70?'ACCEPTABLE':'INSUFFISANTE',accepted:score>=70&&(volatility.percentile===null||volatility.score>0)};
}

function diagnosePair(rules,values,index,m15,h1,higherFrameError=''){
 const current=values[index],previous=values[index-1],before=values[index-2];
 const rising=current>previous&&previous>before,falling=current<previous&&previous<before;
 const trend=rising?'hausse confirmée':falling?'baisse confirmée':'direction non confirmée sur deux intervalles';
 const zone=current<30?'sous 30':current<50?'30–50':current<=70?'50–70':'au-dessus de 70';
 const direction=rising?'HAUSSIÈRE':falling?'BAISSIÈRE':'';
 const middleEligible=direction==='HAUSSIÈRE'?current>=30&&current<70:direction==='BAISSIÈRE'&&current>30&&current<=70;
 const eligible=direction&&((current<30&&rising)||(current>70&&falling)||middleEligible);
 if(!eligible)return 'Diagnostic : RSI '+zone+' · '+trend+' · aucune zone directionnelle complète pour le moment';
 const parallel=direction==='HAUSSIÈRE'?rules.parallel_bullish:rules.parallel_bearish;
 const pattern=direction==='HAUSSIÈRE'?rules.bullish_pattern:rules.bearish_pattern;
 const blockers=[];
 if(!parallel)blockers.push('parallélisme RSI bleu / MACD rouge non confirmé');
 if(!pattern)blockers.push('modèle de 3 bougies non confirmé');
 const mainCandidate=(current<30&&rising)||(current>70&&falling)||(direction==='HAUSSIÈRE'&&previous<=30&&current>30)||(direction==='BAISSIÈRE'&&previous>=70&&current<70);
 if(mainCandidate){
  const aligned=!higherFrameError&&m15?.direction===direction&&h1?.direction===direction;
  if(!aligned)blockers.push('filtre principal M15/H1 non aligné'+(higherFrameError?' ('+higherFrameError+')':' · M15 '+(m15?.direction||'indisponible')+' / H1 '+(h1?.direction||'indisponible')));
 }
 return 'Diagnostic : RSI '+zone+' · '+trend+' · '+(blockers.length?'conditions manquantes : '+blockers.join(' ; '):'conditions techniques M5 confirmées');
}
async function monitorOnePair(label,symbol){
 const bars=await fetchMonitorTimeframe(symbol,'5m',300000,500);
 const [m15Result,h1Result]=await Promise.allSettled([
  fetchMonitorTimeframe(symbol,'15m',900000),fetchMonitorTimeframe(symbol,'1h',3600000)
 ]);
 let m15={direction:'NEUTRE'},h1={direction:'NEUTRE'},higherFrameError='';
 if(m15Result.status==='fulfilled'){try{m15=timeframeBias(m15Result.value);}catch(e){higherFrameError='M15 : '+e.message;}}
 else higherFrameError='M15 : '+m15Result.reason.message;
 if(h1Result.status==='fulfilled'){try{h1=timeframeBias(h1Result.value,3600000,false);}catch(e){higherFrameError+=(higherFrameError?' · ':'')+'H1 : '+e.message;}}
 else higherFrameError+=(higherFrameError?' · ':'')+'H1 : '+h1Result.reason.message;
 if(bars.length<40)throw new Error('historique M5 insuffisant');
 validateRecentM5Continuity(bars,5);
 const stamp=new Date(bars[bars.length-1].time).getTime(),closeStamp=stamp+5*60*1000,age=(Date.now()-closeStamp)/1000;
 if(!Number.isFinite(stamp)||closeStamp-Date.now()>120*1000||age>900)throw new Error('dernière bougie clôturée trop ancienne ou date invalide');
 const closes=bars.map(x=>x.close),r=rsi(closes,14),mac=monitorMacdSignal(closes),i=bars.length-1;
 if([mac.main[i],mac.main[i-1],mac.main[i-2],mac.signal[i],mac.signal[i-1],mac.signal[i-2],r[i],r[i-1],r[i-2]].some(v=>v===null||!Number.isFinite(v)))throw new Error('indicateurs M5 indisponibles');
 const signal=trendPullbackSignal(bars,m15Result.status==='fulfilled'?m15Result.value:[],h1Result.status==='fulfilled'?h1Result.value:[]);const strategySignal=rsiMacdStrategySignal(bars,m15,h1,higherFrameError),activeSignal=strategySignal.direction?strategySignal:signal;
 const state=monitorState.pairs[label]||(monitorState.pairs[label]={});state.lastSignalBar=state.lastSignalBar||'';
 const strategySignals=[strategySignal,signal].filter(candidate=>candidate&&candidate.direction&&candidate.barTime);
 state.lastSignalBars=state.lastSignalBars&&typeof state.lastSignalBars==='object'?state.lastSignalBars:{};
 for(const candidate of strategySignals){
  const strategy=candidate.strategy||'trend_pullback';
  const alreadyActive=detectionHistory.some(item=>item.pair===label&&item.strategy===strategy&&item.status==='EN COURS');
  if(alreadyActive||state.lastSignalBars[strategy]===candidate.barTime)continue;
  const modelBars=bars.slice(-3);
  const snapshot={strategy,timeframes:candidate.timeframes,bars:modelBars.map(x=>({open:x.open,high:x.high,low:x.low,close:x.close,time:x.time})),rsi:[candidate.rsi],macdMain:mac.main.slice(-3),checks:[[candidate.label||'Signal confirmé',true],['Modèle de 3 bougies confirmé à la clôture',true],['Évaluation sur une seule bougie M5 suivante',true]]};
  saveDetection(label,candidate.label||strategy,candidate.direction,candidate.rsi,bars[i].time,bars[i].close,strategy,snapshot);
  state.lastSignalBars[strategy]=candidate.barTime;
  monitorNotify(label+' — '+strategyLabel(strategy)+' · '+candidate.direction,(candidate.label||'Signal confirmé')+'. Prévision limitée à la prochaine bougie M5. RSI '+Number(candidate.rsi).toFixed(2)+'. Aucun ordre envoyé.');
 }
 persistMonitorPairs();
 evaluateDetectionHistory(label,bars,mac.main,mac.signal,r);
 return label+' OK · M5 analysé · M15 '+m15.direction+' · H1 '+h1.direction+
  (higherFrameError?' · filtre principal suspendu ('+higherFrameError+')':' · filtre principal disponible');
}
async function monitorTick(){
  if(isForexWeekend()){monitorStatus(WEEKEND_PAUSE_MESSAGE);return;}  const results=await Promise.all(Object.entries(monitorPairs).map(async ([label,symbol])=>{
    try{return {label,ok:true,message:await monitorOnePair(label,symbol)};}
    catch(e){return {label,ok:false,message:e.message};}
  }));
  const errors=results.filter(x=>!x.ok),checked=results.filter(x=>x.ok).length;  const details=errors.map(x=>x.label+' : '+x.message);
  monitorStatus('Surveillance active · '+checked+'/7 paires Forex contrôlées · contrôle UTC '+new Date().toISOString()+(details.length?' · Erreurs : '+details.join(' | '):''));
}
function scheduleMonitorTick(){
  monitorState.timer=scheduleM5(async()=>{
    monitorState.timer=null;
    if(isForexWeekend()){monitorState.active=false;monitorStatus(WEEKEND_PAUSE_MESSAGE);return;}
    if(!monitorState.active)return;
    await monitorTick();
    if(monitorState.active)scheduleMonitorTick();
  });
}
async function startMonitor(){
  if(isForexWeekend()){monitorState.active=false;monitorStatus(WEEKEND_PAUSE_MESSAGE);return;}
  if(monitorState.active)return;
  monitorState.active=true;
  monitorStatus('Surveillance automatique démarrée · scan immédiat puis contrôles alignés sur les clôtures M5 (+7 s).');
  await monitorTick();
  scheduleMonitorTick();
}
// La surveillance démarre sans clic. Aucune demande d'autorisation intrusive.
// Si les notifications système ont déjà été autorisées sur Android, elles s'affichent.
let weekendPaused=false;
function startLabScans(){
  if(isForexWeekend()){
    weekendPaused=true;monitorState.active=false;
    monitorStatus(WEEKEND_PAUSE_MESSAGE);
    $('status').textContent=WEEKEND_PAUSE_MESSAGE;
    $('scan-countdown').textContent='Pause week-end · reprise automatique à la réouverture';
    return;
  }
  const resuming=weekendPaused;
  weekendPaused=false;
  // pageshow couvre aussi le retour depuis le cache navigateur ; chaque démarrage reste protégé contre les doublons.
  if(!monitorState.active)startMonitor();
  if(!window.__trendDetectorInitialAnalysisStarted){
    window.__trendDetectorInitialAnalysisStarted=true;
    analyze();
  }else if(resuming){
    analyze();
  }
}
function syncForexWeekend(){
  if(isForexWeekend()){
    if(!weekendPaused){
      weekendPaused=true;monitorState.active=false;nextScanAt=0;
      monitorStatus(WEEKEND_PAUSE_MESSAGE);
      $('status').textContent=WEEKEND_PAUSE_MESSAGE;
      $('scan-countdown').textContent='Pause week-end · aucune analyse ni requête de marché';
    }
    return;
  }
  if(weekendPaused)startLabScans();
}
setInterval(syncForexWeekend,30000);
window.addEventListener('pageshow',startLabScans);
if(document.readyState==='complete')startLabScans();
else window.addEventListener('load',startLabScans,{once:true});


// --- Thème clair / sombre robuste ---
(function(){
  const button=$('theme-toggle');
  if(!button)return;
  let theme='dark';
  try{theme=localStorage.getItem('trend-detector-theme')==='light'?'light':'dark';}catch(e){}
  function applyTheme(){
    document.documentElement.dataset.theme=theme;
    document.body.dataset.theme=theme;
    button.textContent=theme==='dark'?'☀ Mode clair':'☾ Mode sombre';
    button.setAttribute('aria-label',theme==='dark'?'Passer en mode clair':'Passer en mode sombre');
    button.setAttribute('aria-pressed',theme==='light'?'true':'false');
    const meta=document.querySelector('meta[name="theme-color"]');
    if(meta)meta.content=theme==='dark'?'#101827':'#eaf7ff';
  }
  button.addEventListener('click',function(){
    theme=theme==='dark'?'light':'dark';
    applyTheme();
    try{localStorage.setItem('trend-detector-theme',theme);}catch(e){}
  });
  applyTheme();
})();


// ===== Cotations et variations de marché =====
const MARKET_WATCH=Object.entries(pairs);
const MARKET_REFRESH_MS=60*1000;
let marketBusy=false;
const marketNames={'EUR/USD':'Euro / Dollar','GBP/USD':'Livre / Dollar','USD/JPY':'Dollar / Yen','AUD/USD':'Dollar australien','USD/CHF':'Dollar / Franc suisse','USD/CAD':'Dollar / Dollar canadien','NZD/USD':'Dollar néo-zélandais',};
function safeText(tag,cls,value){const el=document.createElement(tag);if(cls)el.className=cls;el.textContent=value==null?'':String(value);return el;}
function formatMarketPrice(value,pair){return Number.isFinite(Number(value))?price(Number(value),pair):'—';}
function formatPercent(value){return Number.isFinite(Number(value))?(Number(value)>0?'+':'')+Number(value).toFixed(2)+' %':'—';}
function renderMarketSummary(rows){
 const root=$('market-summary');if(!root)return;root.replaceChildren();
 const valid=rows.filter(x=>x&&x.quote&&x.change!==null&&!x.closed&&!x.stale);
 const up=valid.filter(x=>x.change>0).length,down=valid.filter(x=>x.change<0).length,flat=valid.length-up-down;
 const best=valid.length?valid.reduce((a,b)=>b.change>a.change?b:a):null,worst=valid.length?valid.reduce((a,b)=>b.change<a.change?b:a):null;
 const cards=[['HAUSSES',String(up),'positive'],['BAISSES',String(down),'negative'],['STABLES',String(flat),'neutral'],['PLUS FORTE VARIATION',best?best.pair+' '+formatPercent(best.change):'—','positive'],['PLUS FORTE BAISSE',worst?worst.pair+' '+formatPercent(worst.change):'—','negative']];
 cards.forEach(([label,value,cls])=>{const card=safeText('div','market-kpi '+cls,'');card.append(safeText('small','',label),safeText('strong','',value));root.append(card);});
 if(!valid.length)root.append(safeText('p','market-note','Variations journalières indisponibles pour le moment. Vérifie l’état des marchés et la fraîcheur des cotations.'));
}
function renderMarketRows(rows){
 const root=$('market-rows');if(!root)return;root.replaceChildren();
 rows.forEach(item=>{
  const tr=document.createElement('tr');
  const pairCell=document.createElement('td');pairCell.append(safeText('b','',item.pair),safeText('small','market-instrument-name',marketNames[item.pair]||''));
  const trusted=!!item.quote&&!item.error&&!item.stale&&!item.closed;
  const priceCell=safeText('td','market-price',trusted?formatMarketPrice(item.quote.mid??item.quote.bid,item.pair):'—');
  const changeCell=document.createElement('td');
  if(item.closed)changeCell.append(safeText('span','market-neutral','Marché fermé'));
  else if(item.stale)changeCell.append(safeText('span','market-neutral','Cours ancien · variation masquée'));
  else if(item.error)changeCell.append(safeText('span','market-neutral','Indisponible'));
  else if(item.change===null)changeCell.append(safeText('span','market-neutral','Non disponible'));
  else changeCell.append(safeText('strong',item.change>0?'market-positive':item.change<0?'market-negative':'market-neutral',formatPercent(item.change)));
  const rangeCell=document.createElement('td');
  const high=Number(item.quote?.high),low=Number(item.quote?.low),mid=Number(item.quote?.mid);
  rangeCell.textContent=trusted&&Number.isFinite(high)&&Number.isFinite(low)&&mid>0?formatPercent((high-low)/mid*100):'—';
  const stateCell=document.createElement('td');
  const state=item.closed?'Marché fermé':item.stale?'Cours ancien':item.error?'Indisponible':trusted?'Ouvert':'Non confirmé';
  stateCell.append(safeText('span',trusted?'market-open':'market-neutral',state));
  if(item.quote?.timestamp&&Number.isFinite(Date.parse(item.quote.timestamp)))stateCell.append(safeText('small','market-instrument-name',new Date(item.quote.timestamp).toLocaleTimeString('fr-FR',{timeZone:'Indian/Antananarivo',hour:'2-digit',minute:'2-digit',second:'2-digit'})+' · Madagascar'));
  tr.append(pairCell,priceCell,changeCell,rangeCell,stateCell);root.append(tr);
 });
}
async function loadMarketVariation(){
 if(isForexWeekend()){renderMarketSummary([]);renderMarketRows(MARKET_WATCH.map(([pair])=>({pair,quote:null,change:null,closed:true,stale:false,error:null})));const updated=$('market-updated');if(updated)updated.textContent=WEEKEND_PAUSE_MESSAGE+' · aucun cours présenté comme actuel.';return;}
 if(marketBusy||document.hidden)return;marketBusy=true;
 const button=$('refresh-market');if(button)button.disabled=true;
 try{
  const rows=await Promise.all(MARKET_WATCH.map(async([pair,symbol])=>{
   try{
    const {response,data:q}=await fetchJsonDedup(API+'/'+symbol+'?allowStale=false',{cache:'no-store'},15000);
    if(!response.ok)throw new Error(response.status===404?'Cours indisponible ou âgé de plus de 5 minutes':'HTTP '+response.status);
    const stamp=Date.parse(q.timestamp||'');
    if(!Number.isFinite(Number(q.mid))||Number(q.mid)<=0)throw new Error('Cours invalide');
    if(!Number.isFinite(stamp))throw new Error('Horodatage de cotation absent ou invalide');
    const ageSeconds=(Date.now()-stamp)/1000;
    if(ageSeconds < -60)throw new Error('Horodatage de cotation dans le futur');
    if(ageSeconds > 300 || q.stale===true || (Number.isFinite(Number(q.quoteAgeSeconds))&&Number(q.quoteAgeSeconds)>300))throw new Error('Cours ancien · actualisation stricte requise');
    const closed=q.marketState==='closed';
    const change=!closed&&Number.isFinite(Number(q.dayDiffPercent))?Number(q.dayDiffPercent):null;
    return {pair,quote:q,change,closed,stale:false,error:null,stamp};
   }catch(error){return {pair,quote:null,change:null,closed:false,stale:false,error:error.message};}
  }));
  renderMarketSummary(rows);renderMarketRows(rows);
  const available=rows.filter(x=>x.quote&&!x.error&&!x.closed&&!x.stale).length;
  
  const updated=$('market-updated');if(updated)updated.textContent='Source : BiQuote · '+available+'/7 cotations reçues · actualisé à '+new Date().toLocaleTimeString('fr-FR',{timeZone:'Indian/Antananarivo'})+' (Madagascar). Variation masquée si marché fermé ou cotation ancienne.';
 }catch(error){const root=$('market-rows');if(root)root.replaceChildren(safeText('tr','','Erreur de chargement : '+error.message));}
 finally{marketBusy=false;if(button)button.disabled=false;}
}
// Calendrier économique supprimé : aucun démarrage de module macro.

function startMarketModules(){ $('refresh-market')?.addEventListener('click',loadMarketVariation); setTimeout(()=>{if(!document.hidden)loadMarketVariation();},12000); setInterval(()=>{if(!document.hidden)loadMarketVariation();},MARKET_REFRESH_MS); }
window.addEventListener('load',startMarketModules,{once:true});
