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
const pairsMatch = app.match(/const pairs=(\{[^\n]+?\});/);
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
assert.match(app, /function prepareClosedOHLCBars\(/, 'Les bougies clôturées doivent être contrôlées sans suppression silencieuse');
assert.match(app, /const bars=prepareClosedOHLCBars\(data\.bars\)/, 'Les données M15/H1 doivent utiliser le même validateur strict que M5');
const ohlcStart=app.indexOf('function parseOHLCOpenTime(');
const ohlcEnd=app.indexOf('\nconst avg=',ohlcStart);
const prepareOHLC=vm.runInNewContext(app.slice(ohlcStart,ohlcEnd)+'\n({parseOHLCOpenTime,isValidOHLCBar,prepareClosedOHLCBars})');
const goodBar=(time,close=1.2)=>({openTime:time,open:1.1,high:1.3,low:1.0,close,isOpen:false});
assert.notEqual(prepareOHLC.parseOHLCOpenTime('2026-12-07T12:00:00Z'),null);
assert.equal(prepareOHLC.parseOHLCOpenTime('2026-12-07T12:00:00'),null,'Un horodatage sans fuseau est refusé');
assert.throws(()=>prepareOHLC.prepareClosedOHLCBars([goodBar('2026-12-07T12:00:00Z'),goodBar('2026-12-07T12:05:00')]),/invalide/,'Une bougie clôturée corrompue ne doit pas être ignorée');
assert.throws(()=>prepareOHLC.prepareClosedOHLCBars([null,goodBar('2026-12-07T12:05:00Z')]),/OHLC invalide/,'Une entrée OHLC non objet doit être rejetée');
assert.throws(()=>prepareOHLC.prepareClosedOHLCBars([goodBar('2026-12-07T12:00:00Z'),goodBar('2026-12-07T14:00:00+02:00')]),/dupliquées/,'Deux représentations du même instant sont des doublons');
assert.deepEqual(Array.from(prepareOHLC.prepareClosedOHLCBars([goodBar('2026-12-07T12:05:00Z'),goodBar('2026-12-07T12:00:00Z')]).map(x=>x.time)),['2026-12-07T12:00:00Z','2026-12-07T12:05:00Z'],'Les bougies doivent être triées par instant UTC');

const parallelStart = app.indexOf('function normalizedMacdRsiParallel(');
const parallelEnd = app.indexOf('\nfunction confirmCandlePattern', parallelStart);
assert(parallelStart >= 0 && parallelEnd > parallelStart, 'Le contrôle du parallélisme RSI/MACD doit exister');
const normalizedParallel = vm.runInNewContext(
  app.slice(parallelStart, parallelEnd) + '\nnormalizedMacdRsiParallel',
  { avg: values => values.reduce((sum, value) => sum + value, 0) / values.length }
);
const parallelMacd = [5.5747, 6.4911, 8.4260, 9.1113, 10.2442];
const parallelRsi = [6.4305, 19.8652, 22.9241, 26.6002, 32.3881];
assert.equal(normalizedParallel(parallelMacd, parallelRsi, 'HAUSSIÈRE'), true);
assert.equal(normalizedParallel(parallelMacd.slice(0, 4), parallelRsi.slice(0, 4), 'HAUSSIÈRE'), false,
  'Quatre points ne suffisent pas à confirmer un écart stable');
assert.equal(normalizedParallel(parallelMacd.slice(0, 3), parallelRsi.slice(0, 3), 'HAUSSIÈRE'), false,
  'Trois points ne suffisent pas à confirmer un écart stable');
assert.equal(normalizedParallel(parallelMacd.map(value => -value), parallelRsi.map(value => 100 - value), 'BAISSIÈRE'), true);
assert.equal(normalizedParallel([0.3694, 1.1834, 2.7071, 3.6230, 4.6876], [12, 20, 24, 28, 32], 'HAUSSIÈRE'), false,
  'Un écart qui s’ouvre brutalement entre les courbes doit être rejeté');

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
assert.match(app, /const modelBars=confirmCandlePattern\(bars\.slice\(-4\),signalDirection\)\?bars\.slice\(-4\):bars\.slice\(-5\)/, 'Toutes les prédictions doivent conserver le modèle de 4 ou 5 bougies');
assert.doesNotMatch(app, /function (side|atr|wilson|test|displayTest)\(/, 'Le backtest masqué et son code mort doivent être supprimés');
assert.doesNotMatch(app, /history=\[\]/, 'L’ancien historique vide ne doit plus coexister avec le véritable historique');
assert.doesNotMatch(app, /function render\(\)|marketLoadedAt|xatr:x\.a\[i\]/, 'Les anciens affichages et calculs supprimés ne doivent plus être appelés');

console.log('Contrat frontend validé : 7 paires exactes, listes synchronisées et requêtes mutualisées.');
const directionStart=app.indexOf('function resolveSignalDirection(');
const directionEnd=app.indexOf('\nfunction multiTimeframeScore',directionStart);
assert(directionStart>=0&&directionEnd>directionStart,'La résolution des directions doit exister');
const resolveDirection=vm.runInNewContext(app.slice(directionStart,directionEnd)+'\nresolveSignalDirection');
assert.equal(resolveDirection(true,false),1,'Une direction haussière seule est conservée');
assert.equal(resolveDirection(false,true),-1,'Une direction baissière seule est conservée');
assert.equal(resolveDirection(true,true),0,'Deux directions opposées simultanées doivent être neutralisées');
assert.equal(resolveDirection(false,false),0,'Aucune direction doit rester neutre');
assert.match(app,/if\(conflict\|\|!qualityAccepted\)labels\.length=0/,'Les contradictions doivent empêcher toute détection affichée');

const qualityStart=app.indexOf('function atrVolatilityScore(');
const qualityEnd=app.indexOf('\nfunction diagnosePair(',qualityStart);
assert(qualityStart>=0&&qualityEnd>qualityStart,'Le score qualité doit exister');
const qualityApi=vm.runInNewContext(app.slice(qualityStart,qualityEnd)+'\n({atrVolatilityScore,strategyQualityScore})',
 {avg:values=>values.reduce((sum,value)=>sum+value,0)/values.length,confirmCandlePattern:()=>true});
const qualityBars=Array.from({length:40},(_,i)=>({open:1+i*.0001,high:1.001+i*.0001,low:.999+i*.0001,close:1.0005+i*.0001}));
const quality=qualityApi.strategyQualityScore([1,2,3,4,5],[20,25,30,35,40],qualityBars,'HAUSSIÈRE',20);
assert(quality.score>=0&&quality.score<=100,'Le score doit rester borné entre 0 et 100');
assert.equal(quality.breakdown.contexte,20);
assert.equal(quality.accepted,quality.score>=70&&(qualityApi.atrVolatilityScore(qualityBars).percentile===null||quality.breakdown.volatilite>0));
assert.match(app,/if\(conflict\|\|!qualityAccepted\)labels\.length=0/,'Le scan doit refuser les scores insuffisants et les directions contradictoires');
assert.match(app,/if\(!quality\.accepted\)return/,'La surveillance doit refuser les scores inférieurs à 70');


const evaluationStart=app.indexOf('function evaluateDetectionHistory(');
const evaluationEnd=app.indexOf('\nfunction saveDetection(',evaluationStart);
assert(evaluationStart>=0&&evaluationEnd>evaluationStart,'L’évaluation des prédictions doit exister');
let evaluatedRsi=null;
const evaluationContext={
 detectionHistory:[{key:'legacy-test',pair:'EUR/USD',strategy:'principale_zone',direction:'HAUSSIÈRE',rsi:'40',candleTime:'2026-12-07T12:05:00Z',entry:1.3,status:'EN COURS'}],
 normalizedMacdRsiParallel:(_macd,values)=>{evaluatedRsi=Array.from(values);return true;},
 persistDetectionHistory:()=>{},renderPredictionHistory:()=>{},renderDetectionHistory:()=>{}
};
const evaluateOutcome=vm.runInNewContext(app.slice(evaluationStart,evaluationEnd)+'\nevaluateDetectionHistory',evaluationContext);
const outcomeBars=[
 {time:'2026-12-07T12:00:00Z',open:1.2,high:1.21,low:1.1,close:1.1},
 {time:'2026-12-07T12:05:00Z',open:1.1,high:1.31,low:1.09,close:1.3},
 {time:'2026-12-07T12:10:00Z',open:1.3,high:1.36,low:1.29,close:1.35},
 {time:'2026-12-07T12:15:00Z',open:1.35,high:1.37,low:1.34,close:1.36},
 {time:'2026-12-07T12:20:00Z',open:1.36,high:1.41,low:1.35,close:1.4}
];
evaluateOutcome('EUR/USD',outcomeBars.slice(0,4),[1,2,3,4],[0,1,2,3],[35,38,40,42]);
assert.equal(evaluationContext.detectionHistory[0].status,'EN COURS','La prédiction reste ouverte avant la clôture de la troisième bougie suivante');
evaluateOutcome('EUR/USD',outcomeBars,[1,2,3,4,5],[0,1,2,3,4],[35,38,40,42,44]);
assert.equal(evaluationContext.detectionHistory[0].status,'GAGNÉE','Le résultat est calculé après la clôture de la troisième bougie suivante');
assert.deepEqual(evaluatedRsi,[35,38,40],'L’évaluation utilise la série RSI fournie, sans variable globale implicite');
