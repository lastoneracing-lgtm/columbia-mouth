/* Shared code for the layout CONCEPTS (web/app/concepts/a.html, b.html, c.html).

   These are mockups for choosing a layout. They read a FROZEN copy of real data
   (web/app/frozen/*.json, captured 2026-12-26 ~12:50 PM Pacific) instead of the live files,
   and pretend "now" is the moment it was captured. Once Chris picks a layout, the real app
   will read web/data/*.json (same shapes) and use the real clock. That's the only switch.

   Everything here is plain JavaScript (no frameworks, no build step), same rule as the main app.
*/

const TZ = "America/Los_Angeles";
const FROZEN_NOW = Date.parse("2026-12-26T20:51:47Z");     // when the frozen data was captured
const NOW = FROZEN_NOW;                                     // concepts behave as if it's this moment
const D = {};                                               // all loaded data, by source id

// Reference spot for "the current right here" until GPS is connected: the channel off Hammond.
const SPOT = { name: "off Hammond", lat: 46.215, lon: -123.955 };

/* Load every frozen file in parallel. A missing file just stays undefined. */
async function loadAll() {
  const ids = ["tides_hammond", "tides_astoria", "wind_live", "wind_forecast_nws", "bar_status_uscg", "bar_forecast_nws",
               "waves_buoys", "currents_sscofs", "weather_now_kast", "weather_forecast_nws", "uv_epa", "sun_moon",
               "water_temp_mott_basin", "fish_buoy10_odfw", "flow_port_westward"];
  await Promise.all(ids.map(async id => {
    try { const r = await fetch(`../frozen/${id}.json`); if (r.ok) D[id] = (await r.json()).data; } catch (e) { /* leave missing */ }
  }));
  prepCurrents();
}

// ---------- formatting -----------------------------------------------------------
const fmtT = ms => new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const fmtH = ms => new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric" }).replace(" ", "").toLowerCase();
const fmtDay = ms => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
const pacDate = ms => new Date(ms).toLocaleDateString("en-CA", { timeZone: TZ });          // YYYY-MM-DD
const ago = iso => { const m = Math.round((NOW - Date.parse(iso)) / 60000); return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const dirName = deg => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((deg % 360) + 360) % 360 / 45) % 8];

/* Pacific midnight (ms) of the day containing ms, plus `addDays`. */
function dayStart(ms, addDays = 0) {
  const d = pacDate(ms);
  // Build "YYYY-MM-DDT00:00" in Pacific by searching the UTC offset (−7 or −8 h).
  for (const off of [8, 7]) {
    const t = Date.parse(`${d}T00:00:00Z`) + off * 3600e3;
    if (pacDate(t) === d && new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hour12: false }) === "0")
      return t + addDays * 86400e3;
  }
  return Date.parse(`${d}T08:00:00Z`) + addDays * 86400e3;
}

// ---------- tide ----------------------------------------------------------------
/* Predicted tide at Hammond (ft MLLW) at time ms, interpolated between 6-min predictions. */
function tideAt(ms) {
  const p = D.tides_hammond?.predicted;
  if (!p) return null;
  for (let i = 1; i < p.length; i++) {
    const t1 = Date.parse(p[i].t);
    if (t1 >= ms) { const t0 = Date.parse(p[i - 1].t); return p[i - 1].v + (p[i].v - p[i - 1].v) * (ms - t0) / (t1 - t0); }
  }
  return null;
}
/* High/low events between two times, from the prediction curve (turning points). */
function tideEvents(from, to) {
  const p = D.tides_hammond?.predicted || [], out = [];
  for (let i = 1; i < p.length - 1; i++) {
    const t = Date.parse(p[i].t);
    if (t < from || t > to) continue;
    if (p[i].v > p[i - 1].v && p[i].v >= p[i + 1].v) out.push({ t, type: "High", v: p[i].v });
    if (p[i].v < p[i - 1].v && p[i].v <= p[i + 1].v) out.push({ t, type: "Low", v: p[i].v });
  }
  return out;
}

