import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const html=readFileSync(new URL("../laboratoire.html",import.meta.url),"utf8");
const app=readFileSync(new URL("../app.js",import.meta.url),"utf8");
const engine=readFileSync(new URL("../engine.js",import.meta.url),"utf8");
test("laboratory page loads the new module and clean stylesheet",()=>{
 assert.match(html,/<script type="module" src="app\.js/);
 assert.match(html,/laboratoire-clean\.css/);
 assert.doesNotMatch(html,/styles\.css/);
});
test("dashboard exposes all controls used by the new app",()=>{
 for(const id of ["theme","scan","pairs-count","signals-count","last-scan","status","source-status","progress","progress-label","countdown","cycle-progress","pairs","tab-pending","tab-history","list-title","signal-list","pending-count","history-count"])
  assert.match(html,new RegExp('id="'+id+'"'));
 for(const id of ["pairs-count","signals-count","last-scan","status","source-status","progress","progress-label","countdown","cycle-progress","pairs","tab-pending","tab-history","list-title","signal-list","pending-count","history-count"])
  assert.ok(app.includes('$("#'+id+'")') || app.includes('$("'+id+'")'),"Missing app binding: "+id);
});
test("new engine exports the functions consumed by the app",()=>{
 for(const token of ["PAIRS","M5_MS","M15_MS","normalizeClosedBars","analyzePair"])
  assert.ok(engine.includes("export const "+token) || engine.includes("export function "+token));
 assert.match(app,/from "\.\/engine\.js(?:\\?[^"]*)?"/);
});

test("Deriv OHLC candles are read from the documented candles response field",()=>{
 assert.match(app,/candles\(q\[0\]\.candles,M5_MS,n\)/);
 assert.match(app,/candles\(q\[1\]\.candles,M15_MS,n\)/);
 assert.match(app,/candles\(q\[2\]\.candles,H1_MS,n\)/);
 assert.doesNotMatch(app,/q\[0\]\.history\?\.candles/);
});

test("theme preference is restored before first paint and persisted on toggle",()=>{
 assert.match(html,/tdia-theme-v1/);
 assert.match(app,/localStorage\.setItem\(THEME,\s*t\)/);
 assert.match(app,/function theme\(/);
});
test("laboratory uses Deriv public WebSocket and server clock for the M5 cycle",()=>{
 assert.match(app,/wss:\/\/api\.derivws\.com\/trading\/v1\/options\/ws\/public/);
 assert.match(app,/c\.request\(\{time:1\}\)/);
 assert.match(app,/serverNow\(\)/);
 assert.match(app,/granularity:3600/);
 assert.match(app,/analyzeThreeTimeframes/);
 assert.match(html,/H1 \+ M15 \+ M5/);
});
