const $=id=>document.getElementById(id),API='https://biquote.io/api';
const pairs={'EUR/USD':'EURUSD','GBP/USD':'GBPUSD','USD/JPY':'USDJPY','AUD/USD':'AUDUSD','USD/CHF':'USDCHF','USD/CAD':'USDCAD','NZD/USD':'NZDUSD','XAU/USD':'XAUUSD'},history=[];
async function fetchWithTimeout(url,options={},timeoutMs=20000){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);try{return await fetch(url,{...options,signal:controller.signal});}catch(error){if(controller.signal.aborted)throw new Error('Délai de réponse dépassé (20 s) · réessayez');throw error;}finally{clearTimeout(timer);}}
function validateRecentM5Continuity(bars,count=3){if(!Array.isArray(bars)||bars.length<count)throw new Error('Historique M5 insuffisant pour contrôler la continuité');const stamps=bars.slice(-count).map(x=>new Date(x.time).getTime());if(stamps.some(x=>!Number.isFinite(x)))throw new Error('Horodatage M5 invalide');for(let i=1;i<stamps.length;i++)if(stamps[i]-stamps[i-1]!==300000)throw new Error('Bougies M5 manquantes ou intervalle différent de 5 minutes sur la séquence de confirmation');return stamps;}
function isValidOHLCBar(q){if(!q||!Number.isFinite(new Date(q.openTime).getTime()))return false;const o=Number(q.open),h=Number(q.high),l=Number(q.low),c=Number(q.close);return [o,h,l,c].every(Number.isFinite)&&o>0&&h>0&&l>0&&c>0&&h>=l&&h>=Math.max(o,c)&&l<=Math.min(o,c);}
const pip=p=>(p.includes('JPY')||p.includes('XAU')) ? .01 : .0001,avg=a=>a.reduce((s,v)=>s+v,0)/a.length;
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
function scheduleM5(callback){const runAt=nextM5CheckAt();let timer=null,done=false;const cleanup=()=>{if(timer!==null)clearTimeout(timer);document.removeEventListener('visibilitychange',onVisibility);};const check=()=>{if(done)return;if(document.hidden){timer=setTimeout(check,1000);return;}if(Date.now()<runAt){timer=setTimeout(check,Math.max(250,runAt-Date.now()));return;}done=true;cleanup();callback();};const onVisibility=()=>{if(!document.hidden)check();};timer=setTimeout(check,Math.max(250,runAt-Date.now()));document.addEventListener('visibilitychange',onVisibility);return timer;}
let autoRefreshTimer=null,analysisBusy=false,manualScanQueued=false,autoRefreshEnabled=false,nextScanAt=0;setInterval(()=>{const el=$('scan-countdown');if(!el)return;if(isForexWeekend()){el.textContent='Pause week-end · reprise automatique à la réouverture';return;}if(!navigator.onLine){el.textContent='Connexion réseau indisponible';return;}if(!nextScanAt){el.textContent='Prochain scan : en attente du premier contrôle';return;}const left=Math.max(0,Math.ceil((nextScanAt-Date.now())/1000));el.textContent=left===0?'Prochain scan : démarrage…':'Prochain scan dans '+Math.floor(left/60)+' min '+String(left%60).padStart(2,'0')+' s';},1000);window.addEventListener('offline',()=>{const el=$('scan-countdown');if(el)el.textContent='Hors connexion · vérifiez Internet';});window.addEventListener('online',()=>{const el=$('scan-countdown');if(el)el.textContent='Connexion rétablie · prochain contrôle programmé';});
function ema(v,n){let o=Array(v.length).fill(null);if(v.length<n)return o;let p=avg(v.slice(0,n));o[n-1]=p;let k=2/(n+1);for(let i=n;i<v.length;i++){p=v[i]*k+p*(1-k);o[i]=p;}return o;}
function rsi(v,n=14){let o=Array(v.length).fill(null),g=0,l=0;if(v.length<=n)return o;for(let i=1;i<=n;i++){let d=v[i]-v[i-1];g+=Math.max(d,0);l+=Math.max(-d,0);}g/=n;l/=n;o[n]=l===0?100:100-100/(1+g/l);for(let i=n+1;i<v.length;i++){let d=v[i]-v[i-1];g=(g*(n-1)+Math.max(d,0))/n;l=(l*(n-1)+Math.max(-d,0))/n;o[i]=l===0?100:100-100/(1+g/l);}return o;}
function atr(b,n=14){let tr=b.map((x,i)=>i?Math.max(x.high-x.low,Math.abs(x.high-b[i-1].close),Math.abs(x.low-b[i-1].close)):x.high-x.low),o=Array(b.length).fill(null);if(tr.length<n)return o;let p=avg(tr.slice(0,n));o[n-1]=p;for(let i=n;i<tr.length;i++){p=(p*(n-1)+tr[i])/n;o[i]=p;}return o;}
function calc(b){let c=b.map(x=>x.close),e20=ema(c,20),e50=ema(c,50),e200=ema(c,200),r=rsi(c),a=atr(b),m12=ema(c,12),m26=ema(c,26),line=c.map((_,i)=>m12[i]===null||m26[i]===null?null:m12[i]-m26[i]),first=line.findIndex(x=>x!==null),sigPart=ema(line.slice(first).map(Number),9),sig=Array(c.length).fill(null);sigPart.forEach((v,j)=>sig[first+j]=v);let hist=line.map((x,i)=>x===null||sig[i]===null?null:x-sig[i]);return {e20,e50,e200,r,a,line,sig,hist};}
function side(i,b,x){if(x.e200[i]===null||x.r[i]===null||x.hist[i]===null)return 0;let c=b[i].close;return x.e50[i]>x.e200[i]&&c>x.e20[i]&&x.r[i]>=50&&x.r[i]<=68&&x.hist[i]>0?1:x.e50[i]<x.e200[i]&&c<x.e20[i]&&x.r[i]>=32&&x.r[i]<=50&&x.hist[i]<0?-1:0;}
function wilson(w,n){let z=1.96,p=w/n,z2=z*z,d=1+z2/n,m=(p+z2/(2*n))/d,h=z*Math.sqrt((p*(1-p)+z2/(4*n))/n)/d;return [Math.max(0,m-h),Math.min(1,m+h)];}
function test(b,x,pair,cost){let start=Math.floor(b.length*.7),ts=[],i=Math.max(200,start),onePip=pip(pair);while(i<b.length-2){let s=side(i,b,x),risk=1.5*x.a[i];if(!s||!risk||!Number.isFinite(risk)){i++;continue;}let en=b[i].close,sl=en-s*risk,tp=en+s*2*risk,out=null,exit=i;for(let j=i+1;j<Math.min(b.length,i+49);j++){let q=b[j],stop=s===1?q.low<=sl:q.high>=sl,target=s===1?q.high>=tp:q.low<=tp;if(stop){out=-1;exit=j;break;}if(target){out=2;exit=j;break;}}if(out===null){exit=Math.min(b.length-1,i+48);out=s*(b[exit].close-en)/risk;}out-=cost*onePip/risk;ts.push(out);i=exit+1;}let n=ts.length,w=ts.filter(x=>x>0).length,win=n?w/n:null,gw=ts.filter(x=>x>0).reduce((a,v)=>a+v,0),gl=-ts.filter(x=>x<0).reduce((a,v)=>a+v,0);return {n,w,win,avg:n?avg(ts):null,pf:gl?gw/gl:gw?Infinity:null,net:ts.reduce((a,v)=>a+v,0),ci:n?wilson(w,n):null};}
function price(v,p){return Number(v).toFixed(p.includes('XAU')?2:p.includes('JPY')?3:5);}
function displayTest(t){$('trades').textContent=t.n;$('sample').textContent=t.n<30?'Échantillon trop faible':'Échantillon historique uniquement';$('winrate').textContent=t.n?(t.win*100).toFixed(1)+' %':'—';$('expectancy').textContent=t.n?t.avg.toFixed(2)+' R':'—';$('confidence').textContent=t.ci?(t.ci[0]*100).toFixed(1)+'–'+(t.ci[1]*100).toFixed(1)+' %':'—';$('pf').textContent=t.pf===Infinity?'∞':t.pf===null?'—':t.pf.toFixed(2);$('netr').textContent=t.n?t.net.toFixed(2)+' R':'—';$('backtest-note').textContent=t.n<30?'Moins de 30 trades : taux de gain trop instable pour être interprété.':'Intervalle de Wilson à 95 % sur cet échantillon uniquement ; il ne prédit pas les performances futures.';}
async function analyze(manual=false){if(isForexWeekend()){$('status').textContent=WEEKEND_PAUSE_MESSAGE;$('scan-countdown').textContent='Pause week-end · aucune analyse ni requête de marché';return;}if(analysisBusy){if(manual){manualScanQueued=true;$('status').textContent='Analyse en cours · nouvelle analyse complète demandée, elle démarrera juste après.';}return;}analysisBusy=true;let completedPairs=0;const cost=Number($('cost').value),btn=$('analyze');if(!Number.isFinite(cost)||cost<0||cost>10){$('status').textContent='Coût invalide : valeur attendue entre 0 et 10 pips.';analysisBusy=false;return;}btn.disabled=false;$('status').textContent='Analyse des 8 instruments M5…';try{const scans=await Promise.all(Object.entries(pairs).map(async([pair,symbol])=>{try{const response=await fetchWithTimeout(API+'/'+symbol+'/ohlc?interval=5m&limit=500',{cache:'no-store'});if(!response.ok)throw Error('HTTP '+response.status);const data=await response.json();if(!Array.isArray(data.bars))throw Error('Format OHLC invalide');const b=data.bars.filter(q=>!q.isOpen&&isValidOHLCBar(q)).map(q=>({time:q.openTime,open:+q.open,high:+q.high,low:+q.low,close:+q.close})).sort((a,c)=>new Date(a.time)-new Date(c.time));const uniqueTimes=new Set(b.map(q=>new Date(q.time).getTime()));if(uniqueTimes.size!==b.length)throw Error('Bougies M5 dupliquées · analyse refusée');if(b.length<230)throw Error('Historique insuffisant');const latestCloseTime=new Date(b[b.length-1].time).getTime()+5*60*1000;if(!Number.isFinite(latestCloseTime))throw Error('Horodatage de bougie M5 invalide');if(latestCloseTime-Date.now()>2*60*1000)throw Error('Horodatage M5 dans le futur · analyse refusée');if(Date.now()-latestCloseTime>15*60*1000)throw Error('Données M5 trop anciennes · dernier cours clôturé indisponible');const x=calc(b),i=b.length-1,last=b[i],rules=monitorConditions(x.line,x.sig,x.r,b),bull=rules.bullish_30_70||rules.zone_bullish,bear=rules.bearish_30_70||rules.zone_bearish,s=bull&&!bear?1:bear&&!bull?-1:0;const labels=[rules.bullish_30_70?'PRINCIPALE · RSI franchit 30 · bougies M5 validées':'',rules.bearish_30_70?'PRINCIPALE · RSI franchit 70 · bougies M5 validées':'',rules.zone_bullish?'SECONDAIRE · zone RSI 30–70 · bougies M5 validées':'',rules.zone_bearish?'SECONDAIRE · zone RSI 30–70 · bougies M5 validées':''].filter(Boolean);return {pair,b,x,i,last,rules,s,labels,xatr:x.a[i],error:null};}catch(e){return {pair,error:e.message};}finally{completedPairs++;$('status').textContent='Analyse complète des 8 instruments · '+completedPairs+'/8 terminée(s)…';}}));const valid=scans.filter(x=>!x.error),signals=valid.filter(x=>x.labels.length),errors=scans.filter(x=>x.error);
// Les résultats du scan manuel sont informatifs ; seules les règles du moniteur synchronisé créent des prédictions.
$('auto-results').innerHTML=scans.map(x=>{const hasSignal=!x.error&&x.labels.length>0;const cls=x.error?'unavailable':!hasSignal?'neutral':x.s===1?'bullish':x.s===-1?'bearish':'mixed';const status=x.error?'DONNÉES INDISPONIBLES':!hasSignal?'AUCUNE DÉTECTION':x.s===1?'CONDITIONS HAUSSIÈRES PRÉSENTES':x.s===-1?'CONDITIONS BAISSIÈRES PRÉSENTES':'CONDITIONS MIXTES';const candleClose=!x.error?new Date(x.last.time).getTime()+5*60*1000:0;const candleAge=!x.error?Math.max(0,Math.floor((Date.now()-candleClose)/60000)):null;const candleCloseUtc=!x.error?new Date(candleClose).toISOString().replace('T',' ').replace('.000Z',' UTC'):'';const rsiValue=hasSignal?x.x.r[x.i].toFixed(2):(!x.error&&x.x.r[x.i]!==null?x.x.r[x.i].toFixed(2):"—");const quality=x.error?"Contrôle impossible":hasSignal?"Conditions présentes sur la dernière clôture M5 · "+x.labels.length+" règle(s) validée(s)":"Clôture M5 confirmée · aucune règle complète";return '<article class="detection-row '+cls+'"><div class="detection-top"><b>'+x.pair+'</b><strong>'+status+'</strong></div><div class="detection-detail">'+(x.error?x.error:'RSI '+rsiValue+(x.labels.length?' · '+x.labels.join(' ; '):' · Aucune configuration complète active'))+'</div><small class="detection-quality">'+quality+(!x.error?' · clôture UTC '+candleCloseUtc+' · clôturée il y a '+candleAge+' min':'')+(hasSignal?' · Sens '+(x.s===1?'haussier':x.s===-1?'baissier':'mixte'):' · Pas de signal confirmé')+'</small></article>';}).join('');renderDetectorTimers();$('bars').textContent=valid.length+'/8';$('updated').textContent='Scan UTC : '+new Date().toISOString().slice(11,19);$('source').textContent='Source : BiQuote · M5 · horodatages UTC';$('pair-label').textContent=signals.length+' paire(s) avec condition détectée(s)';$('signal-note').textContent=signals.length?signals.length+' signal(aux) technique(s) détecté(s)':'Aucune des 6 règles déclenchée';$('direction').textContent=signals.length?(signals.length===1?(signals[0].s===1?'HAUSSIÈRE':signals[0].s===-1?'BAISSIÈRE':'MIXTE'):'VOIR LES RÉSULTATS'):'NEUTRE';$('direction').style.color=signals.some(x=>x.s===1)?'var(--green)':signals.some(x=>x.s===-1)?'var(--red)':'var(--amber)';const chosen=signals[0]||valid[0];if(chosen){const {pair,b,x,i,last,s}=chosen;$('price').textContent=price(last.close,pair);$('ema').textContent=x.e50[i]>x.e200[i]?'EMA50 au-dessus EMA200':x.e50[i]<x.e200[i]?'EMA50 sous EMA200':'Neutre';$('rsi').textContent=x.r[i].toFixed(2);$('macd').textContent='Bleu '+x.line[i].toFixed(6)+' · Rouge '+x.sig[i].toFixed(6)+' · Hist. '+x.hist[i].toFixed(6);$('atr').textContent=price(x.a[i],pair);$('explanation').textContent='Paire affichée automatiquement : '+pair+'. Dernière bougie clôturée UTC : '+new Date(new Date(last.time).getTime()+300000).toISOString()+'. Indicateurs calculés sur '+b.length+' bougies M5 clôturées.';$('entry').textContent=price(last.close,pair);$('sl').textContent=s?price(last.close-s*1.5*x.a[i],pair):'—';$('tp').textContent=s?price(last.close+s*3*x.a[i],pair):'—';displayTest(test(b,x,pair,cost));}else{$('price').textContent='—';$('ema').textContent=$('rsi').textContent=$('macd').textContent=$('atr').textContent='—';$('explanation').textContent='Aucune donnée exploitable pour afficher les indicateurs.';}if(errors.length===7)throw Error('Aucune paire n’a pu être analysée.');$('status').textContent='Scan terminé : '+valid.length+'/8 instruments analysés, '+signals.length+' condition(s) détectée(s).'+(errors.length?' '+errors.length+' paire(s) indisponible(s).':'');}catch(e){$('status').textContent='Erreur : '+e.message+' Aucun cours fictif ne sera affiché.';}finally{btn.disabled=false;analysisBusy=false;if(manualScanQueued){manualScanQueued=false;setTimeout(()=>analyze(true),0);}else if(autoRefreshEnabled&&autoRefreshTimer===null){autoRefreshTimer=scheduleM5(()=>{autoRefreshTimer=null;analyze();});$('status').textContent+=' Prochain contrôle aligné sur la clôture M5 (+7 s).';}if(autoRefreshEnabled)nextScanAt=nextM5CheckAt();}}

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