// ---------- current at the reference spot (NOAA model, surface) ----------------
let CUR = null;      // { frames: [{t, along}] } along = + ebb / − flood, knots, at SPOT
function prepCurrents() {
  const d = D.currents_sscofs;
  if (!d) return;
  const g = d.grid;
  const ix = Math.floor((SPOT.lon - g.west) / g.dlon), iy = Math.floor((SPOT.lat - g.south) / g.dlat);
  const k = d.cells.ix.findIndex((x, i) => x === ix && d.cells.iy[i] === iy);
  if (k < 0) return;
  const a = d.cells.seaward_deg[k] * Math.PI / 180;
  CUR = { k, frames: d.frames.map(f => ({ t: Date.parse(f.t),
    along: (f.u[k] * Math.sin(a) + f.v[k] * Math.cos(a)) / 51.444 })) };   // cm/s → kt along the seaward axis
}
/* Along-channel current (kt, + ebb) at time ms, interpolated hourly. */
function currentAt(ms) {
  if (!CUR) return null;
  const f = CUR.frames;
  for (let i = 1; i < f.length; i++) if (f[i].t >= ms) {
    const w = (ms - f[i - 1].t) / (f[i].t - f[i - 1].t);
    return w < 0 ? null : f[i - 1].along + w * (f[i].along - f[i - 1].along);
  }
  return null;
}
/* Next time after ms that the current changes direction (crosses zero), or null. */
function nextTurn(ms) {
  if (!CUR) return null;
  const f = CUR.frames;
  for (let i = 1; i < f.length; i++) {
    if (f[i].t <= ms) continue;
    const a0 = i === 0 ? null : (f[i - 1].t < ms ? currentAt(ms) : f[i - 1].along), a1 = f[i].along;
    const t0 = Math.max(f[i - 1].t, ms);
    if (a0 != null && Math.sign(a0) !== Math.sign(a1)) {
      const tz = t0 + (f[i].t - t0) * (a0 / (a0 - a1));
      return { t: tz, to: a1 > 0 ? "ebb" : "flood" };
    }
  }
  return null;
}
const curWord = kt => kt == null ? "?" : Math.abs(kt) < 0.3 ? "slack" : kt > 0 ? "ebbing" : "flooding";

// ---------- wind ----------------------------------------------------------------
/* Forecast wind at the Hammond point for the hour containing ms. */
function windFcAt(ms, pointId = "hammond") {
  const p = D.wind_forecast_nws?.points.find(x => x.id === pointId);
  if (!p) return null;
  const h = Math.floor(ms / 3600e3) * 3600e3;
  return p.hourly.find(x => Date.parse(x.t) === h) || null;
}
/* Newest live reading for the on-the-water stations (not the airport). */
function windLive() {
  const st = (D.wind_live?.stations || []).filter(s => s.latest);
  return st;
}

// ---------- weather / sun --------------------------------------------------------
function wxHour(ms) {
  const h = Math.floor(ms / 3600e3) * 3600e3;
  return (D.weather_forecast_nws?.hourly || []).find(x => Date.parse(x.t) === h) || null;
}
function sunDay(ms) { return (D.sun_moon?.days || []).find(d => d.date === pacDate(ms)) || null; }
function isDay(ms) { const s = sunDay(ms); return s ? ms >= Date.parse(s.sunrise) && ms < Date.parse(s.sunset) : true; }
function wxEmoji(text, sky, day = true) {
  const t = (text || "").toLowerCase();
  if (t.includes("thunder")) return "⛈️";
  if (t.includes("snow")) return "❄️";
  if (t.includes("shower")) return day ? "🌦️" : "🌧️";
  if (t.includes("rain") || t.includes("drizzle")) return "🌧️";
  if (t.includes("fog") || t.includes("mist")) return "🌫️";
  if (sky == null) return t.includes("cloud") ? "☁️" : day ? "☀️" : "🌙";
  return sky < 25 ? (day ? "☀️" : "🌙") : sky < 60 ? (day ? "⛅" : "☁️") : "☁️";
}
const MOON = { "New moon": "🌑", "Waxing crescent": "🌒", "First quarter": "🌓", "Waxing gibbous": "🌔",
               "Full moon": "🌕", "Waning gibbous": "🌖", "Last quarter": "🌗", "Waning crescent": "🌘" };

