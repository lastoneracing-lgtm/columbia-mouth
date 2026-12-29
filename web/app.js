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

// ---------- Live tide cards (sources: tides_astoria, tides_cape_disappointment) --
// Both live-gauge stations share one data shape, so one render function serves
// both. cardSel picks which card on the page to fill.

function renderTides(env, cardSel = "#card-tides") {
  const body = document.querySelector(`${cardSel} .card-body`);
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

// ---------- Wind card (source: wind_live) -----------------------------------------

/* Arrow showing where the wind is blowing TO (weather convention reports where
 * it comes FROM, so we rotate by from+180). Drawn pointing up, then rotated. */
function windArrow(dirFrom, size = 40) {
  if (dirFrom == null) return `<svg width="${size}" height="${size}"></svg>`;
  return `<svg width="${size}" height="${size}" viewBox="-20 -20 40 40" aria-label="wind from ${dirFrom}°">
    <circle r="18" fill="none" stroke="#1f3343" stroke-width="2"/>
    <g transform="rotate(${(dirFrom + 180) % 360})">
      <path d="M0,-15 L7,4 L0,0 L-7,4 Z" fill="#4fc3f7"/>
      <line x1="0" y1="0" x2="0" y2="13" stroke="#4fc3f7" stroke-width="3"/>
    </g></svg>`;
}

/* Tiny speed (solid) + gust (faint) chart for the last 6 h. */
function windSpark(series) {
  if (!series || series.length < 2) return "";
  const W = 84, H = 34;
  const pts = series.map(p => [new Date(p.t).getTime(), p.s, p.g]);
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
  const vMax = Math.max(10, ...pts.map(p => Math.max(p[1], p[2] ?? 0)));   // at least 10 kt tall
  const x = t => (t - t0) / (t1 - t0 || 1) * W;
  const y = v => H - 2 - v / vMax * (H - 4);
  const line = idx => pts.filter(p => p[idx] != null)
    .map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[idx]).toFixed(1)}`).join("");
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-label="last 6 hours">
    <path d="${line(2)}" fill="none" stroke="#8aa1b1" stroke-width="1" opacity="0.7"/>
    <path d="${line(1)}" fill="none" stroke="#4fc3f7" stroke-width="2"/></svg>`;
}

function renderWind(env) {
  const body = document.querySelector("#card-wind .card-body");
  if (!env || !env.data) {
    body.innerHTML = statusBanner(env) || `<div class="banner error">Unavailable: no wind data yet</div>`;
    return;
  }
  const stations = env.data.stations;
  const primary = stations.filter(s => s.primary);
  const others = stations.filter(s => !s.primary && s.latest);

  const rows = primary.map(s => {
    if (!s.latest) {
      return `<div class="wind-row stale"><div></div><div><div class="name">${esc(s.name)}</div>
              <div class="muted small">no recent data</div></div><div></div></div>`;
    }
    const L = s.latest;
    const gust = L.gust_kt != null ? ` · gust ${Math.round(L.gust_kt)}` : "";
    return `<div class="wind-row ${s.stale ? "stale" : ""}" title="${esc(s.note)}">
      ${windArrow(L.dir_deg, 38)}
      <div><div class="name">${esc(s.short)}</div>
        <div><span class="spd">${Math.round(L.speed_kt)}<span class="unit"> kt</span></span>
             <span class="muted">${gust}${L.dir_from ? ` · from ${L.dir_from}` : ""}</span></div>
        <div class="muted small">${fmtTime(L.t)} (${ago(L.t)})${s.stale ? " · OLD" : ""}</div></div>
      ${windSpark(s.series)}
    </div>`;
  }).join("");

  const otherRows = others.map(s =>
    `<tr><td>${esc(s.short)}</td><td>${Math.round(s.latest.speed_kt)} kt${s.latest.gust_kt != null ? ` g${Math.round(s.latest.gust_kt)}` : ""}</td>
     <td>${s.latest.dir_from ?? ""}</td><td class="muted">${ago(s.latest.t)}</td></tr>`).join("");

  body.innerHTML = `
    ${statusBanner(env)}
    ${rows}
    ${otherRows ? `<table class="wind-others"><tr><td colspan="4" class="muted small">Other stations</td></tr>${otherRows}</table>` : ""}
    <p class="muted small">Arrows point where the wind is blowing. Charts: last 6 h (solid = speed, faint = gusts).
      Cape D &amp; Clatsop Spit upload hourly; the bridge sensor sits high and may read above water-level wind.</p>`;
}

// ---------- Wind forecast card (source: wind_forecast_nws, compared with wind_live) --

/* "5 g7 NW" style cell for one forecast hour */
function fcCell(h) {
  if (!h) return "—";
  const g = h.gust_kt != null ? `<span class="muted"> g${Math.round(h.gust_kt)}</span>` : "";
  return `${Math.round(h.speed_kt)}${g} <span class="muted">${h.dir_from ?? ""}</span>`;
}

function renderWindForecast(env, live) {
  const body = document.querySelector("#card-windfc .card-body");
  if (!env || !env.data) {
    body.innerHTML = statusBanner(env) || `<div class="banner error">Unavailable: no forecast yet</div>`;
    return;
  }
  const pts = env.data.points;
  const now = Date.now();
  // Index each point's hours by timestamp so the table can line them up.
  const byPoint = pts.map(p => new Map(p.hourly.map(h => [new Date(h.t).getTime(), h])));

  // --- "Forecast vs measured right now" for points that pair with a live station ---
  const liveById = new Map((live && live.data ? live.data.stations : []).map(s => [s.id, s]));
  const hourNow = Math.floor(now / 3600e3) * 3600e3;
  const cmp = pts.map((p, i) => {
    const fc = byPoint[i].get(hourNow);
    const st = liveById.get(p.pairs_with);
    if (!fc || !st || !st.latest || st.stale) return "";
    const diff = Math.round(st.latest.speed_kt - fc.speed_kt);
    const cls = diff >= 3 ? "diff-up" : diff <= -3 ? "diff-down" : "";
    const word = diff > 0 ? `${diff} kt windier than forecast` : diff < 0 ? `${-diff} kt calmer than forecast` : "matches forecast";
    return `<div class="cmp"><b>${esc(st.short)}</b>: forecast ${Math.round(fc.speed_kt)} kt, measured
      ${Math.round(st.latest.speed_kt)} kt → <span class="${cls}">${word}</span></div>`;
  }).join("");

  // --- Table: next 24 h in 2-hour steps, plus hours 24–48 in a fold-out ---
  const row = t => `<tr><td class="t">${new Date(t).toLocaleString("en-US", { timeZone: TZ, weekday: "short", hour: "numeric" })}</td>` +
    byPoint.map(m => `<td>${fcCell(m.get(t))}</td>`).join("") + "</tr>";
  const head = `<tr><th></th>${pts.map(p => `<th>${esc(p.id === "mouth" ? "Mouth" : p.id === "hammond" ? "Hammond" : "Bridge")}</th>`).join("")}</tr>`;
  const times = (fromH, toH) => {
    const out = [];
    for (let h = fromH; h <= toH; h += 2) out.push(hourNow + h * 3600e3);
    return out;
  };
  const first = times(0, 22).map(row).join("");
  const later = times(24, 48).map(row).join("");

  body.innerHTML = `
    ${statusBanner(env)}
    ${cmp || `<div class="muted small">Forecast vs measured: waiting for fresh live readings.</div>`}
    <table class="fc">${head}${first}</table>
    <details><summary>Tomorrow (24–48 h)</summary><table class="fc">${head}${later}</table></details>
    <p class="muted small">Knots; "g" = gusts; direction wind comes from. NWS grid forecast, updated
      ${ago(pts[0].updated)}. The "windier than forecast" numbers will show how much to add to the forecast on this water.</p>`;
}

// ---------- Bar & ocean card (sources: bar_status_uscg, bar_forecast_nws, waves_buoys) --
// Three independent sources in one card. Each section handles its own missing data.

function renderBar(uscg, fc, buoys) {
  const body = document.querySelector("#card-bar .card-body");
  let html = "";

  // --- 1. Coast Guard observation + restriction (what it actually looks like) ---
  html += `<div class="sub">Coast Guard report</div>`;
  if (uscg && uscg.data) {
    const L = uscg.data.latest;
    const restr = L.recreational && L.recreational === L.uninspected_passenger
      ? L.recreational : [L.recreational && `Recreational: ${L.recreational}`, L.uninspected_passenger && `Uninspected passenger: ${L.uninspected_passenger}`].filter(Boolean).join(" · ");
    const areas = L.areas.map(a =>
      `<tr><td>${esc(a.area)}</td><td class="r">${a.min_ft}–${a.max_ft} ft</td><td class="r">${a.breaks ? '<span class="brk">breaks</span>' : ""}</td></tr>`).join("");
    html += `${statusBanner(uscg)}
      <span class="pill ${L.restricted ? "bad" : "good"}">${L.restricted ? "RESTRICTED" : "No restrictions"}</span>
      ${restr ? `<div class="small" style="margin-top:6px">${esc(restr)}</div>` : ""}
      ${areas ? `<table class="events">${areas}</table>` : ""}
      <div class="muted small" style="margin-top:4px">${esc(L.conditions)}</div>
      <div class="muted small">Observed ${fmtDayTime(L.t)} (${ago(L.t)})</div>`;
  } else {
    html += statusBanner(uscg) || `<div class="banner error">Unavailable: no Coast Guard report</div>`;
  }

  // --- 2. NWS bar forecast: warnings, general seas, seas on each ebb ---
  html += `<div class="sub">NWS bar forecast</div>`;
  if (fc && fc.data) {
    const d = fc.data;
    const alerts = d.alerts.map(a =>
      `<div class="alert"><b>${esc(a.event)}</b>${a.ends ? ` until ${fmtDayTime(a.ends)}` : ""}${a.onset && new Date(a.onset) > Date.now() ? ` (starts ${fmtDayTime(a.onset)})` : ""}</div>`).join("");
    const ebbs = d.ebbs.map(e => {
      const cls = e.strength === "very strong" ? "vstrong" : e.strength === "strong" ? "strong" : "";
      const seas = e.seas_min_ft == null ? "" : e.seas_min_ft === e.seas_max_ft ? `${e.seas_min_ft} ft` : `${e.seas_min_ft}–${e.seas_max_ft} ft`;
      return `<div class="ebb"><span>${e.t ? fmtDayTime(e.t) : esc(e.label)}</span>
        <span class="${cls}">${e.strength ? e.strength + " " : ""}ebb ${e.current_kt ?? "?"} kt</span>
        <span>seas <b>${seas}</b></span></div>`;
    }).join("");
    html += `${statusBanner(fc)}${alerts}
      <div class="small">General seas: <b>${esc(d.general_seas.text)}</b></div>
      <div class="muted small" style="margin-top:6px">Max-ebb times (ebb current against swell steepens the bar):</div>
      ${ebbs}
      <details><summary>Full NWS wording (issued ${fmtDayTime(d.issued)})</summary><pre class="raw">${esc(d.raw_text)}</pre></details>`;
  } else {
    html += statusBanner(fc) || `<div class="banner error">Unavailable: no bar forecast</div>`;
  }

  // --- 3. Wave buoys: swell vs wind chop ---
  html += `<div class="sub">Wave buoys</div>`;
  if (buoys && buoys.data) {
    const cells = buoys.data.buoys.map(b => {
      if (!b.latest) return `<div class="b"><b>${esc(b.name)}</b><div class="muted">no data</div></div>`;
      const L = b.latest, S = b.spectral;
      return `<div class="b" title="${esc(b.note)}">
        <b>${esc(b.name)}</b>
        <div><span class="big">${L.wave_ft}</span> ft @ ${L.dom_period_s ?? "?"} s ${L.wave_dir_from ?? ""}</div>
        ${S ? `<div>Swell ${S.swell_ft} ft @ ${S.swell_period_s} s ${S.swell_dir_from ?? ""}</div>
               <div>Chop ${S.windwave_ft ?? "?"} ft @ ${S.windwave_period_s ?? "?"} s</div>
               ${S.steepness ? `<div class="muted">Steepness: ${S.steepness.replace("_", " ").toLowerCase()}</div>` : ""}` : ""}
        ${L.wind_kt != null ? `<div>Wind ${Math.round(L.wind_kt)} kt ${L.wind_dir_from ?? ""}</div>` : ""}
        ${L.water_temp_f != null ? `<div class="muted">Water ${L.water_temp_f}°F</div>` : ""}
        <div class="muted small">${ago(L.t)}${b.stale ? " · OLD" : ""}</div></div>`;
    }).join("");
    html += `${statusBanner(buoys)}<div class="buoys">${cells}</div>
      <p class="muted small">Buoys measure open-water waves. They don't show the extra steepening the ebb causes on the bar,
        so compare them with the ebb times above and the Coast Guard report.</p>`;
  } else {
    html += statusBanner(buoys) || `<div class="banner error">Unavailable: no buoy data</div>`;
  }
  body.innerHTML = html;
}

