/* The Astoria–Megler Bridge, always drawn on the map (added 2026-12-29).

   Drawn as a simple 3-D outline seen from above at roughly a 20° angle, looking from the ocean side: anything tall
   is shifted sideways (toward upriver, a little up the screen) by its height. The bridge runs almost north–south,
   so a plain "shift up" would slide heights along the bridge and show nothing; sideways shows the profile, so the high span, the truss frames and the piers show some shape without taking much room.
   Heights are exaggerated when zoomed out (otherwise the whole thing would be a flat line), true-ish up close.

   Layout, Oregon (south) → Washington (north), from published descriptions (total ~6,545 m / 4.1 mi):
     - a 360° loop ramp on the Astoria shore
     - five steel deck trusses climbing to the main span
     - the cantilever through-truss main section, 752 m long, 376 m main span, ~60 m clearance (over the ship channel)
     - deck trusses back down, then the long low causeway: 140 concrete spans of ~24 m (80 ft)
     - seven 107 m (350 ft) steel through-truss spans at the Washington end, landing at Point Ellice
   Section lengths below are in meters of a 6,152 m reference and get scaled to the drawn line's real length. */

const BRIDGE = {
  // ground path: Astoria abutment → Point Ellice (centre checks out against the published 46.2173 N, 123.8629 W)
  path: [[-123.8555, 46.1898], [-123.8715, 46.2445]],
  // [start m, end m, kind, deck height at start, at end (m), pier spacing (m)]
  sections: [
    [0, 120, "ramp", 8, 20, 40],
    [120, 700, "deck", 20, 55, 116],
    [700, 1452, "cantilever", 58, 58, 0],
    [1452, 2000, "deck", 55, 12, 110],
    [2000, 5402, "causeway", 10, 10, 24.4],
    [5402, 6152, "through", 12, 12, 107],
  ],
  REF: 6152,
};

