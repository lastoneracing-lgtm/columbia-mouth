/* Columbia Mouth app (web/app/): shared core.
   - loads the live data files the pipeline publishes (../data/*.json, same files as the old app)
   - small helpers: time formatting, local storage, tide / current / model lookups at a spot
   Plain JavaScript, no frameworks or build step (CLAUDE.md rule). Other files: map.js, conditions.js,
   logs.js, main.js. Everything shares the global `APP` object defined here. */

const APP = {
  version: "app-1.2",                  // saved with every log entry so later analysis knows which app made it
  D: {},                               // loaded data, by source id (D.currents_sscofs etc.); `.data` part only
  env: {},                             // full envelopes (status, generated_at) for age labels
  depthData: null,                     // currents_depth_sscofs (big, loaded only when needed)
  depthGrid: null,                     // charted depth grid from ../depth/depth.png (50 m, fishing area)
  outerGrid: null,                     // wide base-map grid from ../depth/depth_outer.png (100 m, ocean/coast/land)
  ui: null,                            // settings remembered on the phone (see loadUI)
};

const TZ = "America/Los_Angeles";
const DATA = "../data/";                // published data files (relative to /app/)
const KT_PER_CMS = 1 / 51.444;          // 1 knot = 51.444 cm/s
const KT10_TO_CMS = 5.1444;             // the depth file stores speeds in tenths of a knot
const FT_PER_M = 3.28084;

// ---------- small storage helpers (phone storage can be blocked: never crash on it) ----------
function store(key, val) {
  try {
    if (val === undefined) { const v = localStorage.getItem(key); return v == null ? null : JSON.parse(v); }
    localStorage.setItem(key, JSON.stringify(val));
  } catch (e) { /* private mode / storage full: run without remembering */ }
  return val;
}

/* Remembered settings: theme, fishing type, mode, map layer, toggles, depth choice. */
function loadUI() {
  APP.ui = Object.assign({
    theme: "dark", mode: "water", fishType: "salmon", layer: "current", depth: "surface",
    arrows: true, turnLine: true, salmonMarks: true, navAids: false, condAdvanced: false,
  }, store("cm2_ui") || {});
}
function saveUI() { store("cm2_ui", APP.ui); }