// ---------- Currents map (source: currents_sscofs) ------------------------------
// Draws the model grid on a <canvas>: each water cell colored red (ebb, flowing out)
// or blue (flood, flowing in), stronger color = faster. Arrows show direction. A yellow
// line marks where neighboring cells disagree (ebb next to flood): the reversal line.
// A slider steps through the forecast hours. No map library or tiles: the model's
// water cells themselves draw the shape of the river.

const KT_PER_CMS = 1 / 51.444;      // 1 knot = 51.444 cm/s
const LANDMARKS = [                  // [name, lat, lon] for orientation labels
  ["Cape D", 46.281, -124.046], ["Clatsop Spit", 46.226, -124.013], ["Hammond", 46.2017, -123.945],
  ["Megler Br", 46.217, -123.863], ["Astoria", 46.207, -123.768], ["Chinook", 46.270, -123.945],
];
let CUR = null;                      // current data + UI state, kept between redraws
// Below-surface layer (source currents_depth_sscofs). ~1.5 MB, so it's downloaded only when
// Chris picks a depth other than Surface or turns on Salinity, then kept in memory.
let CURD = null;                     // { env, d, frameByT, pos: [Map cellIndex→position per level], dk: Int32Array surface cell→depth cell }
let CURD_LOADING = false;            // a download is in progress
let CURD_TRIED_CYCLE = null;         // surface model run we last tried to match (avoid re-downloading every refresh)
const CURUI = { depth: "surface", mode: "current" };   // chosen depth ("surface" | "bottom" | feet) and color mode
const KT10_TO_CMS = 5.1444;          // depth file stores speeds in tenths of a knot; 0.1 kt = 5.1444 cm/s
const DEPTH_CHOICES = ["surface", 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 70, 80, 90, 100, "bottom"];

function renderCurrents(env) {
  const body = document.querySelector("#card-currents .card-body");
  if (!env || !env.data) {
    body.innerHTML = statusBanner(env) || `<div class="banner error">Unavailable: no current data yet</div>`;
    return;
  }
  const d = env.data;
  // Keep the user's chosen hour across auto-refreshes if it's still the same model run.
  const keepFrame = CUR && CUR.d.cycle === d.cycle ? CUR.frame : null;
  // Precompute per cell: unit "seaward" vector (from compass bearing) for ebb/flood sign.
  const sea = d.cells.seaward_deg.map(a => [Math.sin(a * Math.PI / 180), Math.cos(a * Math.PI / 180)]);
  // Lookup grid → cell index, to find neighbors for the reversal line.
  const lookup = new Int32Array(d.grid.nx * d.grid.ny).fill(-1);
  d.cells.ix.forEach((ix, k) => {
    // schema v2: offshore "size 3" cells are 3x3 merged blocks stored at their center square; every one of the
    // 9 squares they cover points at them, so taps and neighbor checks work the same as normal squares
    const h = ((d.cells.size?.[k] || 1) - 1) / 2, iy = d.cells.iy[k];
    for (let dy = -h; dy <= h; dy++) for (let dx = -h; dx <= h; dx++) lookup[(iy + dy) * d.grid.nx + ix + dx] = k;
  });
  // Default hour: the frame closest to now.
  const now = Date.now();
  let nearest = 0;
  d.frames.forEach((f, k) => { if (Math.abs(new Date(f.t) - now) < Math.abs(new Date(d.frames[nearest].t) - now)) nearest = k; });
  CUR = { d, sea, lookup, frame: keepFrame ?? nearest, nowFrame: nearest, playing: null };

  body.innerHTML = `
    ${statusBanner(env)}
    <canvas class="curmap" id="curmap"></canvas>
    <div class="curtime" id="curtime"></div>
    <div class="curctl">
      <button id="curnow">Now</button>
      <input type="range" id="curslider" min="0" max="${d.frames.length - 1}" step="1" value="${CUR.frame}">
      <button id="curplay">▶</button>
    </div>
    <div class="curctl">
      <label class="small">Depth
        <select id="curdepth">${DEPTH_CHOICES.map(c => `<option value="${c}"${String(c) === String(CURUI.depth) ? " selected" : ""}>${
          c === "surface" ? "Surface" : c === "bottom" ? "Bottom" : c + " ft down"}</option>`).join("")}</select></label>
      <span class="chips" id="curmode" style="margin-top:0">
        <button class="chip${CURUI.mode === "current" ? " on" : ""}" data-v="current">Current</button>
        <button class="chip${CURUI.mode === "salinity" ? " on" : ""}" data-v="salinity">Salinity</button>
        <button class="chip${CURUI.mode === "temp" ? " on" : ""}" data-v="temp">Temp</button></span>
    </div>
    <div class="legend" id="curlegend"></div>
    <div class="small" id="curinfo" style="margin-top:6px">Tap the map for speed at a spot.</div>
    <p class="muted small">From NOAA's SSCOFS model, run ${fmtDayTime(d.cycle)}, averaged into ${d.grid.cell_m} m squares.
      It's a model, so check it against what you see. <b>Depth</b> shows the current that far below the surface
      (dark squares are too shallow; <b>Bottom</b> is the deepest model layer). Near the mouth the salty ocean water slides in
      along the bottom, so the bottom often turns to flood while the surface is still ebbing. <b>Salinity</b> shows where that
      salt water is: dark = river water, bright = ocean water. <b>Temp</b> is the model's water temperature
      (colors stretch to that depth's range, so check the legend).</p>`;

  const canvas = document.getElementById("curmap");
  const slider = document.getElementById("curslider");
  slider.addEventListener("input", () => { CUR.frame = Number(slider.value); drawCurrents(); });
  document.getElementById("curnow").addEventListener("click", () => { CUR.frame = CUR.nowFrame; slider.value = CUR.frame; drawCurrents(); });
  document.getElementById("curplay").addEventListener("click", e => {
    if (CUR.playing) { clearInterval(CUR.playing); CUR.playing = null; e.target.textContent = "▶"; return; }
    e.target.textContent = "❚❚";
    CUR.playing = setInterval(() => { CUR.frame = (CUR.frame + 1) % d.frames.length; slider.value = CUR.frame; drawCurrents(); }, 700);
  });
  canvas.addEventListener("click", ev => currentsTap(ev, canvas));
  document.getElementById("curdepth").addEventListener("change", e => {
    const v = e.target.value;
    CURUI.depth = v === "surface" || v === "bottom" ? v : Number(v);
    ensureDepthLayer(); drawCurrents();
  });
  document.querySelectorAll("#curmode .chip").forEach(b => b.addEventListener("click", () => {
    CURUI.mode = b.dataset.v;
    document.querySelectorAll("#curmode .chip").forEach(x => x.classList.toggle("on", x === b));
    ensureDepthLayer(); drawCurrents();
  }));
  ensureDepthLayer();          // (re)load the depth file if the current choice needs it
  drawCurrents();
}

/* True when the chosen view needs the below-surface file (any depth, or salinity at all). */
function needsDepth() { return CURUI.depth !== "surface" || CURUI.mode !== "current"; }   // any depth, or Salinity/Temp

/* Download currents_depth_sscofs.json if needed: once per surface model run. */
async function ensureDepthLayer() {
  if (!needsDepth() || CURD_LOADING || !CUR) return;
  if (CURD && CURD.d.cycle === CUR.d.cycle) return;            // already have this run
  if (CURD && CURD_TRIED_CYCLE === CUR.d.cycle) return;        // tried for this run; keep the older one
  CURD_LOADING = true; CURD_TRIED_CYCLE = CUR.d.cycle; drawCurrents();
  const env = await loadJson("currents_depth_sscofs");
  CURD_LOADING = false;
  if (env && env.data) {
    const d = env.data;
    const frameByT = new Map(d.frames.map((f, i) => [f.t, i]));           // match hours by timestamp
    const pos = d.levels.map(lv => new Map(lv.cells.map((k, i) => [k, i]))); // depth cell → slot in that level
    // Map each SURFACE cell to the depth file's cell at the same grid square (−1 = none).
    const byXY = new Map(d.cells.ix.map((ix, k) => [d.cells.iy[k] * d.grid.nx + ix, k]));
    const dk = Int32Array.from(CUR.d.cells.ix, (ix, k) => byXY.get(CUR.d.cells.iy[k] * CUR.d.grid.nx + ix) ?? -1);
    CURD = { env, d, frameByT, pos, dk };
    if (LATEST && LATEST.mott) renderWaterTemp(LATEST.mott, LATEST.buoys);   // adds the model cross-check
  }
  drawCurrents();
}

/* Current (cm/s) and salinity (PSU) at surface cell k for the shown hour and chosen depth.
   Returns null when there's no value (too shallow, not loaded yet, or outside the model). */
function layerAt(k) {
  const f = CUR.d.frames[CUR.frame];
  let df = null, j = -1;                                         // matching depth-file frame + cell
  if (CURD && CURD.dk[k] >= 0) {
    const i = CURD.frameByT.get(f.t);
    if (i != null) { df = CURD.d.frames[i]; j = CURD.dk[k]; }
  }
  if (CURUI.depth === "surface") {
    return { u: f.u[k], v: f.v[k], s: df ? df.s0[j] : null, tf: df && df.tf0 ? df.tf0[j] : null };
  }
  if (!df) return null;
  if (CURUI.depth === "bottom") {
    const b = df.bottom;
    return b.u[j] == null ? null : { u: b.u[j] * KT10_TO_CMS, v: b.v[j] * KT10_TO_CMS, s: b.s[j], tf: b.tf ? b.tf[j] : null };
  }
  const li = CURD.d.levels.findIndex(lv => lv.ft === CURUI.depth);
  if (li < 0) return null;
  const p = CURD.pos[li].get(j);
  if (p == null) return null;                                    // never this deep here
  const L = df.levels[li];
  return L.u[p] == null ? null : { u: L.u[p] * KT10_TO_CMS, v: L.v[p] * KT10_TO_CMS, s: L.s[p], tf: L.tf ? L.tf[p] : null };
}

/* Salinity → color: dark purple (fresh river water) → teal → bright yellow (ocean, ~32 PSU). */
const SAL_STOPS = [[0, [68, 1, 84]], [8, [59, 82, 139]], [16, [33, 145, 140]], [24, [94, 201, 98]], [32, [253, 231, 37]]];
function salColor(s) {
  const x = Math.max(0, Math.min(32, s));
  for (let i = 1; i < SAL_STOPS.length; i++) {
    const [x1, c1] = SAL_STOPS[i], [x0, c0] = SAL_STOPS[i - 1];
    if (x <= x1) { const t = (x - x0) / (x1 - x0); return `rgb(${c0.map((c, n) => Math.round(c + t * (c1[n] - c))).join(",")})`; }
  }
  return "rgb(253,231,37)";
}
/* Temperature colors: blue (coldest shown) → cyan → green → yellow → red (warmest shown).
   The range is stretched to the chosen depth's coldest/warmest over the whole model run, because
   in winter the whole river may span only a few degrees; the legend shows the actual numbers. */
