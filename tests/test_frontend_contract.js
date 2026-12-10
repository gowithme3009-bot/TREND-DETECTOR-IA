const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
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
assert.match(app,/function trendPullbackSignal\(/,'Le nouveau moteur Trend Pullback doit être présent');
assert.match(app,/function macdLinesParallel\(/,'Les deux lignes MACD doivent être contrôlées ensemble');
assert.match(app,/macdLinesParallel\(mac\.main,mac\.signal,direction\)/,'Trend Pullback doit exiger le parallélisme des deux lignes MACD');
assert.match(app,/const signal=trendPullbackSignal\(bars/,'Le moniteur navigateur doit utiliser Trend Pullback');
assert.match(app,/trendPullbackSignal\(b,m15Result/,'Le radar de scan doit utiliser Trend Pullback');
assert.match(app,/item\.strategy!=='trend_pullback'/,'Les anciennes prédictions en cours ne doivent pas être évaluées par le nouveau moteur');
assert.match(app,/const resultIndex=start\+1/,'Une prédiction est évaluée après une seule bougie M5');
assert.match(app,/sign\*\(finalBar\.close-finalBar\.open\)/,'Le résultat dépend de la couleur de la bougie suivante, pas de plusieurs bougies');
assert.match(app,/\['trend_pullback','principale','principale_zone'\]\.includes\(x\.strategy\)/,'Les prédictions actives des trois stratégies doivent être présentées');
assert.match(app,/function strategyLabel\(key\)[\s\S]*?key==='principale'[\s\S]*?key==='principale_zone'/,'Les deux stratégies RSI/MACD doivent avoir des libellés distincts');
assert.match(app,/const strategies=\[\['principale','STRATÉGIE PRINCIPALE'\],\['principale_zone','STRATÉGIE SECONDAIRE'\],\['trend_pullback','TREND PULLBACK'\]\]/,'Les résultats doivent être évalués séparément pour les trois stratégies');
assert.match(app,/function prepareClosedOHLCBars\(/,'Le validateur OHLC strict doit être conservé');
assert.match(app,/fetchMonitorTimeframe\(symbol,'5m',300000,500\)/,'Le moniteur doit analyser les sept paires en M5');

const evaluationStart=app.indexOf('function evaluateDetectionHistory(');
const evaluationEnd=app.indexOf('\nfunction saveDetection(',evaluationStart);
assert(evaluationStart>=0&&evaluationEnd>evaluationStart);
const context={
 detectionHistory:[{key:'test',pair:'EUR/USD',strategy:'trend_pullback',direction:'HAUSSIÈRE',rsi:'54',candleTime:'2026-12-07T12:05:00Z',entry:1.3,status:'EN COURS'}],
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
const saveEnd=app.indexOf('\n$(' ,saveStart);
assert(saveStart>=0&&saveEnd>saveStart);
const saveContext={detectionHistory:[],persistDetectionHistory:()=>{},renderPredictionHistory:()=>{},renderDetectionHistory:()=>{}};
const save=vm.runInNewContext(app.slice(saveStart,saveEnd)+'\nsaveDetection',saveContext);
save('EUR/USD','Trend Pullback','HAUSSIÈRE',54,'2026-12-07T12:05:00Z',1.3,'trend_pullback');
save('EUR/USD','Trend Pullback duplicate','HAUSSIÈRE',54,'2026-12-07T12:05:00Z',1.3,'trend_pullback');
assert.equal(saveContext.detectionHistory.length,1,'Une paire ne peut pas créer deux prédictions identiques sur la même bougie M5');

console.log('Contrat frontend validé : 7 paires, Trend Pullback, confirmation clôturée, une seule bougie suivante et anti-doublon.');


const continuityStart = app.indexOf('function isForexWeekendSessionGap(');
const continuityEnd = app.indexOf('\nfunction parseOHLCOpenTime', continuityStart);
assert(continuityStart >= 0 && continuityEnd > continuityStart,
  'La validation de continuité doit autoriser uniquement la fermeture hebdomadaire Forex');
const continuityContext = { Intl, Date, Error };
const continuityFns = vm.runInNewContext(
  app.slice(continuityStart, continuityEnd) +
  '\n({isForexWeekendSessionGap, isValidMarketBarGap, validateRecentM5Continuity})',
  continuityContext
);
const fridayClose = Date.parse('2026-12-04T21:55:00Z');
const sundayOpen = Date.parse('2026-12-06T22:00:00Z');
assert.equal(continuityFns.isValidMarketBarGap(fridayClose, sundayOpen, 300000), true,
  'Le saut normal de fermeture/réouverture Forex doit être accepté');
assert.equal(continuityFns.isValidMarketBarGap(Date.parse('2026-12-07T10:00:00Z'), Date.parse('2026-12-07T10:10:00Z'), 300000), false,
  'Un trou de dix minutes en séance doit rester refusé');
assert.equal(continuityFns.isValidMarketBarGap(Date.parse('2026-12-04T22:05:00Z'), sundayOpen, 300000), false,
  'Un saut commençant après la clôture du vendredi ne doit pas être accepté');
assert.deepEqual(
  Array.from(continuityFns.validateRecentM5Continuity([
    {time:'2026-12-04T21:50:00Z'},
    {time:'2026-12-04T21:55:00Z'},
    {time:'2026-12-06T22:00:00Z'}
  ], 3)),
  [Date.parse('2026-12-04T21:50:00Z'), fridayClose, sundayOpen],
  'Le contrôle M5 doit conserver les horodatages UTC exacts'
);

assert.match(app,/fetchDerivM5Candles/,'Le contrôle public Deriv doit être intégré au laboratoire');
assert.match(app,/ticks_history:symbol,count:500,end:'latest',style:'candles',granularity:300/,'Le contrôle Deriv doit demander des bougies M5 historiques');
assert.match(app,/compareDerivWithBiQuote/,'Le contrôle Deriv doit comparer les mêmes horodatages M5');
assert.match(app,/Contrôle Deriv/,'Le résultat du contrôle Deriv doit être visible dans le laboratoire');


assert.match(app,/function ensureAutoRefreshScheduled\(/,'Le programmateur M5 doit disposer d’un mécanisme de réarmement');
assert.match(app,/function runDueAutoRefresh\(/,'Le watchdog doit détecter une échéance M5 dépassée');
assert.match(app,/return cancel;/,'Le minuteur M5 doit pouvoir être annulé proprement');
assert.match(app,/autoRefreshTimer!==null&&nextScanAt===0/,'Le watchdog doit réparer une poignée de minuteur sans échéance');
assert.match(app,/const scheduledAt=nextScanAt/,'Le minuteur doit utiliser exactement l’échéance affichée');
assert.match(app,/function updateScanCountdown\(/,'Le compte à rebours doit avoir une fonction d’affichage indépendante');
assert.match(app,/if\(analysisBusy\).*Analyse automatique en cours/s,'Le compte à rebours doit signaler distinctement une analyse en cours');
assert.match(app,/setInterval\(updateScanCountdown,1000\)/,'Le compte à rebours doit se rafraîchir chaque seconde');
assert.match(app,/document\.addEventListener\('visibilitychange',[\s\S]*?runDueAutoRefresh\(\)/,'Le retour à l’écran doit rattraper un scan arrivé à échéance');

assert.match(app,/Math\.abs\(first\)<=Math\.abs\(second\)\*0\.5/,'La première bougie opposée doit être réellement petite : au plus la moitié du corps de la deuxième');
assert.match(app,/last>30&&last<=50/,'La borne basse de la zone secondaire doit exclure RSI 30');
assert.match(app,/last>50&&last<70/,'La borne haute de la zone secondaire doit exclure RSI 70');
assert.match(app,/secondaryDirection&&m15\?\.direction!==secondaryDirection/,'La stratégie secondaire doit refuser tout signal si M15 est opposé ou neutre');
assert.match(app,/Signal secondaire refusé · direction M15/,'Le diagnostic doit expliquer le refus du signal secondaire par M15');
assert.match(app,/const strategySignals=\[strategySignal,signal\]/,'Le moniteur doit enregistrer séparément les signaux RSI/MACD et Trend Pullback');
assert.match(app,/item\.strategy===strategy&&item\.status==='EN COURS'/,'Une prédiction active ne doit bloquer que sa propre stratégie sur la paire');
assert.match(app,/String\(item\.strategy\|\|''\)\.trim\(\)/,'L’identité historique doit distinguer les stratégies sur la même paire et la même bougie');
assert.match(app,/const active=activeAll\.sort/,'Toutes les prédictions actives indépendantes doivent rester visibles');

assert.match(app,/Scan M5 en cours · prochain cycle en attente de fin d’analyse/,'Le compte à rebours ne doit plus rester bloqué visuellement à 00:00 pendant un scan en cours');
assert.match(app,/autoRefreshPending=false;\s*if\(manualScanQueued\).*?ensureAutoRefreshScheduled\(\)/s,'Une échéance atteinte pendant un scan ne doit pas déclencher un deuxième scan immédiat en boucle');
