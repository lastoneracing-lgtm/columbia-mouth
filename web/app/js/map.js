/* Map screen: the river drawn from the NOAA model (current / salinity / temperature) or the charted
   depth, with flow arrows, the turning line, landmarks, log pins and "you". Pan with one finger,
   pinch (or mouse wheel) to zoom, tap a spot for its numbers, tap a pin for its log card. */

const MAP = {
  canvas: null, ctx: null, W: 0, H: 0,
  zoom: 0.55, cLat: 46.228, cLon: -123.925,    // view: zoom factor and map center (opens on Buoy 10 → bridge)
  frame: 0,                                    // model hour index being shown
  playing: null,                               // play timer
  you: null,                                   // {lat, lon, acc, t} latest GPS fix
  track: [],                                   // last ~10 min of GPS fixes (for troll direction)
  marks: null,                                 // salmon landmarks GeoJSON
  depthImg: { key: null, canvas: null },       // cached charted-depth image for the current tide
  tapInfo: null,                               // {lat, lon} last tapped spot (shows a readout)
};
const DEPTH_CHOICES = ["surface", 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, "bottom"];
// Approximate station positions (the wind data files don't carry coordinates).
const WIND_POS = { "82SW1": [46.2763, -124.0452], "3CLO3": [46.218, -123.998], "ODT76": [46.235, -123.866],
  "ASTO3": [46.188, -123.83], "OD206": [46.205, -123.77] };

// ---------- colors (dark = Deep Sounding theme, light = Fog Line, same palettes lifted toward white) ----------
const lift = (c, p) => c.map(x => Math.round(x + (255 - x) * p));
function stops(list, x) {
  x = Math.max(0, Math.min(1, x));
  for (let i = 1; i < list.length; i++) {
    const [a, ca] = list[i - 1], [b, cb] = list[i];
    if (x <= b) { const t = (x - a) / (b - a); return ca.map((c, j) => Math.round(c + t * (cb[j] - c))); }
  }
  return list[list.length - 1][1];
}
const PAL = {
  current: a => { const s = Math.min(Math.abs(a) / 3, 1); return [a >= 0 ? [229, 57, 53] : [30, 136, 229], 0.18 + 0.82 * s]; },
  sal: v => [stops([[0, [68, 1, 84]], [.25, [59, 82, 139]], [.5, [33, 145, 140]], [.75, [94, 201, 98]], [1, [253, 231, 37]]], v / 32), 0.92],
  temp: v => [stops([[0, [40, 80, 200]], [.35, [40, 170, 190]], [.55, [90, 190, 90]], [.8, [245, 150, 40]], [1, [220, 50, 40]]], (v - 41) / 14), 0.92],
};
const depthColor = ft => ft <= 0 ? [200, 169, 106] : ft < 3 ? [229, 57, 53] : ft < 6 ? [255, 213, 79] : ft < 15 ? [77, 208, 225] : ft < 30 ? [30, 136, 229] : [13, 60, 120];
function themeCol() {
  const dark = APP.ui.theme === "dark";
  return { dark, land: dark ? "#06111d" : "#dfe6e4", water: dark ? "#0c2236" : "#cbd8d6",
    ink: dark ? "#cfe8ff" : "#2c3a3a", arrow: dark ? "rgba(235,250,255," : "rgba(25,45,50,",
    turn: dark ? "#ffd54f" : "#b07800", mark: dark ? "#ffe082" : "#7a4300", lift: dark ? 0 : 0.3 };
}
function rgba(c, a) { return `rgba(${c[0]},${c[1]},${c[2]},${a})`; }

