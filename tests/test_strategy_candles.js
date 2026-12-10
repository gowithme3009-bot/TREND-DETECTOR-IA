const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const parseStart=app.indexOf('function parseOHLCOpenTime(');
const parseEnd=app.indexOf('\nfunction isValidOHLCBar(',parseStart);
assert(parseStart>=0&&parseEnd>parseStart,'Le parseur des horodatages OHLC doit exister');
const parseOHLCOpenTime=vm.runInNewContext(app.slice(parseStart,parseEnd)+'\nparseOHLCOpenTime',{Date});
assert.equal(parseOHLCOpenTime(1767225600),Date.UTC(2026,0,1,0,0),'Un timestamp numérique en secondes doit être normalisé en millisecondes UTC');
assert.equal(parseOHLCOpenTime(1767225600000),Date.UTC(2026,0,1,0,0),'Un timestamp numérique en millisecondes doit rester exact');
assert.equal(parseOHLCOpenTime('2026-01-01T00:00:00+00:00'),Date.UTC(2026,0,1,0,0),'Un horodatage ISO avec fuseau explicite doit être interprété en UTC');
assert.equal(parseOHLCOpenTime('2026-01-01T00:00:00'),null,'Une date ISO sans fuseau doit être rejetée comme ambiguë');

const start=app.indexOf('function confirmCandlePattern(');
const end=app.indexOf('\nfunction rsiMacdStrategySignal(',start);
assert(start>=0&&end>start,'Le détecteur de bougies doit exister');
const confirmCandlePattern=vm.runInNewContext(
 app.slice(start,end)+'\nconfirmCandlePattern',
 {parseOHLCOpenTime,Math,Number,Array}
);

const bar=(open,close,low,high,time)=>({open,close,low:low??Math.min(open,close)-.2,high:high??Math.max(open,close)+.2,...(time?{time}:{})});
const bullish=[bar(10,9.9,8,12),bar(9.9,11,7,13),bar(11,11.2,1,20)];
const bearish=[bar(10,10.1,7,13),bar(10.1,9,8,12),bar(9,8.8,1,20)];
assert.equal(confirmCandlePattern(bullish,'HAUSSIÈRE'),true,'Modèle haussier accepté même avec des mèches très différentes');
assert.equal(confirmCandlePattern(bearish,'BAISSIÈRE'),true,'Modèle baissier inverse accepté en ignorant les mèches');
assert.equal(confirmCandlePattern(bullish.slice(0,2),'HAUSSIÈRE'),false,'Deux bougies ne suffisent pas');
assert.equal(confirmCandlePattern([bar(10,9.9),bar(9.9,10),bar(10,10.2)],'HAUSSIÈRE'),false,'La deuxième bougie doit être plus grande et dans le bon sens');
assert.equal(confirmCandlePattern([bar(10,10.1),bar(10.1,11),bar(11,11.2)],'HAUSSIÈRE'),false,'La première bougie doit être opposée');
assert.equal(confirmCandlePattern([bar(10,9.9),bar(9.8,11),bar(11,11.2)],'HAUSSIÈRE'),false,'Les corps des bougies 1 et 2 doivent être alignés');
assert.equal(confirmCandlePattern([bar(10,9.9),bar(9.9,11),bar(11,10.8)],'HAUSSIÈRE'),false,'La troisième bougie doit confirmer la direction');
assert.equal(confirmCandlePattern([bar(10,9.4),bar(9.4,10.1),bar(10.1,10.2)],'HAUSSIÈRE'),false,'Le corps de la première bougie ne peut pas dépasser la moitié du deuxième');
assert.equal(confirmCandlePattern(bearish,'INCONNUE'),false,'Une direction inconnue est refusée');

const timed=bullish.map((x,i)=>({...x,time:new Date(Date.UTC(2026,0,1,0,i*5)).toISOString()}));
assert.equal(confirmCandlePattern(timed,'HAUSSIÈRE',300000),true,'Trois bougies M5 consécutives sont acceptées');
assert.equal(confirmCandlePattern(timed,'HAUSSIÈRE',900000),false,'Une séquence M5 ne doit pas être prise pour une séquence M15');
const m15=timed.map((x,i)=>({...x,time:new Date(Date.UTC(2026,0,1,0,i*15)).toISOString()}));
assert.equal(confirmCandlePattern(m15,'HAUSSIÈRE',900000),true,'Trois bougies M15 consécutives sont acceptées');
const gap=timed.map(x=>({...x}));gap[2].time=new Date(Date.parse(gap[2].time)+300000).toISOString();
assert.equal(confirmCandlePattern(gap,'HAUSSIÈRE',300000),false,'Une lacune dans la séquence est refusée');
const partial=timed.map(x=>({...x}));delete partial[1].time;
assert.equal(confirmCandlePattern(partial,'HAUSSIÈRE',300000),false,'Une séquence partiellement horodatée est refusée');