const TEMP_STOPS = [[0, [49, 54, 149]], [0.25, [69, 117, 180]], [0.5, [116, 196, 118]], [0.75, [254, 224, 76]], [1, [215, 48, 39]]];
function tempColor(tf, lo, hi) {
  const x = Math.max(0, Math.min(1, (tf - lo) / (hi - lo || 1)));
  for (let i = 1; i < TEMP_STOPS.length; i++) {
    const [x1, c1] = TEMP_STOPS[i], [x0, c0] = TEMP_STOPS[i - 1];
    if (x <= x1) { const t = (x - x0) / (x1 - x0); return `rgb(${c0.map((c, n) => Math.round(c + t * (c1[n] - c))).join(",")})`; }
  }
  return "rgb(215,48,39)";
}
let TEMP_RANGE = { key: null, lo: 0, hi: 1 };   // cached per (model run, depth) so colors don't shift while scrubbing
function tempRange() {
  const key = `${CURD.d.cycle}|${CURUI.depth}`;
  if (TEMP_RANGE.key === key) return TEMP_RANGE;
  const saved = CUR.frame, all = [];
  CUR.d.frames.forEach((_, i) => {                 // every hour of the run at this depth
    CUR.frame = i;
    CUR.d.cells.ix.forEach((_, k) => { const L = layerAt(k); if (L && L.tf != null) all.push(L.tf); });
  });
  CUR.frame = saved;
  all.sort((a, b) => a - b);
  // 2nd–98th percentile, not min/max: a few odd shallow side-bay squares would otherwise squash
  // the colors for the whole river into a couple of shades.
  let lo = all.length ? all[Math.floor(all.length * 0.02)] : 40, hi = all.length ? all[Math.floor(all.length * 0.98)] : 60;
  if (hi - lo < 4) { const m = (hi + lo) / 2; lo = Math.floor(m - 2); hi = Math.ceil(m + 2); }   // at least 4 °F wide
  TEMP_RANGE = { key, lo, hi };
  return TEMP_RANGE;
}

function depthLabel() { return CURUI.depth === "surface" ? "surface" : CURUI.depth === "bottom" ? "bottom" : `${CURUI.depth} ft down`; }

/* Signed along-channel speed in knots for cell k in frame f: + ebb, − flood. */
function alongKt(f, k) {               // (f kept for the old signature; values come from layerAt)
  const L = layerAt(k);
  if (!L || L.u == null || L.v == null) return null;
  return (L.u * CUR.sea[k][0] + L.v * CUR.sea[k][1]) * KT_PER_CMS;
}

function drawCurrents() {
  const { d } = CUR;
  const f = d.frames[CUR.frame];
  const canvas = document.getElementById("curmap");
  if (!canvas) return;
  // Size the canvas to its on-screen width, at the device's pixel density for sharp lines.
  const cssW = canvas.clientWidth || 340, dpr = window.devicePixelRatio || 1;
  const cell = cssW / d.grid.nx, cssH = cell * d.grid.ny, cellPx = cell;
  canvas.style.height = cssH + "px";
  canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#0b1620"; ctx.fillRect(0, 0, cssW, cssH);              // land/background
  const X = ix => ix * cell, Y = iy => cssH - (iy + 1) * cell;              // grid row 0 = south = bottom

  // 1) Cells: water base color, then ebb/flood tint by speed (full color at 3 kt).
  const waiting = needsDepth() && !CURD;                       // depth file not here yet
  d.cells.ix.forEach((ix0, k) => {
    // merged 3x3 blocks: draw one square 3x as big, starting one square left/up of the stored center
    const sz = d.cells.size?.[k] || 1, h = (sz - 1) / 2, ix = ix0 - h, iy = d.cells.iy[k] + h, cell = cellPx * sz;
    const L = waiting ? null : layerAt(k);
    // No value at this depth (too shallow) → darker square, so the deep channels stand out.
    ctx.fillStyle = L ? "#16324a" : "#0f2232"; ctx.fillRect(X(ix), Y(iy), cell + 0.5, cell + 0.5);
    if (!L) return;
    if (CURUI.mode === "salinity") {                            // salinity mode: color = how salty
      if (L.s == null) return;
      ctx.fillStyle = salColor(L.s); ctx.fillRect(X(ix), Y(iy), cell + 0.5, cell + 0.5);
      return;
    }
    if (CURUI.mode === "temp") {                                // temp mode: color = water temperature
      if (L.tf == null) return;
      const r = tempRange();
      ctx.fillStyle = tempColor(L.tf, r.lo, r.hi); ctx.fillRect(X(ix), Y(iy), cell + 0.5, cell + 0.5);
      return;
    }
    const a = alongKt(f, k);
    if (a == null) return;
    const strength = Math.min(Math.abs(a) / 3, 1);
    ctx.fillStyle = a >= 0 ? `rgba(229,57,53,${0.15 + 0.85 * strength})` : `rgba(30,136,229,${0.15 + 0.85 * strength})`;
    ctx.fillRect(X(ix), Y(iy), cell + 0.5, cell + 0.5);
  });

  // 2) Reversal line: edges between east/north neighbors with opposite flow (both ≥ 0.25 kt).
  ctx.strokeStyle = "#ffd54f"; ctx.lineWidth = 2; ctx.beginPath();
  if (CURUI.mode === "current") d.cells.ix.forEach((ix, k) => {
    const iy = d.cells.iy[k], a = alongKt(f, k);
    if (a == null || Math.abs(a) < 0.25) return;             // ignore near-slack flicker
    const east = ix + 1 < d.grid.nx ? CUR.lookup[iy * d.grid.nx + ix + 1] : -1;
    const north = iy + 1 < d.grid.ny ? CUR.lookup[(iy + 1) * d.grid.nx + ix] : -1;
    if (east >= 0) { const b = alongKt(f, east); if (b != null && Math.abs(b) >= 0.25 && Math.sign(a) !== Math.sign(b)) { ctx.moveTo(X(ix + 1), Y(iy)); ctx.lineTo(X(ix + 1), Y(iy) + cell); } }
    if (north >= 0) { const b = alongKt(f, north); if (b != null && Math.abs(b) >= 0.25 && Math.sign(a) !== Math.sign(b)) { ctx.moveTo(X(ix), Y(iy)); ctx.lineTo(X(ix) + cell, Y(iy)); } }
  });
  ctx.stroke();

  // 3) Arrows on every 3rd cell in each direction, length scaled by speed.
  // (No arrows in Salinity mode: they hide the colors, and direction is the Current view's job.)
  ctx.strokeStyle = "rgba(232,240,245,0.85)"; ctx.lineWidth = 1;
  if (CURUI.mode === "current") d.cells.ix.forEach((ix, k) => {
    const iy = d.cells.iy[k];
    if ((d.cells.size?.[k] || 1) === 1 && (ix % 3 || iy % 3)) return;           // merged blocks always get one arrow
    const L = waiting ? null : layerAt(k);
    if (!L || L.u == null || L.v == null) return;
    const u = L.u, v = L.v;
    const kt = Math.hypot(u, v) * KT_PER_CMS;
    if (kt < 0.2) return;
    const len = Math.min(kt / 3, 1.3) * cell * 2.6, ang = Math.atan2(-v, u);   // screen y is down
    const cx = X(ix) + cell / 2, cy = Y(iy) + cell / 2;
    const ex = cx + Math.cos(ang) * len, ey = cy + Math.sin(ang) * len;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(ex, ey);
    ctx.lineTo(ex - Math.cos(ang - 0.5) * 3, ey - Math.sin(ang - 0.5) * 3);
    ctx.moveTo(ex, ey); ctx.lineTo(ex - Math.cos(ang + 0.5) * 3, ey - Math.sin(ang + 0.5) * 3);
    ctx.stroke();
  });

  // 4) Landmarks
  ctx.font = "11px system-ui, sans-serif"; ctx.fillStyle = "#e8f0f5";
  for (const [name, lat, lon] of LANDMARKS) {
    const px = (lon - d.grid.west) / d.grid.dlon * cell, py = cssH - (lat - d.grid.south) / d.grid.dlat * cell;
    ctx.beginPath(); ctx.arc(px, py, 2.5, 0, 2 * Math.PI); ctx.fill();
    ctx.fillText(name, px + 4, py - 4);
  }

  // Time label + quick summary for this hour.
  const rel = CUR.frame === CUR.nowFrame ? " (now)" : "";
  const legend = document.getElementById("curlegend");
  let summary;
  if (waiting) {
    summary = CURD_LOADING ? "loading below-surface data (~1.5 MB)…" : "below-surface data unavailable right now";
  } else if (CURD && CURD.frameByT.get(f.t) == null && needsDepth()) {
    summary = "no below-surface data for this hour (that file is from a different model run)";
  } else if (CURUI.mode === "salinity") {
    const sal = d.cells.ix.map((_, k) => layerAt(k)).filter(L => L && L.s != null).map(L => L.s);
    const pct = test => Math.round(100 * sal.filter(test).length / Math.max(1, sal.length));
    summary = `${depthLabel()} salinity · ${pct(x => x < 5)}% river water (<5) · ${pct(x => x >= 25)}% ocean water (≥25)`;
  } else if (CURUI.mode === "temp") {
    const tf = d.cells.ix.map((_, k) => layerAt(k)).filter(L => L && L.tf != null).map(L => L.tf);
    tf.sort((a, b) => a - b);
    summary = tf.length ? `${depthLabel()} water temp · mostly ${tf[Math.floor(tf.length * 0.05)]}–${tf[Math.floor(tf.length * 0.95)]}°F`
                        : "no temperature in this data yet (next model run)";
  } else {
    const vals = d.cells.ix.map((_, k) => alongKt(f, k)).filter(a => a != null);
    const maxEbb = Math.max(0, ...vals), maxFlood = Math.max(0, ...vals.map(a => -a));
    const pctEbb = Math.round(100 * vals.filter(a => a > 0.1).length / Math.max(1, vals.filter(a => Math.abs(a) > 0.1).length));
    summary = `${depthLabel()} · max ebb ${maxEbb.toFixed(1)} kt · max flood ${maxFlood.toFixed(1)} kt · ${pctEbb}% of moving water ebbing`;
  }
  document.getElementById("curtime").textContent = `${fmtDayTime(f.t)}${rel} · ${summary}`;
  const tr = CURUI.mode === "temp" && CURD ? tempRange() : null;
  legend.innerHTML = CURUI.mode === "salinity"
    ? `<span>river (0)</span><span style="flex:1;max-width:160px;height:12px;border-radius:2px;background:linear-gradient(90deg,${
        [0, 8, 16, 24, 32].map(salColor).join(",")})"></span><span>ocean (32 PSU)</span>`
    : CURUI.mode === "temp"
    ? `<span>${tr ? tr.lo : "?"}°F</span><span style="flex:1;max-width:160px;height:12px;border-radius:2px;background:linear-gradient(90deg,${
        [0, 0.25, 0.5, 0.75, 1].map(x => tempColor(x, 0, 1)).join(",")})"></span><span>${tr ? tr.hi : "?"}°F</span>`
    : `<span><i style="background:#e53935"></i>ebb (out)</span><span><i style="background:#1e88e5"></i>flood (in)</span>
       <span><i style="background:#ffd54f"></i>reversal line</span>`;
}

