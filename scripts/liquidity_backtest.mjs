#!/usr/bin/env node
// Backtest comparatif de la stratégie active avec/sans filtre de liquidité.
// Le filtre reste informatif : le laboratoire conserve toujours les signaux de base.
import { writeFileSync, readFileSync } from "node:fs";
import { PAIRS, M5_MS, M15_MS, H1_MS, normalizeClosedBars, analyzeThreeTimeframes } from "../engine.js";
import { detectLiquiditySweep } from "../liquidity.js";

const COSTS = [0, 1.2, 2];
const START = 60;

function summarize(rows, cost = 0) {
  const scored = rows.map(row => ({ ...row, net: row.grossPips - cost }));
  const wins = scored.filter(row => row.net > 0).length;
  const losses = scored.filter(row => row.net < 0).length;
  const neutral = scored.filter(row => row.net === 0).length;
  const sum = scored.reduce((total, row) => total + row.net, 0);
  let equity = 0, peak = 0, drawdown = 0;
  for (const row of scored) {
    equity += row.net;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  return {
    signals: rows.length, wins, losses, neutral,
    win_rate_percent: wins + losses ? Number((100 * wins / (wins + losses)).toFixed(2)) : null,
    estimated_cost_pips: Number((rows.length * cost).toFixed(2)),
    net_pips: Number(sum.toFixed(2)),
    expectancy_pips_per_signal: rows.length ? Number((sum / rows.length).toFixed(3)) : null,
    max_drawdown_pips: Number(drawdown.toFixed(2))
  };
}

function group(rows, key) {
  const out = {};
  for (const row of rows) (out[row[key]] ||= []).push(row);
  return Object.fromEntries(Object.entries(out).sort(([a],[b])=>a.localeCompare(b)));
}

function closedAt(bars, time) {
  let low = 0, high = bars.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (bars[mid].closeMs <= time) low = mid + 1;
    else high = mid;
  }
  return bars.slice(0, low);
}

function replay(pair, raw) {
  const now = Date.now();
  const m5 = normalizeClosedBars(raw.M5, M5_MS, now);
  const m15 = normalizeClosedBars(raw.M15, M15_MS, now);
  const h1 = normalizeClosedBars(raw.H1, H1_MS, now);
  if (m5.length < 100 || m15.length < 60 || h1.length < 60) {
    throw new Error("Historique clôturé insuffisant M5/M15/H1");
  }
  const pip = pair.symbol.endsWith("JPY") ? 0.01 : 0.0001;
  const baseline = [], rejectedByDataGap = [];
  let candidates = 0, confirmedLiquidity = 0, attention = 0, neutral = 0;
  for (let i = START; i < m5.length - 1; i++) {
    const signalBar = m5[i], next = m5[i + 1];
    if (signalBar.closeMs !== next.openMs) { rejectedByDataGap.push(signalBar.closeMs); continue; }
    const prefix5 = m5.slice(0, i + 1);
    const prefix15 = closedAt(m15, signalBar.closeMs);
    const prefixH1 = closedAt(h1, signalBar.closeMs);
    if (prefix15.length < 60 || prefixH1.length < 60) continue;

    const signal = analyzeThreeTimeframes(prefix5, prefix15, prefixH1, signalBar.closeMs);
    if (!signal.direction) continue;
    candidates++;
    const liquidity = detectLiquiditySweep(prefix5);
    if (liquidity.status === "CONFIRMÉ") confirmedLiquidity++;
    else if (liquidity.status === "ATTENTION") attention++;
    else neutral++;

    // Même résultat qu'en laboratoire : direction du corps de la seule bougie M5 suivante.
    const body = next.close - next.open;
    const grossPips = (signal.direction === "HAUSSIÈRE" ? body : -body) / pip;
    const row = {
      pair: pair.label, symbol: pair.symbol, direction: signal.direction,
      signal_close_utc: new Date(signalBar.closeMs).toISOString(),
      target_close_utc: new Date(next.closeMs).toISOString(),
      grossPips: Number(grossPips.toFixed(2)),
      outcome: grossPips > 0 ? "GAGNÉE" : grossPips < 0 ? "PERDUE" : "NEUTRE",
      liquidity_status: liquidity.status,
      liquidity_direction: liquidity.direction || null,
      liquidity_agrees: liquidity.status === "CONFIRMÉ" && liquidity.direction === signal.direction
    };
    baseline.push(row);
  }
  const aligned = baseline.filter(row => row.liquidity_agrees);
  const confirmedOpposite = baseline.filter(row => row.liquidity_status === "CONFIRMÉ" && !row.liquidity_agrees);
  const nonConfirmed = baseline.filter(row => row.liquidity_status !== "CONFIRMÉ");
  return {
    pair: pair.label, symbol: pair.symbol, status: "OK",
    bars: { M5: m5.length, M15: m15.length, H1: h1.length },
    period: { from_utc: m5[0].time, to_utc: m5.at(-1).time },
    diagnostics: {
      signals_from_unchanged_core_strategy: candidates,
      liquidity_confirmed: confirmedLiquidity,
      liquidity_attention: attention,
      liquidity_neutral: neutral,
      signals_with_same_direction_liquidity_confirmation: aligned.length,
      signals_with_opposite_liquidity_confirmation: confirmedOpposite.length,
      signals_without_confirmed_liquidity: nonConfirmed.length,
      skipped_due_to_m5_gaps: rejectedByDataGap.length
    },
    baseline: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(baseline, cost)])),
    hypothetical_liquidity_confirmed_only: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(aligned, cost)])),
    diagnostic_groups: {
      same_direction_confirmed: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(aligned, cost)])),
      opposite_direction_confirmed: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(confirmedOpposite, cost)])),
      no_confirmed_sweep: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(nonConfirmed, cost)]))
    },
    trades: baseline
  };
}

