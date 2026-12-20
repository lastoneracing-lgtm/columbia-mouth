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
  const [wind, windfc, uscg, barfc, buoys, tides, cape, hammond, pw, bon, status] = await Promise.all([
    loadJson("wind_live"), loadJson("wind_forecast_nws"),
    loadJson("bar_status_uscg"), loadJson("bar_forecast_nws"), loadJson("waves_buoys"),
    loadJson("tides_astoria"), loadJson("tides_cape_disappointment"), loadJson("tides_hammond"),
    loadJson("flow_port_westward"), loadJson("flow_bonneville"), loadJson("status"),
  ]);
  renderWind(wind);
  renderWindForecast(windfc, wind);
  renderBar(uscg, barfc, buoys);
  renderTides(tides, "#card-tides");
  renderHammond(hammond);
  renderTides(cape, "#card-cape");
  renderFlow(pw, bon);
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
