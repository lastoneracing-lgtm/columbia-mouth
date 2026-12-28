/* High-resolution map drawing (added 2026-12-27 for a more polished, zoomable map).

   The NOAA model gives values on 300 m squares; the charted depth grid (NOAA BlueTopo) is 50 m and lines up
   exactly with it (same west/north edges). So we:
     1. make a LAND MASK from the 50 m grid (no data, or higher than ~9 ft above MLLW ≈ above high tide),
     2. colour every 50 m water pixel by BLENDING the four nearest model squares (bilinear), so colours flow
        smoothly instead of showing 300 m blocks,
     3. draw land on top: a flat fill with STYLISED "topo" contour lines (distance inland + a little noise: meant to
        look good, not to be real elevation) and a crisp vector COASTLINE traced at the land/water edge,
     4. place flow arrows evenly in SCREEN space (same spacing at any zoom), sampling the blended field,
     5. draw the turning line as a smooth contour (marching squares on the 300 m model grid).
   Everything heavy is cached and only rebuilt when the hour / depth / layer / theme changes. */

const R = {
  base: null,              // static: {mask, coastSegs, landCanvas(theme)} built once the depth grid loads
  field: { key: null },    // model field on the 300 m lattice for the current hour+depth (U, V, A, S, T)
  water: { key: null, canvas: null },
  land: { theme: null, canvas: null },
};
const LAND_FT = -9;        // chart "depth" shallower than −9 ft (i.e. ~9 ft above MLLW, above typical high tide) = land

// ---------- 1. static base: land mask, distance inland, coastline ----------
function buildBase() {
  const G = APP.depthGrid;
  if (!G || R.base) return R.base;
  const g = G.grid, n = g.nx * g.ny, mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const v = G.ft[i]; mask[i] = Number.isNaN(v) || v < LAND_FT ? 1 : 0; }

  // Distance inland (in 50 m pixels) with a two-pass chamfer transform: 0 at the shore, growing inland.
  const dist = new Float32Array(n).fill(1e9);
  for (let i = 0; i < n; i++) if (!mask[i]) dist[i] = 0;
  const D1 = 1, D2 = 1.4142;
  for (let r = 0; r < g.ny; r++) for (let c = 0; c < g.nx; c++) {
    const i = r * g.nx + c; if (!mask[i]) continue;
    let d = dist[i];
    if (c > 0) d = Math.min(d, dist[i - 1] + D1);
    if (r > 0) { d = Math.min(d, dist[i - g.nx] + D1); if (c > 0) d = Math.min(d, dist[i - g.nx - 1] + D2); if (c < g.nx - 1) d = Math.min(d, dist[i - g.nx + 1] + D2); }
    dist[i] = d;
  }
  for (let r = g.ny - 1; r >= 0; r--) for (let c = g.nx - 1; c >= 0; c--) {
    const i = r * g.nx + c; if (!mask[i]) continue;
    let d = dist[i];
    if (c < g.nx - 1) d = Math.min(d, dist[i + 1] + D1);
    if (r < g.ny - 1) { d = Math.min(d, dist[i + g.nx] + D1); if (c < g.nx - 1) d = Math.min(d, dist[i + g.nx + 1] + D2); if (c > 0) d = Math.min(d, dist[i + g.nx - 1] + D2); }
    dist[i] = d;
  }

  // Soft mask: the 0/1 land mask blurred a little (two 3x3 box passes), so the traced shoreline follows smooth
  // diagonals instead of 50 m stair-steps. The land picture uses the same soft mask, so both always agree.
  let soft = Float32Array.from(mask);
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(n);
    for (let r = 0; r < g.ny; r++) for (let c = 0; c < g.nx; c++) {
      let sum = 0, cnt = 0;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const rr = r + dr, cc = c + dc; if (rr < 0 || cc < 0 || rr >= g.ny || cc >= g.nx) continue;
        sum += soft[rr * g.nx + cc]; cnt++;
      }
      out[r * g.nx + c] = sum / cnt;
    }
    soft = out;
  }
  // Coastline: marching squares on the soft mask at level 0.5, with linear interpolation along each edge.
  const segs = [];                                             // flat array: lon1, lat1, lon2, lat2, …
  const lonOf = c => g.west + (c + 0.5) * g.dlon, latOf = r => g.north - (r + 0.5) * g.dlat;
  for (let r = 0; r < g.ny - 1; r++) for (let c = 0; c < g.nx - 1; c++) {
    const v = [soft[r * g.nx + c], soft[r * g.nx + c + 1], soft[(r + 1) * g.nx + c + 1], soft[(r + 1) * g.nx + c]];  // TL, TR, BR, BL
    const pos = [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]];
    const pts = [];
    for (let k = 0; k < 4; k++) {
      const a = v[k], b = v[(k + 1) % 4];
      if ((a >= 0.5) !== (b >= 0.5)) {
        const t = (0.5 - a) / (b - a), p = pos[k], q = pos[(k + 1) % 4];
        pts.push([lonOf(p[0] + t * (q[0] - p[0])), latOf(p[1] + t * (q[1] - p[1]))]);
      }
    }
    if (pts.length >= 2) segs.push(pts[0][0], pts[0][1], pts[1][0], pts[1][1]);
    if (pts.length === 4) segs.push(pts[2][0], pts[2][1], pts[3][0], pts[3][1]);
  }
  R.base = { g, mask, soft, dist, coast: new Float32Array(segs) };
  return R.base;
}