// ---------- geometry ----------
// One 300 m model square in degrees. Fixed numbers (not read from the data file) so the map scale never
// changes when the data file's box changes. Zoom 1 = the old 64-square-tall box filling 1.6 screen heights.
const DLON0 = 0.0038957, DLAT0 = 0.0026949, REF_ROWS = 64;
// The whole map you can scroll around (= the wide depth grid, depth_outer.json). Panning stops at these edges.
const MAP_BOX = { west: -124.25, east: -123.59, south: 45.84, north: 46.64 };
function cellSize() { return (MAP.H / REF_ROWS) * 1.6 * MAP.zoom; }          // px per 300 m square
function toXY(lat, lon) {
  const cs = cellSize();
  return [MAP.W / 2 + (lon - MAP.cLon) / DLON0 * cs, MAP.H / 2 - (lat - MAP.cLat) / DLAT0 * cs];
}
function toLL(x, y) {
  const cs = cellSize();
  return [MAP.cLat - (y - MAP.H / 2) / cs * DLAT0, MAP.cLon + (x - MAP.W / 2) / cs * DLON0];
}
/* Smallest zoom where the map box still fills the whole screen (no blank space at any edge). */
function minZoom() {
  if (!MAP.W || !MAP.H) return 0.1;
  const cs1 = MAP.H / REF_ROWS * 1.6;                                         // px per square at zoom 1
  return Math.max(MAP.W / ((MAP_BOX.east - MAP_BOX.west) / DLON0 * cs1), MAP.H / ((MAP_BOX.north - MAP_BOX.south) / DLAT0 * cs1));
}
const MAX_ZOOM = 8;
/* Keep the view inside the map box: zoom no further out than minZoom, and the center far enough from each
   edge that the screen never shows past it. Called before every draw, so pan, pinch, wheel, "locate",
   and phone rotation are all covered. */
function clampView() {
  if (!MAP.W || !MAP.H) return;                                             // hidden: nothing to fit to
  if (!Number.isFinite(MAP.cLat) || !Number.isFinite(MAP.cLon) || !Number.isFinite(MAP.zoom)) {   // safety net
    MAP.cLat = 46.228; MAP.cLon = -123.925; MAP.zoom = 0.55;                // back to the opening view
  }
  MAP.zoom = Math.max(minZoom(), Math.min(MAX_ZOOM, MAP.zoom));
  const cs = cellSize(), halfLon = MAP.W / 2 / cs * DLON0, halfLat = MAP.H / 2 / cs * DLAT0;
  MAP.cLon = Math.max(MAP_BOX.west + halfLon, Math.min(MAP_BOX.east - halfLon, MAP.cLon));
  MAP.cLat = Math.max(MAP_BOX.south + halfLat, Math.min(MAP_BOX.north - halfLat, MAP.cLat));
}

// ---------- drawing ----------
let drawQueued = false;
function drawMap() { if (!drawQueued) { drawQueued = true; requestAnimationFrame(() => { drawQueued = false; drawNow(); }); } }