/* Tap readout: speed, direction, ebb/flood and model depth at the tapped cell. */
function currentsTap(ev, canvas) {
  const { d } = CUR;
  const rect = canvas.getBoundingClientRect();
  const cell = rect.width / d.grid.nx;
  const ix = Math.floor((ev.clientX - rect.left) / cell);
  const iy = d.grid.ny - 1 - Math.floor((ev.clientY - rect.top) / cell);
  const k = (ix >= 0 && iy >= 0 && ix < d.grid.nx && iy < d.grid.ny) ? CUR.lookup[iy * d.grid.nx + ix] : -1;
  const info = document.getElementById("curinfo");
  if (k < 0) { info.textContent = "That's land (or outside the model). Tap on the water."; return; }
  const f = d.frames[CUR.frame];
  const depthFt = d.cells.depth_m[k] != null ? Math.round(d.cells.depth_m[k] * 3.28084) : null;
  const L = layerAt(k);
  let html;
  if (!L || L.u == null) {
    html = `No current ${depthLabel()} here (too shallow${CURD ? "" : ", or still loading"}).`;
  } else {
    const kt = Math.hypot(L.u, L.v) * KT_PER_CMS;
    const toward = (Math.atan2(L.u, L.v) * 180 / Math.PI + 360) % 360;        // compass direction flowing TOWARD
    const a = alongKt(f, k);
    html = `<b>${kt.toFixed(1)} kt</b> toward ${Math.round(toward)}° (${depthLabel()}) · ` +
      `${a > 0.1 ? "ebbing" : a < -0.1 ? "flooding" : "near slack"}` + (L.s != null ? ` · salinity ${L.s}` : "") +
      (L.tf != null ? ` · ${L.tf}°F` : "");
  }
  if (depthFt != null) html += ` · model depth ~${depthFt} ft (mean sea level)`;
  info.innerHTML = html + currentsProfile(k);
}

/* Small top-to-bottom table for the tapped square: along-channel speed and salinity every 10 ft.
   Only when the below-surface file is loaded (pick any depth or Salinity once to load it). */
function currentsProfile(k) {
  if (!CURD) return `<div class="muted small">Pick a depth, Salinity or Temp to also see a top-to-bottom profile here.</div>`;
  const saved = CURUI.depth, rows = [];
  for (const c of ["surface", 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, "bottom"]) {
    CURUI.depth = c;                                          // reuse layerAt() for each depth
    const L = layerAt(k);
    if (!L || L.u == null) continue;
    const a = alongKt(null, k);
    rows.push(`<tr><td>${depthLabel()}</td><td style="color:${a >= 0 ? "#ef9a9a" : "#90caf9"}">${a >= 0 ? "+" : ""}${a.toFixed(1)} kt ${
      a > 0.1 ? "ebb" : a < -0.1 ? "flood" : "slack"}</td><td>${L.s != null ? L.s + " PSU" : ""}</td><td>${L.tf != null ? L.tf + "°F" : ""}</td></tr>`);
  }
  CURUI.depth = saved;
  return rows.length ? `<table class="curprof">${rows.join("")}</table>` : "";
}
window.addEventListener("resize", () => { if (CUR) drawCurrents(); });

// ---------- Depth map (static depth/depth.png + live tides) --------------------
// depth.png is a 50 m grid of depth below MLLW built once from NOAA BlueTopo by
// tools/build_depth_grid.py (see web/depth/depth.json for how it's packed).
// Actual depth at a time = charted depth + tide height (above MLLW) at that time.
// Tide height comes from the two live gauges (Cape Disappointment, Astoria):
// observed up to now, then predicted + the current "vs table" offset. Blended
// across the river by longitude.

const FT_PER_M = 3.28084;
let DEPTH = null;          // decoded grid + UI state

async function loadDepthGrid() {
  if (DEPTH && DEPTH.grid) return DEPTH;                       // decode once per page load
  const meta = await loadJson("../depth/depth");               // loadJson prefixes data/, so step up
  if (!meta) return null;
  const img = new Image();
  img.src = `depth/depth.png?v=${encodeURIComponent(meta.built)}`;   // cache-bust when rebuilt
  await img.decode();
  const c = document.createElement("canvas");
  c.width = meta.grid.nx; c.height = meta.grid.ny;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  const n = c.width * c.height;
  const depthFt = new Float32Array(n);                         // NaN = land / no data
  for (let i = 0; i < n; i++) {
    depthFt[i] = px[i * 4 + 3] === 0 ? NaN : ((px[i * 4] * 256 + px[i * 4 + 1]) / 100 - 20) * FT_PER_M;
  }
  DEPTH = { meta, grid: meta.grid, depthFt, frame: null };
  return DEPTH;
}

/* Tide height (ft above MLLW) at time ms for one live-gauge station's data. */
function tideAt(st, ms) {
  if (!st || !st.data) return null;
  const d = st.data;
  const lastObs = d.observed.length ? new Date(d.observed[d.observed.length - 1].t).getTime() : -Infinity;
  const interp = (arr, key) => {                              // linear interpolation in a [{t,v}] series
    for (let i = 1; i < arr.length; i++) {
      const t0 = new Date(arr[i - 1].t).getTime(), t1 = new Date(arr[i].t).getTime();
      if (ms >= t0 && ms <= t1) return arr[i - 1][key] + (arr[i][key] - arr[i - 1][key]) * (ms - t0) / (t1 - t0 || 1);
    }
    return null;
  };
  if (ms <= lastObs) { const o = interp(d.observed, "v"); if (o != null) return o; }
  const p = interp(d.predicted, "v");
  return p == null ? null : p + (d.latest.residual ?? 0);   // forecast = tide table + today's offset
}

function renderDepth(cape, astoria) {
  const body = document.querySelector("#card-depth .card-body");
  loadDepthGrid().then(G => {
    if (!G) { body.innerHTML = `<div class="banner error">Unavailable: depth grid missing</div>`; return; }
    G.cape = cape; G.astoria = astoria;
    // Hourly frames from 6 h ago to 36 h ahead (tide data covers this range).
    const hourNow = Math.floor(Date.now() / 3600e3) * 3600e3;
    G.times = []; for (let h = -6; h <= 36; h++) G.times.push(hourNow + h * 3600e3);
    G.nowIdx = 6;
    if (G.frame == null || G.frame >= G.times.length) G.frame = G.nowIdx;
    let draft = 3;
    try { draft = Number(localStorage.getItem("cm_draft_ft")) || 3; } catch (e) { /* storage blocked: use default */ }
    G.draft = draft;
    body.innerHTML = `
      <canvas class="curmap" id="depthmap"></canvas>
      <div class="curtime" id="depthtime"></div>
      <div class="curctl">
        <button id="depthnow">Now</button>
        <input type="range" id="depthslider" min="0" max="${G.times.length - 1}" step="1" value="${G.frame}">
      </div>
      <div class="depthctl">My boat needs <input type="number" id="draft" min="0" max="30" step="0.5" value="${draft}"> ft
        <span class="muted small">(shallower water turns red)</span></div>
      <div class="legend">
        <span><i style="background:#c8a96a"></i>dry</span><span><i style="background:#e53935"></i>too shallow</span>
        <span><i style="background:#ffd54f"></i>&lt;6 ft</span><span><i style="background:#4dd0e1"></i>6–15</span>
        <span><i style="background:#1e88e5"></i>15–30</span><span><i style="background:#0d3c78"></i>30+ ft</span></div>
      <div class="small" id="depthinfo" style="margin-top:6px">Tap the map for depth at a spot.</div>
      <p class="muted small">NOAA BlueTopo survey compilation (${esc(G.meta.tiles[0]?.delivered?.slice(0, 10) ?? "")}), 50 m squares,
        showing the <b>shallowest</b> point in each square. Tide from the Cape D &amp; Astoria gauges. Sandbars at the mouth move, so this is
        not for navigation. Use your sounder and the chart.</p>`;
    const slider = document.getElementById("depthslider");
    slider.addEventListener("input", () => { G.frame = Number(slider.value); drawDepth(); });
    document.getElementById("depthnow").addEventListener("click", () => { G.frame = G.nowIdx; slider.value = G.frame; drawDepth(); });
    document.getElementById("draft").addEventListener("input", e => {
      G.draft = Number(e.target.value) || 0;
      try { localStorage.setItem("cm_draft_ft", String(G.draft)); } catch (err) { /* ignore */ }
      drawDepth();
    });
    document.getElementById("depthmap").addEventListener("click", ev => depthTap(ev));
    drawDepth();
  });
}

/* Tide (ft above MLLW) at longitude lon: blend Cape D (west) and Astoria (east) linearly. */
function tideBlend(ms, lon) {
  const W = -124.0463, E = -123.7683;
  const a = tideAt(DEPTH.cape, ms), b = tideAt(DEPTH.astoria, ms);
  if (a == null && b == null) return null;
  if (a == null) return b;
  if (b == null) return a;
  const f = Math.min(1, Math.max(0, (lon - W) / (E - W)));
  return a + (b - a) * f;
}

function depthColor(ft, draft) {
  if (ft <= 0) return [200, 169, 106];          // dry sand
  if (ft < draft) return [229, 57, 53];         // too shallow for this boat
  if (ft < 6) return [255, 213, 79];
  if (ft < 15) return [77, 208, 225];
  if (ft < 30) return [30, 136, 229];
  return [13, 60, 120];
}

function drawDepth() {
  const G = DEPTH, g = G.grid;
  const canvas = document.getElementById("depthmap");
  if (!canvas) return;
  const ms = G.times[G.frame];
  // Tide for each grid column (longitude), computed once per frame.
  const colTide = new Float32Array(g.nx);
  for (let c = 0; c < g.nx; c++) colTide[c] = tideBlend(ms, g.west + (c + 0.5) * g.dlon) ?? NaN;
  // Paint the 617×379 grid into an offscreen image, then scale it to the screen smoothly.
  const off = document.createElement("canvas"); off.width = g.nx; off.height = g.ny;
  const octx = off.getContext("2d"); const img = octx.createImageData(g.nx, g.ny);
  for (let r = 0; r < g.ny; r++) for (let c = 0; c < g.nx; c++) {
    const i = r * g.nx + c, base = G.depthFt[i];
    if (Number.isNaN(base)) continue;                         // land stays transparent
    const [R, Gc, B] = depthColor(base + (Number.isNaN(colTide[c]) ? 0 : colTide[c]), G.draft);
    img.data[i * 4] = R; img.data[i * 4 + 1] = Gc; img.data[i * 4 + 2] = B; img.data[i * 4 + 3] = 255;
  }
  octx.putImageData(img, 0, 0);
  const cssW = canvas.clientWidth || 340, dpr = window.devicePixelRatio || 1, cssH = cssW * g.ny / g.nx;
  canvas.style.height = cssH + "px"; canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#0b1620"; ctx.fillRect(0, 0, cssW, cssH);
  ctx.imageSmoothingEnabled = false;                          // crisp squares: depth classes shouldn't blur
  ctx.drawImage(off, 0, 0, cssW, cssH);
  ctx.font = "11px system-ui, sans-serif"; ctx.fillStyle = "#e8f0f5";
  for (const [name, lat, lon] of LANDMARKS) {
    const x = (lon - g.west) / g.dlon * (cssW / g.nx), y = (g.north - lat) / g.dlat * (cssH / g.ny);
    ctx.beginPath(); ctx.arc(x, y, 2.5, 0, 2 * Math.PI); ctx.fill(); ctx.fillText(name, x + 4, y - 4);
  }
  const tw = tideBlend(ms, -124.0463), te = tideBlend(ms, -123.7683);
  const rel = G.frame === G.nowIdx ? " (now)" : "";
  document.getElementById("depthtime").textContent =
    `${fmtDayTime(new Date(ms).toISOString())}${rel} · tide ${tw != null ? tw.toFixed(1) : "?"} ft at Cape D, ${te != null ? te.toFixed(1) : "?"} ft at Astoria`;
}

