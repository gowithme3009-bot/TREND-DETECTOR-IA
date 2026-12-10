import { PAIRS, M5_MS, M15_MS, normalizeClosedBars, analyzePair } from "./engine.js";
const API = "https://biquote.io/api";
const $ = id => document.getElementById(id);
const STORAGE_KEY = "tdia-rebuild-predictions-v1";
const THEME_STORAGE_KEY = "tdia-theme-v1";
let busy = false, results = [], pending = [], history = [], currentTab = "pending";
function applyTheme(theme) {
  const light = theme === "light";
  document.body.classList.toggle("light", light);
  $("theme").textContent = light ? "Mode sombre" : "Mode clair";
}
function saveTheme(theme) {
  try { localStorage.setItem(THEME_STORAGE_KEY, theme); } catch {}
}
function loadHistory() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    pending = Array.isArray(data.pending) ? data.pending : [];
    history = Array.isArray(data.history) ? data.history : [];
  } catch { pending = []; history = []; }
}
function persist() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ pending, history })); } catch {}
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[char]));
}
function fmtTime(ms) {
  return new Intl.DateTimeFormat("fr-FR", { timeZone:"Indian/Antananarivo", hour:"2-digit", minute:"2-digit", second:"2-digit" }).format(new Date(ms));
}
function fmtUtc(ms) { return new Date(ms).toISOString().replace("T"," ").replace(".000Z"," UTC"); }
async function getBars(symbol, interval, duration) {
  const url = API + "/" + symbol + "/ohlc?interval=" + interval + "&limit=500";
  const response = await fetch(url, { cache:"no-store", signal:AbortSignal.timeout(18000) });
  if (!response.ok) throw new Error("BiQuote HTTP " + response.status);
  const data = await response.json();
  const bars = normalizeClosedBars(data.bars, duration, Date.now());
  if (bars.length < 50) throw new Error("Historique clôturé insuffisant");
  const latest = bars.at(-1);
  const age = Date.now() - latest.closeMs;
  const maxAge = duration + 2 * 60 * 1000; // une période complète + 2 min de tolérance fournisseur
  if (age < -120000 || age > maxAge) throw new Error("Dernière bougie " + interval + " trop ancienne (" + Math.round(age / 1000) + " s) ou horodatage futur");
  return bars;
}
function updatePending(pair, bars) {
  const latest = bars.at(-1);
  const keep = [];
  for (const item of pending) {
    if (item.pair !== pair) { keep.push(item); continue; }
    const outcome = bars.find(bar => bar.openMs === item.confirmationCloseMs);
    if (outcome) {
      const delta = outcome.close - outcome.open;
      const win = item.direction === "HAUSSIÈRE" ? delta > 0 : delta < 0;
      const loss = item.direction === "HAUSSIÈRE" ? delta < 0 : delta > 0;
      history.unshift({ ...item, status: win ? "GAGNÉE" : loss ? "PERDUE" : "NEUTRE", resultOpen:outcome.open, resultClose:outcome.close, evaluatedAt:outcome.closeMs });
    } else if (latest.openMs > item.confirmationCloseMs) {
      history.unshift({ ...item, status:"ANNULÉE", reason:"Bougie M5 suivante absente : résultat non calculable", evaluatedAt:latest.closeMs });
    } else keep.push(item);
  }
  pending = keep;
}
function addPrediction(pair, signal) {
  if (!signal.direction) return;
  const id = pair + "|" + signal.confirmationCloseMs + "|" + signal.direction;
  if (pending.some(item => item.id === id) || history.some(item => item.id === id)) return;
  pending.unshift({
    id, pair, direction:signal.direction, createdAt:Date.now(),
    confirmationCloseMs:signal.confirmationCloseMs,
    expectedOpenMs:signal.confirmationCloseMs,
    targetCloseMs:signal.targetCloseMs,
    reason:signal.reason, status:"EN COURS"
  });
}
function renderPairs() {
  $("pairs").innerHTML = results.map(item => {
    if (item.error) return `<article class="pair-card"><div class="pair-top"><strong>${escapeHtml(item.pair)}</strong><span class="pill">INDISPONIBLE</span></div><p class="reason">${escapeHtml(item.error)}</p></article>`;
    const dir = item.signal?.direction;
    const pill = dir === "HAUSSIÈRE" ? "up" : dir === "BAISSIÈRE" ? "down" : "";
    const label = dir || "AUCUNE DÉTECTION";
    const last = item.m5.at(-1);
    return `<article class="pair-card">
      <div class="pair-top"><strong>${escapeHtml(item.pair)}</strong><span class="pill ${pill}">${escapeHtml(label)}</span></div>
      <p>Dernière clôture M5 : ${escapeHtml(fmtUtc(last.closeMs))}</p>
      <p>Prix de clôture : ${Number(last.close).toFixed(item.pair.includes("JPY")?3:5)}</p>
      <p class="reason">${escapeHtml(item.signal?.reason || "Aucune confirmation complète.")}</p>
    </article>`;
  }).join("") || '<div class="empty">Aucun résultat disponible.</div>';
  $("pairs-count").textContent = results.filter(item => !item.error).length + " / 7";
  $("signals-count").textContent = results.filter(item => item.signal?.direction).length;
}
function renderList() {
  const items = currentTab === "pending" ? pending : history;
  $("list-title").textContent = currentTab === "pending" ? "Prédictions en cours" : "Historique des résultats";
  $("signal-list").innerHTML = items.length ? items.slice(0,80).map(item => `<article class="item">
    <strong>${escapeHtml(item.pair)} · ${escapeHtml(item.direction)} · ${escapeHtml(item.status)}</strong>
    <span class="muted">Confirmation : ${escapeHtml(fmtUtc(item.confirmationCloseMs))}</span>
    <p class="muted">${escapeHtml(item.reason || item.resultReason || "")}</p>
  </article>`).join("") : '<div class="empty">' + (currentTab === "pending" ? "Aucune prédiction en cours." : "Aucun résultat terminé.") + '</div>';
  $("pending-count").textContent = pending.length;
  $("history-count").textContent = history.length;
}
function setProgress(done, total) {
  const pct = Math.round(done / total * 100);
  $("progress").style.width = pct + "%";
  $("progress-label").textContent = "Analyse automatique · " + pct + " % · " + done + "/" + total + " paires";
}
async function runScan() {
  if (busy) return;
  busy = true;
  $("scan").disabled = true;
  $("status").textContent = "Analyse des sept paires en cours…";
  setProgress(0, PAIRS.length);
  const scans = await Promise.all(PAIRS.map(async pair => {
    try {
      const [m5, m15] = await Promise.all([
        getBars(pair.symbol, "5m", M5_MS),
        getBars(pair.symbol, "15m", M15_MS)
      ]);
      updatePending(pair.label, m5);
      const signal = analyzePair(m5, m15, Date.now());
      addPrediction(pair.label, signal);
      return { pair:pair.label, m5, signal };
    } catch (error) {
      return { pair:pair.label, error:error?.message || "Erreur inconnue" };
    } finally {
      const done = Number($("progress-label").dataset.done || 0) + 1;
      $("progress-label").dataset.done = String(done);
      setProgress(done, PAIRS.length);
    }
  }));
  results = scans;
  $("progress-label").dataset.done = "0";
  persist();
  renderPairs();
  renderList();
  const ok = scans.filter(item => !item.error).length;
  const signals = scans.filter(item => item.signal?.direction).length;
  $("status").textContent = ok === 7 ? "Scan terminé · " + signals + " détection(s) confirmée(s)" : "Scan partiel · " + ok + "/7 paires avec données valides";
  $("source-status").textContent = ok === 7 ? "BIQUOTE · DONNÉES VALIDÉES" : "BIQUOTE · CONTRÔLE PARTIEL";
  $("last-scan").textContent = fmtTime(Date.now());
  busy = false;
  $("scan").disabled = false;
}
function nextCycleAt(now = Date.now()) {
  return Math.floor(now / M5_MS) * M5_MS + M5_MS + 7000;
}
let nextCycle = nextCycleAt();
function tick() {
  const now = Date.now();
  if (now >= nextCycle && !busy) {
    nextCycle = nextCycleAt(now);
    runScan();
  }
  const remaining = Math.max(0, nextCycle - now);
  const seconds = Math.ceil(remaining / 1000);
  $("countdown").textContent = String(Math.floor(seconds / 60)).padStart(2,"0") + ":" + String(seconds % 60).padStart(2,"0");
  $("cycle-progress").style.width = Math.min(100, Math.max(0, (1 - remaining / (5 * 60 * 1000)) * 100)) + "%";
}
$("scan").addEventListener("click", () => runScan());
applyTheme((() => {
  try { return localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark"; }
  catch { return "dark"; }
})());
$("theme").addEventListener("click", () => {
  const theme = document.body.classList.contains("light") ? "dark" : "light";
  applyTheme(theme);
  saveTheme(theme);
});
$("tab-pending").addEventListener("click", () => {
  currentTab = "pending"; $("tab-pending").classList.add("active"); $("tab-history").classList.remove("active"); renderList();
});
$("tab-history").addEventListener("click", () => {
  currentTab = "history"; $("tab-history").classList.add("active"); $("tab-pending").classList.remove("active"); renderList();
});
loadHistory();
renderList();
tick();
setInterval(tick, 1000);
runScan();
