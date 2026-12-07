const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const expected = {
  'EUR/USD': 'EURUSD',
  'GBP/USD': 'GBPUSD',
  'USD/JPY': 'USDJPY',
  'AUD/USD': 'AUDUSD',
  'USD/CHF': 'USDCHF',
  'USD/CAD': 'USDCAD',
  'NZD/USD': 'NZDUSD'
};
const pairsMatch = app.match(/const pairs=(\{[^\n]+?\}),history=\[\];/);
assert(pairsMatch, 'La liste centrale des paires doit exister');
const pairs = vm.runInNewContext('(' + pairsMatch[1] + ')');
assert.deepEqual({ ...pairs }, expected, 'Le scan et les cotations doivent utiliser exactement les 7 paires Forex');

const monitorMatch = app.match(/const monitorPairs = (\{[\s\S]*?\n\});/);
assert(monitorMatch, 'La liste du moniteur navigateur doit exister');
const monitorPairs = vm.runInNewContext('(' + monitorMatch[1] + ')');
assert.deepEqual({ ...monitorPairs }, expected, 'La surveillance navigateur doit suivre les mêmes 7 paires');

assert.match(app, /const MARKET_WATCH=Object\.entries\(pairs\);/, 'Les cotations doivent dériver de la liste centrale');
assert.match(app, /function fetchJsonDedup\(/, 'Les réponses OHLC identiques doivent être mutualisées');
assert.match(app, /const MAX_HTTP_CONCURRENCY=5/, 'Les requêtes navigateur doivent être limitées');
assert.match(app, /fetchMonitorTimeframe\(symbol,'5m',300000,500\)/, 'Le scan et la surveillance doivent partager le même historique M5');
console.log('Contrat frontend validé : 7 paires exactes, listes synchronisées et requêtes mutualisées.');