function render(){$('history').innerHTML=history.length?history.slice(0,8).map(x=>'<p><b>'+x.pair+'</b> · '+x.tf+' · '+x.label+' · test '+(x.win===null?'—':(x.win*100).toFixed(1)+'%')+' ('+x.n+' trades) <small>'+x.time+'</small></p>').join(''):'Aucune analyse enregistrée.';}
const DETECTION_HISTORY_KEY='trend-detector-detection-history-v1';
let detectionHistory=[],historyNeedsNormalization=false;
try{const saved=JSON.parse(localStorage.getItem(DETECTION_HISTORY_KEY)||'[]');if(Array.isArray(saved)){const normalized=normalizeDetectionHistory(saved);detectionHistory=normalized.items.slice(0,100);historyNeedsNormalization=normalized.changed;}}catch(e){}
function detectionIdentity(item){
 const raw=item.candleTime??item.time,stamp=new Date(raw).getTime();
 // Regroupe les timestamps différents appartenant à la même bougie M5.
 const candleBucket=Number.isFinite(stamp)?Math.floor(stamp/300000):String(raw).trim();
 return [String(item.pair||'').trim().toUpperCase(),candleBucket,String(item.direction||'').trim().toUpperCase()].join('|');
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
 const score=document.createElement('p');score.className='history-score';score.textContent='Alignement multi-unités : '+(Number.isFinite(snap.score)?snap.score+'/100':'non calculable')+' · score descriptif H1/M15/M5, jamais une probabilité de gain.';wrap.append(score);
 const values=document.createElement('p');values.className='history-indicators';values.textContent='RSI 14 : '+(snap.rsi?.length?snap.rsi[snap.rsi.length-1].toFixed(2):'—')+' · MACD bleu : '+(snap.macdMain?.length?snap.macdMain[snap.macdMain.length-1].toFixed(6):'—')+' · Signal rouge : '+(snap.macdSignal?.length?snap.macdSignal[snap.macdSignal.length-1].toFixed(6):'—');wrap.append(values);
 const checks=document.createElement('p');checks.className='history-checks';checks.textContent=(snap.checks||[]).map(c=>(c[1]===true?'✓ ':c[1]===false?'○ ':'— ')+c[0]+(typeof c[1]==='string'?' · '+c[1]:'')).join(' · ');wrap.append(checks);
 const result=document.createElement('p');result.className='history-five-result';result.textContent=item.status==='EN COURS'?'Résultat : en attente de la clôture de la 3e bougie M5':item.status+' · clôture de la 3e bougie : '+(Number.isFinite(item.finalClose)?item.finalClose:'—');wrap.append(result);
 row.append(wrap);
}
function strategyLabel(key){
 if(key==='rsi_30_70')return 'Stratégie 1 · RSI 30/70';
 if(key==='zone_30_70')return 'Stratégie 2 · RSI 30–70';
 return 'Ancienne règle · '+(key||'non précisée');
}
function appendSafetyBadge(top,item){
 if(!['rsi_30_70','zone_30_70'].includes(item.strategy))return;
 const badge=document.createElement('span');
 badge.className='safety-badge';
 badge.textContent=item.strategy==='rsi_30_70'?'STRATÉGIE 1':'STRATÉGIE 2';
 badge.title='Identification de la stratégie ayant généré cette détection ; ne représente pas une probabilité de gain.';
 top.append(badge);
}
function renderPredictionHistory(){
 const root=$('predictions-list');if(!root)return;
 root.replaceChildren();
 const activeAll=detectionHistory.filter(x=>x.status==='EN COURS'&&['rsi_30_70','zone_30_70'].includes(x.strategy));
 // Une seule prédiction très confirmée par paire ; les autres restent conservées et évaluées dans l'historique.
 const activeByPair=new Map();activeAll.forEach(item=>{if(!activeByPair.has(item.pair))activeByPair.set(item.pair,item);});const active=[...activeByPair.values()];
 const nonEvaluable=[];
 const count=$('predictions-count');if(count)count.textContent=String(active.length);
 if(!active.length&&!nonEvaluable.length){root.textContent='Aucune prédiction confirmée pour le moment. Les stratégies RSI 30/70 renforcée et zone 30–70 sont surveillées sur M5 ; la stratégie prioritaire exige aussi l’accord de M15 et H1.';return;}
 [...active,...nonEvaluable].slice(0,50).forEach(item=>{
  const row=document.createElement('article');row.className='history-entry '+(item.direction==='HAUSSIÈRE'?'bullish':item.direction==='BAISSIÈRE'?'bearish':'mixed')+(['principale_zone','rsi_30_70','zone_30_70'].includes(item.strategy)?' zone-30-70 flash-window':'');
  if(['principale_zone','rsi_30_70','zone_30_70'].includes(item.strategy)){const candleStamp=new Date(item.candleTime??item.time).getTime();if(Number.isFinite(candleStamp))row.dataset.signalClose=String(candleStamp+300000);}
  const top=document.createElement('div');top.className='history-entry-top';
  const pair=document.createElement('b');pair.textContent=item.pair;
  const direction=document.createElement('strong');direction.textContent=item.direction+' · '+(item.status||'EN COURS');top.append(pair,direction);appendSafetyBadge(top,item);
  const detail=document.createElement('p');detail.textContent=(item.rule||'Signal technique')+' · RSI '+(item.rsi??'—')+' · '+strategyLabel(item.strategy);
  const levels=document.createElement('p');levels.textContent='Stratégie '+(item.strategy||'—')+' · Entrée de référence : '+(Number.isFinite(item.entry)?item.entry:'—')+' · résultat attendu à la 3e bougie M5';
  const time=document.createElement('small');time.textContent='Détecté : '+new Date(item.time).toLocaleString('fr-FR');
  row.append(top,detail,levels,time);
  if(['principale_zone','rsi_30_70','zone_30_70'].includes(item.strategy)){const timer=document.createElement('small');timer.className='detection-timer';timer.textContent='1re bougie : aucune animation';row.append(timer);}
  appendHistorySchematic(row,item);root.append(row);
 });
 renderDetectorTimers();
}
function renderDetectionHistory(){
 const root=$('detection-history-list');if(!root)return;
 root.replaceChildren();
 const completed=detectionHistory.filter(x=>['GAGNÉE','PERDUE','NEUTRE'].includes(x.status));
 const activeCompleted=completed.filter(x=>['rsi_30_70','zone_30_70'].includes(x.strategy));
 const wins=activeCompleted.filter(x=>x.status==='GAGNÉE').length,losses=activeCompleted.filter(x=>x.status==='PERDUE').length,neutral=activeCompleted.filter(x=>x.status==='NEUTRE').length,closed=wins+losses,rate=closed?100*wins/closed:null;
 const count=$('completed-count');if(count)count.textContent=String(completed.length);
 const summary=$('reliability-summary');
 if(summary){
  summary.replaceChildren();
  const strategies=[['rsi_30_70','STRATÉGIE 1 · RSI 30/70'],['zone_30_70','STRATÉGIE 2 · RSI 30–70']];
  strategies.forEach(([strategy,label])=>{
   const sample=completed.filter(x=>x.strategy===strategy);
   const strategyWins=sample.filter(x=>x.status==='GAGNÉE').length;
   const strategyLosses=sample.filter(x=>x.status==='PERDUE').length;
   const strategyNeutral=sample.filter(x=>x.status==='NEUTRE').length;
   const evaluated=strategyWins+strategyLosses;
   const percentage=evaluated>=30?100*strategyWins/evaluated:null;
   const card=document.createElement('div');card.className='reliability-card';
   const small=document.createElement('small');small.textContent=label;
   const strong=document.createElement('b');strong.textContent=percentage===null?'—':percentage.toFixed(1)+' %';
   const detail=document.createElement('small');detail.textContent=evaluated+' résultat(s) comptabilisé(s) · '+strategyWins+' gagnée(s) · '+strategyLosses+' perdue(s) · '+strategyNeutral+' neutre(s) exclue(s)';
   card.append(small,strong,detail);summary.append(card);
  });
 }
 const chart=$('evaluation-chart');
 if(chart){
  const values=[['Gagnées',wins,'#22c55e'],['Perdues',losses,'#ef4444'],['Neutres',neutral,'#f59e0b']];
  const max=Math.max(1,...values.map(x=>x[1]));chart.replaceChildren();
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 600 140');svg.setAttribute('role','presentation');
  values.forEach((v,i)=>{const y=8+i*44;const label=document.createElementNS(svg.namespaceURI,'text');label.setAttribute('x','0');label.setAttribute('y',String(y+14));label.setAttribute('class','chart-label');label.textContent=v[0];svg.append(label);const bg=document.createElementNS(svg.namespaceURI,'rect');bg.setAttribute('x','105');bg.setAttribute('y',String(y));bg.setAttribute('width','430');bg.setAttribute('height','22');bg.setAttribute('rx','6');bg.setAttribute('class','chart-track');svg.append(bg);const bar=document.createElementNS(svg.namespaceURI,'rect');bar.setAttribute('x','105');bar.setAttribute('y',String(y));bar.setAttribute('width',String(430*v[1]/max));bar.setAttribute('height','22');bar.setAttribute('rx','6');bar.setAttribute('fill',v[2]);svg.append(bar);const value=document.createElementNS(svg.namespaceURI,'text');value.setAttribute('x','550');value.setAttribute('y',String(y+16));value.setAttribute('class','chart-count');value.textContent=String(v[1]);svg.append(value);});
  chart.append(svg);const note=document.createElement('p');note.className='chart-caption';note.textContent=closed>=30?('Taux observé des stratégies 1 et 2 : '+rate.toFixed(1)+' % sur '+closed+' cas terminés. Repère descriptif sur cet échantillon uniquement, sans garantie de performance future. Les résultats neutres sont exclus.'):'Échantillon insuffisant pour les stratégies 1 et 2 : taux masqué jusqu’à 30 résultats gagnés ou perdus ('+closed+'/30). Les anciennes règles restent visibles dans la liste, mais ne sont pas mélangées à ce graphique.';chart.append(note);
 }
 if(!completed.length){root.textContent='Aucun résultat terminé pour le moment. Les signaux en cours sont affichés dans Prédictions.';return;}
 completed.slice(0,50).forEach(item=>{const row=document.createElement('article');row.className='history-entry '+(item.direction==='HAUSSIÈRE'?'bullish':item.direction==='BAISSIÈRE'?'bearish':'mixed');const top=document.createElement('div');top.className='history-entry-top';const pair=document.createElement('b');pair.textContent=item.pair;const direction=document.createElement('strong');direction.textContent=item.direction+' · '+item.status;top.append(pair,direction);appendSafetyBadge(top,item);const detail=document.createElement('p');detail.textContent=(item.rule||'Signal technique')+' · RSI '+(item.rsi??'—')+' · '+strategyLabel(item.strategy)+' · Entrée '+(item.entry??'—')+' · clôture finale '+(item.finalClose??'—');const time=document.createElement('small');time.textContent='Détecté : '+new Date(item.time).toLocaleString('fr-FR')+(item.closedAt?' · Terminé : '+new Date(item.closedAt).toLocaleString('fr-FR'):'');row.append(top,detail,time);appendHistorySchematic(row,item);root.append(row);});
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
  if(item.pair!==pair||item.status!=='EN COURS'||!item.strategy){keep.push(item);continue;}
  const start=bars.findIndex(bar=>new Date(bar.time).getTime()===new Date(item.candleTime).getTime());
  if(start<0){keep.push(item);continue;}
  const legacyZone=item.strategy==='principale_zone';
  const newConfirmed=['rsi_30_70','zone_30_70'].includes(item.strategy);
  // Les stratégies actives sont évaluées à la clôture de la 3e bougie M5 suivant le signal.
  const resultIndex=start+3;
  if(resultIndex>=bars.length){keep.push(item);continue;}
  const sign=item.direction==='HAUSSIÈRE'?1:-1;
  if(legacyZone){
   if(start<1){changed=true;continue;}
   const previous=bars[start-1],first=bars[start],second=bars[start+1];
   const pb=previous.close-previous.open,fb=first.close-first.open,sb=second.close-second.open;
   const candles=item.direction==='HAUSSIÈRE'?pb<0&&fb>Math.abs(pb)&&sb>0:pb>0&&fb<0&&Math.abs(fb)>pb&&sb<0;
   const aligned=normalizedMacdRsiParallel(macd.slice(0,start+2),rsiValues.slice(0,start+2),item.direction);
   if(!(candles&&Number(item.rsi)>=30&&Number(item.rsi)<=70&&aligned)){changed=true;continue;}
  }else if(item.strategy==='principale'){
   const previous=bars[start],first=bars[start+1],second=bars[start+2];
   const tolerance=Math.max(Math.abs(previous.close)*1e-8,1e-10);
   const extremes=item.direction==='HAUSSIÈRE'
    ?Math.abs(first.low-previous.low)<=tolerance&&first.high>previous.high
    :Math.abs(first.high-previous.high)<=tolerance&&first.low<previous.low;
   const bodies=sign*(first.close-first.open)>0&&sign*(second.close-second.open)>0;
   const m1=macd[start+1],m2=macd[start+2],s1=signal[start+1],s2=signal[start+2];
   const ms=m2-m1,ss=s2-s1,previousGap=m1-s1,currentGap=m2-s2;
   const parallel=sign*ms>0&&sign*ss>0&&Math.abs(ms-ss)<=.25*Math.max(Math.abs(ms),Math.abs(ss))
    &&previousGap!==0&&currentGap!==0&&previousGap*currentGap>0&&Math.abs(currentGap)>=Math.abs(previousGap);
   if(!extremes||!bodies||!parallel){changed=true;continue;}
  }
  const finalBar=bars[resultIndex],movement=sign*(finalBar.close-item.entry);
  item.status=movement>0?'GAGNÉE':movement<0?'PERDUE':'NEUTRE';
  item.closedAt=finalBar.time;item.finalClose=finalBar.close;item.resultCandle=3;
  changed=true;keep.push(item);
 }
 if(changed){detectionHistory=keep.slice(0,100);persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();}
}

