const $=id=>document.getElementById(id),API='https://biquote.io/api';
const pairs={'EUR/USD':'EURUSD','GBP/USD':'GBPUSD','USD/JPY':'USDJPY','AUD/USD':'AUDUSD','USD/CHF':'USDCHF','USD/CAD':'USDCAD','NZD/USD':'NZDUSD'},history=[];
const pip=p=>p.includes('JPY')?.01:.0001,avg=a=>a.reduce((s,v)=>s+v,0)/a.length;
function ema(v,n){let o=Array(v.length).fill(null);if(v.length<n)return o;let p=avg(v.slice(0,n));o[n-1]=p;let k=2/(n+1);for(let i=n;i<v.length;i++){p=v[i]*k+p*(1-k);o[i]=p;}return o;}
function rsi(v,n=14){let o=Array(v.length).fill(null),g=0,l=0;if(v.length<=n)return o;for(let i=1;i<=n;i++){let d=v[i]-v[i-1];g+=Math.max(d,0);l+=Math.max(-d,0);}g/=n;l/=n;o[n]=l===0?100:100-100/(1+g/l);for(let i=n+1;i<v.length;i++){let d=v[i]-v[i-1];g=(g*(n-1)+Math.max(d,0))/n;l=(l*(n-1)+Math.max(-d,0))/n;o[i]=l===0?100:100-100/(1+g/l);}return o;}
function atr(b,n=14){let tr=b.map((x,i)=>i?Math.max(x.high-x.low,Math.abs(x.high-b[i-1].close),Math.abs(x.low-b[i-1].close)):x.high-x.low),o=Array(b.length).fill(null);if(tr.length<n)return o;let p=avg(tr.slice(0,n));o[n-1]=p;for(let i=n;i<tr.length;i++){p=(p*(n-1)+tr[i])/n;o[i]=p;}return o;}
function calc(b){let c=b.map(x=>x.close),e20=ema(c,20),e50=ema(c,50),e200=ema(c,200),r=rsi(c),a=atr(b),m12=ema(c,12),m26=ema(c,26),line=c.map((_,i)=>m12[i]===null||m26[i]===null?null:m12[i]-m26[i]),first=line.findIndex(x=>x!==null),sigPart=ema(line.slice(first).map(Number),9),sig=Array(c.length).fill(null);sigPart.forEach((v,j)=>sig[first+j]=v);let hist=line.map((x,i)=>x===null||sig[i]===null?null:x-sig[i]);return {e20,e50,e200,r,a,hist};}
function side(i,b,x){if(x.e200[i]===null||x.r[i]===null||x.hist[i]===null)return 0;let c=b[i].close;return x.e50[i]>x.e200[i]&&c>x.e20[i]&&x.r[i]>=50&&x.r[i]<=68&&x.hist[i]>0?1:x.e50[i]<x.e200[i]&&c<x.e20[i]&&x.r[i]>=32&&x.r[i]<=50&&x.hist[i]<0?-1:0;}
function wilson(w,n){let z=1.96,p=w/n,z2=z*z,d=1+z2/n,m=(p+z2/(2*n))/d,h=z*Math.sqrt((p*(1-p)+z2/(4*n))/n)/d;return [Math.max(0,m-h),Math.min(1,m+h)];}
function test(b,x,pair,cost){let start=Math.floor(b.length*.7),ts=[],i=Math.max(200,start),onePip=pip(pair);while(i<b.length-2){let s=side(i,b,x),risk=1.5*x.a[i];if(!s||!risk||!Number.isFinite(risk)){i++;continue;}let en=b[i].close,sl=en-s*risk,tp=en+s*2*risk,out=null,exit=i;for(let j=i+1;j<Math.min(b.length,i+49);j++){let q=b[j],stop=s===1?q.low<=sl:q.high>=sl,target=s===1?q.high>=tp:q.low<=tp;if(stop){out=-1;exit=j;break;}if(target){out=2;exit=j;break;}}if(out===null){exit=Math.min(b.length-1,i+48);out=s*(b[exit].close-en)/risk;}out-=cost*onePip/risk;ts.push(out);i=exit+1;}let n=ts.length,w=ts.filter(x=>x>0).length,win=n?w/n:null,gw=ts.filter(x=>x>0).reduce((a,v)=>a+v,0),gl=-ts.filter(x=>x<0).reduce((a,v)=>a+v,0);return {n,w,win,avg:n?avg(ts):null,pf:gl?gw/gl:gw?Infinity:null,net:ts.reduce((a,v)=>a+v,0),ci:n?wilson(w,n):null};}
function price(v,p){return Number(v).toFixed(p.includes('JPY')?3:5);}
function displayTest(t){$('trades').textContent=t.n;$('sample').textContent=t.n<30?'Échantillon trop faible':'Échantillon historique uniquement';$('winrate').textContent=t.n?(t.win*100).toFixed(1)+' %':'—';$('expectancy').textContent=t.n?t.avg.toFixed(2)+' R':'—';$('confidence').textContent=t.ci?(t.ci[0]*100).toFixed(1)+'–'+(t.ci[1]*100).toFixed(1)+' %':'—';$('pf').textContent=t.pf===Infinity?'∞':t.pf===null?'—':t.pf.toFixed(2);$('netr').textContent=t.n?t.net.toFixed(2)+' R':'—';$('backtest-note').textContent=t.n<30?'Moins de 30 trades : taux de gain trop instable pour être interprété.':'Intervalle de Wilson à 95 % sur cet échantillon uniquement ; il ne prédit pas les performances futures.';}
async function analyze(){let pair=$('pair').value,tf=$('timeframe').value,cost=Number($('cost').value),btn=$('analyze');if(!Number.isFinite(cost)||cost<0||cost>10){$('status').textContent='Coût invalide : valeur attendue entre 0 et 10 pips.';return;}btn.disabled=true;$('status').textContent='Téléchargement des chandeliers…';try{let response=await fetch(API+'/'+pairs[pair]+'/ohlc?interval='+tf+'&limit=500',{cache:'no-store'});if(!response.ok)throw Error('Source indisponible (HTTP '+response.status+').');let data=await response.json();if(!Array.isArray(data.bars))throw Error('Format de données inattendu.');let b=data.bars.filter(q=>!q.isOpen&&[q.open,q.high,q.low,q.close].every(v=>Number.isFinite(Number(v)))).map(q=>({time:q.openTime,open:+q.open,high:+q.high,low:+q.low,close:+q.close})).sort((a,c)=>new Date(a.time)-new Date(c.time));if(b.length<230)throw Error('Historique insuffisant : '+b.length+' bougies clôturées ; minimum 230.');let x=calc(b),i=b.length-1,last=b[i],s=side(i,b,x),a=x.a[i],label=s===1?'HAUSSIÈRE':s===-1?'BAISSIÈRE':'NEUTRE';$('price').textContent=price(last.close,pair);$('pair-label').textContent=pair;$('direction').textContent=label;$('direction').style.color=s===1?'var(--green)':s===-1?'var(--red)':'var(--amber)';$('signal-note').textContent=s?'Conditions de stratégie réunies':'Aucune configuration complète';$('bars').textContent=b.length;$('updated').textContent='Bougie : '+new Date(last.time).toLocaleString('fr-FR');$('source').textContent='Source : biquote.io';$('ema').textContent=x.e50[i]>x.e200[i]?'EMA50 au-dessus EMA200':x.e50[i]<x.e200[i]?'EMA50 sous EMA200':'Neutre';$('rsi').textContent=x.r[i].toFixed(1);$('macd').textContent=x.hist[i]>0?'Histogramme positif':'Histogramme négatif';$('atr').textContent=price(a,pair);$('explanation').textContent='Calcul sur '+b.length+' bougies clôturées. Le sens décrit les conditions présentes, pas une prévision.';let risk=1.5*a,dir=s||1;$('entry').textContent=price(last.close,pair);$('sl').textContent=price(last.close-dir*risk,pair);$('tp').textContent=price(last.close+dir*2*risk,pair);let t=test(b,x,pair,cost);displayTest(t);$('status').textContent='Données chargées. Contrôle la source et l’heure de la bougie.';history.unshift({pair,tf,label,win:t.win,n:t.n,time:new Date().toLocaleTimeString('fr-FR')});render();}catch(e){$('status').textContent='Erreur : '+e.message+' Aucun cours fictif ne sera affiché.';}finally{btn.disabled=false;}}
function render(){$('history').innerHTML=history.length?history.slice(0,8).map(x=>'<p><b>'+x.pair+'</b> · '+x.tf+' · '+x.label+' · test '+(x.win===null?'—':(x.win*100).toFixed(1)+'%')+' ('+x.n+' trades) <small>'+x.time+'</small></p>').join(''):'Aucune analyse enregistrée.';}
$('analyze').addEventListener('click',analyze);$('clear').addEventListener('click',()=>{history.length=0;render();});