/* Smooth pseudo-random "terrain" noise (value noise, 2 octaves) so contour lines wobble like real topo. */
function hash2(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, s = t => t * t * (3 - 2 * t);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * s(xf) + (c - a) * s(yf) + (a - b - c + d) * s(xf) * s(yf);
}

// ---------- 3. land picture (2x the depth grid for smoother edges and contours) ----------
function landCanvas() {
  const B = buildBase(); if (!B) return null;
  const theme = APP.ui.theme;
  if (R.land.theme === theme) return R.land.canvas;
  const g = B.g, S = 2, W = g.nx * S, H = g.ny * S, dark = theme === "dark";
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(W, H), px = img.data;
  const base = dark ? [12, 24, 36] : [233, 236, 228], hi = dark ? [22, 40, 56] : [214, 222, 210];   // land fill, inland shade
  const line = dark ? [70, 120, 160] : [150, 168, 150];                                             // contour colour
  // bilinear sample of a per-pixel field at 2x position (x, y in 2x pixels)
  const samp = (arr, x, y) => {
    const fx = Math.min(g.nx - 1.001, Math.max(0, x / S - 0.5)), fy = Math.min(g.ny - 1.001, Math.max(0, y / S - 0.5));
    const c = Math.floor(fx), r = Math.floor(fy), tx = fx - c, ty = fy - r, i = r * g.nx + c;
    return arr[i] * (1 - tx) * (1 - ty) + arr[i + 1] * tx * (1 - ty) + arr[i + g.nx] * (1 - tx) * ty + arr[i + g.nx + 1] * tx * ty;
  };
  const elev = new Float32Array(W * H), isLand = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const m = samp(B.soft, x, y); if (m < 0.5) continue;                      // water: transparent (same soft edge as the coastline)
    const i = y * W + x; isLand[i] = 1;
    const d = Math.min(samp(B.dist, x, y), 400);
    // "elevation" = distance inland, gently compressed, wobbled by noise so it reads as hills, not rings
    elev[i] = Math.pow(d, 0.75) * (0.75 + 0.5 * vnoise(x / 70, y / 70)) + 6 * vnoise(x / 22 + 9, y / 22 + 4);
  }
  const STEP = 5;                                                             // contour spacing (arbitrary units)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; if (!isLand[i]) continue;
    const e = elev[i], t = Math.min(1, e / 60);
    let col = base.map((b, k) => Math.round(b + (hi[k] - b) * t));             // a touch lighter/darker inland
    const band = Math.floor(e / STEP);
    const edge = (x + 1 < W && isLand[i + 1] && Math.floor(elev[i + 1] / STEP) !== band) || (y + 1 < H && isLand[i + W] && Math.floor(elev[i + W] / STEP) !== band);
    if (edge) { const a = band % 4 === 0 ? 0.55 : 0.28; col = col.map((v, k) => Math.round(v + (line[k] - v) * a)); }   // every 4th line stronger
    px.set([col[0], col[1], col[2], 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  R.land = { theme, canvas: cv };
  return cv;
}

// ---------- model field for the shown hour + depth, on the 300 m lattice ----------
function modelField() {
  const d = APP.D.currents_sscofs, ui = APP.ui, key = `${d.cycle}|${MAP.frame}|${ui.depth}|${APP.depthData ? APP.depthData.cycle : "-"}`;
  if (R.field.key === key) return R.field;
  const g = d.grid, n = g.nx * g.ny;
  const U = new Float32Array(n).fill(NaN), V = new Float32Array(n).fill(NaN), A = new Float32Array(n).fill(NaN),
    S = new Float32Array(n).fill(NaN), T = new Float32Array(n).fill(NaN);
  d.cells.ix.forEach((ix, k) => {
    const m = modelAt(k, MAP.frame, ui.depth); if (!m) return;
    const i = d.cells.iy[k] * g.nx + ix;
    if (m.u != null) { U[i] = m.u; V[i] = m.v; A[i] = alongKt(m, k); }
    if (m.s != null) S[i] = m.s;
    if (m.tf != null) T[i] = m.tf;
  });
  R.field = { key, g, U, V, A, S, T };
  return R.field;
}
/* Bilinear blend of a lattice field at lon/lat, ignoring missing corners (weights renormalised).
   Returns NaN if all four corners are missing. */
function sampleField(arr, lat, lon) {
  const g = R.field.g, fx = (lon - g.west) / g.dlon - 0.5, fy = (lat - g.south) / g.dlat - 0.5;
  const c = Math.floor(fx), r = Math.floor(fy), tx = fx - c, ty = fy - r;
  let sum = 0, wsum = 0;
  for (const [dc, dr, w] of [[0, 0, (1 - tx) * (1 - ty)], [1, 0, tx * (1 - ty)], [0, 1, (1 - tx) * ty], [1, 1, tx * ty]]) {
    const cc = c + dc, rr = r + dr; if (cc < 0 || rr < 0 || cc >= g.nx || rr >= g.ny) continue;
    const v = arr[rr * g.nx + cc]; if (Number.isNaN(v) || w <= 0) continue;
    sum += v * w; wsum += w;
  }
  return wsum > 0.05 ? sum / wsum : NaN;
}

// ---------- 2. water picture: every 50 m water pixel coloured from the blended field ----------
function waterCanvas() {
  const B = buildBase(); if (!B) return null;
  const ui = APP.ui, F = modelField(), g = B.g, T = themeCol();
  const key = `${F.key}|${ui.layer}|${ui.theme}`;
  if (R.water.key === key) return R.water.canvas;
  const cv = R.water.canvas || document.createElement("canvas"); cv.width = g.nx; cv.height = g.ny;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(g.nx, g.ny), px = img.data;
  const waterBase = T.dark ? [12, 34, 54] : [203, 216, 214];
  const ms = APP.D.currents_sscofs.times[MAP.frame];
  const colTide = ui.layer === "depth" ? Array.from({ length: g.nx }, (_, c) => tideAt(ms, g.west + (c + 0.5) * g.dlon) ?? 0) : null;
  for (let r = 0; r < g.ny; r++) {
    const lat = g.north - (r + 0.5) * g.dlat;
    for (let c = 0; c < g.nx; c++) {
      const i = r * g.nx + c; if (B.mask[i]) continue;                      // land: drawn later
      const lon = g.west + (c + 0.5) * g.dlon;
      let col = waterBase, a = 1;
      if (ui.layer === "depth") col = lift(depthColor(APP.depthGrid.ft[i] + colTide[c]), T.lift);
      else {
        const v = sampleField(ui.layer === "current" ? F.A : ui.layer === "sal" ? F.S : F.T, lat, lon);
        if (!Number.isNaN(v)) {
          const p = ui.layer === "current" ? PAL.current(v) : ui.layer === "sal" ? PAL.sal(v) : PAL.temp(v);
          const pc = lift(p[0], T.lift); a = p[1];
          col = col.map((b, k) => Math.round(b + (pc[k] - b) * a));           // blend over the water base
        }
      }
      px.set([col[0], col[1], col[2], 255], i * 4);
    }
  }
  ctx.putImageData(img, 0, 0);
  R.water = { key, canvas: cv };
  return cv;
}

// ---------- draw everything hi-res (called from map.js drawNow when the depth grid is ready) ----------
function drawHiRes(ctx, T, waiting) {
  const B = buildBase(), g = B.g, ui = APP.ui;
  const [x0, y0] = toXY(g.north, g.west), [x1, y1] = toXY(g.north - g.ny * g.dlat, g.west + g.nx * g.dlon);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  if (!waiting) ctx.drawImage(waterCanvas(), x0, y0, x1 - x0, y1 - y0);
  else { ctx.fillStyle = T.water; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); }

  // turning line: smooth zero-contour of the along-channel speed (only where water is really moving)
  if (ui.layer === "current" && ui.turnLine && !waiting) {
    const F = modelField(), mg = F.g, cs = (x1 - x0) / (g.nx * g.dlon) * mg.dlon;   // px per model square
    const P = (fx, fy) => toXY(mg.south + (fy + 0.5) * mg.dlat, mg.west + (fx + 0.5) * mg.dlon);
    ctx.strokeStyle = T.turn; ctx.lineWidth = Math.max(1.8, Math.min(3, cs / 6)); ctx.lineCap = "round"; ctx.beginPath();
    for (let r = 0; r < mg.ny - 1; r++) for (let c = 0; c < mg.nx - 1; c++) {
      const v = [F.A[r * mg.nx + c], F.A[r * mg.nx + c + 1], F.A[(r + 1) * mg.nx + c + 1], F.A[(r + 1) * mg.nx + c]];   // BL, BR, TR, TL (lat up)
      if (v.some(Number.isNaN) || Math.max(...v.map(Math.abs)) < 0.35) continue;
      const pts = [], E = [[0, 1, [c, r], [c + 1, r]], [1, 2, [c + 1, r], [c + 1, r + 1]], [2, 3, [c + 1, r + 1], [c, r + 1]], [3, 0, [c, r + 1], [c, r]]];
      for (const [i, j, p, q] of E) if ((v[i] > 0) !== (v[j] > 0)) { const t = v[i] / (v[i] - v[j]); pts.push(P(p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]))); }
      if (pts.length >= 2) { ctx.moveTo(...pts[0]); ctx.lineTo(...pts[1]); }
      if (pts.length === 4) { ctx.moveTo(...pts[2]); ctx.lineTo(...pts[3]); }
    }
    ctx.stroke();
  }

  // land on top (hides any model colour that strays past the shore), then the coastline
  const lc = landCanvas(); if (lc) ctx.drawImage(lc, x0, y0, x1 - x0, y1 - y0);
  ctx.strokeStyle = T.dark ? "rgba(150,205,240,.75)" : "rgba(60,95,95,.85)"; ctx.lineWidth = MAP.zoom > 2.5 ? 1.8 : 1.2; ctx.beginPath();
  const C = B.coast;
  for (let i = 0; i < C.length; i += 4) {
    const [ax, ay] = toXY(C[i + 1], C[i]); if ((ax < -20 || ax > MAP.W + 20) && (ay < -20 || ay > MAP.H + 20)) continue;
    const [bx, by] = toXY(C[i + 3], C[i + 2]); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
  }
  ctx.stroke();

  // flow arrows: an even screen grid, sampled from the blended field (skips land and still water)
  if (ui.arrows && !waiting) {
    const F = modelField(), STEP = 22, mg = B.g;
    ctx.fillStyle = T.arrow + ".85)";
    for (let y = STEP / 2; y < MAP.H; y += STEP) for (let x = STEP / 2; x < MAP.W; x += STEP) {
      const [lat, lon] = toLL(x, y);
      const c = Math.floor((lon - mg.west) / mg.dlon), r = Math.floor((mg.north - lat) / mg.dlat);
      if (c < 0 || r < 0 || c >= mg.nx || r >= mg.ny || B.mask[r * mg.nx + c]) continue;
      const u = sampleField(F.U, lat, lon), v = sampleField(F.V, lat, lon);
      if (Number.isNaN(u)) continue;
      const s = Math.hypot(u, v) * KT_PER_CMS; if (s < 0.25) continue;
      const L = 3 + Math.min(s, 5) * 3.2, a = Math.atan2(-v, u);
      const tx = x - L * Math.cos(a), ty = y - L * Math.sin(a), hx = x + L * .4 * Math.cos(a), hy = y + L * .4 * Math.sin(a);
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(hx + Math.sin(a) * 1.7, hy - Math.cos(a) * 1.7);
      ctx.arc(hx, hy, 1.7, a - Math.PI / 2, a + Math.PI / 2); ctx.closePath(); ctx.fill();
    }
  }
}