function drawNow() {
  const d = APP.D.currents_sscofs, cv = MAP.canvas;
  if (!d || !cv) return;
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  // Map tab hidden (Conditions / Regs / Logs open): the canvas has no size. Don't draw. Drawing at size 0 used
  // to turn the map center into "not a number" and the map stayed blank after coming back (bug fixed 2026-12-29).
  if (!W || !H) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  MAP.W = W; MAP.H = H;
  clampView();                                                              // never show past the map's edges
  const ctx = cv.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const T = themeCol(), g = d.grid, cs = cellSize() * g.dlon / DLON0, fi = MAP.frame, ui = APP.ui;
  const [x0, y0] = toXY(g.south + g.ny * g.dlat, g.west);                     // top-left of the model grid
  const X = ix => x0 + ix * cs, Y = iy => y0 + (g.ny - 1 - iy) * cs;
  ctx.fillStyle = T.land; ctx.fillRect(0, 0, W, H);

  const needsDeep = ui.depth !== "surface" || ui.layer === "sal" || ui.layer === "temp";
  const waiting = needsDeep && !APP.depthData;
  const vis = (ix, iy) => { const x = X(ix), y = Y(iy); return x > -cs && x < W && y > -cs && y < H; };

  // Hi-res path (render.js): smooth 50 m water colours, stylised land, crisp coast, even arrows.
  if (APP.depthGrid && buildBase()) {
    drawHiRes(ctx, T, waiting);
  } else {
  // 1) water + layer colors (fallback while the depth grid loads: 300 m squares)
  if (ui.layer === "depth") {
    d.cells.ix.forEach((ix, k) => { const iy = d.cells.iy[k]; if (vis(ix, iy)) { ctx.fillStyle = T.water; ctx.fillRect(X(ix), Y(iy), cs + .5, cs + .5); } });
    drawDepthLayer(ctx, T);
  } else {
    d.cells.ix.forEach((ix, k) => {
      const iy = d.cells.iy[k];
      if (!vis(ix, iy)) return;
      const m = waiting ? null : modelAt(k, fi, ui.depth);
      ctx.fillStyle = T.water; ctx.fillRect(X(ix), Y(iy), cs + .5, cs + .5);
      if (!m) return;                                                       // too shallow for this depth
      let c = null;
      if (ui.layer === "current") { const a = alongKt(m, k); if (a != null) c = PAL.current(a); }
      else if (ui.layer === "sal" && m.s != null) c = PAL.sal(m.s);
      else if (ui.layer === "temp" && m.tf != null) c = PAL.temp(m.tf);
      if (!c) return;
      ctx.fillStyle = rgba(lift(c[0], T.lift), c[1]); ctx.fillRect(X(ix), Y(iy), cs + .5, cs + .5);
    });
  }

  // 2) turning line (current view only): edges between neighbors flowing opposite ways (both ≥ 0.25 kt)
  if (ui.layer === "current" && ui.turnLine && !waiting) {
    ctx.strokeStyle = T.turn; ctx.lineWidth = 2; ctx.beginPath();
    const A = d.cells.ix.map((_, k) => alongKt(modelAt(k, fi, ui.depth), k));
    d.cells.ix.forEach((ix, k) => {
      const iy = d.cells.iy[k], a = A[k];
      if (a == null || Math.abs(a) < 0.25 || !vis(ix, iy)) return;
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const n = d.lookup.get((iy + dy) * g.nx + ix + dx); if (n == null) continue;
        const b = A[n]; if (b == null || Math.abs(b) < 0.25 || Math.sign(a) === Math.sign(b)) continue;
        if (dx) { ctx.moveTo(X(ix + 1), Y(iy)); ctx.lineTo(X(ix + 1), Y(iy) + cs); } else { ctx.moveTo(X(ix), Y(iy)); ctx.lineTo(X(ix) + cs, Y(iy)); }
      }
    });
    ctx.stroke();
  }

  // 3) flow arrows ("comet ticks": tapered strokes pointing where the water goes, longer = faster)
  if (flowMode() === "arrows" && !waiting) {
    const step = Math.max(1, Math.round(15 / cs));                         // keep ~15 px between arrows at any zoom
    ctx.fillStyle = T.arrow + ".85)";
    d.cells.ix.forEach((ix, k) => {
      const iy = d.cells.iy[k];
      if (ix % step || iy % step || !vis(ix, iy)) return;
      const m = modelAt(k, fi, ui.depth === "surface" || ui.layer !== "depth" ? ui.depth : ui.depth);
      if (!m || m.u == null) return;
      const s = Math.hypot(m.u, m.v) * KT_PER_CMS;
      if (s < 0.25) return;
      const x = X(ix) + cs / 2, y = Y(iy) + cs / 2, L = 3 + Math.min(s, 5) * 3.2, a = Math.atan2(-m.v, m.u);
      const tx = x - L * Math.cos(a), ty = y - L * Math.sin(a), hx = x + L * .4 * Math.cos(a), hy = y + L * .4 * Math.sin(a);
      ctx.beginPath(); ctx.moveTo(tx, ty);
      ctx.lineTo(hx + Math.sin(a) * 1.7, hy - Math.cos(a) * 1.7); ctx.arc(hx, hy, 1.7, a - Math.PI / 2, a + Math.PI / 2); ctx.closePath(); ctx.fill();
    });
  }

  }                                                                         // end of fallback drawing
  // 4) the bridge (always shown), landmarks, pins, you
  drawBridge(ctx, T);
  drawPlaces(ctx, T);                                                       // town + bay names (places.js)
  if (ui.salmonMarks && MAP.marks) drawMarks(ctx, T);
  if (MAP.you) {
    const [x, y] = toXY(MAP.you.lat, MAP.you.lon);
    ctx.fillStyle = T.dark ? "rgba(46,230,214,.25)" : "rgba(47,93,98,.25)"; ctx.beginPath(); ctx.arc(x, y, 14, 0, 7); ctx.fill();
    ctx.fillStyle = T.dark ? "#2ee6d6" : "#2f5d62"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.stroke();
  }
  drawPins(ctx);                                                            // after "you": a new catch sits on top
  if (MAP.tapInfo) {                                                        // small crosshair at a tapped spot
    const [x, y] = toXY(MAP.tapInfo.lat, MAP.tapInfo.lon);
    ctx.strokeStyle = T.ink; ctx.lineWidth = 1.5; ctx.beginPath();
    ctx.moveTo(x - 8, y); ctx.lineTo(x + 8, y); ctx.moveTo(x, y - 8); ctx.lineTo(x, y + 8); ctx.stroke();
  }
  updateMapLabels(waiting);
  document.getElementById("crosshair").hidden = !APP.ui.testPick;
  document.getElementById("testtag").hidden = !APP.ui.testPick;
  flowAfterDraw();                                                          // moving streamlines layer (flow.js)
}