// --- EUR/USD M5 live alert monitor (browser must remain open) ---
const monitorState = { timer:null, active:false, lastAlertBar:0, below70AlertBar:0 };
function monitorStatus(message){ const el=$('monitor-status'); if(el) el.textContent=message; }
function monitorNotify(title,body){
  if('Notification' in window && Notification.permission==='granted') new Notification(title,{body});
  else if($('monitor-status')) monitorStatus(body+' (Autorise les notifications dans le navigateur.)');
  if($('monitor-log')) $('monitor-log').textContent = new Date().toLocaleTimeString('fr-FR')+' — '+body;
}
async function monitorTick(){
  try{
    const response=await fetch(API+'/EURUSD/ohlc?interval=5m&limit=100',{cache:'no-store'});
    if(!response.ok) throw new Error('Source indisponible HTTP '+response.status);
    const data=await response.json();
    if(!Array.isArray(data.bars)) throw new Error('Format OHLC inattendu');
    const bars=data.bars.filter(q=>!q.isOpen&&[q.open,q.high,q.low,q.close].every(v=>Number.isFinite(Number(v))))
      .map(q=>({time:q.openTime,open:+q.open,high:+q.high,low:+q.low,close:+q.close}))
      .sort((x,y)=>new Date(x.time)-new Date(y.time));
    if(bars.length<40) throw new Error('Pas assez de bougies M5 clôturées');
    const c=bars.map(x=>x.close), fast=ema(c,12), slow=ema(c,26), macd=c.map((_,i)=>fast[i]===null||slow[i]===null?null:fast[i]-slow[i]), r=rsi(c,14);
    const n=bars.length, barTime=new Date(bars[n-1].time).getTime();
    const macdDown=macd[n-1]<macd[n-2], rsiDown=r[n-1]<r[n-2];
    const prevMacdDown=macd[n-2]<macd[n-3], prevRsiDown=r[n-2]<r[n-3];
    const smooth=macdDown&&rsiDown&&prevMacdDown&&prevRsiDown;
    // First alert: both indicators decline together while RSI is still above 70.
    if(smooth && r[n-1]>70 && monitorState.lastAlertBar!==barTime){
      monitorState.lastAlertBar=barTime;
      monitorNotify('EUR/USD M5 — Début de baisse','MACD et RSI baissent ensemble sur deux comparaisons clôturées ; RSI '+r[n-1].toFixed(1)+'. Signal de surveillance, pas un ordre.');
    }
    // Second alert: RSI crosses below 70 while MACD continues to decline.
    if(r[n-2]>=70 && r[n-1]<70 && macdDown && monitorState.below70AlertBar!==barTime){
      monitorState.below70AlertBar=barTime;
      monitorNotify('EUR/USD M5 — RSI sous 70','Le RSI vient de passer sous 70 et le MACD continue de baisser. Signal de surveillance, pas un ordre.');
    }
    monitorStatus('Surveillance active · dernière bougie clôturée : '+new Date(bars[n-1].time).toLocaleString('fr-FR')+' · RSI '+r[n-1].toFixed(1));
  }catch(e){ monitorStatus('Surveillance : '+e.message); }
}
async function startMonitor(){
  if(monitorState.active) return;
  if(!('Notification' in window)){ monitorStatus('Notifications non prises en charge par ce navigateur.'); }
  else if(Notification.permission!=='granted'){
    const permission=await Notification.requestPermission();
    if(permission!=='granted') monitorStatus('Autorisation de notification refusée ; les alertes resteront visibles dans la page.');
  }
  monitorState.active=true;
  monitorStatus('Démarrage de la surveillance EUR/USD M5…');
  monitorTick();
  monitorState.timer=setInterval(monitorTick,60000);
  $('monitor-start').disabled=true; $('monitor-stop').disabled=false;
}
function stopMonitor(){
  if(monitorState.timer) clearInterval(monitorState.timer);
  monitorState.timer=null; monitorState.active=false;
  $('monitor-start').disabled=false; $('monitor-stop').disabled=true;
  monitorStatus('Surveillance arrêtée.');
}
if($('monitor-start')) $('monitor-start').addEventListener('click',startMonitor);
if($('monitor-stop')) $('monitor-stop').addEventListener('click',stopMonitor);
