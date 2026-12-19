/* Columbia Mouth web app. Plain JavaScript, no frameworks, no build step.
 *
 * What it does:
 *   1. Loads small JSON files from data/ (written by the Python pipeline).
 *   2. Renders one card per data source, plus the Status view.
 *   3. Refreshes every 5 minutes and whenever the app returns to the foreground.
 *
 * Each card has its own render function reading one source file. If a file is
 * missing or broken, only that card shows an error; the rest keep working.
 * Data shapes are documented in docs/SOURCES.md.
 */

"use strict"; // catch common JS mistakes (e.g. typos creating accidental globals)

const REFRESH_MS = 5 * 60 * 1000;           // auto-refresh interval: 5 minutes
const TZ = "America/Los_Angeles";           // all data is UTC; show Pacific time

// ---------- small helpers ----------------------------------------------------

/* Fetch data/<name>.json. The ?t= timestamp defeats browser/CDN caching so we
 * always get the newest copy. Returns null (instead of throwing) on any failure,
 * so one bad file can't crash the whole page. */
async function loadJson(name) {
  try {
    const res = await fetch(`data/${name}.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;                // e.g. 404 before the first pipeline run
    return await res.json();
  } catch (err) {
    console.warn("failed to load", name, err); // visible in the browser's dev console
    return null;
  }
}

/* "3:42 PM" in Pacific time */
function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
}

/* "Sat 3:42 PM", used where the day matters (upcoming tides) */
function fmtDayTime(iso) {
  return new Date(iso).toLocaleString("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "2-digit" });
}

/* "12 min ago" / "3 h ago" */
function ago(iso) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return "just now";
  if (min < 90) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

/* Format a signed number like "+0.4" / "−0.2" (true minus sign reads better) */
function signed(x, digits = 1) {
  const s = Math.abs(x).toFixed(digits);
  return x >= 0 ? `+${s}` : `\u2212${s}`;
}

/* Escape text before inserting it as HTML, so odd characters in a message
 * from the pipeline can never break the page layout. */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* Banner for a card whose envelope isn't "ok" (warning/stale/error). */
function statusBanner(env) {
  if (!env || env.status === "ok") return "";
  const label = { warning: "Check:", stale: "Old data:", error: "Unavailable:" }[env.status] || "";
  const when = env.status === "stale" ? ` (from ${ago(env.generated_at)})` : "";
  return `<div class="banner ${esc(env.status)}">${label} ${esc(env.message)}${when}</div>`;
}

// ---------- Tides card (source: tides_astoria) --------------------------------

function renderTides(env) {
  const body = document.querySelector("#card-tides .card-body");
  if (!env || !env.data) {                   // file missing, or error with no data
    body.innerHTML = statusBanner(env) || `<div class="banner error">Unavailable: no tide data yet</div>`;
    return;
  }
  const d = env.data;
  const L = d.latest;
  const arrow = { rising: "▲ rising", falling: "▼ falling", steady: "● near turn" }[L.trend] || "";

  // Residual explanation: positive means the water is higher than the tide table.
  const resid = L.residual == null ? "—" : `${signed(L.residual)} ft vs table`;

  // Upcoming high/low rows
  const rows = d.next_events.map(e =>
    `<tr><td>${e.type === "H" ? "High" : "Low"}</td><td>${fmtDayTime(e.t)}</td><td class="r">${e.level.toFixed(1)} ft</td></tr>`
  ).join("");

  body.innerHTML = `
    ${statusBanner(env)}
    <div><span class="big">${L.level.toFixed(1)}<span class="unit"> ft</span></span>
         <span class="trend">${arrow}</span></div>
    <div class="row">
      <div class="kv"><b>Rate</b>${signed(L.trend_ft_per_hr)} ft/hr</div>
      <div class="kv"><b>Observed vs predicted</b>${resid}</div>
      <div class="kv"><b>Reading</b>${fmtTime(L.t)} (${ago(L.t)})</div>
    </div>
    ${tideChart(d)}
    <table class="events">${rows}</table>
    <p class="muted small">Feet above MLLW (chart datum). NOAA station ${esc(d.station.id)}.</p>`;
}

/* Small SVG chart: predicted tide (dashed), observed (solid), and a "now" line.
 * Window: 12 h back to 24 h ahead. Hand-drawn SVG instead of a charting library
 * means nothing to install and nothing that can break on an update. */
function tideChart(d) {
  const W = 340, H = 140, PAD_L = 28, PAD_B = 18, PAD_T = 6;   // drawing area in SVG units
  const now = Date.now();
  const t0 = now - 12 * 3600e3, t1 = now + 24 * 3600e3;          // time window (ms)

  // Keep only points inside the window, converted to [ms, value].
  const inWin = arr => arr.map(p => [new Date(p.t).getTime(), p.v]).filter(([t]) => t >= t0 && t <= t1);
  const pred = inWin(d.predicted), obs = inWin(d.observed);
  if (pred.length < 2) return "";                                // not enough to draw

  // Vertical range: round outward to whole feet so the grid lines land on integers.
  const vals = pred.concat(obs).map(p => p[1]);
  const vMin = Math.floor(Math.min(...vals)), vMax = Math.ceil(Math.max(...vals));

  // Map time → x and level → y in SVG coordinates (y grows downward in SVG).
  const x = t => PAD_L + (t - t0) / (t1 - t0) * (W - PAD_L);
  const y = v => PAD_T + (vMax - v) / (vMax - vMin || 1) * (H - PAD_T - PAD_B);
  const path = pts => pts.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("");

  // Horizontal grid lines every 2 ft, labeled on the left.
  let grid = "";
  for (let v = Math.ceil(vMin / 2) * 2; v <= vMax; v += 2) {
    grid += `<line x1="${PAD_L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="#1f3343"/>` +
            `<text x="${PAD_L - 4}" y="${y(v) + 3}" fill="#8aa1b1" font-size="9" text-anchor="end">${v}</text>`;
  }
  // Time labels every 6 h at whole Pacific hours.
  let ticks = "";
  for (let t = Math.ceil(t0 / 3600e3) * 3600e3; t <= t1; t += 3600e3) {
    const hr = Number(new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hour12: false }));
    if (hr % 6 !== 0) continue;
    const label = new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric" });
    ticks += `<text x="${x(t)}" y="${H - 4}" fill="#8aa1b1" font-size="9" text-anchor="middle">${label}</text>`;
  }

  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Tide chart">
    ${grid}${ticks}
    <path d="${path(pred)}" fill="none" stroke="#8aa1b1" stroke-width="1.5" stroke-dasharray="4 3"/>
    <path d="${path(obs)}" fill="none" stroke="#4fc3f7" stroke-width="2.5"/>
    <line x1="${x(now)}" x2="${x(now)}" y1="${PAD_T}" y2="${H - PAD_B}" stroke="#e8f0f5" stroke-width="1" opacity="0.6"/>
  </svg>
  <div class="muted small">— observed · - - predicted · │ now</div>`;
}

// ---------- Status view ---------------------------------------------------------

function renderStatus(status) {
  const list = document.getElementById("status-list");
  const dot = document.getElementById("status-dot");
  if (!status) {
    list.innerHTML = `<div class="banner error">Can't load status.json. The pipeline may not have run yet.</div>`;
    dot.className = "dot error";
    return;
  }
  // Header dot shows the worst status across all sources.
  const rank = { ok: 0, warning: 1, stale: 2, error: 3 };
  const worst = status.sources.reduce((w, s) => (rank[s.status] > rank[w] ? s.status : w), "ok");
  dot.className = `dot ${worst}`;

  list.innerHTML = status.sources.map(s => `
    <div class="status-row">
      <span class="dot ${esc(s.status)}"></span> <b>${esc(s.name)}</b> · ${esc(s.status)}
      <div class="msg">Last success: ${s.last_success ? `${fmtDayTime(s.last_success)} (${ago(s.last_success)})` : "never"}</div>
      ${s.message ? `<div class="msg">${esc(s.message)}</div>` : ""}
    </div>`).join("");
  document.getElementById("status-generated").textContent =
    `Pipeline last ran ${fmtDayTime(status.generated_at)} (${ago(status.generated_at)}).`;
}

// ---------- view switching (#conditions / #status) -------------------------------

function showView() {
  const view = location.hash === "#status" ? "status" : "conditions";
  document.getElementById("view-conditions").hidden = view !== "conditions";
  document.getElementById("view-status").hidden = view !== "status";
  document.getElementById("nav-conditions").classList.toggle("active", view === "conditions");
  document.getElementById("nav-status").classList.toggle("active", view === "status");
}

// ---------- refresh loop ---------------------------------------------------------

async function refresh() {
  // Load all files in parallel. Each render function handles its own null/error case.
  const [tides, status] = await Promise.all([loadJson("tides_astoria"), loadJson("status")]);
  renderTides(tides);
  renderStatus(status);
  document.getElementById("last-refresh").textContent = `Refreshed ${fmtTime(new Date().toISOString())}`;
}

window.addEventListener("hashchange", showView);
// Phones pause background tabs; refresh as soon as the app is looked at again.
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
setInterval(refresh, REFRESH_MS);
showView();
refresh();

// Register the service worker (enables home-screen install + offline fallback).
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(err => console.warn("SW registration failed", err));
}
