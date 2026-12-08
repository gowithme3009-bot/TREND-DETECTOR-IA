#!/usr/bin/env node
'use strict';

// Mesure expérimentale du délai OBSERVÉ de publication des bougies M5.
// Chaque cycle interroge BiQuote et Deriv en parallèle. Le délai inclut
// la cadence de sondage et le temps réseau/API : ce n'est pas une mesure
// interne des serveurs des fournisseurs.
const PAIRS = [
  ['EUR/USD', 'EURUSD'], ['GBP/USD', 'GBPUSD'], ['USD/JPY', 'USDJPY'],
  ['AUD/USD', 'AUDUSD'], ['USD/CHF', 'USDCHF'], ['USD/CAD', 'USDCAD'],
  ['NZD/USD', 'NZDUSD']
];
const STEP = 300;
const POLL_MS = 2000;
const WINDOW_MS = 60000;
const WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const iso = ms => new Date(ms).toISOString();

async function waitForNextClose() {
  const now = Date.now();
  const boundary = (Math.floor(now / (STEP * 1000)) + 1) * STEP * 1000;
  const targetOpen = boundary - STEP * 1000;
  const startAt = boundary - 2000;
  if (Date.now() < startAt) await sleep(startAt - Date.now());
  return { boundary, targetOpen };
}

function connectDeriv() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('Connexion Deriv dépassée'));
    }, 15000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(ws); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Connexion Deriv impossible')); }, { once: true });
  });
}

function createRequester(ws) {
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', event => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    const item = pending.get(data.req_id);
    if (!item) return;
    pending.delete(data.req_id);
    clearTimeout(item.timer);
    if (data.error) item.reject(new Error(data.error.message || 'Erreur Deriv'));
    else item.resolve(data);
  });
  return (payload, timeoutMs = 10000) => new Promise((resolve, reject) => {
    const req_id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(req_id);
      reject(new Error('Délai Deriv dépassé'));
    }, timeoutMs);
    pending.set(req_id, { resolve, reject, timer });
    ws.send(JSON.stringify({ ...payload, req_id }));
  });
}

