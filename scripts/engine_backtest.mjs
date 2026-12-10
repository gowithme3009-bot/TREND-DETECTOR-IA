#!/usr/bin/env node
/**
 * Backtest indépendant du moteur réellement utilisé par laboratoire.html.
 * Rejoue les règles engine.js sans modifier les paramètres ni utiliser de données futures.
 */
import { writeFileSync } from "node:fs";
import {
  PAIRS, M5_MS, M15_MS, normalizeClosedBars,
  candlePattern, rsi, macd, normalizedParallel
} from "../engine.js";

const COST_PIPS = 1.2;
const START_WARMUP = 60;

function summarize(trades) {
  const wins = trades.filter(t => t.net_pips > 0);
  const losses = trades.filter(t => t.net_pips < 0);
  const neutral = trades.filter(t => t.net_pips === 0);
  const net = trades.reduce((s, t) => s + t.net_pips, 0);
  const gross = trades.reduce((s, t) => s + t.gross_pips, 0);
  let equity = 0, peak = 0, maxDrawdown = 0;
  for (const trade of trades) {
    equity += trade.net_pips;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  return {
    signals: trades.length,
    wins: wins.length,
    losses: losses.length,
    neutral: neutral.length,
    win_rate_percent: wins.length + losses.length
      ? Number((100 * wins.length / (wins.length + losses.length)).toFixed(2)) : null,
    gross_pips_before_costs: Number(gross.toFixed(2)),
    estimated_cost_pips: Number((trades.length * COST_PIPS).toFixed(2)),
    net_pips_after_assumed_costs: Number(net.toFixed(2)),
    expectancy_net_pips_per_signal: trades.length
      ? Number((net / trades.length).toFixed(3)) : null,
    max_drawdown_net_pips: Number(maxDrawdown.toFixed(2))
  };
}

function groupTrades(trades, keyFn) {
  const groups = new Map();
  for (const trade of trades) {
    const key = keyFn(trade);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(trade);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => ({ group: key, ...summarize(items) }));
}

function runPair(pair, raw) {
  if (!Array.isArray(raw?.M5) || !Array.isArray(raw?.M15)) {
    throw new Error("Historique M5/M15 absent");
  }
  const m5 = normalizeClosedBars(raw.M5, M5_MS, Date.now());
  const m15 = normalizeClosedBars(raw.M15, M15_MS, Date.now());
  if (m5.length < 100 || m15.length < 30) {
    throw new Error("Historique clôturé insuffisant (M5=" + m5.length + ", M15=" + m15.length + ")");
  }

  const closes = m5.map(bar => bar.close);
  const rsiValues = rsi(closes);
  const macdValues = macd(closes);
  const m15Closes = m15.map(bar => bar.close);
  const m15RsiValues = rsi(m15Closes);
  const m15MacdValues = macd(m15Closes);
  const pipSize = pair.symbol.endsWith("JPY") ? 0.01 : 0.0001;
  const trades = [];
  let synchronizedCandidates = 0, candleCandidates = 0, parallelRejected = 0, gapsSkipped = 0;

  for (let i = START_WARMUP; i < m5.length - 1; i++) {
    const threeM5 = m5.slice(i - 2, i + 1);
    try { 
      const recentM5 = m5.slice(0, i + 1);
      if (recentM5.length < 45) continue;
      for (let k = recentM5.length - 44; k < recentM5.length; k++) {
        if (recentM5[k].openMs !== recentM5[k - 1].closeMs) throw new Error("M5 discontinu");
      }
    } catch { continue; }
    if (threeM5[1].openMs !== threeM5[0].closeMs ||
        threeM5[2].openMs !== threeM5[1].closeMs) continue;

    const bullish5 = candlePattern(threeM5, "HAUSSIÈRE", M5_MS).ok;
    const bearish5 = candlePattern(threeM5, "BAISSIÈRE", M5_MS).ok;
    if (bullish5 === bearish5) continue;
    candleCandidates++;

    const direction = bullish5 ? "HAUSSIÈRE" : "BAISSIÈRE";
    const latestM15Index = m15.findLastIndex(bar => bar.closeMs <= m5[i].closeMs);
    if (latestM15Index < 59) continue;
    let m15Continuous = true;
    for (let k = latestM15Index - 44; k <= latestM15Index; k++) {
      if (m15[k].openMs !== m15[k - 1].closeMs) { m15Continuous = false; break; }
    }
    if (!m15Continuous) continue;
    const m15Age = m5[i].closeMs - m15[latestM15Index].closeMs;
    if (m15Age < 0 || m15Age > M15_MS + 120000) continue;
    synchronizedCandidates++;
    if (!normalizedParallel(macdValues.slice(0, i + 1),
                            rsiValues.slice(0, i + 1), direction, 1 / pipSize) ||
        !normalizedParallel(m15MacdValues.slice(0, latestM15Index + 1),
                            m15RsiValues.slice(0, latestM15Index + 1), direction, 1 / pipSize)) {
      parallelRejected++;
      continue;
    }

    const next = m5[i + 1];
    if (next.openMs !== m5[i].closeMs) {
      gapsSkipped++;
      continue;
    }
    const sign = direction === "HAUSSIÈRE" ? 1 : -1;
    const gross = sign * (next.close - next.open) / pipSize;
    const net = gross - COST_PIPS;
    trades.push({
      pair: pair.label,
      symbol: pair.symbol,
      direction,
      signal_time_utc: new Date(m5[i].closeMs).toISOString(),
      evaluation_time_utc: new Date(next.closeMs).toISOString(),
      entry_reference: next.open,
      next_candle_open: next.open,
      next_candle_close: next.close,
      gross_pips: Number(gross.toFixed(2)),
      assumed_cost_pips: COST_PIPS,
      net_pips: Number(net.toFixed(2)),
      result: net > 0 ? "GAGNÉE" : net < 0 ? "PERDUE" : "NEUTRE"
    });
  }

  return {
    pair: pair.label,
    symbol: pair.symbol,
    status: "OK",
    m5_closed_bars: m5.length,
    m15_closed_bars: m15.length,
    period_start_utc: m5[0].time,
    period_end_utc: m5.at(-1).time,
    synchronized_m5_m15_candidates: synchronizedCandidates,
    m5_three_candle_confirmations: candleCandidates,
    rejected_by_m5_parallelism: parallelRejected,
    skipped_due_to_missing_next_candle: gapsSkipped,
    summary: summarize(trades),
    by_direction: groupTrades(trades, t => t.direction),
    trades
  };
}

function main() {
  const input = process.argv[2] || "deriv-history.json";
  const output = process.argv[3] || "engine-backtest-report.json";
  const payload = JSON.parse(requireText(input));
  if (payload.source !== "Deriv public WebSocket candles" || !payload.pairs) {
    throw new Error("Le fichier doit être un export d'historique Deriv reconnu.");
  }

  const pairReports = [];
  const allTrades = [];
  for (const pair of PAIRS) {
    try {
      const data = payload.pairs[pair.symbol];
      if (!data || data.status !== "OK") throw new Error(data?.reason || "Paire absente");
      const report = runPair(pair, data);
      pairReports.push(report);
      allTrades.push(...report.trades);
      console.log(pair.label + " : " + report.summary.signals + " signaux · "
        + (report.summary.win_rate_percent ?? "—") + " % gagnants · "
        + report.summary.net_pips_after_assumed_costs + " pips nets estimés");
    } catch (error) {
      pairReports.push({ pair: pair.label, symbol: pair.symbol, status: "INDISPONIBLE", reason: error.message });
      console.error(pair.label + " : " + error.message);
    }
  }

  const successful = pairReports.filter(p => p.status === "OK");
  if (successful.length !== PAIRS.length) {
    throw new Error("Backtest incomplet : " + successful.length + "/7 paires analysées.");
  }

  // Les métriques globales et le drawdown doivent suivre l'ordre chronologique,
  // pas l'ordre alphabétique des paires traitées.
  allTrades.sort((a, b) => Date.parse(a.signal_time_utc) - Date.parse(b.signal_time_utc)
    || a.symbol.localeCompare(b.symbol));

  const first = Math.min(...successful.map(p => Date.parse(p.period_start_utc)));
  const last = Math.max(...successful.map(p => Date.parse(p.period_end_utc)));
  const split = first + (last - first) * 0.7;
  const inSample = allTrades.filter(t => Date.parse(t.signal_time_utc) < split);
  const outOfSample = allTrades.filter(t => Date.parse(t.signal_time_utc) >= split);

  const report = {
    title: "Backtest du moteur actif TREND DETECTOR IA",
    generated_at_utc: new Date().toISOString(),
    data_source: payload.source,
    period_start_utc: new Date(first).toISOString(),
    period_end_utc: new Date(last).toISOString(),
    pairs_tested: successful.length,
    strategy_source: "engine.js — fonctions réellement appelées par laboratoire.html",
    rules: {
      timeframes: ["M5 modèle trois bougies", "M15 filtre RSI/MACD"],
      candle_pattern: "M5 uniquement : trois bougies clôturées, corps uniquement; bougie 1 opposée et de petit corps, bougie 2 dans le sens du signal et plus grande que la 1, bougie 3 confirme",
      candle_body_ratio: "corps 2 strictement supérieur au corps 1",
      body_alignment_tolerance: "15 % du plus petit corps; mèches ignorées",
      m15_filter: "Pas de modèle de bougies obligatoire; RSI bleu et MACD rouge doivent présenter des pentes fortes, parallèles et concordantes sur les 20 dernières valeurs clôturées",
      synchronization: "Filtre M15 basé sur la dernière bougie clôturée disponible à l’instant de confirmation M5; donnée M15 refusée si périmée",
      parallelism: "RSI bleu/MACD rouge sur M5 ET M15, 20 valeurs valides; force minimale 0,05 point RSI/barre et 0,05 pip MACD/barre, même sens; formes normalisées à 35 % de tolérance; aucun test de croisement ni d'écart vertical",
      evaluation: "entrée à l’ouverture réelle de la bougie M5 suivante, sortie à sa clôture",
      assumed_transaction_cost: COST_PIPS + " pip fixe par signal; hypothèse de calcul, pas un spread historique observé"
    },
    overall: summarize(allTrades),
    in_sample_first_70_percent: summarize(inSample),
    out_of_sample_last_30_percent: summarize(outOfSample),
    by_pair: successful.map(p => ({ pair: p.pair, ...p.summary })),
    by_pair_and_direction: groupTrades(allTrades, t => t.pair + " · " + t.direction),
    pairs: pairReports
  };
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("\nBILAN GLOBAL : " + report.overall.signals + " signaux · "
    + (report.overall.win_rate_percent ?? "—") + " % gagnants · "
    + report.overall.net_pips_after_assumed_costs + " pips nets estimés");
  console.log("Hors échantillon (30 % finaux) : " + report.out_of_sample_last_30_percent.signals
    + " signaux · " + (report.out_of_sample_last_30_percent.win_rate_percent ?? "—")
    + " % gagnants · " + report.out_of_sample_last_30_percent.net_pips_after_assumed_costs + " pips nets estimés");
  console.log("Rapport enregistré : " + output);
}

function requireText(path) {
  return readFileSync(path, "utf8");
}
import { readFileSync } from "node:fs";

try { main(); }
catch (error) {
  console.error("ÉCHEC DU BACKTEST DU MOTEUR ACTIF :", error.message);
  process.exitCode = 1;
}
