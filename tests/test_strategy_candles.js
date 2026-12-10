const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('function confirmCandlePattern(');
const end = app.indexOf('\nfunction monitorConditions', start);
assert(start >= 0 && end > start, 'Le détecteur de bougies doit exister');
const confirmCandlePattern = vm.runInNewContext(app.slice(start, end) + '\nconfirmCandlePattern');

const bar = (open, close, low, high) => ({
  open, close,
  high: high ?? Math.max(open, close) + 0.2,
  low: low ?? Math.min(open, close) - 0.2
});
const bullish = [bar(10, 9.9, 9.7), bar(9.9, 11, 9.7), bar(11, 10.8)];
const bearish = [bar(10, 10.1, undefined, 10.3), bar(10.1, 9, undefined, 10.3), bar(9, 9.2)];
const invert = bars => bars.map(x => ({open:22-x.open,high:22-x.low,low:22-x.high,close:22-x.close}));

assert.equal(confirmCandlePattern(bullish, 'HAUSSIÈRE'), true, 'Trois bougies haussières valident à la clôture de la troisième');
assert.equal(confirmCandlePattern(bearish, 'BAISSIÈRE'), true, 'Le modèle baissier inverse est accepté');
assert.equal(confirmCandlePattern([bullish[0], bullish[1]], 'HAUSSIÈRE'), false, 'Deux bougies ne suffisent pas');
assert.equal(confirmCandlePattern([bar(10,9.9,9.7),bar(9.9,10,9.7),bar(10,10.2)], 'HAUSSIÈRE'), false, 'La deuxième bougie doit être plus grande');
assert.equal(confirmCandlePattern([bar(10,10.1),bar(10.1,11),bar(11,11.2)], 'HAUSSIÈRE'), false, 'La première bougie doit être opposée');
assert.equal(confirmCandlePattern([bar(10,9.9,9.7),bar(9.9,11,9.95),bar(11,10.8)], 'HAUSSIÈRE'), false, 'Les mèches des deux premières bougies doivent rester alignées');
assert.equal(confirmCandlePattern([bullish[0],bullish[1],bar(11,10.8)], 'HAUSSIÈRE'), true, 'La troisième bougie est libre de couleur et de longueur');
assert.equal(confirmCandlePattern(bullish, 'INCONNUE'), false, 'Une direction inconnue est refusée');

const timed = bullish.map((x,i)=>({...x,time:new Date(Date.UTC(2026,0,1,0,i*5)).toISOString()}));
assert.equal(confirmCandlePattern(timed,'HAUSSIÈRE'),true,'Trois bougies M5 consécutives et horodatées sont acceptées');
const gap = timed.map(x=>({...x}));
gap[2].time = new Date(Date.parse(gap[2].time)+300000).toISOString();
assert.equal(confirmCandlePattern(gap,'HAUSSIÈRE'),false,'Un trou dans la séquence M5 est refusé');
const partial = timed.map(x=>({...x}));
delete partial[1].time;
assert.equal(confirmCandlePattern(partial,'HAUSSIÈRE'),false,'Une séquence partiellement horodatée est refusée');
console.log('9 tests du modèle de trois bougies M5 réussis.');