function depthTap(ev) {
  const G = DEPTH, g = G.grid, canvas = document.getElementById("depthmap");
  const rect = canvas.getBoundingClientRect();
  const c = Math.floor((ev.clientX - rect.left) / rect.width * g.nx), r = Math.floor((ev.clientY - rect.top) / rect.height * g.ny);
  const info = document.getElementById("depthinfo");
  const base = (c >= 0 && r >= 0 && c < g.nx && r < g.ny) ? G.depthFt[r * g.nx + c] : NaN;
  if (Number.isNaN(base)) { info.textContent = "No depth data there (land or outside the survey)."; return; }
  const tide = tideBlend(G.times[G.frame], g.west + (c + 0.5) * g.dlon) ?? 0;
  const now = base + tide;
  info.innerHTML = `<b>${now <= 0 ? "Dry" : now.toFixed(1) + " ft"}</b> of water · charted ${base.toFixed(1)} ft below MLLW + tide ${tide.toFixed(1)} ft`;
}
window.addEventListener("resize", () => { if (DEPTH && DEPTH.times) drawDepth(); });

// ---------- Fish card (sources: fish_buoy10_odfw, fish_bonneville_dart) ---------

/* Weekly Buoy 10 bars: catch per angler trip, Chinook (bottom) + coho (top), with trips as a faint line. */
function b10WeekChart(weeks) {
  if (!weeks || !weeks.length) return "";
  const W = 340, H = 130, PAD_L = 26, PAD_B = 18, PAD_T = 8;
  const rate = w => ({ c: w.chinook_kept / Math.max(1, w.trips), o: w.coho_kept / Math.max(1, w.trips) });
  const maxR = Math.max(0.5, ...weeks.map(w => rate(w).c + rate(w).o));
  const maxT = Math.max(1, ...weeks.map(w => w.trips));
  const bw = (W - PAD_L) / weeks.length;
  const y = v => PAD_T + (1 - v / maxR) * (H - PAD_T - PAD_B);
  let bars = "", trips = "", labels = "";
  weeks.forEach((w, i) => {
    const r = rate(w), x = PAD_L + i * bw + bw * 0.15, bwid = bw * 0.7;
    bars += `<rect x="${x}" y="${y(r.c)}" width="${bwid}" height="${y(0) - y(r.c)}" fill="#e57373"/>` +
            `<rect x="${x}" y="${y(r.c + r.o)}" width="${bwid}" height="${y(r.c) - y(r.c + r.o)}" fill="#64b5f6"/>`;
    const ty = PAD_T + (1 - w.trips / maxT) * (H - PAD_T - PAD_B);
    trips += `${i ? "L" : "M"}${(x + bwid / 2).toFixed(1)},${ty.toFixed(1)}`;
    if (i % 2 === 0) labels += `<text x="${x + bwid / 2}" y="${H - 4}" fill="#8aa1b1" font-size="9" text-anchor="middle">${new Date(w.start + "T12:00:00Z").toLocaleDateString("en-US", { month: "numeric", day: "numeric" })}</text>`;
  });
  let grid = "";
  for (let v = 0; v <= maxR + 1e-9; v += 0.25) {
    grid += `<line x1="${PAD_L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="#1f3343"/><text x="${PAD_L - 3}" y="${y(v) + 3}" fill="#8aa1b1" font-size="9" text-anchor="end">${v.toFixed(2)}</text>`;
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Buoy 10 weekly catch per angler">${grid}${bars}
    <path d="${trips}" fill="none" stroke="#e8f0f5" stroke-width="1" opacity="0.45" stroke-dasharray="3 2"/>${labels}</svg>
    <div class="legend"><span><i style="background:#e57373"></i>Chinook/angler</span><span><i style="background:#64b5f6"></i>coho/angler</span>
      <span class="muted">- - angler trips (relative)</span></div>`;
}

/* Bonneville daily counts: Chinook (adults), coho, steelhead lines. */
function bonChart(days) {
  if (!days || days.length < 2) return "";
  const W = 340, H = 110, PAD_L = 34, PAD_B = 18, PAD_T = 6;
  const series = [["chinook", "#e57373"], ["coho", "#64b5f6"], ["steelhead", "#81c784"]];
  const maxV = Math.max(10, ...days.flatMap(d => series.map(([k]) => d[k] || 0)));
  const x = i => PAD_L + i / (days.length - 1) * (W - PAD_L);
  const y = v => PAD_T + (1 - v / maxV) * (H - PAD_T - PAD_B);
  const paths = series.map(([k, col]) => `<path d="${days.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d[k] || 0).toFixed(1)}`).join("")}" fill="none" stroke="${col}" stroke-width="1.8"/>`).join("");
  const labels = [0, Math.floor(days.length / 2), days.length - 1].map((i, j) =>
    `<text x="${x(i)}" y="${H - 4}" fill="#8aa1b1" font-size="9" text-anchor="${["start", "middle", "end"][j]}">${new Date(days[i].date + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric" })}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Bonneville daily counts">
    <line x1="${PAD_L}" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="#1f3343"/>
    <text x="${PAD_L - 3}" y="${y(maxV) + 6}" fill="#8aa1b1" font-size="9" text-anchor="end">${Math.round(maxV)}</text>${paths}${labels}</svg>
    <div class="legend"><span><i style="background:#e57373"></i>Chinook</span><span><i style="background:#64b5f6"></i>coho</span><span><i style="background:#81c784"></i>steelhead</span></div>`;
}

function renderFish(b10, bon) {
  const body = document.querySelector("#card-fish .card-body");
  let html = `<div class="sub">Buoy 10 · catch estimates · Oregon only</div>`;
  if (b10 && b10.data) {
    const S = b10.data.season;
    const bank = S.bank || { trips: 0, chinook_kept: 0, coho_kept: 0, steelhead_kept: 0, chinook_released: 0, coho_released: 0 };   // Clatsop Spit bank anglers
    const trips = S.trips + bank.trips, chinook = S.chinook_kept + bank.chinook_kept, coho = S.coho_kept + bank.coho_kept;          // boats + bank
    const rel = S.released || { chinook: 0, coho: 0 };                                                                             // fish let go from boats
    html += `${statusBanner(b10)}
      <div class="small"><b>${S.year}</b> · ${esc(S.status)} · ${new Date(S.first_day + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric" })}–${new Date(S.last_day + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric" })}</div>
      <div class="fishstats">
        <div><b>${trips.toLocaleString()}</b><span>angler trips</span></div>
        <div><b>${chinook.toLocaleString()}</b><span>Chinook kept</span></div>
        <div><b>${coho.toLocaleString()}</b><span>coho kept</span></div>
        <div><b>${((chinook + coho + S.steelhead_kept + bank.steelhead_kept) / Math.max(1, trips)).toFixed(2)}</b><span>kept / angler</span></div></div>
      <div class="small muted">${S.bank ? `Boats plus Clatsop Spit bank anglers (bank: ${bank.trips.toLocaleString()} trips, ${bank.chinook_kept.toLocaleString()} Chinook, ${bank.coho_kept.toLocaleString()} coho).` : "Boats only: this report has no bank-angler line."}
        Released: ${(rel.chinook + bank.chinook_released).toLocaleString()} Chinook, ${(rel.coho + bank.coho_released).toLocaleString()} coho. The chart below is boats only.</div>
      ${b10WeekChart(b10.data.weeks)}`;
    if (S.status === "in season") {
      const last = b10.data.days.filter(d => d.trips > 0).slice(-5).reverse();
      html += `<table class="events">${last.map(d => `<tr><td>${new Date(d.date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric" })}</td>
        <td class="r">${d.trips} trips</td><td class="r">${d.chinook_kept} Ch</td><td class="r">${d.coho_kept} Co</td><td class="r">${d.total_per_angler}/angler</td></tr>`).join("")}</table>`;
    }
    html += `<p class="muted small">ODFW's estimates for the Oregon side, fishery-wide (no location detail). Washington's numbers
      aren't included: WDFW's site doesn't allow automated access. <a href="${esc(b10.data.source_url)}" style="color:var(--accent)">ODFW report (PDF)</a></p>`;
  } else {
    html += statusBanner(b10) || `<div class="banner error">Unavailable: no ODFW Buoy 10 data</div>`;
  }

  html += `<div class="sub">Bonneville Dam counts · last ${bon && bon.data ? bon.data.days.length : 45} days</div>`;
  if (bon && bon.data) {
    const C = bon.data.compare;
    const cmp = (label, c) => {
      const diff = c.last_year ? Math.round(100 * (c.this_year - c.last_year) / c.last_year) : null;
      return `<div><b>${c.this_year.toLocaleString()}</b><span>${label}${diff == null ? "" : ` · <span class="${diff >= 0 ? "up" : "down"}">${diff >= 0 ? "+" : ""}${diff}%</span>`}</span></div>`;
    };
    html += `${statusBanner(bon)}
      <div class="fishstats">${cmp("Chinook", C.chinook)}${cmp("jacks", C.chinook_jack)}${cmp("coho", C.coho)}${cmp("steelhead", C.steelhead)}</div>
      ${bonChart(bon.data.days)}
      <p class="muted small">Totals over the same ${bon.data.compare_window_days} days; % vs the same dates last year. Newest count
        ${new Date(bon.data.newest_date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}.
        Nov–Mar counts come from video and post a few days late. Bonneville is ~140 river miles up, so fish pass the mouth days to weeks earlier.</p>`;
  } else {
    html += statusBanner(bon) || `<div class="banner error">Unavailable: no Bonneville counts</div>`;
  }
  body.innerHTML = html;
}

// ---------- Field log (Stage 7): quick notes → Chris's private Google Sheet --------
// Entries go to a Google Apps Script web app (tools/apps_script/Code.gs) attached to
// the "Columbia Mouth field log" sheet. Its URL and secret key are typed once into
// Log settings and kept ONLY in this phone's browser storage (never in the public repo).
// Each entry includes a snapshot of what the app showed at that time and GPS spot,
// so we can grade the app against reality later. Unsent entries wait in a local
// queue and retry automatically.

const APP_VERSION = "stage7-4";
let LATEST = {};                         // newest loaded data from every source (set in refresh())
const LOG = { wind: null, windFrom: "", chop: "", counts: { chinook_kept: 0, chinook_released: 0, coho_kept: 0, coho_released: 0 }, built: false };

function store(key, value) {             // browser storage can be blocked: never let that break the app
  try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (e) { return null; }
  return value;
}
function logSettings() {
  return { url: (store("cm_log_url") || "").trim(), key: (store("cm_log_key") || "").trim() };
}

function renderLogForm() {
  if (LOG.built) return;                 // build once; keeps what you've tapped if you switch tabs
  LOG.built = true;
  const chips = (id, items) => `<div class="chips" id="${id}">${items.map(v => `<button class="chip" data-v="${v}">${v}</button>`).join("")}</div>`;
  const counter = (k, label) => `<div class="counter"><span>${label}</span><span>
      <button data-k="${k}" data-d="-1">−</button> <b id="cnt-${k}">0</b> <button data-k="${k}" data-d="1">+</button></span></div>`;
  document.getElementById("log-form").innerHTML = `
    <div class="lbl">Wind you're feeling (kt)</div>
    ${chips("chips-wind", ["0", "5", "10", "15", "20", "25", "30+"])}
    <div class="lbl">Wind from</div>
    ${chips("chips-dir", ["N", "NE", "E", "SE", "S", "SW", "W", "NW"])}
    <div class="lbl">Chop / seas</div>
    ${chips("chips-chop", ["Flat", "Light chop", "Moderate", "Rough", "Dangerous"])}
    <div class="lbl">Catch (this entry)</div>
    <div class="counters">${counter("chinook_kept", "Chinook kept")}${counter("chinook_released", "Chinook rel.")}
      ${counter("coho_kept", "Coho kept")}${counter("coho_released", "Coho rel.")}</div>
    <div class="lbl">Other catch</div><input class="txt" id="log-other" placeholder="e.g. 1 sturgeon released">
    <div class="lbl">Notes</div><textarea class="txt" id="log-notes" placeholder="Where, gear, depth, what the water was doing…"></textarea>
    <label class="small" style="display:block;margin-top:8px"><input type="checkbox" id="log-gps" checked> Include my GPS location</label>
    <div style="margin-top:10px"><button class="btn primary" id="log-submit">Save entry</button></div>
    <div class="logmsg" id="log-msg"></div>`;

  // One-tap choices (tap again to clear).
  const wire = (id, field) => document.getElementById(id).addEventListener("click", ev => {
    const b = ev.target.closest(".chip"); if (!b) return;
    const was = b.classList.contains("on");
    document.querySelectorAll(`#${id} .chip`).forEach(c => c.classList.remove("on"));
    if (!was) b.classList.add("on");
    LOG[field] = was ? (field === "wind" ? null : "") : b.dataset.v;
  });
  wire("chips-wind", "wind"); wire("chips-dir", "windFrom"); wire("chips-chop", "chop");
  document.querySelector("#log-form .counters").addEventListener("click", ev => {
    const b = ev.target.closest("button[data-k]"); if (!b) return;
    const k = b.dataset.k;
    LOG.counts[k] = Math.max(0, LOG.counts[k] + Number(b.dataset.d));
    document.getElementById(`cnt-${k}`).textContent = LOG.counts[k];
  });
  document.getElementById("log-submit").addEventListener("click", submitLog);

  // Settings box: prefill, save, test.
  const s = logSettings();
  document.getElementById("log-url").value = s.url;
  document.getElementById("log-key").value = s.key;
  if (!s.url || !s.key) document.getElementById("log-settings-box").open = true;
  document.getElementById("log-save-settings").addEventListener("click", async () => {
    store("cm_log_url", document.getElementById("log-url").value.trim());
    store("cm_log_key", document.getElementById("log-key").value.trim());
    const msg = document.getElementById("log-settings-msg");
    msg.textContent = "Testing…";
    const r = await loadRecentLog();
    msg.innerHTML = r.ok ? `<span class="up">Connected ✓</span> (${r.entries.length} entries in the sheet)` :
      `<span class="down">Not working:</span> ${esc(r.error)}`;
  });
}

/* Where am I? Resolves to null if GPS is off/denied/slow. Never blocks saving. */
function getPosition() {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(p => resolve(p.coords), () => resolve(null),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  });
}

