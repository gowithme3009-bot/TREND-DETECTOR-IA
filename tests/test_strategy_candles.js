const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('function confirmCandlePattern(');
const end = app.indexOf('\nfunction monitorConditions', start);
assert(start >= 0 && end > start, 'Le détecteur de configurations de bougies doit exister');
const confirmCandlePattern = vm.runInNewContext(app.slice(start, end) + '\nconfirmCandlePattern');

const bullishLeft = [
  {open:10, high:10.1, low:8.8, close:9},
  {open:9, high:10.2, low:8.9, close:10},
  {open:10, high:11.2, low:9.9, close:11},
  {open:11, high:12.2, low:10.9, close:12}
];
const bullishRight = [
  {open:10, high:10.1, low:8.8, close:9},
  {open:9, high:10.2, low:8.9, close:10},
  {open:10, high:10.1, low:9.7, close:9.8},
  {open:9.8, high:10.7, low:9.7, close:10.5}
];
const bearishLeft = bullishLeft.map(x => ({open:22-x.close, high:22-x.low, low:22-x.high, close:22-x.open}));
const bearishRight = bullishRight.map(x => ({open:22-x.close, high:22-x.low, low:22-x.high, close:22-x.open}));

assert.equal(confirmCandlePattern(bullishLeft, 'HAUSSIÈRE'), true, 'Modèle gauche haussier accepté');
assert.equal(confirmCandlePattern(bullishRight, 'HAUSSIÈRE'), true, 'Modèle droite haussier accepté');
assert.equal(confirmCandlePattern(bearishLeft, 'BAISSIÈRE'), true, 'Modèle gauche baissier accepté');
assert.equal(confirmCandlePattern(bearishRight, 'BAISSIÈRE'), true, 'Modèle droite baissier accepté');
assert.equal(confirmCandlePattern(bullishLeft.slice(0, 3), 'HAUSSIÈRE'), false, 'Trois bougies ne suffisent pas');
assert.equal(confirmCandlePattern(bullishLeft.slice(0, 3).concat([{open:12, high:12.1, low:10.8, close:11}]), 'HAUSSIÈRE'), false, 'La dernière bougie doit confirmer la hausse');
console.log('6 tests de configurations M5 réussis.');