// ---------- formatting ----------
const fmtT = ms => new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const fmtH = ms => new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric" }).replace(" ", "").toLowerCase();
const fmtDay = ms => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
const fmtWd = ms => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short" });
const pacDate = ms => new Date(ms).toLocaleDateString("en-CA", { timeZone: TZ });          // "YYYY-MM-DD" Pacific
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const ago = iso => {
  if (!iso) return "";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const signed = (x, d = 1) => (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(d);
const toward = (u, v) => (Math.atan2(u, v) * 180 / Math.PI + 360) % 360;         // compass bearing water flows TOWARD
const cardinal = deg => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];

// ---------- loading ----------
async function loadJson(id) {
  try {
    const r = await fetch(`${DATA}${id}.json`, { cache: "no-cache" });
    if (!r.ok) return null;
    const env = await r.json();
    APP.env[id] = env;
    return env.data ?? (env.sources ? env : null);   // status.json has no data wrapper
  } catch (e) { return null; }                     // offline / missing file: that card shows "unavailable"
}

/* Everything except the big depth file, in parallel. */
async function loadAll() {
  const ids = ["currents_sscofs", "tides_hammond", "tides_astoria", "tides_cape_disappointment", "wind_live",
    "wind_forecast_nws", "bar_status_uscg", "bar_forecast_nws", "waves_buoys", "weather_now_kast",
    "weather_forecast_nws", "uv_epa", "sun_moon", "water_temp_mott_basin", "flow_port_westward", "flow_bonneville",
    "fish_buoy10_odfw", "fish_bonneville_dart", "status"];
  const vals = await Promise.all(ids.map(loadJson));
  ids.forEach((id, i) => { APP.D[id] = vals[i]; });
  prepCurrents();
}

/* The below-surface file (~2 MB): needed for depth views, salinity, temperature and log snapshots. */
let depthLoading = null;
function ensureDepthData() {
  const cur = APP.D.currents_sscofs;
  if (APP.depthData && (!cur || APP.depthData.cycle === cur.cycle)) return Promise.resolve(APP.depthData);
  if (!depthLoading) depthLoading = loadJson("currents_depth_sscofs").then(d => {
    depthLoading = null;
    if (d) {
      d.frameByT = new Map(d.frames.map((f, i) => [f.t, i]));
      d.pos = d.levels.map(lv => new Map(lv.cells.map((k, i) => [k, i])));     // depth cell → slot in each level
      d.byXY = new Map(d.cells.ix.map((ix, k) => [d.cells.iy[k] * d.grid.nx + ix, k]));
      APP.depthData = d;
    }
    return APP.depthData;
  });
  return depthLoading;
}

/* Charted depth grids (NOAA BlueTopo, MLLW), decoded once:
   depth.png (50 m, Buoy 10 → Tongue Point) and depth_outer.png (100 m, the whole phone-shaped base map). */
async function loadGridPng(name) {
  const meta = await (await fetch(`../depth/${name}.json`)).json();
  const img = new Image();
  img.src = `../depth/${name}.png`;
  await img.decode();
  const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
  const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, img.width, img.height).data;
  const g = meta.grid, ft = new Float32Array(g.nx * g.ny);
  for (let i = 0; i < ft.length; i++)                                      // R*256+G = (depth_m + 20) * 100
    ft[i] = px[i * 4 + 3] === 0 ? NaN : ((px[i * 4] * 256 + px[i * 4 + 1]) / 100 - 20) * FT_PER_M;
  return { grid: g, ft };
}
let depthGridLoading = null;
function ensureDepthGrid() {
  if (APP.depthGrid && APP.outerGrid) return Promise.resolve(APP.depthGrid);
  if (!depthGridLoading) depthGridLoading = (async () => {
    const [inner, outer] = await Promise.all([loadGridPng("depth"), loadGridPng("depth_outer")]);
    APP.outerGrid = outer;                                                  // set first: render.js checks depthGrid
    APP.depthGrid = inner;
    return APP.depthGrid;
  })().catch(() => { depthGridLoading = null; return null; });
  return depthGridLoading;
}

// ---------- tide ----------
const TIDE_IDS = ["tides_cape_disappointment", "tides_hammond", "tides_astoria"];
/* Predicted tide (ft MLLW) at one gauge at time ms, interpolated in its 6-minute predictions. */
function tideAtGauge(id, ms) {
  const p = APP.D[id]?.predicted;
  if (!p || !p.length) return null;
  let lo = 0, hi = p.length - 1;
  if (ms < Date.parse(p[0].t) || ms > Date.parse(p[hi].t)) return null;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (Date.parse(p[mid].t) <= ms) lo = mid; else hi = mid; }
  const t0 = Date.parse(p[lo].t), t1 = Date.parse(p[hi].t);
  return p[lo].v + (p[hi].v - p[lo].v) * (ms - t0) / (t1 - t0 || 1);
}
/* Tide at a longitude: blend of the two nearest gauges west→east (Cape D, Hammond, Astoria). */
const GAUGE_LON = [-124.0463, -123.945, -123.7683];
function tideAt(ms, lon = -123.945) {
  const v = TIDE_IDS.map(id => tideAtGauge(id, ms));
  if (lon <= GAUGE_LON[0]) return v[0] ?? v[1];
  if (lon >= GAUGE_LON[2]) return v[2] ?? v[1];
  const i = lon < GAUGE_LON[1] ? 0 : 1, w = (lon - GAUGE_LON[i]) / (GAUGE_LON[i + 1] - GAUGE_LON[i]);
  if (v[i] == null || v[i + 1] == null) return v[i] ?? v[i + 1];
  return v[i] + w * (v[i + 1] - v[i]);
}
/* High/low turning points of a gauge's predictions between two times. */
function tideEvents(id, from, to) {
  const p = APP.D[id]?.predicted || [], out = [];
  for (let i = 1; i < p.length - 1; i++) {
    const t = Date.parse(p[i].t);
    if (t < from || t > to) continue;
    if (p[i].v > p[i - 1].v && p[i].v >= p[i + 1].v) out.push({ t, type: "High", v: p[i].v });
    if (p[i].v < p[i - 1].v && p[i].v <= p[i + 1].v) out.push({ t, type: "Low", v: p[i].v });
  }
  return out;
}