/* What the app was showing for this place and time, compact. Each part is optional. */
function buildSnapshot(lat, lon) {
  const now = Date.now(), snap = { t: new Date(now).toISOString() };
  const L = LATEST;
  try {
    if (L.wind && L.wind.data) snap.wind_live = L.wind.data.stations.filter(s => s.latest).map(s =>
      ({ id: s.id, kt: s.latest.speed_kt, g: s.latest.gust_kt, from: s.latest.dir_from, t: s.latest.t }));
    if (L.windfc && L.windfc.data) {
      const h = Math.floor(now / 3600e3) * 3600e3;
      snap.wind_fc = L.windfc.data.points.map(p => { const x = p.hourly.find(q => new Date(q.t).getTime() === h);
        return x ? { id: p.id, kt: x.speed_kt, g: x.gust_kt, from: x.dir_from } : { id: p.id }; });
      snap.wind_fc_issued = L.windfc.data.points[0]?.updated;
    }
    if (L.uscg && L.uscg.data) { const u = L.uscg.data.latest; snap.uscg = { t: u.t, restricted: u.restricted, areas: u.areas }; }
    if (L.barfc && L.barfc.data) snap.bar_fc = { issued: L.barfc.data.issued, general: L.barfc.data.general_seas,
      next_ebb: L.barfc.data.ebbs.find(e => e.t && new Date(e.t) > now - 3 * 3600e3) || null };
    if (L.buoys && L.buoys.data) snap.buoys = L.buoys.data.buoys.filter(b => b.latest).map(b =>
      ({ id: b.id, ft: b.latest.wave_ft, s: b.latest.dom_period_s, swell: b.spectral?.swell_ft, chop: b.spectral?.windwave_ft, t: b.latest.t }));
    if (L.tides && L.tides.data) snap.tide_astoria = L.tides.data.latest;
    if (L.cape && L.cape.data) snap.tide_cape = L.cape.data.latest;
    if (L.pw && L.pw.data) snap.flow = { net: L.pw.data.net_flow, now: L.pw.data.latest };
    if (L.mott && L.mott.data) snap.water_temp_mott = L.mott.data.latest;      // measured river temp (Mott Basin)
    if (L.wxnow && L.wxnow.data) { const w = L.wxnow.data.latest;               // air weather at Astoria airport
      snap.weather = { t: w.t, text: w.text, temp_f: w.temp_f, humidity_pct: w.humidity_pct, pressure_hpa: w.pressure_hpa,
                       pressure_change_3h_hpa: w.pressure_change_3h_hpa, pressure_trend: w.pressure_trend, visibility_mi: w.visibility_mi }; }
    if (L.sm && L.sm.data) {                                                    // moon + daylight state at the moment of the entry
      const date = new Date(now).toLocaleDateString("en-CA", { timeZone: TZ }), D = L.sm.data.days.find(d => d.date === date);
      if (D) snap.sun_moon = { moon_phase: D.moon_phase, moon_pct_lit: D.moon_pct_lit, daylight: isDaytime(now, L.sm),
        solunar: (D.solunar.find(p => now >= Date.parse(p.start) && now < Date.parse(p.end)) || {}).kind || null };
    }
    if (L.uv && L.uv.data) snap.uv_index = L.uv.data.uv_index;
    if (L.buoys && L.buoys.data) snap.water_temp_buoys = L.buoys.data.buoys.filter(b => b.latest && b.latest.water_temp_f != null)
      .map(b => ({ id: b.id, f: b.latest.water_temp_f }));
    if (lat != null && L.currents && L.currents.data) {
      const d = L.currents.data, g = d.grid;
      const ix = Math.floor((lon - g.west) / g.dlon), iy = Math.floor((lat - g.south) / g.dlat);
      const k = d.cells.ix.findIndex((x, i) => x === ix && d.cells.iy[i] === iy);
      let fi = 0; d.frames.forEach((f, i) => { if (Math.abs(new Date(f.t) - now) < Math.abs(new Date(d.frames[fi].t) - now)) fi = i; });
      if (k >= 0) {
        const f = d.frames[fi], a = d.cells.seaward_deg[k] * Math.PI / 180;
        snap.current_model = { cycle: d.cycle, frame_t: f.t, kt: +(Math.hypot(f.u[k], f.v[k]) / 51.444).toFixed(2),
          toward_deg: Math.round((Math.atan2(f.u[k], f.v[k]) * 180 / Math.PI + 360) % 360),
          along_kt: +((f.u[k] * Math.sin(a) + f.v[k] * Math.cos(a)) / 51.444).toFixed(2) };   // + ebb, − flood
      }
    }
    if (lat != null && DEPTH && DEPTH.grid) {
      const g = DEPTH.grid, c = Math.floor((lon - g.west) / g.dlon), r = Math.floor((g.north - lat) / g.dlat);
      if (c >= 0 && r >= 0 && c < g.nx && r < g.ny && !Number.isNaN(DEPTH.depthFt[r * g.nx + c])) {
        const tide = tideBlend(now, lon);
        snap.depth = { charted_ft: +DEPTH.depthFt[r * g.nx + c].toFixed(1), tide_ft: tide == null ? null : +tide.toFixed(2) };
      }
    }
  } catch (e) { snap.error = String(e); }   // a snapshot problem must never stop the entry from saving
  return snap;
}

