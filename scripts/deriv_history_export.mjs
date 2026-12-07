#!/usr/bin/env node
/**
 * Exporte un historique Deriv indépendant pour le backtest.
 * N'intervient jamais dans les cotations live du laboratoire.
 */
import { writeFileSync } from "node:fs";

const WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public";
const PAGE_SIZE = 5000;
const EXPENSIVE_HISTORY_WINDOW_SECONDS = 60 * 24 * 60 * 60;
const EXPENSIVE_HISTORY_MIN_INTERVAL_MS = 2200;
let expensiveRequestQueue = Promise.resolve();
let lastExpensiveRequestAt = 0;
const PAIRS = [
  ["EURUSD", "EUR/USD"], ["GBPUSD", "GBP/USD"], ["USDJPY", "USD/JPY"],
  ["AUDUSD", "AUD/USD"], ["USDCHF", "USD/CHF"], ["USDCAD", "USD/CAD"],
  ["NZDUSD", "NZD/USD"]
];
const TIMEFRAMES = [
  ["M5", 300, 24],
  ["M15", 900, 12],
  ["H1", 3600, 3]
];

let nextRequestId = 1;

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error("Connexion publique Deriv dépassée (20 s)"));
    }, 20000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(ws);
    }, { once: true });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("Connexion publique Deriv impossible"));
    }, { once: true });
  });
}

function sleep(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function paceHistoricalRequest(end) {
  const endEpoch = end === "latest" ? null : Number(end);
  const nowEpoch = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(endEpoch) || endEpoch >= nowEpoch - EXPENSIVE_HISTORY_WINDOW_SECONDS) return;

  const slot = expensiveRequestQueue.then(async () => {
    const waitMs = EXPENSIVE_HISTORY_MIN_INTERVAL_MS - (Date.now() - lastExpensiveRequestAt);
    if (lastExpensiveRequestAt && waitMs > 0) await sleep(waitMs);
    lastExpensiveRequestAt = Date.now();
  });
  expensiveRequestQueue = slot.catch(() => {});
  await slot;
}

function request(ws, payload, expectedType, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const reqId = nextRequestId++;
    const timer = setTimeout(() => {
      ws.removeEventListener("message", listener);
      reject(new Error("Délai dépassé pour " + expectedType));
    }, timeoutMs);

    function listener(event) {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.req_id !== reqId) return;
      clearTimeout(timer);
      ws.removeEventListener("message", listener);
      if (data.error) reject(new Error(data.error.message || "Erreur Deriv"));
      else if (data.msg_type !== expectedType) reject(new Error("Réponse Deriv inattendue : " + data.msg_type));
      else resolve(data);
    }

    ws.addEventListener("message", listener);
    ws.send(JSON.stringify({ ...payload, req_id: reqId }));
  });
}

function findDerivSymbol(symbols, code) {
  const expected = "FRX" + code;
  return symbols.find(item =>
    String(item.underlying_symbol || item.symbol || "").toUpperCase() === expected
  ) || symbols.find(item =>
    String(item.underlying_symbol_name || item.display_name || "")
      .toUpperCase().replace(/[^A-Z]/g, "") === code
  );
}

function normalizeCandle(candle, granularity, nowEpoch) {
  const epoch = Number(candle?.epoch);
  const values = ["open", "high", "low", "close"].map(key => Number(candle?.[key]));
  if (!Number.isSafeInteger(epoch) || epoch % granularity !== 0) return null;
  if (!values.every(Number.isFinite) || values.some(value => value <= 0)) return null;
  const [open, high, low, close] = values;
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null;
  if (epoch + granularity > nowEpoch) return null;

  return {
    openTime: new Date(epoch * 1000).toISOString(),
    open, high, low, close,
    isOpen: false
  };
}

async function fetchTimeframe(ws, symbol, granularity, pageCount) {
  const byEpoch = new Map();
  let end = "latest";
  let pagesFetched = 0;

  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    await paceHistoricalRequest(end);
    const response = await request(ws, {
      ticks_history: symbol,
      count: PAGE_SIZE,
      end,
      style: "candles",
      granularity
    }, "candles");

    const nowEpoch = Math.floor(Date.now() / 1000);
    const page = (response.candles || [])
      .map(candle => normalizeCandle(candle, granularity, nowEpoch))
      .filter(Boolean)
      .sort((a, b) => Date.parse(a.openTime) - Date.parse(b.openTime));

    if (!page.length) break;
    pagesFetched++;
    for (const candle of page) {
      byEpoch.set(Date.parse(candle.openTime), candle);
    }

    const oldestEpoch = Date.parse(page[0].openTime) / 1000;
    end = String(oldestEpoch - 1);
  }

  const bars = [...byEpoch.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, candle]) => candle);

  return { bars, pagesFetched };
}

function getOutputPath() {
  const index = process.argv.indexOf("--output");
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : "deriv-history.json";
}

async function main() {
  const outputPath = getOutputPath();
  const report = {
    generated_at_utc: new Date().toISOString(),
    source: "Deriv public WebSocket candles",
    page_size_requested: PAGE_SIZE,
    page_count_requested: Object.fromEntries(TIMEFRAMES.map(([name, , pages]) => [name, pages])),
    pairs: {}
  };

  const ws = await connect();
  try {
    console.log("Connexion publique Deriv : OK");
    const active = await request(ws, { active_symbols: "brief" }, "active_symbols");
    const symbols = active.active_symbols || [];
    if (!symbols.length) throw new Error("Catalogue de symboles Deriv vide");

    for (const [code, label] of PAIRS) {
      try {
        const found = findDerivSymbol(symbols, code);
        if (!found) throw new Error("Symbole Deriv introuvable");
        const derivSymbol = found.underlying_symbol || found.symbol;
        const pairData = { label, deriv_symbol: derivSymbol, status: "OK" };

        const timeframeResults = await Promise.all(TIMEFRAMES.map(async ([timeframe, granularity, pageCount]) => ({
          timeframe,
          result: await fetchTimeframe(ws, derivSymbol, granularity, pageCount)
        })));
        for (const { timeframe, result } of timeframeResults) {
          pairData[timeframe] = result.bars;
          pairData[timeframe + "_pages"] = result.pagesFetched;
          console.log(
            label + " " + timeframe + " : " + result.bars.length +
            " bougies clôturées, " + result.pagesFetched + " pages"
          );
          if (result.bars.length < 60) {
            throw new Error("Historique " + timeframe + " insuffisant (" + result.bars.length + ")");
          }
        }
        report.pairs[code] = pairData;
      } catch (error) {
        report.pairs[code] = { label, status: "INDISPONIBLE", reason: error.message };
        console.error(label + " : " + error.message);
      }
    }
  } finally {
    ws.close();
  }

  const available = Object.values(report.pairs).filter(pair => pair.status === "OK").length;
  writeFileSync(outputPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("Export Deriv enregistré : " + outputPath + " | " + available + "/7 paires");
  if (available === 0) process.exitCode = 1;
}

main().catch(error => {
  console.error("Export historique Deriv échoué :", error.message);
  process.exitCode = 1;
});