function drawBridge(ctx, T) {
  const P = BRIDGE.path, [ax, ay] = toXY(P[0][1], P[0][0]), [bx, by] = toXY(P[1][1], P[1][0]);
  if (Math.max(ax, bx) < -60 || Math.min(ax, bx) > MAP.W + 60 || Math.max(ay, by) < -120 || Math.min(ay, by) > MAP.H + 60) return;
  const ppm = cellSize() / 300;                                               // screen px per meter
  const lenM = Math.hypot((P[1][0] - P[0][0]) * WORLD.mLon, (P[1][1] - P[0][1]) * WORLD.mLat);
  const k = lenM / BRIDGE.REF;                                                // reference meters → real meters
  // px of screen "lift" per meter of height: tan(20°) (exaggerated 1.5x) up close, but at least 16 px for the
  // 60 m high span so the shape reads when zoomed out
  const lift = Math.max(22 / 60, ppm * 0.36 * 2);
  const G = m => { const t = Math.max(0, Math.min(1, m * k / lenM)); return [ax + (bx - ax) * t, ay + (by - ay) * t]; };   // ground point at ref meter m
  // "up" direction on screen: perpendicular to the bridge, pointing east (upriver), tilted a bit up the screen
  let vx = -(by - ay), vy = bx - ax; if (vx < 0) { vx = -vx; vy = -vy; }
  vy -= 0.35 * Math.hypot(vx, vy); const vl = Math.hypot(vx, vy) || 1; vx /= vl; vy /= vl;
  const up = (m, h) => { const [x, y] = G(m); return [x + vx * h * lift, y + vy * h * lift]; };
  const deckH = m => {
    for (const [s0, s1, , h0, h1] of BRIDGE.sections) if (m <= s1) { const t = (m - s0) / (s1 - s0); return h0 + (h1 - h0) * Math.max(0, Math.min(1, t)); }
    return 10;
  };
  const dark = T.dark;
  // "Deep antique green" (Chris's pick B, 2026-12-31): the patina colour of old painted steel
  const C = dark
    ? { deck: "#7fa585", deckFill: "rgba(74,110,82,.7)", truss: "#86ad8c", pier: "rgba(110,145,115,.6)", fill: "rgba(80,120,88,.22)", shadow: "rgba(0,0,0,.45)" }
    : { deck: "#3f6b4a", deckFill: "rgba(88,128,96,.55)", truss: "#3f6b4a", pier: "rgba(63,107,74,.5)", fill: "rgba(63,107,74,.16)", shadow: "rgba(40,60,60,.22)" };
  const pxPerRef = Math.hypot(bx - ax, by - ay) / BRIDGE.REF;                 // screen px per reference meter
  const deckW = Math.max(2.5, 8.5 * ppm);                                   // shadow width
  ctx.save(); ctx.lineCap = "round"; ctx.lineJoin = "round";

  // 1) shadow on the water, a little down-right of the footprint
  ctx.strokeStyle = C.shadow; ctx.lineWidth = deckW + 2;
  ctx.beginPath(); ctx.moveTo(ax + 2, ay + 2); ctx.lineTo(bx + 2, by + 2); ctx.stroke();

  // 2) loop ramp on the Astoria shore: a small ring just south of the start, climbing as it goes round
  const ux = (bx - ax), uy = (by - ay), ul = Math.hypot(ux, uy) || 1, dx = ux / ul, dy = uy / ul;
  const rr = Math.max(3, 70 * ppm), cx = ax - dx * rr * 1.1 + dy * rr * 0.4, cy = ay - dy * rr * 1.1 - dx * rr * 0.4;
  ctx.strokeStyle = C.deck; ctx.lineWidth = deckW * 0.8; ctx.beginPath();
  for (let i = 0; i <= 40; i++) { const a = i / 40 * Math.PI * 2, h = 8 * i / 40; const x = cx + Math.cos(a) * rr + vx * h * lift, y = cy + Math.sin(a) * rr + vy * h * lift; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
  ctx.stroke();

  // 3) piers: vertical strokes from the water to the deck (thinned out so they're never closer than ~5 px)
  ctx.strokeStyle = C.pier; ctx.lineWidth = 1; ctx.beginPath();
  for (const [s0, s1, , , , sp] of BRIDGE.sections) {
    if (!sp) continue;
    const every = Math.max(1, Math.ceil(5 / (sp * pxPerRef)));
    for (let n = 0, m = s0; m <= s1; n++, m += sp) {
      if (n % every) continue;
      const [gx, gy] = G(m), [tx, ty] = up(m, deckH(m));
      ctx.moveTo(gx, gy); ctx.lineTo(tx, ty);
    }
  }
  ctx.stroke();

  // 4) the deck (road): a thin filled band with two crisp 1 px edges (the railings), following the height profile
  const nx = -(by - ay) / ul, ny = (bx - ax) / ul, hw = Math.max(1.6, 5 * ppm);      // unit sideways vector, half-width px
  const edge = side => { ctx.beginPath(); for (let m = 0; m <= BRIDGE.REF; m += 10) { const [x, y] = up(m, deckH(m)); const X = x + nx * hw * side, Y = y + ny * hw * side; m ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); } };
  ctx.beginPath();
  for (let m = 0; m <= BRIDGE.REF; m += 10) { const [x, y] = up(m, deckH(m)); m ? ctx.lineTo(x + nx * hw, y + ny * hw) : ctx.moveTo(x + nx * hw, y + ny * hw); }
  for (let m = BRIDGE.REF; m >= 0; m -= 10) { const [x, y] = up(m, deckH(m)); ctx.lineTo(x - nx * hw, y - ny * hw); }
  ctx.closePath(); ctx.fillStyle = C.deckFill; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = C.deck; edge(1); ctx.stroke(); edge(-1); ctx.stroke();

  // 5) truss frames above the deck: top chord + zig-zag diagonals (diagonals only when there's room)
  const truss = (s0, s1, top, panel) => {             // top(m) = truss height above deck at ref meter m
    const nPan = Math.max(1, Math.round((s1 - s0) / panel)), step = (s1 - s0) / nPan;
    const showDiag = step * pxPerRef >= 4 && 10 * lift >= 3;
    // faint panel fill between the deck and the top chord, so the frame reads as a solid shape
    ctx.beginPath();
    for (let i = 0; i <= nPan; i++) { const m = s0 + i * step, [x, y] = up(m, deckH(m) + top(m)); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    for (let i = nPan; i >= 0; i--) { const m = s0 + i * step; ctx.lineTo(...up(m, deckH(m))); }
    ctx.closePath(); ctx.fillStyle = C.fill; ctx.fill();
    ctx.beginPath();
    for (let i = 0; i <= nPan; i++) { const m = s0 + i * step, [x, y] = up(m, deckH(m) + top(m)); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    if (showDiag) for (let i = 0; i < nPan; i++) {
      const m0 = s0 + i * step, m1 = m0 + step, lo = i % 2 ? m1 : m0, hi = i % 2 ? m0 : m1;
      ctx.moveTo(...up(m0, deckH(m0))); ctx.lineTo(...up(m0, deckH(m0) + top(m0)));     // vertical
      ctx.moveTo(...up(lo, deckH(lo))); ctx.lineTo(...up(hi, deckH(hi) + top(hi)));     // diagonal
    }
    ctx.stroke();
  };
  ctx.strokeStyle = C.truss; ctx.lineWidth = 1;                             // thin, crisp truss lines
  // cantilever: tall over the two main piers, lower at the ends and in the middle of the main span
  const cs0 = 700, cs1 = 1452, p1 = cs0 + 188, p2 = cs1 - 188;
  truss(cs0, cs1, m => {
    const d = Math.min(Math.abs(m - p1), Math.abs(m - p2));
    return m > p1 && m < p2 ? 18 + 22 * Math.pow(d / ((p2 - p1) / 2) - 1, 2) : 40 - 26 * Math.min(1, d / 188);
  }, 16);                                                                   // ~16 m panels: finer frame
  // seven Washington-side through trusses, each with a gently curved top
  for (let i = 0; i < 7; i++) {
    const s0 = 5402 + i * 107, s1 = s0 + 107;
    truss(s0, s1, m => 9 + 6 * Math.sin(Math.PI * (m - s0) / 107), 13);
  }
  ctx.restore();
}