function main() {
  const input = process.argv[2] || "deriv-history.json";
  const output = process.argv[3] || "liquidity-backtest-report.json";
  const data = JSON.parse(readFileSync(input, "utf8"));
  if (data.source !== "Deriv public WebSocket candles" || !data.pairs) {
    throw new Error("Export Deriv reconnu obligatoire.");
  }
  const reports = [];
  for (const pair of PAIRS) {
    const raw = data.pairs[pair.symbol];
    if (!raw || raw.status !== "OK") throw new Error(pair.label + " : historique indisponible");
    reports.push(replay(pair, raw));
  }
  const all = reports.flatMap(report => report.trades);
  const aligned = all.filter(row => row.liquidity_agrees);
  const first = Math.min(...reports.map(report => Date.parse(report.period.from_utc)));
  const last = Math.max(...reports.map(report => Date.parse(report.period.to_utc)));
  const split = first + (last - first) * 0.7;
  const testSet = rows => rows.filter(row => Date.parse(row.signal_close_utc) >= split);
  const report = {
    title: "Backtest comparatif stratégie active / filtre de liquidité",
    generated_at_utc: new Date().toISOString(),
    source: data.source,
    period: { from_utc: new Date(first).toISOString(), to_utc: new Date(last).toISOString() },
    pairs_tested: reports.length,
    method: {
      core_strategy: "Fonction analyzeThreeTimeframes importée directement depuis engine.js, sans modification des règles",
      timeframes: ["H1", "M15", "M5"],
      prediction: "Direction du corps de la seule bougie M5 clôturée suivante, comme evaluatePrediction",
      liquidity: "20 bougies M5 précédentes; dépassement du niveau puis clôture de réintégration",
      comparison: "A = tous les signaux du moteur actif; B = sous-ensemble avec balayage confirmé dans la même direction",
      safety: "Le filtre est uniquement évalué en backtest; il ne bloque pas les prédictions du laboratoire",
      split: "70 % chronologique initial / 30 % final hors échantillon",
      costs: "0, 1.2 et 2 pips hypothétiques par signal; coûts réels non disponibles dans l'export"
    },
    overall: {
      baseline: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(all, cost)])),
      hypothetical_liquidity_confirmed_only: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(aligned, cost)])),
      out_of_sample_last_30_percent: {
        baseline: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(testSet(all), cost)])),
        hypothetical_liquidity_confirmed_only: Object.fromEntries(COSTS.map(cost => [String(cost) + "_pip_cost", summarize(testSet(aligned), cost)]))
      }
    },
    by_pair: reports.map(({trades, ...summary}) => summary),
    trades: all
  };
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("Backtest terminé : " + all.length + " signaux de base sur 7/7 paires.");
  console.log("Taux de réussite brut : " + (report.overall.baseline["1.2_pip_cost"].win_rate_percent ?? "non calculable") + " %.");
  console.log("Sous-ensemble liquidité confirmée même sens : " + aligned.length + " signaux.");
  console.log("Hors échantillon : " + report.overall.out_of_sample_last_30_percent.baseline["1.2_pip_cost"].signals + " signaux de base.");
  console.log("Rapport : " + output);
}
try { main(); } catch (error) {
  console.error("BACKTEST COMPARATIF INCOMPLET :", error.message);
  process.exitCode = 1;
}