// ---------- rough "how fishable is this hour" score (salmon, Buoy 10) -------------
/* MOCKUP scoring so the Plan views have something to show. NOT tuned. The real version
   would be agreed with Chris and checked against his field log. 0 = no-go … 3 = good.
   Uses: daylight, forecast wind at Hammond, gale warning, rain, and the tide (the last of the
   flood through high slack is the classic Buoy 10 bite). */
function hourScore(ms) {
  const why = [];
  // Fishable light = first light … last light, judged at the middle of the hour.
  const sd = sunDay(ms), mid = ms + 1800e3;
  if (sd && !(mid >= Date.parse(sd.first_light) && mid < Date.parse(sd.last_light))) return { score: 0, why: ["dark"] };
  let s = 3;
  const w = windFcAt(ms);
  if (w) {
    const top = Math.max(w.speed_kt, (w.gust_kt || 0) * 0.8);
    if (top >= 25) { s -= 3; why.push(`wind ${Math.round(w.speed_kt)} g${Math.round(w.gust_kt)}`); }
    else if (top >= 18) { s -= 2; why.push(`wind ${Math.round(w.speed_kt)} g${Math.round(w.gust_kt)}`); }
    else if (top >= 13) { s -= 1; why.push(`breezy ${Math.round(w.speed_kt)} kt`); }
  }
  const gale = (D.bar_forecast_nws?.alerts || []).find(a => /gale|storm/i.test(a.event) && ms >= Date.parse(a.onset) && ms < Date.parse(a.ends));
  if (gale) { s -= 2; why.push(gale.event.toLowerCase()); }
  const wx = wxHour(ms);
  if (wx && wx.rain_chance_pct >= 70) { s -= 0.5; why.push("rain likely"); }
  const c = currentAt(ms), c2 = currentAt(ms + 3600e3);
  if (c != null && c2 != null && c < 0 && c2 > c) { s += 0.5; why.push("late flood"); }           // flood easing toward slack
  return { score: Math.max(0, Math.min(3, s)), why };
}
const SCORE_COLORS = ["#c62828", "#ef6c00", "#f9a825", "#2e7d32"];   // no-go, poor, fair, good
const scoreColor = s => SCORE_COLORS[Math.max(0, Math.min(3, Math.round(s)))];
const scoreWord = s => ["No-go", "Poor", "Fair", "Good"][Math.max(0, Math.min(3, Math.round(s)))];

/* Best daylight window on a given day (longest run of score ≥ 2.5, else ≥ 1.5). */
function bestWindow(dayMs) {
  const start = dayStart(dayMs), hrs = [];
  for (let h = 0; h < 24; h++) hrs.push({ t: start + h * 3600e3, ...hourScore(start + h * 3600e3) });
  for (const min of [2.5, 1.5]) {
    let best = null, run = null;
    for (const h of hrs) {
      if (h.score >= min) { run = run ? { ...run, end: h.t + 3600e3 } : { start: h.t, end: h.t + 3600e3 }; }
      else run = null;
      if (run && (!best || run.end - run.start > best.end - best.start)) best = { ...run, level: min };
    }
    if (best) return best;
  }
  return null;
}

