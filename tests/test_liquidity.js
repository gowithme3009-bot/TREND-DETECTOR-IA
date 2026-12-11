import test from "node:test";
import assert from "node:assert/strict";
import { detectLiquiditySweep } from "../liquidity.js";

const STEP = 300000;
const BASE = Date.parse("2026-12-01T00:00:00Z");
function candle(i, open, close, low, high) {
  const openMs = BASE + i * STEP;
  return { openMs, closeMs: openMs + STEP, open, close, low, high };
}
function history() {
  return Array.from({length: 40}, (_, i) => candle(i, 1.1000, 1.1002, 1.0990, 1.1010));
}

test("confirme un balayage du creux suivi d'une clôture haussière au-dessus du niveau", () => {
  const bars = history();
  bars.push(candle(40, 1.0995, 1.1003, 1.0980, 1.1006));
  const result = detectLiquiditySweep(bars);
  assert.equal(result.status, "CONFIRMÉ");
  assert.equal(result.direction, "HAUSSIÈRE");
});

test("confirme un balayage du sommet suivi d'une clôture baissière sous le niveau", () => {
  const bars = history();
  bars.push(candle(40, 1.1005, 1.0997, 1.0994, 1.1020));
  const result = detectLiquiditySweep(bars);
  assert.equal(result.status, "CONFIRMÉ");
  assert.equal(result.direction, "BAISSIÈRE");
});

test("signale ATTENTION si un niveau est dépassé sans réintégration", () => {
  const bars = history();
  bars.push(candle(40, 1.1005, 1.1015, 1.1001, 1.1020));
  const result = detectLiquiditySweep(bars);
  assert.equal(result.status, "ATTENTION");
  assert.equal(result.direction, null);
});

test("reste NEUTRE sans dépassement et n'utilise que des bougies consécutives", () => {
  const bars = history();
  bars.push(candle(40, 1.1000, 1.1002, 1.0992, 1.1008));
  assert.equal(detectLiquiditySweep(bars).status, "NEUTRE");
  bars.at(-1).openMs += 1000;
  bars.at(-1).closeMs += 1000;
  assert.equal(detectLiquiditySweep(bars).status, "NEUTRE");
});

test("refuse un historique trop court", () => {
  assert.equal(detectLiquiditySweep(history().slice(0, 20)).status, "NEUTRE");
});