// ---------- currents (surface file) ----------
function prepCurrents() {
  const d = APP.D.currents_sscofs;
  if (!d) return;
  d.lookup = new Map();                                                     // grid square → cell index
  d.cells.ix.forEach((ix, k) => {
    // schema v2: offshore cells with size 3 are 3x3 merged blocks stored at their center; all 9 squares point at them
    const h = ((d.cells.size?.[k] || 1) - 1) / 2, iy = d.cells.iy[k];
    for (let dy = -h; dy <= h; dy++) for (let dx = -h; dx <= h; dx++) d.lookup.set((iy + dy) * d.grid.nx + ix + dx, k);
  });
  d.sea = d.cells.seaward_deg.map(deg => [Math.sin(deg * Math.PI / 180), Math.cos(deg * Math.PI / 180)]);
  d.times = d.frames.map(f => Date.parse(f.t));
}
/* Surface-file cell index at a lat/lon, or -1. */
function cellAt(lat, lon) {
  const d = APP.D.currents_sscofs;
  if (!d) return -1;
  const g = d.grid, ix = Math.floor((lon - g.west) / g.dlon), iy = Math.floor((lat - g.south) / g.dlat);
  return d.lookup.get(iy * g.nx + ix) ?? -1;
}
/* Index of the model hour nearest ms. */
function frameAt(ms) {
  const t = APP.D.currents_sscofs?.times;
  if (!t) return -1;
  let best = 0;
  t.forEach((x, i) => { if (Math.abs(x - ms) < Math.abs(t[best] - ms)) best = i; });
  return best;
}

/* Model values at surface cell k for frame fi and depth choice ("surface" | "bottom" | feet).
   Returns {u, v (cm/s), s (PSU), tf (°F)} or null where there's no water at that depth. */
function modelAt(k, fi, depth) {
  const d = APP.D.currents_sscofs;
  if (!d || k < 0 || fi < 0) return null;
  const f = d.frames[fi], dd = APP.depthData;
  let df = null, j = -1;
  if (dd) {
    const di = dd.frameByT.get(f.t);
    j = dd.byXY.get(d.cells.iy[k] * d.grid.nx + d.cells.ix[k]) ?? -1;
    if (di != null && j >= 0) df = dd.frames[di];
  }
  if (depth === "surface") {
    if (f.u[k] == null) return null;
    return { u: f.u[k], v: f.v[k], s: df ? df.s0[j] : null, tf: df?.tf0 ? df.tf0[j] : null };
  }
  if (!df) return null;
  if (depth === "bottom") {
    const b = df.bottom;
    return b.u[j] == null ? null : { u: b.u[j] * KT10_TO_CMS, v: b.v[j] * KT10_TO_CMS, s: b.s[j], tf: b.tf?.[j] ?? null };
  }
  const li = dd.levels.findIndex(lv => lv.ft === depth);
  if (li < 0) return null;
  const p = dd.pos[li].get(j);
  if (p == null) return null;
  const L = df.levels[li];
  return L.u[p] == null ? null : { u: L.u[p] * KT10_TO_CMS, v: L.v[p] * KT10_TO_CMS, s: L.s[p], tf: L.tf?.[p] ?? null };
}
/* Along-channel speed in knots (+ ebb/seaward, − flood) for model values m at cell k. */
function alongKt(m, k) {
  const d = APP.D.currents_sscofs;
  return m && m.u != null ? (m.u * d.sea[k][0] + m.v * d.sea[k][1]) * KT_PER_CMS : null;
}
/* Next time after ms that the surface current at cell k changes direction. */
function nextTurn(k, ms) {
  const d = APP.D.currents_sscofs;
  if (!d || k < 0) return null;
  let prev = null;
  for (let i = 0; i < d.frames.length; i++) {
    const a = alongKt(modelAt(k, i, "surface"), k), t = d.times[i];
    if (a == null) continue;
    if (prev && t > ms && Math.sign(prev.a) !== Math.sign(a) && Math.abs(a) > 0.05) {
      const tz = prev.t + (t - prev.t) * (prev.a / (prev.a - a));
      if (tz > ms) return { t: tz, to: a > 0 ? "ebb" : "flood" };
    }
    prev = { a, t };
  }
  return null;
}
/* Charted depth (ft at MLLW) at a lat/lon from the BlueTopo grid, or null. */
function chartDepthAt(lat, lon) {
  for (const G of [APP.depthGrid, APP.outerGrid]) {                         // detailed 50 m grid first, then the wide one
    if (!G) continue;
    const g = G.grid, c = Math.floor((lon - g.west) / g.dlon), r = Math.floor((g.north - lat) / g.dlat);
    if (c < 0 || r < 0 || c >= g.nx || r >= g.ny) continue;
    const v = G.ft[r * g.nx + c];
    return Number.isNaN(v) ? null : v;
  }
  return null;
}