async function fetchBiQuote(code, targetOpen) {
  const response = await fetch('https://biquote.io/api/' + code + '/ohlc?interval=5m&limit=5', {
    cache: 'no-store',
    headers: { 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('BiQuote HTTP ' + response.status);
  const payload = await response.json();
  const observedAt = Date.now();
  const bar = (payload.bars || []).find(item =>
    item && item.isOpen === false && Date.parse(item.openTime) === targetOpen
  );
  return bar ? { observedAt, candleOpen: Date.parse(bar.openTime) } : null;
}

async function fetchDeriv(request, symbol, targetOpen) {
  const response = await request({
    ticks_history: symbol, count: 3, end: 'latest',
    style: 'candles', granularity: STEP
  });
  const observedAt = Date.now();
  const candle = (response.candles || []).find(item =>
    Number(item.epoch) * 1000 === targetOpen &&
    Number(item.epoch) + STEP <= Math.floor(observedAt / 1000)
  );
  return candle ? { observedAt, candleOpen: Number(candle.epoch) * 1000 } : null;
}

(async () => {
  const { boundary, targetOpen } = await waitForNextClose();
  console.log('MESURE LATENCE OBSERVÉE — bougie M5 clôturée attendue : ' + iso(targetOpen) + ' → ' + iso(boundary));
  let ws;
  try {
    ws = await connectDeriv();
    const request = createRequester(ws);
    const active = await request({ active_symbols: 'brief' });
    const symbols = active.active_symbols || [];
    const mapped = new Map();
    for (const [pair, code] of PAIRS) {
      const found = symbols.find(item =>
        String(item.underlying_symbol || item.symbol || '').toUpperCase() === 'FRX' + code
      ) || symbols.find(item =>
        String(item.underlying_symbol_name || item.display_name || '').toUpperCase().replace(/[^A-Z]/g, '') === code
      );
      if (found) mapped.set(pair, found.underlying_symbol || found.symbol);
    }

    const observations = new Map();
    const errors = new Map();
    const deadline = Date.now() + WINDOW_MS;
    let pollCount = 0;

    while (Date.now() < deadline && observations.size < PAIRS.length * 2) {
      const cycleStartedAt = Date.now();
      pollCount++;
      const jobs = PAIRS.map(async ([pair, code]) => {
        const keyB = pair + '|BiQuote';
        const keyD = pair + '|Deriv';
        const tasks = [];

        if (!observations.has(keyB)) {
          tasks.push(fetchBiQuote(code, targetOpen).then(result => {
            if (result && !observations.has(keyB)) observations.set(keyB, result);
          }).catch(error => errors.set(keyB, error.message)));
        }

        if (!observations.has(keyD)) {
          const symbol = mapped.get(pair);
          if (!symbol) {
            errors.set(keyD, 'Symbole Deriv introuvable');
          } else {
            tasks.push(fetchDeriv(request, symbol, targetOpen).then(result => {
              if (result && !observations.has(keyD)) observations.set(keyD, result);
            }).catch(error => errors.set(keyD, error.message)));
          }
        }

        await Promise.all(tasks);
      });

      await Promise.all(jobs);
      const remaining = POLL_MS - (Date.now() - cycleStartedAt);
      if (observations.size < PAIRS.length * 2 && Date.now() < deadline && remaining > 0) {
        await sleep(remaining);
      }
    }

    console.log('Cycles de sondage : ' + pollCount + ' ; cadence cible : ' + (POLL_MS / 1000) + ' s ; interrogation parallèle des deux sources.');
    console.log('Paire | BiQuote observé (s après clôture) | Deriv public observé (s) | Écart BiQuote-Deriv (s) | État');
    const deltas = [];
    for (const [pair] of PAIRS) {
      const b = observations.get(pair + '|BiQuote');
      const d = observations.get(pair + '|Deriv');
      const bLag = b ? (b.observedAt - boundary) / 1000 : null;
      const dLag = d ? (d.observedAt - boundary) / 1000 : null;
      const delta = b && d ? (b.observedAt - d.observedAt) / 1000 : null;
      if (delta !== null) deltas.push(delta);
      const fmt = value => value === null ? '—' : value.toFixed(1);
      const state = b && d ? 'deux sources reçues' : (!b && !d ? 'aucune source confirmée' : 'une source seulement');
      console.log(pair + ' | ' + fmt(bLag) + ' | ' + fmt(dLag) + ' | ' + fmt(delta) + ' | ' + state);
      if (!b && errors.has(pair + '|BiQuote')) console.log('  BiQuote : ' + errors.get(pair + '|BiQuote'));
      if (!d && errors.has(pair + '|Deriv')) console.log('  Deriv : ' + errors.get(pair + '|Deriv'));
    }
    if (deltas.length) {
      const mean = deltas.reduce((sum, value) => sum + value, 0) / deltas.length;
      console.log('Moyenne BiQuote - Deriv : ' + mean.toFixed(1) + ' s sur ' + deltas.length + ' paire(s) comparables.');
      console.log(mean > 0 ? 'Deriv public a été observé en premier sur cette mesure.' :
        mean < 0 ? 'BiQuote a été observé en premier sur cette mesure.' :
        'Observation simultanée à la résolution du sondage.');
    } else {
      console.log('Comparaison impossible : les deux sources n’ont pas confirmé la même bougie dans la fenêtre.');
    }
    console.log('Limite : mesure observée côté GitHub, sondage cible toutes les 2 s ; réseau, API et planification influencent le résultat. Les deux requêtes sont lancées en parallèle pour limiter le biais d’ordre. Deriv public n’est pas garanti identique au flux MT5 du terminal.');
  } finally {
    if (ws) try { ws.close(); } catch {}
  }
})().catch(error => {
  console.error('ÉCHEC MESURE LATENCE : ' + error.message);
  process.exitCode = 1;
});
