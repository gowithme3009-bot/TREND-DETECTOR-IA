const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const html = fs.readFileSync('laboratoire.html', 'utf8');
const expected = {
  'EUR/USD': 'EURUSD', 'GBP/USD': 'GBPUSD', 'USD/JPY': 'USDJPY',
  'AUD/USD': 'AUDUSD', 'USD/CHF': 'USDCHF', 'USD/CAD': 'USDCAD', 'NZD/USD': 'NZDUSD'
};
const pairsMatch = app.match(/const pairs=(\{[^\n]+?\});/);
assert(pairsMatch, 'La liste centrale des paires doit exister');
assert.deepEqual({...vm.runInNewContext('('+pairsMatch[1]+')')}, expected);
const monitorMatch = app.match(/const monitorPairs = (\{[\s\S]*?\n\});/);
assert(monitorMatch, 'La liste du moniteur navigateur doit exister');
assert.deepEqual({...vm.runInNewContext('('+monitorMatch[1]+')')}, expected);

// Une seule stratégie : le modèle synchronisé M5/M15. Le parallélisme RSI/MACD reste requis.
assert.match(app,/function normalizedMacdRsiParallel\(/,'Le parallélisme RSI/MACD commun doit être conservé');
assert.match(app,/if\(!normalizedMacdRsiParallel\(mac\.main,r,direction\)\)/,'Le signal unique doit conserver le parallélisme RSI/MACD');
assert.match(app,/function confirmCandlePattern\(bars,direction,stepMs=300000\)/,'Le validateur des corps de bougies doit exister');
assert.match(app,/function rsiMacdStrategySignal\(m5,m15\)/,'Le moteur unique M5/M15 doit exister');
assert.match(app,/confirmCandlePattern\(m5Pattern,'HAUSSIÈRE',300000\).*confirmCandlePattern\(m15Pattern,'HAUSSIÈRE',900000\)/s,'Le modèle haussier doit être confirmé sur M5 et M15');
assert.match(app,/confirmCandlePattern\(m5Pattern,'BAISSIÈRE',300000\).*confirmCandlePattern\(m15Pattern,'BAISSIÈRE',900000\)/s,'Le modèle baissier doit être confirmé sur M5 et M15');
assert.match(app,/m5Candle2Open=parseOHLCOpenTime\(m5Pattern\[1\]\.time\)/,'L’ouverture de M5 bougie 2 doit être lue depuis son horodatage');
assert.match(app,/m5Candle2Close=m5Candle2Open\+300000/,'La clôture de M5 bougie 2 doit être calculée à partir de son ouverture');
assert.match(app,/findM15PatternEndingAt\(m15,m5Candle2Close\)/,'Le modèle M15 doit être recherché à la clôture exacte de M5 bougie 2');
assert.match(app,/m15Candle3Close=parseOHLCOpenTime\(m15Pattern\[2\]\.time\)\+900000/,'La clôture de M15 bougie 3 doit être calculée');
assert.match(app,/Math\.floor\(m5Candle2Close\/1000\)!==Math\.floor\(m15Candle3Close\/1000\)/,'Les deux clôtures doivent être identiques à la seconde');
assert.match(app,/fetchMonitorTimeframe\(symbol,'15m',900000\)/,'Le scan principal doit récupérer M15');
assert.match(app,/rsiMacdStrategySignal\(b,m15Bars\)/,'Le scan principal doit appeler le moteur synchronisé');
assert.match(app,/rsiMacdStrategySignal\(bars,m15Bars\)/,'La surveillance doit appeler le moteur synchronisé');
for (const legacy of ['trendPullbackSignal','timeframeBias','macdLinesParallel','monitorConditions','strategyQualityScore','atrVolatilityScore']) {
  assert.doesNotMatch(app,new RegExp('function '+legacy+'\\('),'Ancien moteur retiré : '+legacy);
}
for (const legacy of ['principale_zone','trend_pullback','rsi_30_70','zone_30_70','STRATÉGIE SECONDAIRE','TREND PULLBACK']) {
  assert.equal(app.includes(legacy)||html.includes(legacy),false,'Ancienne stratégie absente de l’interface et du moteur : '+legacy);
}
assert.match(html,/Confirmation synchronisée M5 \+ M15/,'L’interface doit présenter la stratégie unique');
assert.match(html,/Seuls les corps sont examinés ; les mèches sont totalement ignorées/,'L’interface doit préciser que les mèches sont ignorées');
assert.match(html,/Le parallélisme RSI\/MACD normalisé existant reste obligatoire/,'L’interface doit signaler le parallélisme conservé');
assert.match(app,/const resultIndex=start\+1/,'Une prédiction est évaluée après une seule bougie M5');
assert.match(app,/sign\*\(finalBar\.close-finalBar\.open\)/,'Le résultat dépend du corps de la bougie M5 suivante');

const evaluationStart=app.indexOf('function evaluateDetectionHistory(');
const evaluationEnd=app.indexOf('\nfunction saveDetection(',evaluationStart);
assert(evaluationStart>=0&&evaluationEnd>evaluationStart);
const context={
 detectionHistory:[{key:'test',pair:'EUR/USD',strategy:'m5_m15_synchronise',direction:'HAUSSIÈRE',rsi:'54',candleTime:'2026-12-07T12:05:00Z',entry:1.3,status:'EN COURS'}],
 persistDetectionHistory:()=>{},renderPredictionHistory:()=>{},renderDetectionHistory:()=>{}
};
const evaluate=vm.runInNewContext(app.slice(evaluationStart,evaluationEnd)+'\nevaluateDetectionHistory',context);
const bars=[
 {time:'2026-12-07T12:00:00Z',open:1.2,high:1.21,low:1.1,close:1.1},
 {time:'2026-12-07T12:05:00Z',open:1.1,high:1.31,low:1.09,close:1.3},
 {time:'2026-12-07T12:10:00Z',open:1.3,high:1.36,low:1.29,close:1.35}
];
evaluate('EUR/USD',bars.slice(0,2),[],[],[]);
assert.equal(context.detectionHistory[0].status,'EN COURS','La prédiction reste ouverte tant que la bougie suivante n’est pas clôturée');
evaluate('EUR/USD',bars,[],[],[]);
assert.equal(context.detectionHistory[0].status,'GAGNÉE','Une seule bougie haussière clôturée valide une prévision haussière');
assert.equal(context.detectionHistory[0].resultCandle,1);
assert.equal(context.detectionHistory[0].closedAt,bars[2].time);

const saveStart=app.indexOf('function saveDetection(');
const saveEnd=app.indexOf("\n$('",saveStart);
assert(saveStart>=0&&saveEnd>saveStart);
const saveContext={detectionHistory:[],persistDetectionHistory:()=>{},renderPredictionHistory:()=>{},renderDetectionHistory:()=>{}};
const save=vm.runInNewContext(app.slice(saveStart,saveEnd)+'\nsaveDetection',saveContext);
save('EUR/USD','Modèle unique','HAUSSIÈRE',54,'2026-12-07T12:05:00Z',1.3,'m5_m15_synchronise');
save('EUR/USD','Doublon','HAUSSIÈRE',54,'2026-12-07T12:05:00Z',1.3,'m5_m15_synchronise');
assert.equal(saveContext.detectionHistory.length,1,'Une paire ne peut pas créer deux prédictions identiques sur la même bougie M5');

const continuityStart=app.indexOf('function isForexWeekendSessionGap(');
const continuityEnd=app.indexOf('\nfunction parseOHLCOpenTime',continuityStart);
assert(continuityStart>=0&&continuityEnd>continuityStart);
const continuityFns=vm.runInNewContext(app.slice(continuityStart,continuityEnd)+'\n({isValidMarketBarGap,validateRecentM5Continuity})',{Intl,Date,Error});
const fridayClose=Date.parse('2026-12-04T21:55:00Z'),sundayOpen=Date.parse('2026-12-06T22:00:00Z');
assert.equal(continuityFns.isValidMarketBarGap(fridayClose,sundayOpen,300000),true);
assert.equal(continuityFns.isValidMarketBarGap(Date.parse('2026-12-07T10:00:00Z'),Date.parse('2026-12-07T10:10:00Z'),300000),false);
assert.deepEqual(Array.from(continuityFns.validateRecentM5Continuity([
 {time:'2026-12-04T21:50:00Z'},{time:'2026-12-04T21:55:00Z'},{time:'2026-12-06T22:00:00Z'}
],3)),[Date.parse('2026-12-04T21:50:00Z'),fridayClose,sundayOpen]);

assert.match(app,/fetchDerivM5Candles/);
assert.match(app,/ticks_history:symbol,count:500,end:'latest',style:'candles',granularity:300/);
assert.match(app,/compareDerivWithBiQuote/);
assert.match(app,/function ensureAutoRefreshScheduled\(/);
assert.match(app,/function runDueAutoRefresh\(/);
assert.match(app,/function updateScanCountdown\(/);
assert.match(app,/if\(autoRefreshEnabled&&nextScanAt>0&&Date\.now\(\)>=nextScanAt\)runDueAutoRefresh\(\)/,'Le compte à rebours doit relancer le scan échu même si Android retarde le timer');
assert.equal(html.includes('\\\\n\\\\n      <section'),false,'Le HTML ne doit pas afficher de séparateurs échappés');
assert.match(app,/setInterval\(updateScanCountdown,1000\)/);
assert.match(app,/document\.addEventListener\('visibilitychange',[\s\S]*?runDueAutoRefresh\(\)/);
assert.match(app,/Scan M5 en cours · prochain cycle en attente de fin d’analyse/);
console.log('Contrat frontend validé : 7 paires, stratégie unique M5/M15, corps alignés, synchronisation, parallélisme RSI/MACD, résultat sur une bougie et minuterie.');