// ---------- sun ----------
function sunDay(ms) { return (APP.D.sun_moon?.days || []).find(d => d.date === pacDate(ms)) || null; }
function isDaylight(ms) { const s = sunDay(ms); return s ? ms >= Date.parse(s.sunrise) && ms < Date.parse(s.sunset) : true; }

// ---------- weather icons ----------
function wxEmoji(text, sky, day = true) {
  const t = (text || "").toLowerCase();
  if (t.includes("thunder")) return "⛈️";
  if (t.includes("snow")) return "❄️";
  if (t.includes("shower")) return day ? "🌦️" : "🌧️";
  if (t.includes("rain") || t.includes("drizzle")) return "🌧️";
  if (t.includes("fog") || t.includes("mist")) return "🌫️";
  if (t.includes("overcast") || (t.includes("cloudy") && !t.includes("partly") && !t.includes("mostly sunny"))) return "☁️";
  if (t.includes("partly") || t.includes("mostly sunny") || t.includes("few clouds")) return day ? "⛅" : "☁️";
  if (t.includes("sunny") || t.includes("clear") || t.includes("fair")) return day ? "☀️" : "🌙";
  if (sky == null) return "";
  return sky < 25 ? (day ? "☀️" : "🌙") : sky < 60 ? (day ? "⛅" : "☁️") : "☁️";
}
const MOON = { "New moon": "🌑", "Waxing crescent": "🌒", "First quarter": "🌓", "Waxing gibbous": "🌔",
  "Full moon": "🌕", "Waning gibbous": "🌖", "Last quarter": "🌗", "Waning crescent": "🌘" };

// ---------- bottom sheet (menus, details) ----------
/* Make sure the back-button "guard" history entry exists (see initBackButton in main.js), so back closes
   what's open instead of leaving the app, even right after a "press again to exit". */
function ensureBackGuard() { if (!history.state?.guard) history.pushState({ guard: true }, ""); }
function sheet(html, opts = {}) {
  ensureBackGuard();
  let el = document.getElementById("sheet");
  if (!el) {
    el = document.createElement("div"); el.id = "sheet";
    el.innerHTML = `<div class="sheet-bg"></div><div class="sheet-card"><div class="sheet-grab"></div><div class="sheet-body"></div></div>`;
    document.body.appendChild(el);
    el.querySelector(".sheet-bg").addEventListener("click", closeSheet);
  }
  el.classList.toggle("left", !!opts.left);                // side drawer (the ☰ menu) vs bottom sheet
  el.querySelector(".sheet-body").innerHTML = html;
  requestAnimationFrame(() => el.classList.add("open"));
  return el.querySelector(".sheet-body");
}
function closeSheet() { document.getElementById("sheet")?.classList.remove("open"); }

function toast(html, ms = 4000) {
  let el = document.getElementById("toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; document.body.appendChild(el); }
  el.innerHTML = html; el.classList.add("show");
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), ms);
  return el;
}