function saveDetection(pair,rule,direction,rsiValue,candleTime,entry,strategy,snapshot){
 const stamp=new Date(candleTime).getTime();if(!Number.isFinite(stamp)||!Number.isFinite(entry))return;
 const key=[String(pair).trim().toUpperCase(),Math.floor(stamp/300000),String(direction).trim().toUpperCase()].join('|');
 const existing=detectionHistory.find(x=>x.key===key);
 if(existing){if(!existing.rules.includes(String(rule).trim())){existing.rules.push(String(rule).trim());existing.rule=existing.rules.join(' + ');persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();}return;}
 detectionHistory.unshift({key,pair,rule,rules:[String(rule).trim()],direction,rsi:Number(rsiValue).toFixed(2),
  strategy,time:new Date(stamp).toISOString(),candleTime,status:'EN COURS',entry:Number(entry),...(snapshot?{snapshot}:{})});
 detectionHistory=detectionHistory.slice(0,100);persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();
}

$('clear-detection-history')?.addEventListener('click',()=>{
 detectionHistory=detectionHistory.filter(x=>!['GAGNÉE','PERDUE','NEUTRE'].includes(x.status));
 persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();
});
$('predictions-tab')?.addEventListener('click',()=>renderSignalTabs('predictions'));
$('history-tab')?.addEventListener('click',()=>renderSignalTabs('history'));
renderSignalTabs('predictions');renderPredictionHistory();renderDetectionHistory();
$('export-history')?.addEventListener('click',()=>{
 const rows=[['Date UTC','Paire','Stratégie','Règle','Direction','RSI','Entrée de référence','Clôture 3e bougie','Résultat']];
 detectionHistory.slice().reverse().forEach(x=>rows.push([x.time,x.pair,strategyLabel(x.strategy),x.rule,x.direction,x.rsi,x.entry??'',x.finalClose??'',x.status||'EN COURS']));
 const csv='\uFEFF'+rows.map(row=>row.map(value=>'"'+String(value??'').replace(/"/g,'""')+'"').join(';')).join('\r\n');
 const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'}),url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download='trend-detector-historique.csv';document.body.append(link);link.click();link.remove();URL.revokeObjectURL(url);
});
$('analyze').addEventListener('click',()=>analyze(true));$('clear').addEventListener('click',()=>{history.length=0;render();});
// Après le premier chargement manuel, réactualiser les données et recalculer les indicateurs toutes les 5 minutes.
autoRefreshEnabled=true;
// Le premier scan des 8 instruments démarre automatiquement à l'ouverture du laboratoire.
window.addEventListener('load',()=>analyze(),{once:true});

// --- Stratégie MACD + RSI synchronisée avec le détecteur GitHub ---
const monitorPairs = {
  'EUR/USD':'EURUSD','AUD/USD':'AUDUSD','GBP/USD':'GBPUSD',
  'USD/JPY':'USDJPY','USD/CHF':'USDCHF','USD/CAD':'USDCAD','NZD/USD':'NZDUSD','XAU/USD':'XAUUSD'
};
const MONITOR_STATE_KEY='trend-detector-monitor-state-v1';
function loadMonitorPairs(){try{const saved=JSON.parse(localStorage.getItem(MONITOR_STATE_KEY)||'{}');return saved&&saved.pairs&&typeof saved.pairs==='object'?saved.pairs:{ };}catch(e){return {};}}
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
function timeframeBias(bars){
 const closes=bars.map(x=>x.close),e20=ema(closes,20),e50=ema(closes,50),rv=rsi(closes,14),i=bars.length-1;
 if(i<50||e20[i]===null||e50[i]===null||rv[i]===null)throw new Error('indicateurs multi-unités insuffisants');
 const up=e20[i]>e50[i]&&bars[i].close>e20[i]&&rv[i]>=50;
 const down=e20[i]<e50[i]&&bars[i].close<e20[i]&&rv[i]<=50;
 return {direction:up?'HAUSSIÈRE':down?'BAISSIÈRE':'NEUTRE',rsi:rv[i],close:bars[i].close};
}
async function fetchMonitorTimeframe(symbol,interval,stepMs){
 const response=await fetchWithTimeout(API+'/'+symbol+'/ohlc?interval='+interval+'&limit=220',{cache:'no-store'});
 if(!response.ok)throw new Error(interval+' HTTP '+response.status);
 const data=await response.json();if(!Array.isArray(data.bars))throw new Error(interval+' : format OHLC invalide');
 const bars=data.bars.filter(q=>q.isOpen===false&&isValidOHLCBar(q))
  .map(q=>({time:q.openTime,open:+q.open,high:+q.high,low:+q.low,close:+q.close}))
  .sort((a,b)=>new Date(a.time)-new Date(b.time));
 if(new Set(bars.map(x=>new Date(x.time).getTime())).size!==bars.length)throw new Error(interval+' : bougies dupliquées');
 if(bars.length<60)throw new Error(interval+' : historique insuffisant');
 const stamps=bars.slice(-3).map(x=>new Date(x.time).getTime());
 if(stamps.some(x=>!Number.isFinite(x)))throw new Error(interval+' : horodatage invalide');
 // BiQuote peut omettre un créneau H1 sur XAU/USD. Tolérance limitée à un seul créneau manquant,
 // uniquement sur H1 de l'or ; les bougies restent triées, uniques et la fraîcheur reste contrôlée.
 const maxGap= symbol==='XAUUSD'&&interval==='1h' ? stepMs*2 : stepMs;
 const gaps=[stamps[1]-stamps[0],stamps[2]-stamps[1]];
 if(gaps.some(gap=>gap<stepMs||gap>maxGap||gap%stepMs!==0))throw new Error(interval+' : continuité des bougies invalide');
 const closeStamp=stamps[2]+stepMs,age=(Date.now()-closeStamp)/1000;
 if(closeStamp-Date.now()>120000||age>stepMs/1000*2.5)throw new Error(interval+' : dernière clôture trop ancienne');
 return bars;
}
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
 if(pairs.length<3)return false;
 const m=pairs.map(x=>x.m),r=pairs.map(x=>x.r);
 const mMin=Math.min(...m),rMin=Math.min(...r),mRange=Math.max(...m)-mMin,rRange=Math.max(...r)-rMin;
 const sign=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0;
 if(!sign||mRange<=0||rRange<=0)return false;
 const mn=m.map(v=>(v-mMin)/mRange),rn=r.map(v=>(v-rMin)/rRange);
 const gaps=mn.map((v,i)=>v-rn[i]),last3=gaps.slice(-3);
 const sameSide=last3.every(g=>g!==0&&Math.sign(g)===Math.sign(last3[0]));
 const visibleGap=Math.abs(last3[2])>=.08;
 const gapStable=Math.abs(last3[2])+1e-9>=Math.abs(last3[1])&&Math.abs(last3[1])+1e-9>=Math.abs(last3[0]);
 const ms=[mn.at(-2)-mn.at(-3),mn.at(-1)-mn.at(-2)];
 const rs=[rn.at(-2)-rn.at(-3),rn.at(-1)-rn.at(-2)];
 const parallel=ms.every((v,i)=>sign*v>0&&sign*rs[i]>0&&Math.abs(v-rs[i])<=.35*Math.max(Math.abs(v),Math.abs(rs[i])));
 return parallel&&(pairs.length<5||(sameSide&&visibleGap&&gapStable));
}
function normalizedMacdLinesParallel(mainValues,signalValues,direction){
 if(!Array.isArray(mainValues)||!Array.isArray(signalValues)||mainValues.length!==signalValues.length)return false;
 const pairs=mainValues.map((main,i)=>({main:Number(main),signal:Number(signalValues[i])}))
  .filter(x=>Number.isFinite(x.main)&&Number.isFinite(x.signal)).slice(-20);
 if(pairs.length<3)return false;
 const main=pairs.map(x=>x.main),signal=pairs.map(x=>x.signal),gaps=pairs.map(x=>x.main-x.signal);
 const scale=Math.max(...main)-Math.min(...main),sign=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0;
 if(!sign||scale<=0)return false;
 const last3=gaps.slice(-3),sameSide=last3.every(g=>g!==0&&Math.sign(g)===Math.sign(last3[0]));
 const visibleGap=Math.abs(last3[2])>=.10*scale;
 const gapTolerance=Math.max(scale*1e-9,1e-12),gapStable=Math.abs(last3[2])+gapTolerance>=Math.abs(last3[1])&&Math.abs(last3[1])+gapTolerance>=Math.abs(last3[0]);
 const mainSlopes=[main.at(-2)-main.at(-3),main.at(-1)-main.at(-2)];
 const signalSlopes=[signal.at(-2)-signal.at(-3),signal.at(-1)-signal.at(-2)];
 const parallel=mainSlopes.every((m,i)=>sign*m>0&&sign*signalSlopes[i]>0&&Math.abs(m-signalSlopes[i])<=.25*Math.max(Math.abs(m),Math.abs(signalSlopes[i])));
 return sameSide&&visibleGap&&gapStable&&parallel;
}
function confirmCandlePattern(bars,direction){
 if(!Array.isArray(bars))return false;
 const sign=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0;
 if(!sign)return false;
 const body=x=>sign*(Number(x.close)-Number(x.open));
 const valid=x=>x&&[x.open,x.high,x.low,x.close].every(v=>Number.isFinite(Number(v)))&&Number(x.high)>=Math.max(Number(x.open),Number(x.close))&&Number(x.low)<=Math.min(Number(x.open),Number(x.close))&&Number(x.high)>=Number(x.low);
 const contiguous=candidate=>{
  if(!candidate.every(x=>x.time))return true;
  const stamps=candidate.map(x=>new Date(x.time).getTime());
  return stamps.every(Number.isFinite)&&stamps.slice(1).every((stamp,i)=>stamp-stamps[i]===300000);
 };
 // Les mèches des deux premières bougies doivent presque toucher la même ligne :
 // bas/bas pour une hausse, haut/haut pour une baisse. Tolérance = 15 % de la plus petite amplitude.
 const alignedExtremes=(a,b)=>{
  const rangeA=Number(a.high)-Number(a.low),rangeB=Number(b.high)-Number(b.low);
  const priceScale=Math.max(Math.abs(Number(a.close)),Math.abs(Number(b.close)),1);
  const tolerance=Math.max(Math.min(rangeA,rangeB)*0.15,priceScale*1e-8);
  const difference=sign>0?Math.abs(Number(a.low)-Number(b.low)):Math.abs(Number(a.high)-Number(b.high));
  return difference<=tolerance;
 };
 if(bars.length>=4){
  const [a,b,c,d]=bars.slice(-4);
  if(contiguous([a,b,c,d])&&[a,b,c,d].every(valid)){
   const x=[a,b,c,d].map(body);
   if(x[0]<0&&x[1]>0&&Math.abs(x[1])>Math.abs(x[0])&&alignedExtremes(a,b)&&x[2]>0&&x[3]>0)return true;
  }
 }
 if(bars.length>=5){
  const [a,b,c,d,e]=bars.slice(-5);
  if(contiguous([a,b,c,d,e])&&[a,b,c,d,e].every(valid)){
   const x=[a,b,c,d,e].map(body);
   if(x[0]<0&&x[1]>0&&Math.abs(x[1])>Math.abs(x[0])&&alignedExtremes(a,b)&&x[2]>0&&x[3]<0&&x[4]>0)return true;
  }
 }
 return false;
}
function monitorConditions(macdMain,macdSignal,r,bars=[]){
 const n=r.length,last=r[n-1],before=r[n-2];
 const result={bullish_30_70:false,bearish_30_70:false,zone_bullish:false,zone_bearish:false,
  parallel_bullish:false,parallel_bearish:false,bullish_pattern:false,bearish_pattern:false};
 if(n<3||macdMain.length!==n||macdSignal.length!==n||bars.length<4||![last,before].every(Number.isFinite))return result;
 const parallelUp=normalizedMacdRsiParallel(macdMain,rsiValues,'HAUSSIÈRE');
 const parallelDown=normalizedMacdRsiParallel(macdMain,rsiValues,'BAISSIÈRE');
 const crossedUp=before<=30&&last>30;
 const crossedDown=before>=70&&last<70;
 const bullishCandles=confirmCandlePattern(bars,'HAUSSIÈRE');
 const bearishCandles=confirmCandlePattern(bars,'BAISSIÈRE');
 result.parallel_bullish=parallelUp;result.parallel_bearish=parallelDown;
 result.bullish_pattern=bullishCandles;result.bearish_pattern=bearishCandles;
 result.bullish_30_70=crossedUp&&parallelUp&&bullishCandles;
 result.bearish_30_70=crossedDown&&parallelDown&&bearishCandles;
 result.zone_bullish=last>30&&last<70&&parallelUp&&bullishCandles;
 result.zone_bearish=last>30&&last<70&&parallelDown&&bearishCandles;
 return result;
}
async function monitorOnePair(label,symbol){
 const bars=await fetchMonitorTimeframe(symbol,'5m',300000);
 const [m15Result,h1Result]=await Promise.allSettled([
  fetchMonitorTimeframe(symbol,'15m',900000),fetchMonitorTimeframe(symbol,'1h',3600000)
 ]);
 let m15={direction:'NEUTRE'},h1={direction:'NEUTRE'},higherFrameError='';
 if(m15Result.status==='fulfilled'){try{m15=timeframeBias(m15Result.value);}catch(e){higherFrameError='M15 : '+e.message;}}
 else higherFrameError='M15 : '+m15Result.reason.message;
 if(h1Result.status==='fulfilled'){try{h1=timeframeBias(h1Result.value);}catch(e){higherFrameError+=(higherFrameError?' · ':'')+'H1 : '+e.message;}}
 else higherFrameError+=(higherFrameError?' · ':'')+'H1 : '+h1Result.reason.message;
 if(bars.length<40)throw new Error('historique M5 insuffisant');
 validateRecentM5Continuity(bars,5);
 const stamp=new Date(bars[bars.length-1].time).getTime(),closeStamp=stamp+5*60*1000,age=(Date.now()-closeStamp)/1000;
 if(!Number.isFinite(stamp)||closeStamp-Date.now()>120*1000||age>900)throw new Error('dernière bougie clôturée trop ancienne ou date invalide');
 const closes=bars.map(x=>x.close),r=rsi(closes,14),mac=monitorMacdSignal(closes),i=bars.length-1;
 if([mac.main[i],mac.main[i-1],mac.main[i-2],mac.signal[i],mac.signal[i-1],mac.signal[i-2],r[i],r[i-1],r[i-2]].some(v=>v===null||!Number.isFinite(v)))throw new Error('indicateurs M5 indisponibles');
 const c=monitorConditions(mac.main,mac.signal,r,bars),state=monitorState.pairs[label]||(monitorState.pairs[label]={episodes:{}});
 state.episodes=state.episodes||{};delete state.last;
 const episodeConditions={'rsi_30_70_HAUSSIÈRE':c.bullish_30_70,'rsi_30_70_BAISSIÈRE':c.bearish_30_70,'zone_30_70_HAUSSIÈRE':c.zone_bullish,'zone_30_70_BAISSIÈRE':c.zone_bearish};
 Object.entries(episodeConditions).forEach(([key,active])=>{if(!active)state.episodes[key]=false;});
 let m5={direction:'NEUTRE'};try{m5=timeframeBias(bars);}catch(e){}const scored=multiTimeframeScore(h1,m15,m5),direction=scored.direction,score=scored.score;
 const higherFramesAvailable=!higherFrameError,higherFramesAgree=higherFramesAvailable&&h1.direction===direction&&m15.direction===direction;
 const stage=(strategy,detail,signalDirection)=>{
  const episodeKey=strategy+'_'+signalDirection;
  if(state.episodes[episodeKey])return;
  state.episodes[episodeKey]=true;
  const activeForPair=detectionHistory.some(item=>item.pair===label&&item.status==='EN COURS');
  if(activeForPair)return;
  const modelBars=confirmCandlePattern(bars.slice(-4),signalDirection)?bars.slice(-4):bars.slice(-5);
  const snapshot={score,timeframes:{H1:h1.direction,M15:m15.direction,M5:m5.direction},
   bars:modelBars.map(x=>({open:x.open,high:x.high,low:x.low,close:x.close,time:x.time})),
   rsi:r.slice(-5),macdMain:mac.main.slice(-5),macdSignal:mac.signal.slice(-5),
   checks:[['RSI conforme à la zone',true],['MACD bleu et rouge parallèles sans croisement',true],
    ['Écart MACD visible et stable',true],['Modèle complet de 4 ou 5 bougies clôturées',true],
    ['Filtre M15/H1',strategy==='rsi_30_70'?higherFramesAgree:'non requis']]};
  saveDetection(label,detail,signalDirection,r[i],bars[i].time,bars[i].close,strategy,snapshot);
  monitorNotify(label+' — prédiction '+signalDirection,detail+'. Référence M5 : '+bars[i].close+'. Aucun ordre envoyé.');
 };
 const macroGuard=macroSignalGuard(label);
 if(!macroGuard.blocked&&c.bullish_30_70&&higherFramesAgree)
  stage('rsi_30_70','STRATÉGIE 1 · RSI franchit 30 vers le haut · MACD bleu/rouge parallèles · modèle 4/5 bougies · M15/H1 alignés','HAUSSIÈRE');
 else if(!macroGuard.blocked&&c.bearish_30_70&&higherFramesAgree)
  stage('rsi_30_70','STRATÉGIE 1 · RSI franchit 70 vers le bas · MACD bleu/rouge parallèles · modèle 4/5 bougies · M15/H1 alignés','BAISSIÈRE');
 else if(!macroGuard.blocked&&c.zone_bullish)
  stage('zone_30_70','STRATÉGIE 2 · RSI dans 30–70 · MACD bleu/rouge parallèles · modèle 4/5 bougies M5','HAUSSIÈRE');
 else if(!macroGuard.blocked&&c.zone_bearish)
  stage('zone_30_70','STRATÉGIE 2 · RSI dans 30–70 · MACD bleu/rouge parallèles · modèle 4/5 bougies M5','BAISSIÈRE');
 persistMonitorPairs();
 evaluateDetectionHistory(label,bars,mac.main,mac.signal,r);
 return label+' OK · M5 analysé · M15 '+m15.direction+' · H1 '+h1.direction+
  (higherFrameError?' · filtre principal suspendu ('+higherFrameError+')':' · filtre principal disponible')+
  ' · score '+score+'/100'+(macroGuard.blocked?' · PRÉDICTION BLOQUÉE : '+macroGuard.reason:'');
}
async function monitorTick(){
  if(isForexWeekend()){monitorStatus(WEEKEND_PAUSE_MESSAGE);return;}
  // Charger le calendrier avant le premier scan : évite un faux blocage au démarrage de la page.
  if(!calendarLoadedAt&&!calendarBusy)await loadEconomicCalendar();
  const results=await Promise.all(Object.entries(monitorPairs).map(async ([label,symbol])=>{
    try{return {label,ok:true,message:await monitorOnePair(label,symbol)};}
    catch(e){return {label,ok:false,message:e.message};}
  }));
  const errors=results.filter(x=>!x.ok),checked=results.filter(x=>x.ok).length;
  const macroBlocked=results.filter(x=>x.ok&&x.message.includes('NOUVELLE PRÉDICTION BLOQUÉE')).length;
  const details=errors.map(x=>x.label+' : '+x.message);
  monitorStatus('Surveillance active · '+checked+'/8 instruments contrôlés · '+macroBlocked+' en attente du filtre macro · contrôle UTC '+new Date().toISOString()+(details.length?' · Erreurs : '+details.join(' | '):''));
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


// ===== Modules macroéconomie : variation du marché + calendrier =====
const MARKET_WATCH=Object.entries(pairs);
const CALENDAR_CURRENCIES=new Set(['USD','EUR','GBP','JPY','CHF','CAD','AUD','NZD']);
const CALENDAR_REFRESH_MS=15*60*1000,MARKET_REFRESH_MS=60*1000;
let calendarCache=[],calendarLoadedAt=0,marketLoadedAt=0,marketBusy=false,calendarBusy=false;
const marketNames={'EUR/USD':'Euro / Dollar','GBP/USD':'Livre / Dollar','USD/JPY':'Dollar / Yen','AUD/USD':'Dollar australien','USD/CHF':'Dollar / Franc suisse','USD/CAD':'Dollar / Dollar canadien','NZD/USD':'Dollar néo-zélandais','XAU/USD':'Or / Dollar'};
const PAIR_CURRENCIES={'EUR/USD':['EUR','USD'],'GBP/USD':['GBP','USD'],'USD/JPY':['USD','JPY'],'AUD/USD':['AUD','USD'],'USD/CHF':['USD','CHF'],'USD/CAD':['USD','CAD'],'NZD/USD':['NZD','USD'],'XAU/USD':['USD']};
const MACRO_BEFORE_MS=60*60*1000,MACRO_AFTER_MS=30*60*1000,MACRO_MAX_AGE_MS=20*60*1000;
function macroSignalGuard(pair){
 const now=Date.now();
 if(!calendarLoadedAt||now-calendarLoadedAt>MACRO_MAX_AGE_MS||!calendarCache.length)return {blocked:true,reason:'calendrier économique indisponible ou non actualisé'};
 const currencies=PAIR_CURRENCIES[pair]||[];
 const localDay=value=>new Intl.DateTimeFormat('en-CA',{timeZone:'Indian/Antananarivo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
 const today=localDay(now);
 const event=calendarCache.find(item=>{
  if(String(item.importance||'').toLowerCase()!=='high'||!currencies.includes(String(item.currency||'').toUpperCase()))return false;
  const stamp=Date.parse(item.time||'');if(!Number.isFinite(stamp))return false;
  if(item.timeMode==='exact')return stamp>=now-MACRO_AFTER_MS&&stamp<=now+MACRO_BEFORE_MS;
  // Si l'heure n'est pas confirmée par la source, suspendre les nouveaux signaux toute la journée locale.
  return localDay(stamp)===today;
 });
 return event?{blocked:true,reason:'annonce majeure '+event.currency+' · '+event.name}: {blocked:false,reason:''};
}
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
    const response=await fetchWithTimeout(API+'/'+symbol+'?allowStale=false',{cache:'no-store'},15000);
    if(!response.ok)throw new Error(response.status===404?'Cours indisponible ou âgé de plus de 5 minutes':'HTTP '+response.status);
    const q=await response.json(),stamp=Date.parse(q.timestamp||'');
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
  marketLoadedAt=Date.now();
  const updated=$('market-updated');if(updated)updated.textContent='Source : BiQuote · '+available+'/8 cotations reçues · actualisé à '+new Date().toLocaleTimeString('fr-FR',{timeZone:'Indian/Antananarivo'})+' (Madagascar). Variation masquée si marché fermé ou cotation ancienne.';
 }catch(error){const root=$('market-rows');if(root)root.replaceChildren(safeText('tr','','Erreur de chargement : '+error.message));}
 finally{marketBusy=false;if(button)button.disabled=false;}
}
function calendarImportanceLabel(value){return value==='high'?'Élevé':value==='medium'?'Moyen':value==='low'?'Faible':'Non précisé';}
function formatCalendarValue(value,event){
 if(value===null||value===undefined||value==='')return '—';
 const n=Number(value);if(!Number.isFinite(n))return String(value);
 const digits=Number.isInteger(event.digits)?Math.max(0,Math.min(6,event.digits)):2;
 let formatted=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:digits,minimumFractionDigits:0}).format(n);
 if(event.multiplier==='thousands')formatted+=' K';
 else if(event.multiplier==='millions')formatted+=' M';
 if(event.unit==='percent')formatted+=' %';
 else if(event.unit==='currency'&&event.currency)formatted+=' '+event.currency;
 return formatted;
}
function calendarEventTime(event){
 const stamp=Date.parse(event.time||'');if(!Number.isFinite(stamp))return {label:'Horaire non disponible',stamp:0,exact:false};
 const date=new Date(stamp),day=date.toLocaleDateString('fr-FR',{timeZone:'Indian/Antananarivo',weekday:'short',day:'2-digit',month:'short',year:'numeric'});
 const exact=event.timeMode==='exact';
 return {label:day+(exact?' · '+date.toLocaleTimeString('fr-FR',{timeZone:'Indian/Antananarivo',hour:'2-digit',minute:'2-digit'}):' · heure indicative'),stamp,exact};
}
function calendarCurrenciesLabel(currency){return currency||'—';}

const MACRO_LOOKBACK_MS=24*60*60*1000;
// Seuls les indicateurs dont une surprise positive/négative a une lecture relativement directe sont notés.
// Inflation, taux, adjudications et annonces ambiguës restent informatifs mais ne créent pas de biais automatique.
function macroEventPolarity(event){
 const n=String(event.name||'').toLowerCase();
 if(/unemployment rate|jobless claims|initial claims|continuing claims/.test(n))return -1;
 if(/nonfarm payroll|payroll|employment change|employment rate|job creation|jobs added/.test(n))return 1;
 if(/gdp|gross domestic product|services pmi|manufacturing pmi|composite pmi|business activity|retail sales|industrial production|durable goods orders/.test(n))return 1;
 return 0;
}
function macroCurrencyScores(){
 const now=Date.now(),scores={};for(const c of CALENDAR_CURRENCIES)scores[c]={score:0,count:0,events:[]};
 for(const e of calendarCache){
  const currency=String(e.currency||'').toUpperCase(),stamp=Date.parse(e.time||'');
  if(!scores[currency]||String(e.importance||'').toLowerCase()!=='high'||!Number.isFinite(stamp)||stamp>now||now-stamp>MACRO_LOOKBACK_MS)continue;
  const polarity=macroEventPolarity(e),actual=Number(e.actual),forecast=Number(e.forecast);
  if(!polarity||e.actual===null||e.actual===undefined||e.forecast===null||e.forecast===undefined||!Number.isFinite(actual)||!Number.isFinite(forecast))continue;
  const scale=Math.max(Math.abs(forecast),Math.abs(Number(e.previous))||0,1e-6);
  const surprise=Math.max(-1,Math.min(1,(actual-forecast)/scale));
  if(Math.abs(surprise)<0.0005)continue;
  const points=polarity*surprise*2;
  scores[currency].score+=points;scores[currency].count++;
  scores[currency].events.push({name:e.name,points,stamp});
 }
 return scores;
}
function renderMacroAdvantage(){
 const root=$('macro-advantage-list');if(!root)return;root.replaceChildren();
 if(!calendarLoadedAt||Date.now()-calendarLoadedAt>MACRO_MAX_AGE_MS){
  root.append(safeText('p','macro-empty','Calendrier non actualisé : avantage macro indisponible. Aucune estimation ne sera inventée.'));return;
 }
 const scores=macroCurrencyScores();
 for(const [pair,currencies] of Object.entries(PAIR_CURRENCIES)){
  const [base,quote]=currencies,baseData=scores[base]||{score:0,count:0,events:[]},quoteData=scores[quote]||{score:0,count:0,events:[]};
  const row=safeText('article','macro-pair',''),head=safeText('div','macro-pair-head','');
  head.append(safeText('b','',pair));
  const detail=safeText('div','macro-pair-detail','');
  if(pair==='XAU/USD'){
   const usd=quoteData,score=-usd.score;
   head.append(safeText('strong',score>0.35?'macro-positive':score<-.35?'macro-negative':'macro-neutral',usd.count?'Pression USD '+(score>0.35?'baissière pour USD':score<-.35?'haussière pour USD':'neutre'):'En attente de résultats USD'));
   detail.textContent=usd.count?usd.count+' surprise(s) majeure(s) USD exploitable(s) sur 24 h · biais or indicatif uniquement':'Aucune surprise majeure USD exploitable sur 24 h. Les annonces à venir ne donnent pas encore de direction.';
  }else{
   const score=baseData.score-quoteData.score,total=baseData.count+quoteData.count;
   head.append(safeText('strong',score>.35?'macro-positive':score<-.35?'macro-negative':'macro-neutral',total?(score>.35?'Avantage '+base:score<-.35?'Avantage '+quote:'Équilibre macro'):'En attente de résultats'));
   detail.textContent=total?base+' : '+baseData.count+' résultat(s) · '+quote+' : '+quoteData.count+' résultat(s) · score relatif '+(score>0?'+':'')+score.toFixed(2):'Pas encore de surprise majeure publiée et exploitable pour ces deux devises.';
  }
  row.append(head,detail);root.append(row);
 }
 const note=safeText('p','macro-disclaimer','Indice indicatif calculé uniquement à partir des annonces à impact élevé publiées dans les dernières 24 h et des surprises mesurables par rapport aux prévisions. Il ne prédit pas le prix et ne remplace pas la confirmation technique M5.');
 root.append(note);
}

function renderCalendar(){
 const root=$('calendar-events');if(!root)return;root.replaceChildren();
 const upcomingOnly=$('calendar-upcoming-only')?.checked!==false,now=Date.now();
 const minRank=3; // Le calendrier ne montre que les annonces à impact élevé.
 const rows=calendarCache.filter(event=>{
  if(!CALENDAR_CURRENCIES.has(String(event.currency||'').toUpperCase()))return false;
  const rank={low:1,medium:2,high:3}[String(event.importance||'').toLowerCase()]||0;
  if(rank<minRank)return false;
  const stamp=Date.parse(event.time||'');return Number.isFinite(stamp)&&(!upcomingOnly||stamp>=now-5*60*1000);
 }).sort((a,b)=>Date.parse(a.time)-Date.parse(b.time)).slice(0,10);
 if(!rows.length){root.append(safeText('p','calendar-empty','Aucun événement correspondant aux filtres dans la période chargée.'));return;}
 rows.forEach(event=>{
  const time=calendarEventTime(event),card=safeText('article','calendar-event '+(event.importance==='high'?'impact-high':event.importance==='medium'?'impact-medium':'impact-low'),'');
  const top=safeText('div','calendar-event-top','');top.append(safeText('time','calendar-time',time.label),safeText('span','impact-badge '+(event.importance||'unknown'),'Impact '+calendarImportanceLabel(event.importance)),safeText('span','calendar-currency',calendarCurrenciesLabel(event.currency)));
  const name=safeText('h4','',event.name||'Événement économique');
  const values=safeText('div','calendar-values','');
  [['ACTUEL',event.actual],['PRÉVISION',event.forecast],['PRÉCÉDENT',event.previous]].forEach(([label,value])=>{const box=safeText('div','calendar-value','');box.append(safeText('small','',label),safeText('b','',formatCalendarValue(value,event)));values.append(box);});
  card.append(top,name,values);
  if(event.actual!==null&&event.actual!==undefined&&event.forecast!==null&&event.forecast!==undefined){
   const a=Number(event.actual),f=Number(event.forecast);
   if(Number.isFinite(a)&&Number.isFinite(f))card.append(safeText('p','calendar-result',a>f?'Résultat supérieur aux prévisions':a<f?'Résultat inférieur aux prévisions':'Résultat conforme aux prévisions'));
  }else if(event.actual===null||event.actual===undefined)card.append(safeText('p','calendar-result upcoming-result','Publication à venir · résultat non encore publié'));
  if(!time.exact)card.append(safeText('small','calendar-caveat','L’heure affichée est indicative : la source ne confirme pas une heure exacte.'));
  if(event.revisedPrevious)card.append(safeText('small','calendar-caveat','La valeur précédente a été révisée.'));
  if(event.sourceUrl&&/^https:\/\//i.test(event.sourceUrl)){const link=document.createElement('a');link.href=event.sourceUrl;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Source officielle';card.append(link);}
  root.append(card);
 });
}
async function loadEconomicCalendar(){
 if(isForexWeekend()){const status=$('calendar-status');if(status)status.textContent=WEEKEND_PAUSE_MESSAGE;return;}
 if(calendarBusy||document.hidden)return;calendarBusy=true;
 const button=$('refresh-calendar');if(button)button.disabled=true;
 const status=$('calendar-status');if(status)status.textContent='Mise à jour des événements économiques…';
 let usedFallback=false;
 try{
  const now=new Date(),from=new Date(now.getTime()-2*86400000),to=new Date(now.getTime()+7*86400000);
  let data=null,primaryError=null;
  try{
   const params=new URLSearchParams({from:from.toISOString(),to:to.toISOString(),limit:'500'});
   const response=await fetchWithTimeout(API+'/calendar?'+params.toString(),{cache:'no-store'},20000);
   if(!response.ok)throw new Error('HTTP '+response.status);
   const payload=await response.json();if(!Array.isArray(payload))throw new Error('Format du calendrier historique invalide');
   data=payload;
  }catch(error){primaryError=error;}
  if(!Array.isArray(data)||!data.length){
   usedFallback=true;
   const params=new URLSearchParams({importance:'high',limit:'200'});
   const response=await fetchWithTimeout(API+'/calendar/upcoming?'+params.toString(),{cache:'no-store'},20000);
   if(!response.ok)throw new Error('Flux principal : '+(primaryError?.message||'aucun événement')+' · flux de secours HTTP '+response.status);
   const payload=await response.json();if(!Array.isArray(payload))throw new Error('Flux principal : '+(primaryError?.message||'aucun événement')+' · format du flux de secours invalide');
   data=payload;
  }
  calendarCache=data.filter(x=>x&&typeof x.name==='string'&&CALENDAR_CURRENCIES.has(String(x.currency||'').toUpperCase())&&String(x.importance||'').toLowerCase()==='high');
  calendarLoadedAt=Date.now();renderCalendar();renderMacroAdvantage();updateMacroSafetyAlert();
  if(status)status.textContent='Calendrier actualisé'+(usedFallback?' · flux de secours (annonces à venir uniquement)':'')+' · '+calendarCache.length+' événements suivis · 10 événements maximum affichés · devises liées aux 8 instruments.';
  const updated=$('calendar-updated');if(updated)updated.textContent='Source : BiQuote · '+(usedFallback?'calendrier des prochaines annonces à impact élevé':'calendrier économique agrégé')+' · actualisé à '+new Date().toLocaleTimeString('fr-FR',{timeZone:'Indian/Antananarivo'})+' (Madagascar). Prochaine actualisation automatique dans 15 minutes.';
 }catch(error){
  if(status)status.textContent='Calendrier indisponible : '+error.message+'. Aucune donnée inventée ne sera affichée.';
  const root=$('calendar-events');if(root&&!calendarCache.length)root.replaceChildren(safeText('p','calendar-empty','Impossible de charger les événements. Réessaie avec le bouton Actualiser.'));
  updateMacroSafetyAlert();
 }finally{calendarBusy=false;if(button)button.disabled=false;}
}
function updateMacroSafetyAlert(){
 const root=$('macro-safety-alert'),message=$('macro-safety-message');if(!root||!message)return;
 const now=Date.now(),windows=calendarCache.filter(event=>String(event.importance||'').toLowerCase()==='high'&&CALENDAR_CURRENCIES.has(String(event.currency||'').toUpperCase())).map(event=>({...event,_stamp:Date.parse(event.time||'')})).filter(event=>Number.isFinite(event._stamp)&&event._stamp>=now-30*60*1000&&event._stamp<=now+60*60*1000).sort((a,b)=>a._stamp-b._stamp);
 if(!windows.length){
  root.classList.remove('macro-safety-active');
  message.textContent=calendarLoadedAt&&now-calendarLoadedAt<=MACRO_MAX_AGE_MS?'Aucune annonce à impact élevé dans les 60 prochaines minutes. Les nouvelles prédictions restent soumises au contrôle macro.':'Calendrier non actualisé : les nouvelles prédictions sont suspendues par précaution.';
  return;
 }
 root.classList.add('macro-safety-active');
 const e=windows[0],when=calendarEventTime(e),mins=Math.round((e._stamp-now)/60000),timing=mins<0?'publication récente · '+Math.abs(mins)+' min':mins===0?'publication imminente':'dans '+mins+' min';
 message.textContent='PRUDENCE · '+e.currency+' · '+(e.name||'Annonce majeure')+' · '+when.label+' · '+timing+'. Les nouvelles prédictions des instruments exposés sont suspendues ; nouvelle analyse après publication.';
}
function startMacroModules(){
 $('refresh-market')?.addEventListener('click',loadMarketVariation);
 $('refresh-calendar')?.addEventListener('click',loadEconomicCalendar);
 $('calendar-upcoming-only')?.addEventListener('change',renderCalendar);
 loadMarketVariation();loadEconomicCalendar();updateMacroSafetyAlert();
 setInterval(()=>{if(!document.hidden)loadMarketVariation();},MARKET_REFRESH_MS);
 setInterval(()=>{updateMacroSafetyAlert();renderMacroAdvantage();},60*1000);
 setInterval(()=>{if(!document.hidden)loadEconomicCalendar();},CALENDAR_REFRESH_MS);
}
window.addEventListener('load',startMacroModules,{once:true});