async function submitLog() {
  const btn = document.getElementById("log-submit"), msg = document.getElementById("log-msg");
  btn.disabled = true; msg.textContent = "Getting location…";
  const coords = document.getElementById("log-gps").checked ? await getPosition() : null;
  const lat = coords ? +coords.latitude.toFixed(5) : null, lon = coords ? +coords.longitude.toFixed(5) : null;
  const entry = {
    logged_at: new Date().toLocaleString("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }),
    lat, lon, gps_accuracy_m: coords ? Math.round(coords.accuracy) : "",
    wind_felt_kt: LOG.wind == null ? "" : LOG.wind === "30+" ? 30 : Number(LOG.wind),
    wind_from: LOG.windFrom, chop: LOG.chop, ...LOG.counts,
    other_catch: document.getElementById("log-other").value.trim(),
    notes: document.getElementById("log-notes").value.trim(),
    app_snapshot: buildSnapshot(lat, lon), app_version: APP_VERSION,
  };
  // Queue first, then try to send everything queued: nothing is lost if the send fails.
  const q = JSON.parse(store("cm_log_queue") || "[]"); q.push(entry); store("cm_log_queue", JSON.stringify(q));
  msg.textContent = "Sending…";
  const r = await flushLogQueue();
  msg.innerHTML = r.sent > 0 && r.left === 0 ? `<span class="up">Saved to your sheet ✓</span>` :
    `<span class="down">Saved on this phone, not sent yet</span> (${r.left} waiting): ${esc(r.error || "")}. It'll retry automatically.`;
  btn.disabled = false;
  if (r.sent > 0) {                      // clear the form for the next entry
    LOG.built = false; LOG.wind = null; LOG.windFrom = ""; LOG.chop = "";
    for (const k in LOG.counts) LOG.counts[k] = 0;
    renderLogForm();
    document.getElementById("log-msg").innerHTML = msg.innerHTML;
    loadRecentLog();
  }
}

/* Send queued entries oldest first. Stops at the first failure (keeps order). */
async function flushLogQueue() {
  const s = logSettings();
  let q = JSON.parse(store("cm_log_queue") || "[]"), sent = 0, error = "";
  if (!q.length) return { sent, left: 0 };
  if (!s.url || !s.key) return { sent, left: q.length, error: "log settings not filled in" };
  while (q.length) {
    try {
      // text/plain body = a "simple" request, so the browser doesn't need a CORS preflight that Apps Script can't answer.
      const res = await fetch(s.url, { method: "POST", body: JSON.stringify({ key: s.key, entry: q[0] }) });
      const out = await res.json();
      if (!out.ok) { error = out.error || "rejected"; break; }
      q.shift(); sent++; store("cm_log_queue", JSON.stringify(q));
    } catch (e) { error = "no connection to the sheet"; break; }
  }
  return { sent, left: q.length, error };
}

async function loadRecentLog() {
  const s = logSettings(), box = document.getElementById("log-recent");
  const waiting = JSON.parse(store("cm_log_queue") || "[]").length;
  if (!s.url || !s.key) { box.textContent = "Fill in Log settings below to connect your sheet."; return { ok: false, error: "settings empty" }; }
  try {
    const res = await fetch(`${s.url}?key=${encodeURIComponent(s.key)}&n=10`);
    const out = await res.json();
    if (!out.ok) { box.textContent = `Sheet said: ${out.error}`; return out; }
    box.innerHTML = (waiting ? `<div class="down">${waiting} entr${waiting === 1 ? "y" : "ies"} waiting to send</div>` : "") +
      (out.entries.length ? out.entries.map(e => `<div class="logrow"><b>${esc(e.logged_at)}</b> ·
        ${e.wind_felt_kt !== "" ? esc(e.wind_felt_kt) + " kt " + esc(e.wind_from) : ""} ${esc(e.chop)}
        ${["chinook_kept", "coho_kept"].some(k => Number(e[k]) > 0) ? ` · kept ${esc(e.chinook_kept || 0)} Ch / ${esc(e.coho_kept || 0)} Co` : ""}
        ${e.notes ? `<div class="muted">${esc(e.notes)}</div>` : ""}</div>`).join("") : "No entries yet.");
    return out;
  } catch (e) {
    box.textContent = "Couldn't reach the sheet (no signal, or the URL is wrong).";
    return { ok: false, error: "couldn't reach the sheet" };
  }
}

// ---------- Hammond tide table card (source: tides_hammond, predictions only) ----

function renderHammond(env) {
  const body = document.querySelector("#card-hammond .card-body");
  if (!env || !env.data) {
    body.innerHTML = statusBanner(env) || `<div class="banner error">Unavailable: no Hammond predictions yet</div>`;
    return;
  }
  const d = env.data, N = d.now;
  const arrow = { rising: "▲ flooding (rising)", falling: "▼ ebbing (falling)", steady: "● near turn" }[N.trend] || "";
  const rows = d.next_events.slice(0, 4).map(e =>
    `<tr><td>${e.type === "H" ? "High" : "Low"}</td><td>${fmtDayTime(e.t)}</td><td class="r">${e.level.toFixed(1)} ft</td></tr>`
  ).join("");
  body.innerHTML = `
    ${statusBanner(env)}
    <div><span class="big">${N.level.toFixed(1)}<span class="unit"> ft</span></span>
         <span class="trend">${arrow}</span></div>
    <div class="muted small">Predicted now · no live gauge at Hammond. Compare with Astoria's "vs table" number.</div>
    <table class="events">${rows}</table>`;
}

// ---------- River flow card (sources: flow_port_westward, flow_bonneville) -------

/* 221000 → "221k cfs" */
function kcfs(cfs) {
  return `${Math.round(cfs / 1000).toLocaleString()}k cfs`;
}

function renderFlow(pw, bon) {
  const body = document.querySelector("#card-flow .card-body");
  let html = "";

  // --- Port Westward (USGS) ---
  if (pw && pw.data) {
    const d = pw.data, L = d.latest;
    const dir = L.direction === "upstream" ? "▲ running UPSTREAM (flood tide)" : "▼ downstream";
    html += `
      ${statusBanner(pw)}
      <div class="kv"><b>Net river flow (tide averaged out)</b></div>
      <div><span class="big">${d.net_flow ? kcfs(d.net_flow.cfs).replace(" cfs", "") : "—"}<span class="unit"> cfs</span></span></div>
      <div class="row">
        <div class="kv"><b>Flow right now (with tide)</b>${kcfs(L.cfs)} ${dir}<br><span class="muted small">${fmtTime(L.t)} (${ago(L.t)})</span></div>
        <div class="kv"><b>USGS official net flow</b>${d.tidally_filtered ? `${kcfs(d.tidally_filtered.cfs)}<br><span class="muted small">as of ${fmtDayTime(d.tidally_filtered.t)}</span>` : "—"}</div>
        <div class="kv"><b>Turbidity (cloudiness)</b>${d.turbidity ? `${d.turbidity.fnu} FNU` : "—"}</div>
      </div>
      ${flowChart(d.flow_series)}
      <p class="muted small">USGS gauge ${esc(d.station.id)} at Port Westward (river mile ${d.station.river_mile}). Readings post 1–3 h late.</p>`;
  } else {
    html += statusBanner(pw) || `<div class="banner error">Unavailable: no Port Westward flow yet</div>`;
  }

  // --- Bonneville Dam (DART) ---
  if (bon && bon.data) {
    const B = bon.data.latest;
    const chg = B.change_3day_cfs == null ? "" :
      ` · ${B.change_3day_cfs >= 0 ? "▲" : "▼"} ${kcfs(Math.abs(B.change_3day_cfs))} vs 3 days earlier`;
    html += `${statusBanner(bon)}
      <div class="kv" style="margin-top:10px"><b>Bonneville Dam release (daily avg, reaches mouth in ~1–2 days)</b>
      ${kcfs(B.cfs)} on ${new Date(B.date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}${chg}</div>`;
  } else {
    html += statusBanner(bon) || `<div class="banner error">Unavailable: no Bonneville data yet</div>`;
  }
  body.innerHTML = html;
}

/* Flow chart for the last ~30 h. A zero line is drawn if the flow ever reverses. */
function flowChart(points) {
  if (!points || points.length < 2) return "";
  const W = 340, H = 110, PAD_L = 34, PAD_B = 18, PAD_T = 6;
  const pts = points.map(p => [new Date(p.t).getTime(), p.v / 1000]);       // kcfs
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
  const vals = pts.map(p => p[1]);
  // Round the vertical range outward to 50k steps; always include 0 if the flow goes near it.
  let vMin = Math.floor(Math.min(...vals) / 50) * 50, vMax = Math.ceil(Math.max(...vals) / 50) * 50;
  if (vMin > 0 && vMin < 60) vMin = 0;
  const x = t => PAD_L + (t - t0) / (t1 - t0 || 1) * (W - PAD_L);
  const y = v => PAD_T + (vMax - v) / (vMax - vMin || 1) * (H - PAD_T - PAD_B);
  const path = pts.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("");
  let grid = "";
  const step = (vMax - vMin) > 300 ? 100 : 50;                               // k cfs between grid lines
  for (let v = vMin; v <= vMax; v += step) {
    grid += `<line x1="${PAD_L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="${v === 0 ? "#8aa1b1" : "#1f3343"}"/>` +
            `<text x="${PAD_L - 4}" y="${y(v) + 3}" fill="#8aa1b1" font-size="9" text-anchor="end">${v}k</text>`;
  }
  let ticks = "";
  for (let t = Math.ceil(t0 / 3600e3) * 3600e3; t <= t1; t += 3600e3) {
    const hr = Number(new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hour12: false }));
    if (hr % 6 !== 0) continue;
    ticks += `<text x="${x(t)}" y="${H - 4}" fill="#8aa1b1" font-size="9" text-anchor="middle">${new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric" })}</text>`;
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="River flow chart">
    ${grid}${ticks}<path d="${path}" fill="none" stroke="#4fc3f7" stroke-width="2"/></svg>
    <div class="muted small">Flow at Port Westward, last 30 h (swings with the tide)</div>`;
}

// ---------- Weather card (now, forecast, UV, sun & moon) ---------------------------
// Sources: weather_now_kast (Astoria airport observations), weather_forecast_nws (hourly grid +
// text forecast for Warrenton/Hammond), uv_epa (EPA/NOAA UV forecast), sun_moon (calculated).
// Wind isn't repeated here: the two wind cards above cover it, on the water.

/* Pick a weather emoji from NWS wording (or sky cover %), day or night. */
function wxEmoji(text, skyPct, isDay) {
  const t = (text || "").toLowerCase();
  if (t.includes("thunder")) return "⛈️";
  if (t.includes("snow")) return "❄️";
  if (t.includes("shower")) return isDay ? "🌦️" : "🌧️";
  if (t.includes("rain") || t.includes("drizzle")) return "🌧️";
  if (t.includes("fog") || t.includes("mist") || t.includes("haze")) return "🌫️";
  if (t.includes("overcast") || t.includes("cloudy") && !t.includes("partly") && !t.includes("mostly sunny")) return "☁️";
  if (t.includes("partly") || t.includes("mostly sunny") || t.includes("few clouds")) return isDay ? "⛅" : "☁️";
  if (t.includes("sunny") || t.includes("clear") || t.includes("fair")) return isDay ? "☀️" : "🌙";
  if (skyPct == null) return "";
  return skyPct < 25 ? (isDay ? "☀️" : "🌙") : skyPct < 60 ? (isDay ? "⛅" : "☁️") : "☁️";
}
const MOON_EMOJI = { "New moon": "🌑", "Waxing crescent": "🌒", "First quarter": "🌓", "Waxing gibbous": "🌔",
                     "Full moon": "🌕", "Waning gibbous": "🌖", "Last quarter": "🌗", "Waning crescent": "🌘" };

/* Is time t (ms) between sunrise and sunset, using the sun_moon day table? Unknown → daytime 7–17. */
function isDaytime(t, sm) {
  if (sm && sm.data) {
    const date = new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });          // YYYY-MM-DD Pacific
    const day = sm.data.days.find(d => d.date === date);
    if (day && day.sunrise && day.sunset) return t >= Date.parse(day.sunrise) && t < Date.parse(day.sunset);
  }
  const hr = Number(new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hour12: false }));
  return hr >= 7 && hr < 17;
}

function pressureSpark(series) {                    // last ~26 h of the barometer (hPa)
  if (!series || series.length < 2) return "";
  const W = 120, H = 30;
  const pts = series.map(p => [Date.parse(p.t), p.hpa]);
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1]));
  const x = t => (t - t0) / (t1 - t0 || 1) * W, y = v => H - 3 - (v - lo) / (hi - lo || 1) * (H - 6);
  const d = pts.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-label="barometer, last 24 hours">
    <path d="${d}" fill="none" stroke="#4fc3f7" stroke-width="2"/></svg>`;
}

function hhmm(iso) { return iso ? fmtTime(iso) : "—"; }

