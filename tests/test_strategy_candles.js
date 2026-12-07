const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('function confirmCandlePattern(');
const end = app.indexOf('\nfunction monitorConditions', start);
assert(start >= 0 && end > start, 'Le détecteur de configurations de bougies doit exister');
const confirmCandlePattern = vm.runInNewContext(app.slice(start, end) + '\nconfirmCandlePattern');

const bar = (open, close) => ({
  open, close,
  high: Math.max(open, close) + 0.2,
  low: Math.min(open, close) - 0.2
});

// Gauche : rouge petite, verte plus grande, puis deux vertes sans limite de longueur.
const bullishLeft = [bar(10, 9.9), bar(9.9, 11), bar(11, 11.01), bar(11.01, 11.02)];
// Droite : rouge petite, verte plus grande, verte, rouge de recul, verte finale.
const bullishRight = [bar(10, 9.9), bar(9.9, 11), bar(11, 11.01), bar(11.01, 8), bar(8, 8.01)];
const invert = bars => bars.map(x => ({open: 22-x.open, high: 22-x.low, low: 22-x.high, close: 22-x.close}));
const bearishLeft = invert(bullishLeft);
const bearishRight = invert(bullishRight);

assert.equal(confirmCandlePattern(bullishLeft, 'HAUSSIÈRE'), true, 'Modèle gauche haussier à 4 bougies');
assert.equal(confirmCandlePattern(bullishRight, 'HAUSSIÈRE'), true, 'Modèle droit haussier à 5 bougies');
assert.equal(confirmCandlePattern(bearishLeft, 'BAISSIÈRE'), true, 'Modèle gauche baissier à 4 bougies');
assert.equal(confirmCandlePattern(bearishRight, 'BAISSIÈRE'), true, 'Modèle droit baissier à 5 bougies');
assert.equal(confirmCandlePattern(bullishLeft.slice(0, 3), 'HAUSSIÈRE'), false, 'Trois bougies ne suffisent pas');
assert.equal(confirmCandlePattern(bullishRight.slice(0, 4), 'HAUSSIÈRE'), false, 'Le modèle droit attend sa 5e bougie');
assert.equal(confirmCandlePattern([bar(10, 9.9), bar(9.9, 10), bar(10, 10.1), bar(10.1, 10.2)], 'HAUSSIÈRE'), false, 'La 2e bougie doit être plus grande que la 1re');
assert.equal(confirmCandlePattern([bar(10, 9.9), bar(9.9, 11), bar(11, 11.1), bar(11.1, 10.9)], 'HAUSSIÈRE'), false, 'Le modèle gauche exige une 4e bougie haussière');
const almostAlignedBullish = bullishLeft.map(x => ({...x}));
almostAlignedBullish[1].low += 0.02;
assert.equal(confirmCandlePattern(almostAlignedBullish, 'HAUSSIÈRE'), true, 'Un léger décalage des mèches reste accepté');
const misalignedBullish = bullishLeft.map(x => ({...x}));
misalignedBullish[1].low += 0.12;
assert.equal(confirmCandlePattern(misalignedBullish, 'HAUSSIÈRE'), false, 'Un écartement excessif des mèches est rejeté');
const timedBullish = bullishLeft.map((x, i) => ({...x, time: new Date(Date.UTC(2026, 0, 1, 0, i * 5)).toISOString()}));
assert.equal(confirmCandlePattern(timedBullish, 'HAUSSIÈRE'), true, 'Quatre bougies datées et consécutives sont acceptées');
const partialTimes = timedBullish.map(x => ({...x}));
delete partialTimes[2].time;
assert.equal(confirmCandlePattern(partialTimes, 'HAUSSIÈRE'), false, 'Une séquence partiellement horodatée est rejetée');
const timezoneNaive = timedBullish.map(x => ({...x}));
timezoneNaive[2].time = '2026-01-01T00:10:00';
assert.equal(confirmCandlePattern(timezoneNaive, 'HAUSSIÈRE'), false, 'Une date sans fuseau horaire est rejetée');
const malformed = bullishLeft.map(x => ({...x}));
malformed[0].low = malformed[0].high + 1;
assert.equal(confirmCandlePattern(malformed, 'HAUSSIÈRE'), false, 'Une bougie OHLC incohérente est rejetée');
console.log('11 tests des modèles de bougies M5 réussis.');