const signalStart=app.indexOf('function rsiMacdStrategySignal(');
const signalEnd=app.indexOf('\nasync function monitorOnePair(',signalStart);
assert(signalStart>=0&&signalEnd>signalStart,'Le moteur unique M5/M15 doit exister');
const helperStart=app.indexOf('function findM15PatternEndingAt(');
const helperEnd=app.indexOf('\nfunction rsiMacdStrategySignal(',helperStart);
assert(helperStart>=0&&helperEnd>helperStart,'Le sélecteur de séquence M15 synchronisée doit exister');
const syncHelpers=vm.runInNewContext(
 app.slice(helperStart,helperEnd)+'\n({findM15PatternEndingAt,describeM15SyncFailure})',
 {parseOHLCOpenTime,Math,Number,Array,Date}
);
const findM15PatternEndingAt=syncHelpers.findM15PatternEndingAt;
const targetClose=Date.UTC(2026,0,1,0,30);
const alignedM15=history(3,900000,targetClose-3*900000);
assert.equal(findM15PatternEndingAt(alignedM15,targetClose).length,3,'La clôture M15 doit correspondre à la cible M5 exacte');
const shiftedM15=history(3,900000,targetClose-3*900000+1000);
assert.equal(findM15PatternEndingAt(shiftedM15,targetClose),null,'Un décalage d’une seconde doit être refusé');
assert.match(syncHelpers.describeM15SyncFailure(shiftedM15,targetClose),/écart \+1\.000 s/,'Le diagnostic doit afficher le décalage temporel exact');

const rsiMacdStrategySignal=vm.runInNewContext(
 app.slice(signalStart,signalEnd)+'\nrsiMacdStrategySignal',
 {rsi:closes=>closes.map((_,i)=>40+i*.1),
  monitorMacdSignal:closes=>({main:closes.map((_,i)=>i+1),signal:[]}),
  normalizedMacdRsiParallel:()=>true,confirmCandlePattern,findM15PatternEndingAt,describeM15SyncFailure:syncHelpers.describeM15SyncFailure,parseOHLCOpenTime,Date,Math,Number,Array}
);
const history=(n,step,start)=>Array.from({length:n},(_,i)=>({open:1.1,close:1.1001,time:new Date(start+i*step).toISOString()}));
const m5=history(27,300000,Date.UTC(2026,0,1,19,45)).concat(timed);
const m15Timed=bullish.map((x,i)=>({...x,time:new Date(Date.UTC(2025,11,31,23,25+i*15)).toISOString()}));
const m15History=history(57,900000,Date.UTC(2025,11,31,7,0)).concat(m15Timed);
assert.equal(rsiMacdStrategySignal(m5,m15History).direction,'HAUSSIÈRE','Le signal haussier est accepté si les deux unités et le parallélisme sont confirmés');
const m5Mismatch=history(27,300000,Date.UTC(2026,0,1,19,45)).concat(bullish.map((x,i)=>({...x,time:new Date(Date.UTC(2026,0,1,21,55+i*5)).toISOString()})));
assert.equal(rsiMacdStrategySignal(m5Mismatch,m15History).direction,'','Des clôtures M5 bougie 2 et M15 bougie 3 différentes doivent être refusées');
const bearishM5=history(27,300000,Date.UTC(2026,0,1,19,45)).concat(bearish.map((x,i)=>({...x,time:new Date(Date.UTC(2026,0,1,21,50+i*5)).toISOString()})));
const bearishM15=history(57,900000,Date.UTC(2025,11,31,7,0)).concat(bearish.map((x,i)=>({...x,time:new Date(Date.UTC(2026,0,1,21,15+i*15)).toISOString()})));
assert.equal(rsiMacdStrategySignal(bearishM5,bearishM15).direction,'BAISSIÈRE','Le signal baissier synchronisé est accepté');
console.log('Tests du modèle unique : corps uniquement, alignement, tailles, trois bougies M5/M15, synchronisation et parallélisme.');
