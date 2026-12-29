/* Town and bay names on the map (added 2026-12-29). Always shown.

   Towns: the label (dot + name) must sit entirely on LAND so it never covers river data. If the name would
   touch water at the town's real spot, the whole label is slid inland: we try nearby positions in growing
   rings (up to ~50 px away) and on both sides of the dot, and take the first one that is all land and
   doesn't overlap a name already placed. Bigger towns go first, so if space is tight the small ones drop out.
   Positions depend on zoom, so this runs on every draw (it's cheap: a few thousand land checks).

   Bays: drawn on the water (italic, soft colour) at fixed spots. */

// [name, lat, lon], biggest / most useful first. Town-center coordinates (approx., USGS place points).
const TOWNS = [
  ["Astoria", 46.1879, -123.8313], ["Warrenton", 46.1651, -123.9237], ["Seaside", 45.9932, -123.9226],
  ["Long Beach", 46.3523, -124.0543], ["Ilwaco", 46.3090, -124.0434], ["Hammond", 46.2004, -123.9529],
  ["Chinook", 46.2709, -123.9454], ["Gearhart", 46.0243, -123.9110], ["Cannon Beach", 45.8918, -123.9615],
  ["Seaview", 46.3337, -124.0554], ["Ocean Park", 46.4918, -124.0521], ["Naselle", 46.3640, -123.8110],
  ["Svensen", 46.1665, -123.6593], ["Altoona", 46.2668, -123.6562], ["Deep River", 46.3524, -123.6957],
  ["Rosburg", 46.3368, -123.6309], ["Nahcotta", 46.4993, -124.0310], ["Oysterville", 46.5476, -124.0279],
  ["Jeffers Garden", 46.1554, -123.8679],
];
// [name, lat, lon]: label centre on the water
const BAYS = [
  ["Baker Bay", 46.296, -124.010], ["Youngs Bay", 46.168, -123.858],
  ["Cathlamet Bay", 46.203, -123.728], ["Grays Bay", 46.292, -123.722],
];

function drawPlaces(ctx, T) {
  if (!R.inner) return;                                                     // needs the land mask (depth grids loaded)
  ctx.save(); ctx.textBaseline = "middle";

  // ---- bays: on the water ----
  ctx.font = "italic 600 12px sg, sans-serif"; ctx.textAlign = "center";
  for (const [name, lat, lon] of BAYS) {
    const [x, y] = toXY(lat, lon);
    if (x < -80 || x > MAP.W + 80 || y < -20 || y > MAP.H + 20) continue;
    ctx.lineWidth = 3; ctx.strokeStyle = T.dark ? "rgba(6,17,29,.55)" : "rgba(255,255,255,.6)"; ctx.strokeText(name, x, y);
    ctx.fillStyle = T.dark ? "rgba(185,225,245,.85)" : "rgba(40,80,95,.85)"; ctx.fillText(name, x, y);
  }

  // ---- towns: dot + name, kept on land ----
  ctx.font = "600 11px sg, sans-serif"; ctx.textAlign = "left";
  const placed = [];                                                        // boxes already used [x0, y0, x1, y1]
  const onLand = (x0, y0, x1, y1) => {                                      // sample a 6 x 3 grid of points in the box
    for (let i = 0; i <= 5; i++) for (let j = 0; j <= 2; j++) {
      const [lat, lon] = toLL(x0 + (x1 - x0) * i / 5, y0 + (y1 - y0) * j / 2);
      if (!landAt(lat, lon)) return false;
    }
    return true;
  };
  // the on-screen buttons and bars count as "taken", so a town name never hides under them
  const cr = MAP.canvas.getBoundingClientRect();
  for (const el of document.querySelectorAll("#view-map .top, #view-map .depth, #fish, #locate, #legend, #view-map .time")) {
    const r = el.getBoundingClientRect(); if (!r.width) continue;
    placed.push([r.left - cr.left - 2, r.top - cr.top - 2, r.right - cr.left + 2, r.bottom - cr.top + 2]);
  }
  const free = b => placed.every(p => b[2] < p[0] || b[0] > p[2] || b[3] < p[1] || b[1] > p[3]);
  // candidate shifts: none first, then rings of 8 directions at growing distance
  const shifts = [[0, 0]];
  for (const r of [7, 14, 22, 32, 44, 56]) for (let k = 0; k < 8; k++) shifts.push([Math.round(r * Math.cos(k * Math.PI / 4)), Math.round(r * Math.sin(k * Math.PI / 4))]);
  for (const [name, lat, lon] of TOWNS) {
    const [tx, ty] = toXY(lat, lon);
    if (tx < -120 || tx > MAP.W + 120 || ty < -40 || ty > MAP.H + 40) continue;
    const w = ctx.measureText(name).width, h = 13;
    let best = null;
    search: for (const [dx, dy] of shifts) for (const side of [1, -1]) {    // name right of the dot, then left
      const x = tx + dx, y = ty + dy;
      const box = side > 0 ? [x - 4, y - h / 2, x + 6 + w + 2, y + h / 2] : [x - 6 - w - 2, y - h / 2, x + 4, y + h / 2];
      const onScreen = box[0] > 2 && box[2] < MAP.W - 2 && box[1] > 2 && box[3] < MAP.H - 2;   // never cut off at the edge
      if (onScreen && free(box) && onLand(...box)) { best = { x, y, side, box }; break search; }
    }
    if (!best) continue;                                                     // no room on land nearby: skip this one
    placed.push(best.box);
    const { x, y, side } = best;
    ctx.fillStyle = T.ink; ctx.fillRect(x - 2, y - 2, 4, 4);                // the town "dot" (small square)
    const lx = side > 0 ? x + 6 : x - 6 - w;
    ctx.lineWidth = 3; ctx.strokeStyle = T.dark ? "rgba(6,17,29,.8)" : "rgba(240,244,240,.85)"; ctx.strokeText(name, lx, y);
    ctx.fillStyle = T.ink; ctx.fillText(name, lx, y);
  }
  ctx.restore();
}
