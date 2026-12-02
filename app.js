const $=id=>document.getElementById(id),API='https://biquote.io/api';
const pairs={'EUR/USD':'EURUSD','GBP/USD':'GBPUSD','USD/JPY':'USDJPY','AUD/USD':'AUDUSD','USD/CHF':'USDCHF','USD/CAD':'USDCAD','NZD/USD':'NZDUSD'},history=[];
async function fetchWithTimeout(url,options={},timeoutMs=20000){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);try{return await fetch(url,{...options,signal:controller.signal});}catch(error){if(controller.signal.aborted)throw new Error('Délai de réponse dépassé (20 s) · réessayez');throw error;}finally{clearTimeout(timer);}}
function isValidOHLCBar(q){if(!q||!Number.isFinite(new Date(q.openTime).getTime()))return false;const o=Number(q.open),h=Number(q.high),l=Number(q.low),c=Number(q.close);return [o,h,l,c].every(Number.isFinite)&&o>0&&h>0&&l>0&&c>0&&h>=l&&h>=Math.max(o,c)&&l<=Math.min(o,c);}
const pip=p=>p.includes('JPY')?.01:.0001,avg=a=>a.reduce((s,v)=>s+v,0)/a.length;
const REFRESH_MS=5*60*1000,M5_CLOSE_GRACE_MS=7000;
function nextM5CheckAt(now=Date.now()){return (Math.floor(now/REFRESH_MS)+1)*REFRESH_MS+M5_CLOSE_GRACE_MS;}
function scheduleM5(callback){const runAt=nextM5CheckAt();return setTimeout(()=>{if(document.hidden){scheduleM5(callback);return;}callback();},Math.max(250,runAt-Date.now()));}
let autoRefreshTimer=null,analysisBusy=false,manualScanQueued=false,autoRefreshEnabled=false,nextScanAt=0;setInterval(()=>{const el=$('scan-countdown');if(!el)return;if(!navigator.onLine){el.textContent='Connexion réseau indisponible';return;}if(!nextScanAt){el.textContent='Prochain scan : en attente du premier contrôle';return;}const left=Math.max(0,Math.ceil((nextScanAt-Date.now())/1000));el.textContent=left===0?'Prochain scan : démarrage…':'Prochain scan dans '+Math.floor(left/60)+' min '+String(left%60).padStart(2,'0')+' s';},1000);window.addEventListener('offline',()=>{const el=$('scan-countdown');if(el)el.textContent='Hors connexion · vérifiez Internet';});window.addEventListener('online',()=>{const el=$('scan-countdown');if(el)el.textContent='Connexion rétablie · prochain contrôle programmé';});
function ema(v,n){let o=Array(v.length).fill(null);if(v.length<n)return o;let p=avg(v.slice(0,n));o[n-1]=p;let k=2/(n+1);for(let i=n;i<v.length;i++){p=v[i]*k+p*(1-k);o[i]=p;}return o;}
function rsi(v,n=14){let o=Array(v.length).fill(null),g=0,l=0;if(v.length<=n)return o;for(let i=1;i<=n;i++){let d=v[i]-v[i-1];g+=Math.max(d,0);l+=Math.max(-d,0);}g/=n;l/=n;o[n]=l===0?100:100-100/(1+g/l);for(let i=n+1;i<v.length;i++){let d=v[i]-v[i-1];g=(g*(n-1)+Math.max(d,0))/n;l=(l*(n-1)+Math.max(-d,0))/n;o[i]=l===0?100:100-100/(1+g/l);}return o;}
function atr(b,n=14){let tr=b.map((x,i)=>i?Math.max(x.high-x.low,Math.abs(x.high-b[i-1].close),Math.abs(x.low-b[i-1].close)):x.high-x.low),o=Array(b.length).fill(null);if(tr.length<n)return o;let p=avg(tr.slice(0,n));o[n-1]=p;for(let i=n;i<tr.length;i++){p=(p*(n-1)+tr[i])/n;o[i]=p;}return o;}
function calc(b){let c=b.map(x=>x.close),e20=ema(c,20),e50=ema(c,50),e200=ema(c,200),r=rsi(c),a=atr(b),m12=ema(c,12),m26=ema(c,26),line=c.map((_,i)=>m12[i]===null||m26[i]===null?null:m12[i]-m26[i]),first=line.findIndex(x=>x!==null),sigPart=ema(line.slice(first).map(Number),9),sig=Array(c.length).fill(null);sigPart.forEach((v,j)=>sig[first+j]=v);let hist=line.map((x,i)=>x===null||sig[i]===null?null:x-sig[i]);return {e20,e50,e200,r,a,line,sig,hist};}
function side(i,b,x){if(x.e200[i]===null||x.r[i]===null||x.hist[i]===null)return 0;let c=b[i].close;return x.e50[i]>x.e200[i]&&c>x.e20[i]&&x.r[i]>=50&&x.r[i]<=68&&x.hist[i]>0?1:x.e50[i]<x.e200[i]&&c<x.e20[i]&&x.r[i]>=32&&x.r[i]<=50&&x.hist[i]<0?-1:0;}
function wilson(w,n){let z=1.96,p=w/n,z2=z*z,d=1+z2/n,m=(p+z2/(2*n))/d,h=z*Math.sqrt((p*(1-p)+z2/(4*n))/n)/d;return [Math.max(0,m-h),Math.min(1,m+h)];}
function test(b,x,pair,cost){let start=Math.floor(b.length*.7),ts=[],i=Math.max(200,start),onePip=pip(pair);while(i<b.length-2){let s=side(i,b,x),risk=1.5*x.a[i];if(!s||!risk||!Number.isFinite(risk)){i++;continue;}let en=b[i].close,sl=en-s*risk,tp=en+s*2*risk,out=null,exit=i;for(let j=i+1;j<Math.min(b.length,i+49);j++){let q=b[j],stop=s===1?q.low<=sl:q.high>=sl,target=s===1?q.high>=tp:q.low<=tp;if(stop){out=-1;exit=j;break;}if(target){out=2;exit=j;break;}}if(out===null){exit=Math.min(b.length-1,i+48);out=s*(b[exit].close-en)/risk;}out-=cost*onePip/risk;ts.push(out);i=exit+1;}let n=ts.length,w=ts.filter(x=>x>0).length,win=n?w/n:null,gw=ts.filter(x=>x>0).reduce((a,v)=>a+v,0),gl=-ts.filter(x=>x<0).reduce((a,v)=>a+v,0);return {n,w,win,avg:n?avg(ts):null,pf:gl?gw/gl:gw?Infinity:null,net:ts.reduce((a,v)=>a+v,0),ci:n?wilson(w,n):null};}
function price(v,p){return Number(v).toFixed(p.includes('JPY')?3:5);}
function displayTest(t){$('trades').textContent=t.n;$('sample').textContent=t.n<30?'Échantillon trop faible':'Échantillon historique uniquement';$('winrate').textContent=t.n?(t.win*100).toFixed(1)+' %':'—';$('expectancy').textContent=t.n?t.avg.toFixed(2)+' R':'—';$('confidence').textContent=t.ci?(t.ci[0]*100).toFixed(1)+'–'+(t.ci[1]*100).toFixed(1)+' %':'—';$('pf').textContent=t.pf===Infinity?'∞':t.pf===null?'—':t.pf.toFixed(2);$('netr').textContent=t.n?t.net.toFixed(2)+' R':'—';$('backtest-note').textContent=t.n<30?'Moins de 30 trades : taux de gain trop instable pour être interprété.':'Intervalle de Wilson à 95 % sur cet échantillon uniquement ; il ne prédit pas les performances futures.';}
async function analyze(manual=false){if(analysisBusy){if(manual){manualScanQueued=true;$('status').textContent='Analyse en cours · nouvelle analyse complète demandée, elle démarrera juste après.';}return;}analysisBusy=true;let completedPairs=0;const cost=Number($('cost').value),btn=$('analyze');if(!Number.isFinite(cost)||cost<0||cost>10){$('status').textContent='Coût invalide : valeur attendue entre 0 et 10 pips.';analysisBusy=false;return;}btn.disabled=false;$('status').textContent='Analyse des 7 paires M5…';try{const scans=await Promise.all(Object.entries(pairs).map(async([pair,symbol])=>{try{const response=await fetchWithTimeout(API+'/'+symbol+'/ohlc?interval=5m&limit=500',{cache:'no-store'});if(!response.ok)throw Error('HTTP '+response.status);const data=await response.json();if(!Array.isArray(data.bars))throw Error('Format OHLC invalide');const b=data.bars.filter(q=>!q.isOpen&&isValidOHLCBar(q)).map(q=>({time:q.openTime,open:+q.open,high:+q.high,low:+q.low,close:+q.close})).sort((a,c)=>new Date(a.time)-new Date(c.time));const uniqueTimes=new Set(b.map(q=>new Date(q.time).getTime()));if(uniqueTimes.size!==b.length)throw Error('Bougies M5 dupliquées · analyse refusée');if(b.length<230)throw Error('Historique insuffisant');const latestCloseTime=new Date(b[b.length-1].time).getTime()+5*60*1000;if(!Number.isFinite(latestCloseTime))throw Error('Horodatage de bougie M5 invalide');if(latestCloseTime-Date.now()>2*60*1000)throw Error('Horodatage M5 dans le futur · analyse refusée');if(Date.now()-latestCloseTime>15*60*1000)throw Error('Données M5 trop anciennes · dernier cours clôturé indisponible');const x=calc(b),i=b.length-1,last=b[i],rules=monitorConditions(x.line,x.sig,x.r),bull=rules.bullish_start||rules.bullish_cross||rules.parallel_bullish,bear=rules.bearish_start||rules.bearish_cross||rules.parallel_bearish,s=bull&&!bear?1:bear&&!bull?-1:0;const labels=[rules.bearish_start?'Règle 1 · baisse RSI > 70':'',rules.bearish_cross?'Règle 2 · RSI sous 70':'',rules.bullish_start?'Règle 3 · hausse RSI < 30':'',rules.bullish_cross?'Règle 4 · RSI au-dessus de 30':'',rules.parallel_bullish?'Règle 5 · MACD parallèle haussier':'',rules.parallel_bearish?'Règle 5 · MACD parallèle baissier':''].filter(Boolean);return {pair,b,x,i,last,rules,s,labels,xatr:x.a[i],error:null};}catch(e){return {pair,error:e.message};}finally{completedPairs++;$('status').textContent='Analyse complète des 7 paires · '+completedPairs+'/7 terminée(s)…';}}));const valid=scans.filter(x=>!x.error),signals=valid.filter(x=>x.labels.length),errors=scans.filter(x=>x.error);
for(const x of signals){const direction=x.s===1?'HAUSSIÈRE':x.s===-1?'BAISSIÈRE':'MIXTE',snapshot=makeDetectionSnapshot(x,direction);for(const rule of x.labels){saveDetection(x.pair,rule,direction,x.x.r[x.i],x.last.time,x.last.close,1.5*x.x.a[x.i],snapshot);}}
for(const x of valid)evaluateDetectionHistory(x.pair,x.b);
$('auto-results').innerHTML=scans.map(x=>{const hasSignal=!x.error&&x.labels.length>0;const cls=x.error?'unavailable':!hasSignal?'neutral':x.s===1?'bullish':x.s===-1?'bearish':'mixed';const status=x.error?'DONNÉES INDISPONIBLES':!hasSignal?'AUCUNE DÉTECTION':x.s===1?'SIGNAL HAUSSIER':x.s===-1?'SIGNAL BAISSIER':'CONDITIONS MIXTES';const candleClose=!x.error?new Date(x.last.time).getTime()+5*60*1000:0;const signalClose=hasSignal?candleClose:0;const candleAge=!x.error?Math.max(0,Math.floor((Date.now()-candleClose)/60000)):null;const rsiValue=hasSignal?x.x.r[x.i].toFixed(1):(!x.error&&x.x.r[x.i]!==null?x.x.r[x.i].toFixed(1):"—");const quality=x.error?"Contrôle impossible":hasSignal?"Clôture M5 confirmée · "+x.labels.length+" règle(s) validée(s)":"Clôture M5 confirmée · aucune règle complète";return '<article class="detection-row '+cls+(hasSignal?' flash-active':'')+'"'+(hasSignal?' data-signal-close="'+signalClose+'"':'')+'><div class="detection-top"><b>'+x.pair+'</b><strong>'+status+'</strong></div><div class="detection-detail">'+(x.error?x.error:'RSI '+rsiValue+(x.labels.length?' · '+x.labels.join(' ; '):' · Aucune des 6 règles active'))+'</div><small class="detection-quality">'+quality+(!x.error?' · Bougie clôturée il y a '+candleAge+' min':'')+(hasSignal?' · Sens '+(x.s===1?'haussier':x.s===-1?'baissier':'mixte'):' · Pas de signal confirmé')+'</small>'+(hasSignal?'<small class="detection-timer">Détecté depuis 0 min · clignotement pendant 2 bougies M5</small>':'')+'</article>';}).join('');renderDetectorTimers();$('bars').textContent=valid.length+'/7';$('updated').textContent='Scan : '+new Date().toLocaleTimeString('fr-FR');$('source').textContent='Source : biquote.io · M5';$('pair-label').textContent=signals.length+' paire(s) avec condition détectée(s)';$('signal-note').textContent=signals.length?signals.length+' signal(aux) technique(s) détecté(s)':'Aucune des 6 règles déclenchée';$('direction').textContent=signals.length?(signals.length===1?(signals[0].s===1?'HAUSSIÈRE':signals[0].s===-1?'BAISSIÈRE':'MIXTE'):'VOIR LES RÉSULTATS'):'NEUTRE';$('direction').style.color=signals.some(x=>x.s===1)?'var(--green)':signals.some(x=>x.s===-1)?'var(--red)':'var(--amber)';const chosen=signals[0]||valid[0];if(chosen){const {pair,b,x,i,last,s}=chosen;$('price').textContent=price(last.close,pair);$('ema').textContent=x.e50[i]>x.e200[i]?'EMA50 au-dessus EMA200':x.e50[i]<x.e200[i]?'EMA50 sous EMA200':'Neutre';$('rsi').textContent=x.r[i].toFixed(1);$('macd').textContent='Bleu '+x.line[i].toFixed(6)+' · Rouge '+x.sig[i].toFixed(6)+' · Hist. '+x.hist[i].toFixed(6);$('atr').textContent=price(x.a[i],pair);$('explanation').textContent='Paire affichée automatiquement : '+pair+'. Indicateurs calculés sur '+b.length+' bougies M5 clôturées.';$('entry').textContent=price(last.close,pair);$('sl').textContent=s?price(last.close-s*1.5*x.a[i],pair):'—';$('tp').textContent=s?price(last.close+s*3*x.a[i],pair):'—';displayTest(test(b,x,pair,cost));history.unshift({pair,tf:'M5',label:s===1?'HAUSSIÈRE':s===-1?'BAISSIÈRE':'NEUTRE',win:null,n:0,time:new Date().toLocaleTimeString('fr-FR')});render();}else{$('price').textContent='—';$('ema').textContent=$('rsi').textContent=$('macd').textContent=$('atr').textContent='—';$('explanation').textContent='Aucune donnée exploitable pour afficher les indicateurs.';}if(errors.length===7)throw Error('Aucune paire n’a pu être analysée.');$('status').textContent='Scan terminé : '+valid.length+'/7 paires analysées, '+signals.length+' condition(s) détectée(s).'+(errors.length?' '+errors.length+' paire(s) indisponible(s).':'');}catch(e){$('status').textContent='Erreur : '+e.message+' Aucun cours fictif ne sera affiché.';}finally{btn.disabled=false;analysisBusy=false;if(manualScanQueued){manualScanQueued=false;setTimeout(()=>analyze(true),0);}else if(autoRefreshEnabled&&autoRefreshTimer===null){autoRefreshTimer=scheduleM5(()=>{autoRefreshTimer=null;analyze();});$('status').textContent+=' Prochain contrôle aligné sur la clôture M5 (+7 s).';}if(autoRefreshEnabled)nextScanAt=nextM5CheckAt();}}