function renderWeather(now, fc, uv, sm) {
  const body = document.querySelector("#card-weather .card-body");
  let html = "";
  const nowMs = Date.now();

  // --- 1. Right now (Astoria airport) ---
  if (now && now.data) {
    const L = now.data.latest;
    const arrow = !L.pressure_trend ? "" : L.pressure_trend.startsWith("rising") ? "↑" : L.pressure_trend.startsWith("falling") ? "↓" : "→";
    const clouds = (L.clouds || []).map(c => c.base_ft ? `${c.cover} ${c.base_ft.toLocaleString()} ft` : c.cover).join(", ");
    html += `${statusBanner(now)}
      <div style="display:flex;align-items:center;gap:12px">
        <div style="font-size:2.4rem">${wxEmoji(L.text, null, isDaytime(nowMs, sm))}</div>
        <div><div class="big">${L.temp_f != null ? Math.round(L.temp_f) : "?"}<span class="unit">°F</span></div>
          <div class="small">${esc(L.text || "")}${L.feels_like_f != null && Math.abs(L.feels_like_f - L.temp_f) >= 2 ? ` · feels like ${Math.round(L.feels_like_f)}°F` : ""}</div></div>
      </div>
      <div class="row">
        <div class="kv"><b>Humidity</b>${L.humidity_pct ?? "?"}%</div>
        <div class="kv"><b>Dew point</b>${L.dewpoint_f != null ? Math.round(L.dewpoint_f) + "°F" : "?"}</div>
        <div class="kv"><b>Visibility</b>${L.visibility_mi != null ? L.visibility_mi + " mi" : "?"}</div>
        ${L.precip_last_hour_in ? `<div class="kv"><b>Rain last hour</b>${L.precip_last_hour_in}"</div>` : ""}
      </div>
      ${clouds ? `<div class="small" style="margin-top:4px">Clouds: ${esc(clouds)}</div>` : ""}
      <div class="row" style="align-items:center">
        <div class="kv"><b>Barometer</b>${L.pressure_inhg ?? "?"} inHg <span class="muted small">(${L.pressure_hpa ?? "?"} hPa)</span>
          <br><span>${arrow} ${esc(L.pressure_trend || "trend unknown")}</span>
          <span class="muted small">${L.pressure_change_3h_hpa != null ? `${signed(L.pressure_change_3h_hpa)} hPa in 3 h` : ""}${
            L.pressure_change_24h_hpa != null ? ` · ${signed(L.pressure_change_24h_hpa)} in 24 h` : ""}</span></div>
        <div>${pressureSpark(now.data.pressure_series)}<div class="muted small">last 24 h</div></div>
      </div>
      <div class="muted small">Astoria airport (KAST) · ${ago(L.t)}</div>`;
  } else {
    html += statusBanner(now) || `<div class="banner error">Unavailable: no current weather</div>`;
  }

  // --- 2. UV ---
  if (uv && uv.data) {
    const u = uv.data;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    if (u.date === today) html += `<div class="small" style="margin-top:6px">☀️ UV today: <b>${u.uv_index} (${esc(u.category)})</b>${
      u.peak_uv > 0 ? ` · peak ${u.peak_uv} around ${fmtTime(u.peak_t)}` : ""}${u.alert ? ` · <b>UV alert</b> (unusually strong for the season)` : ""}</div>`;
  }

  // --- 3. Next 48 hours, scrollable ---
  if (fc && fc.data) {
    const hrs = fc.data.hourly.filter(h => Date.parse(h.t) >= nowMs - 3600e3).slice(0, 48);
    const cells = hrs.map(h => {
      const t = Date.parse(h.t);
      const label = new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric" }).replace(" ", "").toLowerCase();
      const midnight = new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hour12: false }) === "0";
      return `<div class="hr${midnight ? " day" : ""}" title="${esc(h.weather || "")}">
        <div class="muted">${midnight ? new Date(t).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short" }) : label}</div>
        <div style="font-size:1.2rem">${wxEmoji(h.weather, h.sky_pct, isDaytime(t, sm))}</div>
        <div><b>${h.temp_f != null ? Math.round(h.temp_f) : "?"}°</b></div>
        <div class="rain">${h.rain_chance_pct != null && h.rain_chance_pct >= 10 ? h.rain_chance_pct + "%" : ""}</div></div>`;
    }).join("");
    html += `<div class="sub">Next 48 hours</div>${statusBanner(fc)}<div class="hrs">${cells}</div>
      <div class="muted small">Temperature and chance of rain each hour (scroll →). NWS Warrenton/Hammond.</div>`;
    // Plain-English forecast: first 3 periods shown, the rest folded away.
    const per = fc.data.periods;
    const row = p => `<div class="fcp"><b>${esc(p.name)}</b> ${wxEmoji(p.short, null, p.is_day)} ${esc(p.short)} · ${
      p.is_day ? "high" : "low"} ${p.temp_f}°F${p.rain_chance_pct ? ` · rain ${p.rain_chance_pct}%` : ""}
      <div class="muted small">${esc(p.detail)}</div></div>`;
    html += `<div class="sub">Forecast</div>${per.slice(0, 3).map(row).join("")}
      <details><summary>Rest of the week</summary>${per.slice(3).map(row).join("")}</details>
      <div class="muted small">NWS, updated ${ago(fc.data.updated)}</div>`;
  } else {
    html += statusBanner(fc) || `<div class="banner error">Unavailable: no forecast</div>`;
  }

  // --- 4. Sun & moon ---
  if (sm && sm.data) {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const D = sm.data.days.find(d => d.date === today) || sm.data.days[0];
    const daylight = D.sunrise && D.sunset ? (Date.parse(D.sunset) - Date.parse(D.sunrise)) / 3600e3 : null;
    const fmtDate = iso => new Date(iso).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
    const sol = D.solunar.map(p => `<span class="${p.kind === "major" ? "" : "muted"}">${p.kind === "major" ? "Major" : "Minor"} ${
      fmtTime(p.start)}–${fmtTime(p.end)} <span class="muted small">(${esc(p.why)})</span></span>`).join("<br>");
    const week = sm.data.days.map(d => `<tr><td>${new Date(d.date + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric" })}</td>
      <td>${hhmm(d.sunrise)}</td><td>${hhmm(d.sunset)}</td><td>${MOON_EMOJI[d.moon_phase] || ""} ${d.moon_pct_lit}%</td>
      <td>${hhmm(d.moonrise)}</td><td>${hhmm(d.moonset)}</td></tr>`).join("");
    html += `<div class="sub">Sun & moon today</div>
      <div class="row">
        <div class="kv"><b>First light</b>${hhmm(D.first_light)}</div>
        <div class="kv"><b>Sunrise</b>${hhmm(D.sunrise)}</div>
        <div class="kv"><b>Sunset</b>${hhmm(D.sunset)}</div>
        <div class="kv"><b>Last light</b>${hhmm(D.last_light)}</div>
        ${daylight ? `<div class="kv"><b>Daylight</b>${Math.floor(daylight)}h ${Math.round((daylight % 1) * 60)}m</div>` : ""}
      </div>
      <div class="row" style="align-items:center">
        <div style="font-size:2rem">${MOON_EMOJI[D.moon_phase] || ""}</div>
        <div class="kv"><b>Moon</b>${esc(D.moon_phase)}, ${D.moon_pct_lit}% lit</div>
        <div class="kv"><b>Moonrise</b>${hhmm(D.moonrise)}</div>
        <div class="kv"><b>Moonset</b>${hhmm(D.moonset)}</div>
      </div>
      <div class="small" style="margin-top:4px">Next new moon ${fmtDate(sm.data.next_new_moon)} · full moon ${fmtDate(sm.data.next_full_moon)}
        <span class="muted">(the biggest tide swings come a day or two after new and full moon)</span></div>
      <details><summary>Solunar periods today</summary><div class="small" style="margin-top:4px">${sol || "none"}</div>
        <p class="muted small">Solunar tables are old fishing lore: "major" = moon overhead or underfoot ±1 h, "minor" =
        moonrise/moonset ±30 min. Not proven, but they're here if you like to watch them.</p></details>
      <details><summary>Next 8 days</summary><table class="events small"><tr class="muted"><td></td><td>Sunrise</td><td>Sunset</td>
        <td>Moon</td><td>Rise</td><td>Set</td></tr>${week}</table></details>`;
  }
  body.innerHTML = html;
}

// ---------- Water temperature card ----------------------------------------------
// Measured: SATURN-04 in Mott Basin (in-river, ~1 ft down, by Tongue Point) and the ocean buoys.
// Model by depth lives on the currents card (Temp button); here we point to it and, if that
// data is already loaded, show the model's surface value at Mott Basin as a cross-check.

function tempSpark(series) {                       // 48 h line, °F, with min/max labels
  if (!series || series.length < 2) return "";
  const W = 220, H = 44;
  const pts = series.map(p => [new Date(p.t).getTime(), p.temp_f]);
  const t1 = Date.now(), t0 = t1 - 48 * 3600e3;    // fixed 48 h window so gaps show as gaps
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1]));
  const x = t => Math.max(0, (t - t0) / (t1 - t0)) * W;
  const y = v => H - 4 - (v - lo) / (hi - lo || 1) * (H - 8);
  let path = "", prev = null;
  for (const [t, v] of pts) {                      // break the line across gaps longer than 1 h
    path += `${prev == null || t - prev > 3600e3 ? "M" : "L"}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
    prev = t;
  }
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-label="last 48 hours">
    <rect x="0" y="0" width="${W}" height="${H}" fill="#0b1620" rx="4"/>
    <path d="${path}" fill="none" stroke="#4fc3f7" stroke-width="2"/></svg>
    <div class="muted small">Last 48 h: ${lo}–${hi}°F (gaps = station not reporting)</div>`;
}

function renderWaterTemp(mott, buoys) {
  const body = document.querySelector("#card-watertemp .card-body");
  let html = "";
  if (mott && mott.data) {
    const d = mott.data, L = d.latest;
    let model = "";
    if (CURD && CUR) {                              // model surface temp at the station's grid square
      const g = CUR.d.grid, ix = Math.floor((d.lon - g.west) / g.dlon), iy = Math.floor((d.lat - g.south) / g.dlat);
      const k = CUR.d.cells.ix.findIndex((x, i) => x === ix && CUR.d.cells.iy[i] === iy);
      const target = new Date(L.t).getTime();
      let best = null;
      CURD.d.frames.forEach(f => { if (best == null || Math.abs(new Date(f.t) - target) < Math.abs(new Date(best.t) - target)) best = f; });
      const j = k >= 0 ? CURD.dk[k] : -1;
      if (best && j >= 0 && best.tf0 && best.tf0[j] != null && Math.abs(new Date(best.t) - target) < 2 * 3600e3)
        model = `<div class="muted small">Model surface there at that time: ${best.tf0[j]}°F</div>`;
    }
    html += `${statusBanner(mott)}<div class="sub">In the river · ${esc(d.place)}</div>
      <div><span class="big">${L.temp_f}°F</span> at ~${d.depth_ft} ft down${L.salinity != null ? ` · salinity ${L.salinity}` : ""}</div>
      <div class="muted small">${ago(L.t)} · ${esc(d.station)} research station (CMOP / CRITFC)</div>
      ${model}${tempSpark(d.series)}`;
  } else {
    html += statusBanner(mott) || `<div class="banner error">Unavailable: no Mott Basin data</div>`;
  }
  if (buoys && buoys.data) {
    const rows = buoys.data.buoys.filter(b => b.latest && b.latest.water_temp_f != null)
      .map(b => `<div>${esc(b.name)}: <b>${b.latest.water_temp_f}°F</b> <span class="muted small">${ago(b.latest.t)}</span></div>`).join("");
    if (rows) html += `<div class="sub">Ocean side (buoy surface)</div>${rows}`;
  }
  html += `<p class="muted small">Measured readings are near the surface only. For temperature <b>by depth</b> anywhere
    from the bar to Tongue Point, use the currents card's <b>Temp</b> button (NOAA model).</p>`;
  body.innerHTML = html;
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
  const view = location.hash === "#status" ? "status" : location.hash === "#log" ? "log" : "conditions";
  for (const v of ["conditions", "log", "status"]) {
    document.getElementById(`view-${v}`).hidden = view !== v;
    document.getElementById(`nav-${v}`).classList.toggle("active", view === v);
  }
  if (view === "log") { renderLogForm(); loadRecentLog(); flushLogQueue(); }
  if (view === "conditions" && CUR) drawCurrents();       // canvases need redrawing once visible
  if (view === "conditions" && DEPTH && DEPTH.times) drawDepth();
}

// ---------- refresh loop ---------------------------------------------------------

async function refresh() {
  // Load all files in parallel. Each render function handles its own null/error case.
  const [wind, windfc, uscg, barfc, buoys, currents, b10, bonfish, tides, cape, hammond, pw, bon, status, mott,
         wxnow, wxfc, uv, sm] = await Promise.all([
    loadJson("wind_live"), loadJson("wind_forecast_nws"),
    loadJson("bar_status_uscg"), loadJson("bar_forecast_nws"), loadJson("waves_buoys"),
    loadJson("currents_sscofs"), loadJson("fish_buoy10_odfw"), loadJson("fish_bonneville_dart"),
    loadJson("tides_astoria"), loadJson("tides_cape_disappointment"), loadJson("tides_hammond"),
    loadJson("flow_port_westward"), loadJson("flow_bonneville"), loadJson("status"),
    loadJson("water_temp_mott_basin"),
    loadJson("weather_now_kast"), loadJson("weather_forecast_nws"), loadJson("uv_epa"), loadJson("sun_moon"),
  ]);
  // Keep everything just loaded, so a field-log entry can record what the app showed.
  LATEST = { wind, windfc, uscg, barfc, buoys, currents, tides, cape, hammond, pw, bon, b10, mott, wxnow, uv, sm };
  renderWind(wind);
  renderWindForecast(windfc, wind);
  renderWeather(wxnow, wxfc, uv, sm);
  renderBar(uscg, barfc, buoys);
  renderCurrents(currents);
  renderWaterTemp(mott, buoys);
  renderDepth(cape, tides);                 // tide-adjusted depth uses the two live tide gauges
  renderFish(b10, bonfish);
  renderTides(tides, "#card-tides");
  renderHammond(hammond);
  renderTides(cape, "#card-cape");
  renderFlow(pw, bon);
  renderStatus(status);
  document.getElementById("last-refresh").textContent = `Refreshed ${fmtTime(new Date().toISOString())}`;
  flushLogQueue();                          // quietly send any field-log entries saved while offline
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
