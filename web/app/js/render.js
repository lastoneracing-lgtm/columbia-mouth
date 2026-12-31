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
   Everything heavy is cached and only rebuilt when the hour / depth / layer / theme changes.

   2026-12-29: the map got bigger and phone-shaped. Two depth grids now:
     - INNER: depth.png, 50 m, Buoy 10 → Tongue Point (the detailed fishing area, as before)
     - OUTER: depth_outer.png, 100 m, the whole base map (Seaside → Willapa Bay, ~8 km of ocean, upriver past Svensen)
   The outer one is drawn first and the inner one on top. Land "topo" lines always come from the OUTER grid's
   distance-inland, measured in meters, so the contours run continuously across the seam between the two.
   The model currents now reach ~5 mi seaward; out there the file stores 900 m blocks (cells.size 3), and the
   colours fade out over the last ~1 km of model data so there's no hard edge. */

const R = {
  base: null,              // = R.inner once both grids are built (kept for older checks: "if (buildBase())")
  inner: null, outer: null, // per grid: {g, ft, mask, soft, dist, coast}
  field: { key: null },    // model field on the 300 m lattice for the current hour+depth (U, V, A, S, T, C)
  water: { key: null, canvas: null },       // inner water picture (50 m pixels)
  ostat: { key: null, canvas: null },       // outer water base (100 m pixels), changes only with theme (or tide, depth view)
  odyn: { key: null, canvas: null, box: null }, // outer model colours (only the part the model covers)
  land: { inner: { theme: null }, outer: { theme: null } },
};
const LAND_FT = -9;        // chart "depth" shallower than −9 ft (i.e. ~9 ft above MLLW, above typical high tide) = land
// Fixed origin for anything "world-anchored" (topo noise, flow-arrow grid): the outer grid's SW corner.
const WORLD = { west: -124.25, south: 45.84, mLon: 111_320 * Math.cos(46.23 * Math.PI / 180), mLat: 111_320 };

// ---------- 1. static base: land mask, distance inland, coastline (for one grid) ----------
function buildBase() {
  if (R.base) return R.base;
  if (!APP.depthGrid || !APP.outerGrid) return null;                        // need both grids
  R.inner = makeBase(APP.depthGrid);
  R.outer = makeBase(APP.outerGrid);
  // The outer coastline is only used outside the inner box (inside it the 50 m coastline is sharper).
  const ib = gridBox(R.inner.g), C = R.outer.coast, keep = [];
  for (let i = 0; i < C.length; i += 4) {
    const lon = (C[i] + C[i + 2]) / 2, lat = (C[i + 1] + C[i + 3]) / 2;
    if (!(lon > ib.west && lon < ib.east && lat > ib.south && lat < ib.north)) keep.push(C[i], C[i + 1], C[i + 2], C[i + 3]);
  }
  R.outer.coast = new Float32Array(keep);
  R.base = R.inner;
  return R.base;
}
/* Edges of a depth grid (row 0 = north). */
function gridBox(g) { return { west: g.west, north: g.north, east: g.west + g.nx * g.dlon, south: g.north - g.ny * g.dlat }; }
/* Is this spot land? Inner (50 m) grid where it covers, else the outer (100 m) grid; outside both = land. */
function landAt(lat, lon) {
  for (const B of [R.inner, R.outer]) {
    const g = B.g, c = Math.floor((lon - g.west) / g.dlon), r = Math.floor((g.north - lat) / g.dlat);
    if (c >= 0 && r >= 0 && c < g.nx && r < g.ny) return !!B.mask[r * g.nx + c];
  }
  return true;
}
function makeBase(G) {
  const g = G.grid, n = g.nx * g.ny, mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const v = G.ft[i]; mask[i] = Number.isNaN(v) || v < LAND_FT ? 1 : 0; }

  // Distance inland (in grid pixels) with a two-pass chamfer transform: 0 at the shore, growing inland.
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
  return { g, ft: G.ft, mask, soft, dist, coast: new Float32Array(segs) };
}

/* Smooth pseudo-random "terrain" noise (value noise, 2 octaves) so contour lines wobble like real topo. */
function hash2(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, s = t => t * t * (3 - 2 * t);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * s(xf) + (c - a) * s(yf) + (a - b - c + d) * s(xf) * s(yf);
}