const DETECTOR_FLASH_WINDOW_MS=2*5*60*1000;
function renderDetectorTimers(){
 document.querySelectorAll('.detection-row[data-signal-close]').forEach(row=>{
  const close=Number(row.dataset.signalClose),elapsed=Math.max(0,Date.now()-close),minutes=Math.floor(elapsed/60000);
  const timer=row.querySelector('.detection-timer');
  if(timer)timer.textContent='Détecté depuis '+minutes+' min · '+(elapsed<DETECTOR_FLASH_WINDOW_MS?'clignotement actif':'clignotement terminé');
  row.classList.toggle('flash-active',elapsed<DETECTOR_FLASH_WINDOW_MS);
 });
}
setInterval(renderDetectorTimers,15000);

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
 const rank={'NON ÉVALUABLE':0,'EN COURS':1,'EXPIRÉE':2,'PERDUE':3,'GAGNÉE':3};
 for(const source of items){
  if(!source||!source.pair||!source.direction)continue;
  const item={...source},key=detectionIdentity(item),existing=byKey.get(key);
  if(!existing){item.key=key;item.rules=detectionRules(item);item.rule=item.rules.join(' + ');byKey.set(key,item);if(source.key!==key||!Array.isArray(source.rules))changed=true;continue;}
  changed=true;
  const rules=[...new Set([...detectionRules(existing),...detectionRules(item)])];
  existing.rules=rules;existing.rule=rules.join(' + ');
  if(!existing.snapshot&&item.snapshot)existing.snapshot=item.snapshot;
  if(!existing.twoCandle&&item.twoCandle)existing.twoCandle=item.twoCandle;
  if(!existing.fiveCandle&&item.fiveCandle)existing.fiveCandle=item.fiveCandle;
  if(!Number.isFinite(existing.entry)&&Number.isFinite(item.entry))Object.assign(existing,{entry:item.entry,risk:item.risk,stop:item.stop,target:item.target});
  if((rank[item.status]??0)>(rank[existing.status]??0)){existing.status=item.status;existing.closedAt=item.closedAt;}
  if(!existing.closedAt&&item.closedAt)existing.closedAt=item.closedAt;
 }
 return {items:[...byKey.values()].sort((a,b)=>new Date(b.time)-new Date(a.time)),changed};
}
function makeDetectionSnapshot(x,direction){
 const side=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0,i=x.i,bars=x.b.slice(Math.max(0,i-4),i+1);
 const rsiValues=x.x.r.slice(Math.max(0,i-2),i+1),main=x.x.line.slice(Math.max(0,i-2),i+1),signal=x.x.sig.slice(Math.max(0,i-2),i+1);
 const valid=[...rsiValues,...main,...signal].every(Number.isFinite);
 const rising=rsiValues.length===3&&rsiValues[0]<rsiValues[1]&&rsiValues[1]<rsiValues[2],falling=rsiValues.length===3&&rsiValues[0]>rsiValues[1]&&rsiValues[1]>rsiValues[2];
 const rsiOk=side===1?rising&&rsiValues[2]<70:side===-1?falling&&rsiValues[2]>30:false;
 const ms=[main[1]-main[0],main[2]-main[1]],ss=[signal[1]-signal[0],signal[2]-signal[1]];
 const sameDirection=side===1?ms.every((v,j)=>v>0&&ss[j]>0):side===-1?ms.every((v,j)=>v<0&&ss[j]<0):false;
 const similarSlopes=ms.every((v,j)=>Math.max(Math.abs(v),Math.abs(ss[j]))>0&&Math.abs(v-ss[j])<=.25*Math.max(Math.abs(v),Math.abs(ss[j])));
 const gaps=main.map((v,j)=>v-signal[j]),noCross=gaps.every(v=>v>0)||gaps.every(v=>v<0);
 const gapStable=Math.abs(gaps[2])>=Math.abs(gaps[1])&&Math.abs(gaps[1])>=Math.abs(gaps[0]);
 const parallelOk=valid&&sameDirection&&similarSlopes&&noCross&&gapStable;
 const lastTwo=bars.slice(-2),twoCandles=lastTwo.length===2&&lastTwo.every(c=>side===1?c.close>c.open:side===-1?c.close<c.open:false);
 const checks=[['RSI orienté et dans la zone',rsiOk],['MACD bleu/rouge parallèles',parallelOk],['Deux bougies dans le sens du signal',twoCandles],['MACD sans croisement',noCross]];
 const score=side&&valid?checks.filter(c=>c[1]).length*25:null;
 return {score,checks,bars,rsi:rsiValues,macdMain:main,macdSignal:signal,atr:x.x.a[i],time:x.last.time,source:'biquote.io OHLC M5 clôturé'};
}
function appendHistorySchematic(row,item){
 const snap=item.snapshot;if(!snap||!Array.isArray(snap.bars)||!snap.bars.length)return;
 const wrap=document.createElement('div');wrap.className='history-schematic';
 const heading=document.createElement('b');heading.textContent='Schéma OHLC réel · 5 dernières bougies M5';wrap.append(heading);
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 320 132');svg.setAttribute('role','img');svg.setAttribute('aria-label','Schéma en chandeliers calculé à partir des cours OHLC enregistrés au moment du signal');
 const lows=snap.bars.map(c=>c.low),highs=snap.bars.map(c=>c.high),lo=Math.min(...lows),hi=Math.max(...highs),span=Math.max(hi-lo,Number.EPSILON);
 snap.bars.forEach((c,j)=>{const x=34+j*58,cY=v=>112-(v-lo)/span*92,up=c.close>=c.open,color=up?'#35d49a':'#ff7185';
  const wick=document.createElementNS(svg.namespaceURI,'line');wick.setAttribute('x1',x+12);wick.setAttribute('x2',x+12);wick.setAttribute('y1',cY(c.high));wick.setAttribute('y2',cY(c.low));wick.setAttribute('stroke',color);wick.setAttribute('stroke-width','2');svg.append(wick);
  const body=document.createElementNS(svg.namespaceURI,'rect');body.setAttribute('x',x+5);body.setAttribute('y',Math.min(cY(c.open),cY(c.close)));body.setAttribute('width','14');body.setAttribute('height',Math.max(2,Math.abs(cY(c.open)-cY(c.close))));body.setAttribute('rx','2');body.setAttribute('fill',color);svg.append(body);
  const label=document.createElementNS(svg.namespaceURI,'text');label.setAttribute('x',x+12);label.setAttribute('y','127');label.setAttribute('text-anchor','middle');label.setAttribute('class','history-candle-label');label.textContent=String(j+1);svg.append(label);
 });
 wrap.append(svg);
 const score=document.createElement('p');score.className='history-score';score.textContent='Conformité de la stratégie : '+(Number.isFinite(snap.score)?snap.score+'/100':'non calculable')+' · ce score vérifie les règles, ce n’est pas une probabilité de gain.';wrap.append(score);
 const values=document.createElement('p');values.className='history-indicators';values.textContent='RSI 14 : '+(snap.rsi?.length?snap.rsi[snap.rsi.length-1].toFixed(1):'—')+' · MACD bleu : '+(snap.macdMain?.length?snap.macdMain[snap.macdMain.length-1].toFixed(6):'—')+' · Signal rouge : '+(snap.macdSignal?.length?snap.macdSignal[snap.macdSignal.length-1].toFixed(6):'—');wrap.append(values);
 const checks=document.createElement('p');checks.className='history-checks';checks.textContent=(snap.checks||[]).map(c=>(c[1]?'✓ ':'○ ')+c[0]).join(' · ');wrap.append(checks);
 const early=document.createElement('p');early.className='history-two-result';early.textContent=item.twoCandle?'Après 2 bougies (10 min) : '+item.twoCandle.label+' ('+item.twoCandle.r+' R)':'Après 2 bougies (10 min) : en attente de 2 clôtures M5';wrap.append(early);
 const result=document.createElement('p');result.className='history-five-result';result.textContent=item.fiveCandle?'Après 5 bougies (25 min) : '+item.fiveCandle.label+' ('+item.fiveCandle.r+' R)':'Après 5 bougies (25 min) : en attente de 5 clôtures M5';wrap.append(result);
 row.append(wrap);
}
function renderPredictionHistory(){
 const root=$('predictions-list');if(!root)return;
 root.replaceChildren();
 const active=detectionHistory.filter(x=>x.status==='EN COURS');
 const nonEvaluable=detectionHistory.filter(x=>x.status==='NON ÉVALUABLE');
 const count=$('predictions-count');if(count)count.textContent=String(active.length);
 if(!active.length&&!nonEvaluable.length){root.textContent='Aucune prédiction en cours. Les nouveaux signaux confirmés apparaîtront ici.';return;}
 [...active,...nonEvaluable].slice(0,50).forEach(item=>{
  const row=document.createElement('article');row.className='history-entry '+(item.direction==='HAUSSIÈRE'?'bullish':item.direction==='BAISSIÈRE'?'bearish':'mixed');
  const top=document.createElement('div');top.className='history-entry-top';
  const pair=document.createElement('b');pair.textContent=item.pair;
  const direction=document.createElement('strong');direction.textContent=item.direction+' · '+(item.status||'EN COURS');top.append(pair,direction);
  const detail=document.createElement('p');detail.textContent=(item.rule||'Signal technique')+' · RSI '+(item.rsi??'—')+(Number.isFinite(item.entry)?' · Entrée '+item.entry:'');
  const levels=document.createElement('p');levels.textContent=Number.isFinite(item.stop)&&Number.isFinite(item.target)?'Stop-loss : '+item.stop+' · Take-profit : '+item.target:(item.status==='NON ÉVALUABLE'?'Niveaux non disponibles · signal non évaluable':'Niveaux en attente');
  const time=document.createElement('small');time.textContent='Détecté : '+new Date(item.time).toLocaleString('fr-FR');
  row.append(top,detail,levels,time);appendHistorySchematic(row,item);root.append(row);
 });
}
function renderDetectionHistory(){
 const root=$('detection-history-list');if(!root)return;
 root.replaceChildren();
 const completed=detectionHistory.filter(x=>['GAGNÉE','PERDUE','EXPIRÉE'].includes(x.status));
 const wins=completed.filter(x=>x.status==='GAGNÉE').length,losses=completed.filter(x=>x.status==='PERDUE').length,expired=completed.filter(x=>x.status==='EXPIRÉE').length,closed=wins+losses,rate=closed?100*wins/closed:null;
 const count=$('completed-count');if(count)count.textContent=String(completed.length);
 const summary=$('reliability-summary');
 if(summary){summary.replaceChildren();[['FIABILITÉ OBSERVÉE',closed<30?'Données insuffisantes ('+closed+'/30)':rate.toFixed(1)+' %'],['GAGNÉES',String(wins)],['PERDUES',String(losses)],['EXPIRÉES',String(expired)]].forEach(([label,value])=>{const card=document.createElement('div'),small=document.createElement('small'),strong=document.createElement('b');small.textContent=label;strong.textContent=value;card.append(small,strong);summary.append(card);});}
 const chart=$('evaluation-chart');
 if(chart){
  const values=[['Gagnées',wins,'#22c55e'],['Perdues',losses,'#ef4444'],['Expirées',expired,'#f59e0b']];
  const max=Math.max(1,...values.map(x=>x[1]));chart.replaceChildren();
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 600 140');svg.setAttribute('role','presentation');
  values.forEach((v,i)=>{const y=8+i*44;const label=document.createElementNS(svg.namespaceURI,'text');label.setAttribute('x','0');label.setAttribute('y',String(y+14));label.setAttribute('class','chart-label');label.textContent=v[0];svg.append(label);const bg=document.createElementNS(svg.namespaceURI,'rect');bg.setAttribute('x','105');bg.setAttribute('y',String(y));bg.setAttribute('width','430');bg.setAttribute('height','22');bg.setAttribute('rx','6');bg.setAttribute('class','chart-track');svg.append(bg);const bar=document.createElementNS(svg.namespaceURI,'rect');bar.setAttribute('x','105');bar.setAttribute('y',String(y));bar.setAttribute('width',String(430*v[1]/max));bar.setAttribute('height','22');bar.setAttribute('rx','6');bar.setAttribute('fill',v[2]);svg.append(bar);const value=document.createElementNS(svg.namespaceURI,'text');value.setAttribute('x','550');value.setAttribute('y',String(y+16));value.setAttribute('class','chart-count');value.textContent=String(v[1]);svg.append(value);});
  chart.append(svg);const note=document.createElement('p');note.className='chart-caption';note.textContent=closed?('Résultat brut : '+rate.toFixed(1)+' % sur '+closed+' cas terminés. '+(closed<30?'Données insuffisantes : le pourcentage reste masqué comme indicateur de fiabilité jusqu’à 30 cas terminés.':'Repère descriptif sur cet échantillon uniquement, sans garantie de performance future.')+' Les expirés sont exclus du taux de réussite.'):'Aucun cas gagné ou perdu : données insuffisantes pour calculer un taux.';chart.append(note);
 }
 if(!completed.length){root.textContent='Aucun résultat terminé pour le moment. Les signaux en cours sont affichés dans Prédictions.';return;}
 completed.slice(0,50).forEach(item=>{const row=document.createElement('article');row.className='history-entry '+(item.direction==='HAUSSIÈRE'?'bullish':item.direction==='BAISSIÈRE'?'bearish':'mixed');const top=document.createElement('div');top.className='history-entry-top';const pair=document.createElement('b');pair.textContent=item.pair;const direction=document.createElement('strong');direction.textContent=item.direction+' · '+item.status;top.append(pair,direction);const detail=document.createElement('p');detail.textContent=(item.rule||'Signal technique')+' · RSI '+(item.rsi??'—')+(Number.isFinite(item.entry)?' · Entrée '+item.entry:'');const time=document.createElement('small');time.textContent='Détecté : '+new Date(item.time).toLocaleString('fr-FR')+(item.closedAt?' · Terminé : '+new Date(item.closedAt).toLocaleString('fr-FR'):'');row.append(top,detail,time);appendHistorySchematic(row,item);root.append(row);});
}
function renderSignalTabs(show='predictions'){
 const predictions=show==='predictions',p=$('predictions-panel'),h=$('history-panel'),pt=$('predictions-tab'),ht=$('history-tab');
 if(p)p.hidden=!predictions;if(h)h.hidden=predictions;
 if(pt){pt.classList.toggle('active',predictions);pt.setAttribute('aria-selected',String(predictions));}
 if(ht){ht.classList.toggle('active',!predictions);ht.setAttribute('aria-selected',String(!predictions));}
}

