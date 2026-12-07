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

const monitorStart = app.indexOf('function monitorConditions(');
const monitorEnd = app.indexOf('\nasync function monitorOnePair', monitorStart);
assert(monitorStart >= 0 && monitorEnd > monitorStart, 'Le moteur de détection du navigateur doit exister');
const monitorConditions = vm.runInNewContext(
  app.slice(monitorStart, monitorEnd) + '\nmonitorConditions',
  {
    normalizedMacdRsiParallel: (_macd, values, direction) => direction === 'HAUSSIÈRE' ? values.at(-1) > values.at(-2) : values.at(-1) < values.at(-2),
    confirmCandlePattern: (_bars, _direction) => true
  }
);
const fakeBars = [0, 1, 2, 3].map(i => ({open: 1+i, high: 2+i, low: 0.5+i, close: 1.5+i, time: new Date(Date.UTC(2026, 0, 1, 0, i*5)).toISOString()}));
const macd = [1, 2, 3, 4], signal = [0, 1, 2, 3];
const bullishExtreme = monitorConditions(macd, signal, [22, 24, 26, 28], fakeBars);
assert.equal(bullishExtreme.extreme_bullish, true, 'RSI sous 30 avec courbes montantes : règle extrême haussière active');
assert.equal(bullishExtreme.extreme_bearish, false);
const bearishExtreme = monitorConditions(macd, signal, [78, 76, 74, 72], fakeBars);
assert.equal(bearishExtreme.extreme_bearish, true, 'RSI au-dessus de 70 avec courbes descendantes : règle extrême baissière active');
assert.equal(bearishExtreme.extreme_bullish, false);
const bullishZone = monitorConditions(macd, signal, [42, 44, 46, 48], fakeBars);
assert.equal(bullishZone.zone_bullish_30_50, true, 'Zone RSI 30–50 haussière active');
const bullishUpperZone = monitorConditions(macd, signal, [62, 64, 66, 68], fakeBars);
assert.equal(bullishUpperZone.zone_bullish_50_70, true, 'Zone RSI 50–70 haussière active');
const bearishUpperZone = monitorConditions(macd.map(v => -v), signal.map(v => -v), [68, 66, 64, 62], fakeBars);
assert.equal(bearishUpperZone.zone_bearish_50_70, true, 'Zone RSI 50–70 baissière active');
const bearishZone = monitorConditions(macd.map(v => -v), signal.map(v => -v), [48, 46, 44, 42], fakeBars);
assert.equal(bearishZone.zone_bearish_30_50, true, 'Zone RSI 30–50 baissière active');
assert.equal(bearishZone.zone_bullish_30_50, false);
assert.match(app, /c\.extreme_bullish&&higherFramesAgree/, 'La règle RSI extrême haussière exige M15/H1');
assert.match(app, /c\.extreme_bearish&&higherFramesAgree/, 'La règle RSI extrême baissière exige M15/H1');
assert.match(app, /result\.extreme_bullish=last<30&&parallelUp&&bullishCandles/, 'La règle extrême exige aussi le modèle de bougies');
assert.match(app, /'zone_30_50_HAUSSIÈRE':c\.zone_bullish_30_50/, 'Le reset des épisodes doit utiliser les identifiants exacts de la zone 30–50');
assert.match(app, /'zone_50_70_BAISSIÈRE':c\.zone_bearish_50_70/, 'Le reset des épisodes doit utiliser les identifiants exacts de la zone 50–70');
assert.match(app, /function diagnosePair\(/, 'Chaque paire doit afficher un diagnostic des conditions manquantes');
assert.match(app, /const candleBased=true/, 'Toutes les prédictions doivent conserver le modèle de 4 ou 5 bougies');

console.log('Contrat frontend validé : 7 paires exactes, listes synchronisées et requêtes mutualisées.');