// ---------- 3. land picture (2x the grid's pixels for smoother edges and contours) ----------
/* Bilinear sample of a per-pixel array of base B at lon/lat (clamped to the grid). */
function sampLL(B, arr, lat, lon) {
  const g = B.g, fx = Math.min(g.nx - 1.001, Math.max(0, (lon - g.west) / g.dlon - 0.5)),
    fy = Math.min(g.ny - 1.001, Math.max(0, (g.north - lat) / g.dlat - 0.5));
  const c = Math.floor(fx), r = Math.floor(fy), tx = fx - c, ty = fy - r, i = r * g.nx + c;
  return arr[i] * (1 - tx) * (1 - ty) + arr[i + 1] * tx * (1 - ty) + arr[i + g.nx] * (1 - tx) * ty + arr[i + g.nx + 1] * tx * ty;
}
/* which = "inner" | "outer". The SHAPE of the land comes from that grid's soft mask; the "elevation" (and so the
   contour lines) always from the outer grid's distance inland in meters plus world-anchored noise, so contours
   line up across the seam. Both pictures overlap inside the inner box; the inner one is drawn on top. */
function landCanvas(which) {
  const B = buildBase() && R[which]; if (!B) return null;
  const theme = APP.ui.theme, cache = R.land[which];
  if (cache.theme === theme) return cache.canvas;
  const O = R.outer, ib = gridBox(R.inner.g);
  const g = B.g, S = 2, W = g.nx * S, H = g.ny * S, dark = theme === "dark";
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(W, H), px = img.data;
  const base = dark ? [12, 24, 36] : [233, 236, 228], hi = dark ? [22, 40, 56] : [214, 222, 210];   // land fill, inland shade
  const line = dark ? [70, 120, 160] : [150, 168, 150];                                             // contour colour
  const elev = new Float32Array(W * H), isLand = new Uint8Array(W * H), cellM = O.g.cell_m || 100;
  for (let y = 0; y < H; y++) {
    const lat = g.north - (y + 0.5) / S * g.dlat, Y = (lat - WORLD.south) * WORLD.mLat;              // meters north of origin
    for (let x = 0; x < W; x++) {
      const lon = g.west + (x + 0.5) / S * g.dlon;
      if (sampLL(B, B.soft, lat, lon) < 0.5) continue;                       // water: transparent (same soft edge as the coastline)
      const i = y * W + x; isLand[i] = 1;
      const X = (lon - WORLD.west) * WORLD.mLon;
      const d = Math.min(sampLL(O, O.dist, lat, lon) * cellM, 20000) / 50; // distance inland, in 50 m units (as before)
      // "elevation" = distance inland, gently compressed, wobbled by noise so it reads as hills, not rings
      elev[i] = Math.pow(d, 0.75) * (0.75 + 0.5 * vnoise(X / 1750, Y / 1750)) + 6 * vnoise(X / 550 + 9, Y / 550 + 4);
    }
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
  R.land[which] = { theme, canvas: cv };
  return cv;
}

// ---------- model field for the shown hour + depth, on the 300 m lattice ----------
function modelField() {
  const d = APP.D.currents_sscofs, ui = APP.ui, key = `${d.cycle}|${MAP.frame}|${ui.depth}|${APP.depthData ? APP.depthData.cycle : "-"}`;
  if (R.field.key === key) return R.field;
  const g = d.grid, n = g.nx * g.ny;
  const U = new Float32Array(n).fill(NaN), V = new Float32Array(n).fill(NaN), A = new Float32Array(n).fill(NaN),
    S = new Float32Array(n).fill(NaN), T = new Float32Array(n).fill(NaN), C = new Uint8Array(n);   // C = 1: part of a merged block
  d.cells.ix.forEach((ix, k) => {
    const m = modelAt(k, MAP.frame, ui.depth); if (!m) return;
    const sz = d.cells.size?.[k] || 1, h = (sz - 1) / 2, iy = d.cells.iy[k];
    // a merged 900 m block fills all 9 of its 300 m lattice spots, so the blend has no holes offshore
    for (let dy = -h; dy <= h; dy++) for (let dx = -h; dx <= h; dx++) {
      const i = (iy + dy) * g.nx + ix + dx; if (i < 0 || i >= n) continue;
      if (m.u != null) { U[i] = m.u; V[i] = m.v; A[i] = alongKt(m, k); }
      if (m.s != null) S[i] = m.s;
      if (m.tf != null) T[i] = m.tf;
      if (sz > 1) C[i] = 1;
    }
  });
  R.field = { key, g, U, V, A, S, T, C };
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

/* 0 → 1 fade near the edge of the model area (last ~12 lattice squares ≈ 3.6 km), so colours melt into the plain
   ocean instead of stopping at a straight line. Smoothstep so the fade has no visible start or end. */
function edgeFade(lat, lon) {
  const g = R.field.g, fx = (lon - g.west) / g.dlon, fy = (lat - g.south) / g.dlat;
  const t = Math.max(0, Math.min(1, (Math.min(fx, g.nx - fx, fy, g.ny - fy) - 0.5) / 12));
  return t * t * (3 - 2 * t);
}
/* Plain water colour, a little darker where it's deep (gives the ocean some shape). ft = chart depth, ft. */
function waterBase(ft, dark) {
  const t = Number.isNaN(ft) ? 0.5 : Math.max(0, Math.min(1, ft / 150));
  const a = dark ? [16, 42, 64] : [212, 224, 220], b = dark ? [7, 24, 41] : [182, 201, 203];   // shallow → deep
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
/* Colour of one water pixel for the current layer, blended over the base. Returns [r,g,b] or null (no model value). */
function layerPixel(ui, F, T, lat, lon, baseCol) {
  const v = sampleField(ui.layer === "current" ? F.A : ui.layer === "sal" ? F.S : F.T, lat, lon);
  if (Number.isNaN(v)) return null;
  const p = ui.layer === "current" ? PAL.current(v) : ui.layer === "sal" ? PAL.sal(v) : PAL.temp(v);
  const pc = lift(p[0], T.lift), a = p[1] * edgeFade(lat, lon);
  return baseCol.map((b, k) => Math.round(b + (pc[k] - b) * a));
}

// ---------- 2. water picture: every 50 m water pixel coloured from the blended field ----------
function waterCanvas() {
  const B = buildBase(); if (!B) return null;
  const ui = APP.ui, F = modelField(), g = B.g, T = themeCol();
  const key = `${F.key}|${ui.layer}|${ui.theme}`;
  if (R.water.key === key) return R.water.canvas;
  const cv = R.water.canvas || document.createElement("canvas"); cv.width = g.nx; cv.height = g.ny;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(g.nx, g.ny), px = img.data;
  const ms = APP.D.currents_sscofs.times[MAP.frame];
  const colTide = ui.layer === "depth" ? Array.from({ length: g.nx }, (_, c) => tideAt(ms, g.west + (c + 0.5) * g.dlon) ?? 0) : null;
  for (let r = 0; r < g.ny; r++) {
    const lat = g.north - (r + 0.5) * g.dlat;
    for (let c = 0; c < g.nx; c++) {
      const i = r * g.nx + c; if (B.mask[i]) continue;                      // land: drawn later
      const lon = g.west + (c + 0.5) * g.dlon;
      let col = waterBase(B.ft[i], T.dark);
      if (ui.layer === "depth") col = lift(depthColor(B.ft[i] + colTide[c]), T.lift);
      else col = layerPixel(ui, F, T, lat, lon, col) || col;                 // model colour blended over the water base
      px.set([col[0], col[1], col[2], 255], i * 4);
    }
  }
  ctx.putImageData(img, 0, 0);
  R.water = { key, canvas: cv };
  return cv;
}

// ---------- 2b. outer water: a static base (whole wide map) + model colours where the model reaches ----------
function outerStatic() {
  const O = R.outer, g = O.g, ui = APP.ui, T = themeCol(), depthView = ui.layer === "depth";
  const key = `${ui.theme}|${depthView ? MAP.frame : "-"}`;                 // depth view changes with the tide
  if (R.ostat.key === key) return R.ostat.canvas;
  const ib = gridBox(R.inner.g), ms = APP.D.currents_sscofs.times[MAP.frame];
  const cv = R.ostat.canvas || document.createElement("canvas"); cv.width = g.nx; cv.height = g.ny;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(g.nx, g.ny), px = img.data;
  const colTide = depthView ? Array.from({ length: g.nx }, (_, c) => tideAt(ms, g.west + (c + 0.5) * g.dlon) ?? 0) : null;
  for (let r = 0; r < g.ny; r++) {
    const lat = g.north - (r + 0.5) * g.dlat;
    for (let c = 0; c < g.nx; c++) {
      const i = r * g.nx + c; if (O.mask[i]) continue;                      // land: drawn later
      const lon = g.west + (c + 0.5) * g.dlon;
      const col = depthView ? lift(depthColor(O.ft[i] + colTide[c]), T.lift) : waterBase(O.ft[i], T.dark);
      px[i * 4] = col[0]; px[i * 4 + 1] = col[1]; px[i * 4 + 2] = col[2]; px[i * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  R.ostat = { key, canvas: cv };
  return cv;
}
/* Model colours on the outer grid, only over the part the model covers. */
function outerDynamic() {
  const O = R.outer, g = O.g, ui = APP.ui, F = modelField(), T = themeCol(), mg = F.g;
  const key = `${F.key}|${ui.layer}|${ui.theme}`;
  if (R.odyn.key === key) return R.odyn;
  const ib = gridBox(R.inner.g);
  // outer-grid pixel range covering the model lattice
  const c0 = Math.max(0, Math.floor((mg.west - g.west) / g.dlon)), c1 = Math.min(g.nx, Math.ceil((mg.west + mg.nx * mg.dlon - g.west) / g.dlon));
  const r0 = Math.max(0, Math.floor((g.north - (mg.south + mg.ny * mg.dlat)) / g.dlat)), r1 = Math.min(g.ny, Math.ceil((g.north - mg.south) / g.dlat));
  const W = Math.max(1, c1 - c0), H = Math.max(1, r1 - r0);
  const cv = R.odyn.canvas || document.createElement("canvas"); cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d"), img = ctx.createImageData(W, H), px = img.data;
  for (let r = r0; r < r1; r++) {
    const lat = g.north - (r + 0.5) * g.dlat;
    for (let c = c0; c < c1; c++) {
      const i = r * g.nx + c; if (O.mask[i]) continue;
      const lon = g.west + (c + 0.5) * g.dlon;
      const col = layerPixel(ui, F, T, lat, lon, waterBase(O.ft[i], T.dark)); if (!col) continue;
      const j = ((r - r0) * W + (c - c0)) * 4;
      px[j] = col[0]; px[j + 1] = col[1]; px[j + 2] = col[2]; px[j + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  R.odyn = { key, canvas: cv, box: { west: g.west + c0 * g.dlon, north: g.north - r0 * g.dlat, east: g.west + c1 * g.dlon, south: g.north - r1 * g.dlat } };
  return R.odyn;
}
/* Draw a canvas stretched over a lon/lat box. */
function drawOnBox(ctx, cv, b) {
  const [x0, y0] = toXY(b.north, b.west), [x1, y1] = toXY(b.south, b.east);
  ctx.drawImage(cv, x0, y0, x1 - x0, y1 - y0);
}

// ---------- draw everything hi-res (called from map.js drawNow when the depth grid is ready) ----------
function drawHiRes(ctx, T, waiting) {
  const B = buildBase(), g = B.g, ui = APP.ui, ob = gridBox(R.outer.g), ib = gridBox(g);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  // Order: wide water, wide model colours, wide land, then the detailed inner water and land on top. The pictures
  // overlap at the inner box edge on purpose, so there's no hairline seam where they meet.
  drawOnBox(ctx, outerStatic(), ob);
  if (!waiting && ui.layer !== "depth") { const od = outerDynamic(); drawOnBox(ctx, od.canvas, od.box); }
  const lo = landCanvas("outer"); if (lo) drawOnBox(ctx, lo, ob);
  if (!waiting) drawOnBox(ctx, waterCanvas(), ib);
  else { const [x0, y0] = toXY(ib.north, ib.west), [x1, y1] = toXY(ib.south, ib.east); ctx.fillStyle = T.water; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); }

  // turning line: smooth zero-contour of the along-channel speed (only where water is really moving,
  // and not across the 900 m offshore blocks, where it would come out as stair-steps)
  if (ui.layer === "current" && ui.turnLine && !waiting) {
    const F = modelField(), mg = F.g, cs = cellSize() * mg.dlon / DLON0;        // px per model square
    const P = (fx, fy) => toXY(mg.south + (fy + 0.5) * mg.dlat, mg.west + (fx + 0.5) * mg.dlon);
    ctx.strokeStyle = T.turn; ctx.lineWidth = Math.max(1.8, Math.min(3, cs / 6)); ctx.lineCap = "round"; ctx.beginPath();
    for (let r = 0; r < mg.ny - 1; r++) for (let c = 0; c < mg.nx - 1; c++) {
      const q = [r * mg.nx + c, r * mg.nx + c + 1, (r + 1) * mg.nx + c + 1, (r + 1) * mg.nx + c];       // BL, BR, TR, TL (lat up)
      if (q.some(i => F.C[i])) continue;
      const v = q.map(i => F.A[i]);
      if (v.some(Number.isNaN) || Math.max(...v.map(Math.abs)) < 0.35) continue;
      const pts = [], E = [[0, 1, [c, r], [c + 1, r]], [1, 2, [c + 1, r], [c + 1, r + 1]], [2, 3, [c + 1, r + 1], [c, r + 1]], [3, 0, [c, r + 1], [c, r]]];
      for (const [i, j, p, qq] of E) if ((v[i] > 0) !== (v[j] > 0)) { const t = v[i] / (v[i] - v[j]); pts.push(P(p[0] + t * (qq[0] - p[0]), p[1] + t * (qq[1] - p[1]))); }
      if (pts.length >= 2) { ctx.moveTo(...pts[0]); ctx.lineTo(...pts[1]); }
      if (pts.length === 4) { ctx.moveTo(...pts[2]); ctx.lineTo(...pts[3]); }
    }
    ctx.stroke();
  }

  // inner land on top (hides any model colour that strays past the shore), then the coastlines
  const li = landCanvas("inner"); if (li) drawOnBox(ctx, li, ib);
  ctx.strokeStyle = T.dark ? "rgba(150,205,240,.75)" : "rgba(60,95,95,.85)"; ctx.lineWidth = MAP.zoom > 2.5 ? 1.8 : 1.2; ctx.beginPath();
  for (const C of [R.outer.coast, B.coast]) for (let i = 0; i < C.length; i += 4) {
    const [ax, ay] = toXY(C[i + 1], C[i]); if (ax < -20 || ax > MAP.W + 20 || ay < -20 || ay > MAP.H + 20) continue;
    const [bx, by] = toXY(C[i + 3], C[i + 2]); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
  }
  ctx.stroke();

  // flow arrows on a grid fixed to the MAP (not the screen), so they slide along when you drag.
  // Spacing is ~22 px, in steps of √2 so zooming only re-spaces them at a few thresholds.
  if (flowMode() === "arrows" && !waiting) {
    const F = modelField(), cs = cellSize();                                  // px per 300 m square
    const step = Math.pow(2, Math.round(Math.log2(22 / cs) * 2) / 2);          // arrow spacing in 300 m squares
    const sLon = step * DLON0, sLat = step * DLAT0;
    const [latT, lonL] = toLL(0, 0), [latB, lonR] = toLL(MAP.W, MAP.H);
    const i0 = Math.floor((lonL - WORLD.west) / sLon), i1 = Math.ceil((lonR - WORLD.west) / sLon);
    const j0 = Math.floor((latB - WORLD.south) / sLat), j1 = Math.ceil((latT - WORLD.south) / sLat);
    ctx.fillStyle = T.arrow + ".85)";
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const lat = WORLD.south + (j + 0.5) * sLat, lon = WORLD.west + (i + 0.5) * sLon;
      if (landAt(lat, lon)) continue;
      const u = sampleField(F.U, lat, lon), v = sampleField(F.V, lat, lon);
      if (Number.isNaN(u)) continue;
      const s = Math.hypot(u, v) * KT_PER_CMS, fade = edgeFade(lat, lon); if (s < 0.25 || fade <= 0.05) continue;
      const [x, y] = toXY(lat, lon);
      const L = 3 + Math.min(s, 5) * 3.2, a = Math.atan2(-v, u);
      const tx = x - L * Math.cos(a), ty = y - L * Math.sin(a), hx = x + L * .4 * Math.cos(a), hy = y + L * .4 * Math.sin(a);
      ctx.globalAlpha = fade;
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(hx + Math.sin(a) * 1.7, hy - Math.cos(a) * 1.7);
      ctx.arc(hx, hy, 1.7, a - Math.PI / 2, a + Math.PI / 2); ctx.closePath(); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}