function persistDetectionHistory(){try{localStorage.setItem(DETECTION_HISTORY_KEY,JSON.stringify(detectionHistory));}catch(e){}}
if(historyNeedsNormalization){persistDetectionHistory();historyNeedsNormalization=false;}
function evaluateDetectionHistory(pair,bars){
 let changed=false;
 for(const item of detectionHistory){
  if(item.pair!==pair||!Number.isFinite(item.entry))continue;
  const at=bars.findIndex(bar=>new Date(bar.time).getTime()===new Date(item.candleTime).getTime());if(at<0)continue;
  const later=bars.slice(at+1,at+49),side=item.direction==='HAUSSIÈRE'?1:item.direction==='BAISSIÈRE'?-1:0;
  if(!item.twoCandle&&side&&Number.isFinite(item.risk)&&later.length>=2){
   const second=later[1],r=side*(second.close-item.entry)/item.risk;
   item.twoCandle={time:second.time,close:second.close,r:Number(r.toFixed(2)),label:r>0.05?'ÉVOLUTION FAVORABLE':r< -0.05?'ÉVOLUTION DÉFAVORABLE':'ÉVOLUTION NEUTRE'};
   changed=true;
  }
  if(!item.fiveCandle&&side&&Number.isFinite(item.risk)&&later.length>=5){
   const fifth=later[4],r=side*(fifth.close-item.entry)/item.risk;
   item.fiveCandle={time:fifth.time,close:fifth.close,r:Number(r.toFixed(2)),label:r>0.05?'ÉVOLUTION FAVORABLE':r< -0.05?'ÉVOLUTION DÉFAVORABLE':'ÉVOLUTION NEUTRE'};
   changed=true;
  }
  if(item.status!=='EN COURS'||!Number.isFinite(item.stop)||!Number.isFinite(item.target))continue;
  for(const bar of later.slice(0,2)){const stop=item.direction==='HAUSSIÈRE'?bar.low<=item.stop:bar.high>=item.stop;const target=item.direction==='HAUSSIÈRE'?bar.high>=item.target:bar.low<=item.target;if(stop){item.status='PERDUE';item.closedAt=bar.time;changed=true;break;}if(target){item.status='GAGNÉE';item.closedAt=bar.time;changed=true;break;}}
  if(item.status==='EN COURS'&&later.length>=2){item.status='EXPIRÉE';item.closedAt=later[1].time;changed=true;}
 }
 if(changed){persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();}
}
function saveDetection(pair,rule,direction,rsiValue,candleTime,entry,risk,snapshot){
 const stamp=new Date(candleTime).getTime();if(!Number.isFinite(stamp))return;
 const key=[String(pair).trim().toUpperCase(),Math.floor(stamp/300000),String(direction).trim().toUpperCase()].join('|'),existing=detectionHistory.find(x=>detectionIdentity(x)===key);
 const side=direction==='HAUSSIÈRE'?1:direction==='BAISSIÈRE'?-1:0,hasRisk=!!side&&Number.isFinite(entry)&&Number.isFinite(risk)&&risk>0;
 if(existing){
  const rules=[...new Set([...detectionRules(existing),String(rule).trim()].filter(Boolean))];
  existing.rules=rules;existing.rule=rules.join(' + ');
  if(!existing.snapshot&&snapshot)existing.snapshot=snapshot;
  if(!Number.isFinite(existing.entry)&&hasRisk)Object.assign(existing,{entry,risk,stop:entry-side*risk,target:entry+side*2*risk,status:'EN COURS'});
  persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();return;
 }
 detectionHistory.unshift({key,pair,rule,rules:[String(rule).trim()],direction,rsi:Number(rsiValue).toFixed(1),time:new Date(stamp).toISOString(),candleTime,status:hasRisk?'EN COURS':'NON ÉVALUABLE',...(snapshot?{snapshot}:{}),...(hasRisk?{entry,risk,stop:entry-side*risk,target:entry+side*2*risk}:{})});
 detectionHistory=detectionHistory.slice(0,100);persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();
}
$('clear-detection-history')?.addEventListener('click',()=>{
 detectionHistory=detectionHistory.filter(x=>!['GAGNÉE','PERDUE','EXPIRÉE'].includes(x.status));
 persistDetectionHistory();renderPredictionHistory();renderDetectionHistory();
});
$('predictions-tab')?.addEventListener('click',()=>renderSignalTabs('predictions'));
$('history-tab')?.addEventListener('click',()=>renderSignalTabs('history'));
renderSignalTabs('predictions');renderPredictionHistory();renderDetectionHistory();
$('export-history')?.addEventListener('click',()=>{
 const rows=[['Date UTC','Paire','Règle','Direction','RSI','Score conformité','Bilan après 2 bougies','Résultat après 5 bougies','Statut final après 2 bougies','Entrée','Stop','Objectif']];
 detectionHistory.slice().reverse().forEach(x=>rows.push([x.time,x.pair,x.rule,x.direction,x.rsi,x.snapshot?.score??'',x.twoCandle?.label??'En attente',x.fiveCandle?.label??'En attente',x.status||'ANCIENNE',x.entry??'',x.stop??'',x.target??'']));
 const csv='\uFEFF'+rows.map(row=>row.map(value=>'"'+String(value??'').replace(/"/g,'""')+'"').join(';')).join('\r\n');
 const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'}),url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download='trend-detector-historique.csv';document.body.append(link);link.click();link.remove();URL.revokeObjectURL(url);
});
$('analyze').addEventListener('click',()=>analyze(true));$('clear').addEventListener('click',()=>{history.length=0;render();});
// Après le premier chargement manuel, réactualiser les données et recalculer les indicateurs toutes les 5 minutes.
autoRefreshEnabled=true;
// Le premier scan des 7 paires démarre automatiquement à l'ouverture du laboratoire.
window.addEventListener('load',()=>analyze(),{once:true});

// --- Stratégie MACD + RSI synchronisée avec le détecteur GitHub ---
const monitorPairs = {
  'EUR/USD':'EURUSD','AUD/USD':'AUDUSD','GBP/USD':'GBPUSD',
  'USD/JPY':'USDJPY','USD/CHF':'USDCHF','USD/CAD':'USDCAD','NZD/USD':'NZDUSD'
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
function monitorConditions(main,signal,r){
  const n=main.length,m=main.slice(-3),rr=r.slice(-3),ss=signal.slice(-3);
  const down=m[2]<m[1],up=m[2]>m[1],rDown=rr[2]<rr[1],rUp=rr[2]>rr[1];
  const twoDown=down&&rDown&&m[1]<m[0]&&rr[1]<rr[0];
  const twoUp=up&&rUp&&m[1]>m[0]&&rr[1]>rr[0];
  const result={bearish_start:twoDown&&rr[2]>70,bearish_cross:rr[1]>=70&&rr[2]<70&&down,bullish_start:twoUp&&rr[2]<30,bullish_cross:rr[1]<=30&&rr[2]>30&&up,parallel_bullish:false,parallel_bearish:false};
  // Stratégie utilisateur : MACD bleu/rouge parallèles + RSI orienté dans le même sens.
  // ACHAT : RSI monte dans les zones <30, 30-50 ou 50-70 (donc RSI actuel <70).
  // VENTE : RSI baisse dans les zones >70, 70-50 ou 50-30 (donc RSI actuel >30).
  if(n>=20&&ss.every(v=>v!==null)){
    const mainSlopes=[m[1]-m[0],m[2]-m[1]],signalSlopes=[ss[1]-ss[0],ss[2]-ss[1]];
    const sameUp=mainSlopes.every((v,i)=>v>0&&signalSlopes[i]>0),sameDown=mainSlopes.every((v,i)=>v<0&&signalSlopes[i]<0);
    const parallel=mainSlopes.every((v,i)=>Math.max(Math.abs(v),Math.abs(signalSlopes[i]))>0&&Math.abs(v-signalSlopes[i])<=.25*Math.max(Math.abs(v),Math.abs(signalSlopes[i])));
    const signedGaps=m.map((v,i)=>v-ss[i]),gaps=signedGaps.map(Math.abs);
    const noTouchOrCross=signedGaps.every(v=>v>0)||signedGaps.every(v=>v<0);
    const scaleValues=main.slice(-20).filter(v=>v!==null),scale=scaleValues.length?Math.max(...scaleValues)-Math.min(...scaleValues):0;
    const visibleGap=scale>0&&gaps[2]>=.10*scale,gapNotClosing=gaps[2]>=gaps[1]&&gaps[1]>=gaps[0];
    const rsiRising=rr[0]<rr[1]&&rr[1]<rr[2],rsiFalling=rr[0]>rr[1]&&rr[1]>rr[2];
    result.parallel_bullish=rr[2]<70&&rsiRising&&sameUp&&parallel&&noTouchOrCross&&visibleGap&&gapNotClosing;
    result.parallel_bearish=rr[2]>30&&rsiFalling&&sameDown&&parallel&&noTouchOrCross&&visibleGap&&gapNotClosing;
  }
  return result;
}
async function monitorOnePair(label,symbol){
  const response=await fetchWithTimeout(API+'/'+symbol+'/ohlc?interval=5m&limit=100',{cache:'no-store'});
  if(!response.ok)throw new Error('HTTP '+response.status);
  const data=await response.json();
  if(!Array.isArray(data.bars))throw new Error('format OHLC invalide');
  const bars=data.bars.filter(q=>q.isOpen===false&&isValidOHLCBar(q))
    .map(q=>({time:q.openTime,open:+q.open,high:+q.high,low:+q.low,close:+q.close})).sort((a,b)=>new Date(a.time)-new Date(b.time));
  const uniqueTimes=new Set(bars.map(bar=>new Date(bar.time).getTime()));
  if(uniqueTimes.size!==bars.length)throw new Error('bougies M5 dupliquées');
  if(bars.length<40)throw new Error('historique M5 insuffisant');
  const stamp=new Date(bars[bars.length-1].time).getTime(),closeStamp=stamp+5*60*1000,age=(Date.now()-closeStamp)/1000;
  if(!Number.isFinite(stamp)||closeStamp-Date.now()>120*1000||age>900)throw new Error('dernière bougie clôturée trop ancienne ou date invalide');
  const closes=bars.map(x=>x.close),r=rsi(closes,14),mac=monitorMacdSignal(closes),i=bars.length-1;
  if([mac.main[i],mac.main[i-1],mac.main[i-2],mac.signal[i],mac.signal[i-1],mac.signal[i-2],r[i],r[i-1],r[i-2]].some(v=>v===null||!Number.isFinite(v)))throw new Error('indicateurs indisponibles');
  const c=monitorConditions(mac.main,mac.signal,r),state=monitorState.pairs[label]||(monitorState.pairs[label]={bearishActive:false,bullishActive:false,last:{}});
  const barTime=bars[i].time,rv=r[i].toFixed(1),atrNow=atr(bars)[i];
  const emit=(key,title,message)=>{if(state.last[key]!==barTime){monitorNotify(label+' M5 — '+title,message+' RSI : '+rv+'. Alerte technique uniquement, aucun ordre.');saveDetection(label,title,key.startsWith('bullish')?'HAUSSIÈRE':'BAISSIÈRE',r[i],barTime,bars[i].close,1.5*atrNow);state.last[key]=barTime;}};
  if(c.bearish_start&&!state.bearishActive)emit('bearish_start','Début de baisse','MACD et RSI baissent ensemble sur deux comparaisons clôturées.');
  state.bearishActive=c.bearish_start;
  if(c.bearish_cross)emit('bearish_cross','RSI sous 70','Le RSI franchit 70 vers le bas tandis que le MACD baisse.');
  if(c.bullish_start&&!state.bullishActive)emit('bullish_start','Début de hausse','MACD et RSI montent ensemble sur deux comparaisons clôturées.');
  state.bullishActive=c.bullish_start;
  if(c.bullish_cross)emit('bullish_cross','RSI au-dessus de 30','Le RSI franchit 30 vers le haut tandis que le MACD monte.');
  if(c.parallel_bullish)emit('parallel_bullish','MACD parallèle haussier','Les courbes MACD bleue et rouge montent presque parallèlement, avec un écart visible qui ne se resserre pas.');
  if(c.parallel_bearish)emit('parallel_bearish','MACD parallèle baissier','Les courbes MACD bleue et rouge descendent presque parallèlement, avec un écart visible qui ne se resserre pas.');
  persistMonitorPairs();
  evaluateDetectionHistory(label,bars);
  return label+' OK · RSI '+rv+' · '+new Date(stamp).toLocaleTimeString('fr-FR');
}
async function monitorTick(){
  const results=await Promise.all(Object.entries(monitorPairs).map(async ([label,symbol])=>{try{return await monitorOnePair(label,symbol);}catch(e){return label+' : '+e.message;}}));
  const errors=results.filter(x=>x.includes(' : '));
  monitorStatus('Surveillance active · '+(7-errors.length)+'/7 paires contrôlées · '+new Date().toLocaleTimeString('fr-FR')+(errors.length?' · '+errors.join(' | '):''));
}
function scheduleMonitorTick(){
  monitorState.timer=scheduleM5(async()=>{
    monitorState.timer=null;
    if(!monitorState.active)return;
    await monitorTick();
    if(monitorState.active)scheduleMonitorTick();
  });
}
async function startMonitor(){
  if(monitorState.active)return;
  monitorState.active=true;
  monitorStatus('Surveillance automatique démarrée · scan immédiat puis contrôles alignés sur les clôtures M5 (+7 s).');
  await monitorTick();
  scheduleMonitorTick();
}
// La surveillance démarre sans clic. Aucune demande d'autorisation intrusive.
// Si les notifications système ont déjà été autorisées sur Android, elles s'affichent.
window.addEventListener('load',()=>startMonitor(),{once:true});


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