// ---------- fishing type (mode) picker, remembered on the phone ------------------
const MODES = [
  { id: "salmon", label: "Salmon", icon: "🐟", ready: true },
  { id: "crab", label: "Crabbing", icon: "🦀", ready: false },
  { id: "clam", label: "Clamming", icon: "🐚", ready: false },
  { id: "jetty", label: "Jetty / rockfish", icon: "🪨", ready: false },
];
function getMode() { try { return localStorage.getItem("cm2_mode") || "salmon"; } catch (e) { return "salmon"; } }
function setMode(id) { try { localStorage.setItem("cm2_mode", id); } catch (e) { /* storage blocked: just don't remember */ } }
function modeObj() { return MODES.find(m => m.id === getMode()) || MODES[0]; }

/* Bottom sheet helper used by the mode picker, Regulations and Identify screens. */
function sheet(html) {
  let el = document.getElementById("sheet");
  if (!el) {
    el = document.createElement("div"); el.id = "sheet";
    el.innerHTML = `<div class="sheet-bg"></div><div class="sheet-card"><div class="sheet-grab"></div><div class="sheet-body"></div></div>`;
    document.body.appendChild(el);
    el.querySelector(".sheet-bg").onclick = () => el.classList.remove("open");
  }
  el.querySelector(".sheet-body").innerHTML = html;
  el.classList.add("open");
  return el;
}
function closeSheet() { document.getElementById("sheet")?.classList.remove("open"); }

function openModePicker(onChange) {
  const cur = getMode();
  const el = sheet(`<h3>What are you fishing for?</h3>
    ${MODES.map(m => `<button class="mode-row${m.id === cur ? " on" : ""}" data-id="${m.id}" ${m.ready ? "" : "disabled"}>
      <span class="mi">${m.icon}</span><span>${m.label}</span><span class="mr">${m.id === cur ? "✓" : m.ready ? "" : "coming soon"}</span></button>`).join("")}
    <p class="small muted">The app remembers this, and shows the screens and numbers that matter for it.</p>`);
  el.querySelectorAll(".mode-row:not([disabled])").forEach(b => b.onclick = () => { setMode(b.dataset.id); closeSheet(); onChange && onChange(); });
}

/* Regulations placeholder. SAMPLE layout only: real rules will come from ODFW/WDFW later. */
function openRegs() {
  sheet(`<h3>Regulations · Buoy 10 salmon</h3>
    <div class="sample">SAMPLE LAYOUT · NOT REAL RULES</div>
    <div class="reg-row"><b>Season</b><span>Open / closed today, with dates</span></div>
    <div class="reg-row"><b>Daily limit</b><span>e.g. 2 salmon, hatchery-only coho</span></div>
    <div class="reg-row"><b>Gear</b><span>Barbless hooks, hook limits</span></div>
    <div class="reg-row"><b>Area</b><span>Buoy 10 line to Tongue Point / Rocky Point</span></div>
    <div class="reg-row"><b>Recent changes</b><span>Emergency rule updates, with the date</span></div>
    <button class="btn wide" onclick="openID()">🔍 Identify your catch</button>
    <p class="small muted">Will pull the current rules and emergency changes from ODFW and WDFW, with links to the official pages.</p>`);
}
/* Catch ID placeholder: photos to come; the two classic Chinook vs coho checks are filled in. */
function openID() {
  sheet(`<h3>Identify your catch</h3>
    <div class="sample">DRAFT · PHOTOS COMING</div>
    <div class="idgrid">
      <div class="idcard"><div class="ph">photo</div><b>Chinook (king)</b>
        <ul><li>Black gums at the base of the teeth</li><li>Spots on both lobes of the tail</li></ul></div>
      <div class="idcard"><div class="ph">photo</div><b>Coho (silver)</b>
        <ul><li>White/grey gums at the base of the teeth</li><li>Spots on the upper tail lobe only</li></ul></div>
    </div>
    <div class="idcard" style="margin-top:8px"><div class="ph short">photo</div><b>Hatchery or wild?</b>
      <ul><li>Hatchery fish have the small fin on the back, near the tail (adipose fin), clipped off, leaving a healed scar</li></ul></div>
    <p class="small muted">Will also cover chum, pink, steelhead and sturgeon, plus crab sex and size for crabbing mode.</p>`);
}