/* Charted depth + tide at the shown hour, painted from the 50 m BlueTopo grid (cached per tide/theme). */
function drawDepthLayer(ctx, T) {
  const G = APP.depthGrid;
  if (!G) { ensureDepthGrid().then(drawMap); return; }
  const g = G.grid, ms = APP.D.currents_sscofs.times[MAP.frame];
  const key = `${MAP.frame}|${APP.ui.theme}`;
  if (MAP.depthImg.key !== key) {
    const colTide = new Float32Array(g.nx);                                  // tide for each column (by longitude)
    for (let c = 0; c < g.nx; c++) colTide[c] = tideAt(ms, g.west + (c + 0.5) * g.dlon) ?? 0;
    const off = document.createElement("canvas"); off.width = g.nx; off.height = g.ny;
    const octx = off.getContext("2d"), img = octx.createImageData(g.nx, g.ny);
    for (let r = 0; r < g.ny; r++) for (let c = 0; c < g.nx; c++) {
      const i = r * g.nx + c, base = G.ft[i];
      if (Number.isNaN(base)) continue;                                      // land / no data: leave transparent
      const col = lift(depthColor(base + colTide[c]), T.lift);
      img.data.set([col[0], col[1], col[2], 255], i * 4);
    }
    octx.putImageData(img, 0, 0);
    MAP.depthImg = { key, canvas: off };
  }
  const [x0, y0] = toXY(g.north, g.west), [x1, y1] = toXY(g.north - g.ny * g.dlat, g.west + g.nx * g.dlon);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(MAP.depthImg.canvas, x0, y0, x1 - x0, y1 - y0);
}

function drawMarks(ctx, T) {
  ctx.font = "700 11px sg, sans-serif"; ctx.textBaseline = "middle";    // canvas can't read CSS variables
  for (const f of MAP.marks.features) {
    const p = f.properties, gm = f.geometry;
    if (gm.type === "Polygon") {
      ctx.beginPath(); gm.coordinates[0].forEach((c, i) => { const [x, y] = toXY(c[1], c[0]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath();
      const closed = /closed/i.test(p.name);
      ctx.fillStyle = closed ? "rgba(229,57,53,.22)" : (T.dark ? "rgba(255,224,130,.10)" : "rgba(122,67,0,.08)"); ctx.fill();
      ctx.setLineDash([4, 3]); ctx.strokeStyle = closed ? "#e53935" : T.mark; ctx.lineWidth = 1.2; ctx.stroke(); ctx.setLineDash([]);
      const n = gm.coordinates[0].length, cx = gm.coordinates[0].reduce((a, c) => a + c[0], 0) / n, cy = gm.coordinates[0].reduce((a, c) => a + c[1], 0) / n;
      const [x, y] = toXY(cy, cx); ctx.fillStyle = closed ? "#ff8a80" : T.mark; ctx.fillText(p.name, x - ctx.measureText(p.name).width / 2, y);
    } else if (gm.type === "LineString") {
      if (/Megler Bridge/.test(p.name)) continue;                            // drawn permanently by bridge.js
      const col = p.name === "Green Line" ? "#3ddc84" : p.name === "Red Line" ? "#ff6b6b" : p.kind === "boundary" ? T.ink : T.mark;
      ctx.beginPath(); gm.coordinates.forEach((c, i) => { const [x, y] = toXY(c[1], c[0]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.strokeStyle = col; ctx.lineWidth = /Bridge/.test(p.name) ? 3 : 2; ctx.setLineDash(p.kind === "boundary" || p.name.includes("→") ? [6, 4] : []); ctx.stroke(); ctx.setLineDash([]);
      const m = gm.coordinates[Math.floor(gm.coordinates.length / 2)], [x, y] = toXY(m[1], m[0]);
      ctx.fillStyle = col; ctx.fillText(p.name, x + 5, y - 8);
    } else if (gm.type === "Point") {
      const [x, y] = toXY(gm.coordinates[1], gm.coordinates[0]);
      if (x < -50 || x > MAP.W + 50 || y < -20 || y > MAP.H + 20) continue;
      if (p.kind === "place") { ctx.fillStyle = T.ink; ctx.fillRect(x - 2, y - 2, 4, 4); ctx.font = "500 11px sg, sans-serif"; ctx.fillText(p.name, x + 5, y); ctx.font = "700 11px sg, sans-serif"; continue; }
      ctx.beginPath(); ctx.arc(x, y, 4.5, 0, 7); ctx.fillStyle = T.mark; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = T.land; ctx.stroke();
      ctx.fillStyle = T.mark; ctx.fillText(p.name, x + 7, y);
    }
  }
  ctx.textBaseline = "alphabetic";
}

/* Log pins, style "B" (Chris, 2026-12-31): a white line symbol (icons.js) in a small dark disc with a thin white
   ring, centred on the spot, so it stays easy to see on the red/blue current colours. */
const PIN_PATHS = {};                                                       // Path2D per type, made once
function drawPins(ctx) {
  for (const e of (APP.logs || [])) {
    if (e.deleted || e.lat == null) continue;
    const [x, y] = toXY(e.lat, e.lon);
    if (x < -20 || x > MAP.W + 20 || y < -20 || y > MAP.H + 30) continue;
    const I = ICONS[e.type] || ICONS.waypoint, P = PIN_PATHS[e.type] || (PIN_PATHS[e.type] = new Path2D(I.d));
    ctx.beginPath(); ctx.arc(x, y, 14, 0, 7);                               // the disc
    ctx.fillStyle = "rgba(6,17,29,.82)"; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.stroke();
    ctx.save(); ctx.translate(x - 9, y - 9); ctx.scale(0.75, 0.75);         // 24-unit icon → 18 px
    if (I.fill) { ctx.fillStyle = "#fff"; ctx.fill(P); }
    else { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke(P); }
    ctx.restore();
    if (e.needs_details) { ctx.fillStyle = "#ffd54f"; ctx.beginPath(); ctx.arc(x + 11, y - 11, 4, 0, 7); ctx.fill(); }   // "needs details" dot
  }
}

/* Where "here" is: the test crosshair (test mode), else the GPS fix, else null. */
function spotNow() {
  if (APP.ui.testPick) return { lat: MAP.cLat, lon: MAP.cLon, acc: 0, test: true };
  return MAP.you;
}

// ---------- labels around the map (top pill, time, legend) ----------
function updateMapLabels(waiting) {
  const d = APP.D.currents_sscofs, ui = APP.ui, ms = d.times[MAP.frame];
  const spot = spotNow() || { lat: 46.215, lon: -123.955 };                     // crosshair / GPS / channel off Hammond
  const k = cellAt(spot.lat, spot.lon), m = modelAt(k, MAP.frame, ui.depth), a = alongKt(m, k);
  const turn = nextTurn(k, ms), tide = tideAt(ms, spot.lon), tide2 = tideAt(ms + 1800e3, spot.lon);
  const ev = tideEvents("tides_hammond", ms, ms + 24 * 3600e3)[0];
  const where = APP.ui.testPick ? "at crosshair" : MAP.you ? "here" : "off Hammond";
  let top;
  if (waiting) top = `<b>Loading below-surface data…</b>`;
  else if (ui.layer === "current" || ui.layer === "depth") top = a == null ? `<b>No current ${ui.depth === "surface" ? "" : "at this depth "}${where}</b>`
    : `<b class="${a > 0 ? "ebb" : "flood"}">${Math.abs(a) < 0.3 ? "Slack" : a > 0 ? "Ebb" : "Flood"} ${Math.abs(a).toFixed(1)} kt</b> ${where}${turn ? ` · turns ${turn.to} ${fmtT(turn.t)}` : ""}`;
  else if (ui.layer === "sal") top = `<b>Salinity ${m?.s ?? "–"}</b> ${where} · ${depthName(ui.depth)}`;
  else top = `<b>Water ${m?.tf ?? "–"}°F</b> ${where} · ${depthName(ui.depth)}`;
  document.getElementById("pill").innerHTML = `${top}<br>Tide ${tide == null ? "?" : tide.toFixed(1)} ft ${tide2 > tide ? "↑" : "↓"}${ev ? ` · ${ev.type.toLowerCase()} ${ev.v.toFixed(1)} at ${fmtT(ev.t)}` : ""}`;
  const isNow = Math.abs(ms - Date.now()) < 1800e3;
  document.getElementById("timelabel").textContent = `${Math.abs(ms - Date.now()) > 20 * 3600e3 ? fmtWd(ms) + " " : ""}${fmtT(ms)}${isNow ? " · now" : ""}`;
  document.getElementById("nowbtn").hidden = MAP.frame === frameAt(Date.now());   // "Now" chip only when away from now
  document.getElementById("depthlabel").textContent = depthName(ui.depth, true);
  const L = document.getElementById("legend");
  if (ui.layer === "current") L.innerHTML = `<span class="ebb">● ebb</span><span class="flood">● flood</span>${ui.turnLine ? `<span class="turn">— turning</span>` : ""}`;
  else if (ui.layer === "sal") L.innerHTML = `<span>river</span><i class="grad" style="background:linear-gradient(90deg,${[0, 8, 16, 24, 32].map(v => rgba(lift(PAL.sal(v)[0], themeCol().lift), 1)).join(",")})"></i><span>ocean</span>`;
  else if (ui.layer === "temp") L.innerHTML = `<span>41°</span><i class="grad" style="background:linear-gradient(90deg,${[41, 45, 48, 51, 55].map(v => rgba(lift(PAL.temp(v)[0], themeCol().lift), 1)).join(",")})"></i><span>55°F</span>`;
  else L.innerHTML = [[1, "<3"], [4, "3–6"], [10, "6–15"], [20, "15–30"], [40, "30+ ft"]].map(([f, t]) => `<span><b style="color:${rgba(lift(depthColor(f), themeCol().lift), 1)}">■</b>${t}</span>`).join("");
  if (MAP.tapInfo) showSpotInfo();
}
function depthName(dep, short) { return dep === "surface" ? (short ? "Surf" : "surface") : dep === "bottom" ? (short ? "Btm" : "bottom") : `${dep} ft`; }

/* Readout card for a tapped spot: current, salinity, temp at the chosen depth + charted depth now. */
function showSpotInfo() {
  const el = document.getElementById("spotinfo"), t = MAP.tapInfo;
  if (!t) { el.hidden = true; return; }
  const k = cellAt(t.lat, t.lon), m = modelAt(k, MAP.frame, APP.ui.depth), a = alongKt(m, k);
  const cd = chartDepthAt(t.lat, t.lon), tide = tideAt(APP.D.currents_sscofs.times[MAP.frame], t.lon);
  const rows = [];
  if (m && m.u != null) rows.push(`<b class="${a > 0 ? "ebb" : "flood"}">${(Math.hypot(m.u, m.v) * KT_PER_CMS).toFixed(1)} kt</b> toward ${cardinal(toward(m.u, m.v))} · ${Math.abs(a) < 0.3 ? "slack" : a > 0 ? "ebb" : "flood"}`);
  else rows.push("No model current at this depth");
  if (m?.s != null) rows.push(`Salinity ${m.s} · ${m.tf ?? "–"}°F`);
  if (cd != null) rows.push(`Depth now ~${Math.round(cd + (tide || 0))} ft <span class="mut">(chart ${Math.round(cd)} + tide ${tide?.toFixed(1)})</span>`);
  el.innerHTML = `<div class="mut small">${depthName(APP.ui.depth)} · ${fmtT(APP.D.currents_sscofs.times[MAP.frame])}</div>${rows.join("<br>")}<span class="x">✕</span>`;
  el.hidden = false;
}

// ---------- interaction: pan, pinch, wheel, tap ----------
function initMapInput() {
  const cv = MAP.canvas, pts = new Map();
  let start = null, moved = false;
  cv.addEventListener("pointerdown", e => {
    cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.offsetX, e.offsetY]);
    start = { lat: MAP.cLat, lon: MAP.cLon, zoom: MAP.zoom, pts: new Map(pts) }; moved = false;
  });
  cv.addEventListener("pointermove", e => {
    if (!pts.has(e.pointerId) || !start) return;
    pts.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (pts.size === 1 && start.pts.size === 1) {                           // one finger: pan
      const [sx, sy] = [...start.pts.values()][0], [x, y] = pts.get(e.pointerId);
      if (Math.hypot(x - sx, y - sy) > 6) moved = true;
      const cs = cellSize();
      MAP.cLon = start.lon - (x - sx) / cs * DLON0; MAP.cLat = start.lat + (y - sy) / cs * DLAT0;
      clampView();                                                          // stop at the edge (no blank space)
    } else if (pts.size === 2 && start.pts.size === 2) {                    // two fingers: pinch zoom
      const [a, b] = [...pts.values()], [a0, b0] = [...start.pts.values()];
      MAP.zoom = Math.max(minZoom(), Math.min(MAX_ZOOM, start.zoom * Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.hypot(a0[0] - b0[0], a0[1] - b0[1])));
      clampView();
      moved = true;
    }
    drawMap();
  });
  const end = e => {
    if (pts.size === 1 && !moved && start) onMapTap(e.offsetX, e.offsetY);
    pts.delete(e.pointerId); start = pts.size ? { lat: MAP.cLat, lon: MAP.cLon, zoom: MAP.zoom, pts: new Map(pts) } : null;
  };
  cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", e => { pts.delete(e.pointerId); start = null; });
  cv.addEventListener("wheel", e => { e.preventDefault(); MAP.zoom = Math.max(minZoom(), Math.min(MAX_ZOOM, MAP.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15))); drawMap(); }, { passive: false });
  window.addEventListener("resize", drawMap);
  document.getElementById("spotinfo").addEventListener("click", () => { MAP.tapInfo = null; showSpotInfo(); drawMap(); });
}

function onMapTap(x, y) {
  if (MAP.moveEntry) { finishMovePin(...toLL(x, y)); return; }               // "move pin" mode from a log entry
  for (const e of [...(APP.logs || [])].reverse()) {                          // pins first (newest on top)
    if (e.deleted || e.lat == null) continue;
    const [px, py] = toXY(e.lat, e.lon);
    if (Math.hypot(px - x, py - 10 - y) < 20) { openPinCard(e); return; }
  }
  const [lat, lon] = toLL(x, y);
  MAP.tapInfo = cellAt(lat, lon) >= 0 || chartDepthAt(lat, lon) != null ? { lat, lon } : null;
  showSpotInfo(); drawMap();
}

// ---------- controls ----------
function initMapControls() {
  const d = APP.D.currents_sscofs, ts = document.getElementById("timeslider");
  ts.max = d.frames.length - 1;
  MAP.frame = frameAt(Date.now()); ts.value = MAP.frame;
  ts.addEventListener("input", () => { MAP.frame = +ts.value; drawMap(); });
  document.getElementById("play").addEventListener("click", togglePlay);
  document.getElementById("nowbtn").addEventListener("click", () => {      // snap the time slider back to the current hour
    if (MAP.playing) togglePlay();                                          // stop the animation if it's running
    MAP.frame = frameAt(Date.now()); ts.value = MAP.frame; drawMap();
  });
  const ds = document.getElementById("depthslider");
  ds.max = DEPTH_CHOICES.length - 1; ds.value = DEPTH_CHOICES.indexOf(APP.ui.depth);
  ds.addEventListener("input", () => {
    APP.ui.depth = DEPTH_CHOICES[+ds.value]; saveUI();
    if (APP.ui.depth !== "surface") ensureDepthData().then(drawMap);
    drawMap();
  });
  document.getElementById("locate").addEventListener("click", () => {
    startGPS();
    if (MAP.you) { MAP.cLat = MAP.you.lat; MAP.cLon = MAP.you.lon; MAP.zoom = Math.max(MAP.zoom, 2); drawMap(); }
    else toast("Finding your location…", 2500);
  });
  document.getElementById("layers").addEventListener("click", openLayerSheet);
}
function togglePlay() {
  const btn = document.getElementById("play"), ts = document.getElementById("timeslider");
  if (MAP.playing) { clearInterval(MAP.playing); MAP.playing = null; btn.textContent = "▶"; return; }
  btn.textContent = "❚❚";
  MAP.playing = setInterval(() => { MAP.frame = (MAP.frame + 1) % (+ts.max + 1); ts.value = MAP.frame; drawMap(); }, 700);
}

function openLayerSheet() {
  const ui = APP.ui, L = [["current", icon("current", 26), "Current"], ["sal", icon("salt", 26), "Salinity"], ["temp", icon("temp", 26), "Water temp"], ["depth", icon("depth", 26), "Depth"]];
  const FM = [["arrows", "Arrows"], ["lines", "Moving lines"], ["off", "Off"]];      // flow display (flow.js)
  const T = [["turnLine", "Turning line (current view)"], ["salmonMarks", "Salmon fishing landmarks"], ["navAids", "Navigation buoys & markers (coming)"]];
  const body = sheet(`<h3>Map type</h3><div class="mt">${L.map(([id, ic, n]) => `<button data-l="${id}" class="${ui.layer === id ? "on" : ""}"><b>${ic}</b>${n}</button>`).join("")}</div>
    <h3>Flow</h3><div class="mt mt3">${FM.map(([id, n]) => `<button data-fm="${id}" class="${flowMode() === id ? "on" : ""}">${n}</button>`).join("")}</div>
    <h3>Show on map</h3>${T.map(([id, n]) => `<label class="tg">${n}<input type="checkbox" data-t="${id}" ${ui[id] ? "checked" : ""} ${id === "navAids" ? "disabled" : ""}></label>`).join("")}`);
  body.querySelectorAll("[data-l]").forEach(b => b.onclick = () => {
    ui.layer = b.dataset.l; saveUI();
    if (ui.layer === "sal" || ui.layer === "temp") ensureDepthData().then(drawMap);
    if (ui.layer === "depth") ensureDepthGrid().then(drawMap);
    closeSheet(); drawMap();
  });
  body.querySelectorAll("[data-fm]").forEach(b => b.onclick = () => {
    ui.flowMode = b.dataset.fm; saveUI();
    body.querySelectorAll("[data-fm]").forEach(x => x.classList.toggle("on", x === b)); drawMap();
  });
  body.querySelectorAll("[data-t]").forEach(c => c.onchange = () => { ui[c.dataset.t] = c.checked; saveUI(); drawMap(); });
}

// ---------- GPS ----------
let gpsWatch = null;
function startGPS() {
  if (gpsWatch != null || !navigator.geolocation) return;
  gpsWatch = navigator.geolocation.watchPosition(p => {
    MAP.you = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now(),
      speed: p.coords.speed, heading: p.coords.heading };
    MAP.track.push({ lat: MAP.you.lat, lon: MAP.you.lon, t: MAP.you.t });
    MAP.track = MAP.track.filter(x => Date.now() - x.t < 10 * 60e3);           // keep only the last 10 minutes
    drawMap();
  }, () => { toast("Location unavailable: allow location for this site in your browser settings.", 5000); }, { enableHighAccuracy: true, maximumAge: 5000 });
}
/* Heading (deg) and speed (kt) over the last ~2 minutes of GPS, or null. */
function recentMotion() {
  const tr = MAP.track.filter(x => Date.now() - x.t < 2.5 * 60e3);
  if (tr.length < 2) return null;
  const a = tr[0], b = tr[tr.length - 1];
  const dy = (b.lat - a.lat) * 111320, dx = (b.lon - a.lon) * 111320 * Math.cos(a.lat * Math.PI / 180);
  const dist = Math.hypot(dx, dy), dt = (b.t - a.t) / 1000;
  if (dist < 25 || dt < 20) return null;                                     // basically sitting still
  return { heading: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360, speed_kt: dist / dt * 1.94384 };
}

async function initMap() {
  MAP.canvas = document.getElementById("map");
  try { MAP.marks = await (await fetch("landmarks/salmon_landmarks.geojson")).json(); } catch (e) { MAP.marks = null; }
  initMapInput(); initMapControls();
  ensureDepthGrid().then(() => { buildBase(); drawMap(); });                // small; hi-res map, taps and snapshots use it
  if (APP.ui.depth !== "surface" || APP.ui.layer === "sal" || APP.ui.layer === "temp") ensureDepthData().then(drawMap);
  drawMap();
}