/* "Fish on" placeholder: in the real app this saves GPS + every condition instantly. */
function fishOn() {
  sheet(`<h3>🐟 Fish on!</h3>
    <p>Saved your spot and conditions at ${fmtT(NOW)}.</p>
    <div class="small muted">(Mockup: in the real app this one tap records GPS plus wind, current at depth, tide, bar,
    weather, water temp and moon, all without typing. Add species and kept/released now or later.)</div>
    <div class="chips"><button class="btn">Chinook</button><button class="btn">Coho</button><button class="btn">Other</button></div>
    <div class="chips"><button class="btn">Kept</button><button class="btn">Released</button></div>
    <button class="btn wide primary" onclick="closeSheet()">Done</button>`);
}

// ---------- small tide chart (SVG) used by several concepts ------------------------
/* Tide curve at Hammond from `from` to `to` (ms). opts: {w, h, dark, nowLine, scoreBand} */
function tideSvg(from, to, opts = {}) {
  const W = opts.w || 340, H = opts.h || 90, padB = 16, padT = 14;
  const pts = [];
  for (let t = from; t <= to; t += 10 * 60e3) { const v = tideAt(t); if (v != null) pts.push([t, v]); }
  if (pts.length < 2) return "";
  const lo = Math.min(...pts.map(p => p[1])) - 0.5, hi = Math.max(...pts.map(p => p[1])) + 0.5;
  const x = t => (t - from) / (to - from) * W, y = v => padT + (hi - v) / (hi - lo) * (H - padT - padB);
  const ink = opts.dark ? "#e8f0f5" : "#111", faint = opts.dark ? "#2a3d4d" : "#e3e3e3", line = opts.dark ? "#4fc3f7" : "#1565c0";
  let svg = "";
  // Score band under the curve (Plan views): one colored block per daylight hour.
  if (opts.scoreBand) for (let t = from; t < to; t += 3600e3) {
    const s = hourScore(t); if (!isDay(t)) continue;
    svg += `<rect x="${x(t)}" y="${H - padB}" width="${x(t + 3600e3) - x(t) + 0.5}" height="5" fill="${scoreColor(s.score)}"/>`;
  }
  // Night shading.
  for (let t = from; t < to; t += 15 * 60e3) if (!isDay(t)) svg += `<rect x="${x(t)}" y="0" width="${x(t + 15 * 60e3) - x(t) + 0.5}" height="${H - padB}" fill="${faint}" opacity="0.55"/>`;
  const d = pts.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("");
  svg += `<path d="${d} L${W},${H - padB} L0,${H - padB} Z" fill="${line}" opacity="0.15"/><path d="${d}" fill="none" stroke="${line}" stroke-width="2"/>`;
  for (const e of tideEvents(from, to)) {
    svg += `<circle cx="${x(e.t)}" cy="${y(e.v)}" r="3" fill="${line}"/>
      <text x="${Math.min(W - 30, Math.max(30, x(e.t)))}" y="${e.type === "High" ? y(e.v) - 4 : y(e.v) + 12}" font-size="10" fill="${ink}" text-anchor="middle">${e.type === "High" ? "H" : "L"} ${fmtT(e.t).replace(" ", "")} ${e.v.toFixed(1)}′</text>`;
  }
  for (let t = Math.ceil(from / 3600e3) * 3600e3; t < to; t += 3600e3) {
    const hr = Number(new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hour12: false }));
    if (hr % 3) continue;
    svg += `<text x="${x(t)}" y="${H - 3}" font-size="9" fill="${ink}" opacity="0.6" text-anchor="middle">${fmtH(t)}</text>`;
  }
  if (opts.nowLine && NOW > from && NOW < to) svg += `<line x1="${x(NOW)}" x2="${x(NOW)}" y1="0" y2="${H - padB}" stroke="#e53935" stroke-width="2"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="tide at Hammond">${svg}</svg>`;
}
