/* Moving streamlines (added 2026-12-31): Chris's pick "A" (many fine lines).

   Hundreds of little dots drift with the model current and leave short fading trails, so the direction of flow is
   obvious (the old still streamline picture didn't show which way the water went). Faster water = faster,
   brighter streaks. Uses the same blended current field as the arrows (render.js modelField / sampleField).

   It's one of three "Flow" choices in the map-type menu: Arrows / Moving lines / Off (APP.ui.flowMode).
   To save battery and avoid smears it pauses while you drag or zoom, and stops when the map tab is hidden. */

const FLOW = {
  cv: null, ctx: null, parts: [], running: false, last: 0, lastView: "",
  N: 550,                   // number of dots on screen
  SPEED: 0.55,              // screen px moved per (cm/s · KT) per 33 ms step: ~1.65 px per step at 3 kt
  LIFE: [40, 90],           // each dot lives this many steps, then respawns somewhere else
  FADE: 0.11,               // how fast trails fade (bigger = shorter trails)
  WIDTH: 1.2,               // line width, px
};

/* Flow display mode, with the older on/off "arrows" setting as the fallback. */
function flowMode() { return APP.ui.flowMode || (APP.ui.arrows === false ? "off" : "arrows"); }

/* Make (once) the transparent canvas that sits right on top of the map canvas. */
function flowCanvas() {
  if (FLOW.cv) return FLOW.cv;
  const cv = document.createElement("canvas");
  cv.id = "flowcv";
  cv.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";   // taps go through to the map
  MAP.canvas.parentNode.insertBefore(cv, MAP.canvas.nextSibling);
  FLOW.cv = cv; FLOW.ctx = cv.getContext("2d");
  return cv;
}

/* Called at the end of every map draw. Any change of view (pan/zoom/hour/depth/layer) wipes the old trails,
   because they were drawn for the old view; the dots then carry on from where they are. */
function flowAfterDraw() {
  const on = flowMode() === "lines" && APP.ui.layer !== "depth" && R.inner && MAP.W > 0;
  const cv = flowCanvas(), dpr = window.devicePixelRatio || 1;
  const view = `${MAP.W}|${MAP.H}|${MAP.zoom}|${MAP.cLat}|${MAP.cLon}|${MAP.frame}|${APP.ui.depth}|${APP.ui.layer}`;
  if (cv.width !== Math.round(MAP.W * dpr) || cv.height !== Math.round(MAP.H * dpr)) {
    cv.width = Math.round(MAP.W * dpr); cv.height = Math.round(MAP.H * dpr);
    FLOW.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (view !== FLOW.lastView) { FLOW.ctx.clearRect(0, 0, MAP.W, MAP.H); FLOW.lastView = view; FLOW.last = performance.now(); }
  if (!on) { FLOW.ctx.clearRect(0, 0, MAP.W, MAP.H); FLOW.parts = []; FLOW.running = false; return; }
  if (FLOW.parts.length !== FLOW.N) FLOW.parts = Array.from({ length: FLOW.N }, () => flowSpawn({}));
  if (!FLOW.running) { FLOW.running = true; requestAnimationFrame(flowLoop); }
}

/* Put a dot at a random water spot on screen that has model current. */
function flowSpawn(p) {
  const F = R.field;
  for (let k = 0; k < 20; k++) {
    const x = Math.random() * MAP.W, y = Math.random() * MAP.H, [lat, lon] = toLL(x, y);
    if (F.U && !landAt(lat, lon) && !Number.isNaN(sampleField(F.U, lat, lon))) { p.x = x; p.y = y; break; }
  }
  p.age = 0; p.life = FLOW.LIFE[0] + Math.random() * (FLOW.LIFE[1] - FLOW.LIFE[0]);
  return p;
}

function flowLoop(now) {
  if (!FLOW.running) return;
  const hidden = document.hidden || !MAP.W || document.getElementById("view-map").hidden;
  if (hidden) { FLOW.running = false; return; }                             // restarted by the next map draw
  // pause for a moment after any redraw (dragging, pinching, slider): avoids smeared trails
  if (now - FLOW.last > 180) flowStep(Math.min(3, (now - (FLOW.prev || now)) / 33));
  FLOW.prev = now;
  requestAnimationFrame(flowLoop);
}

/* Move every dot one step along the current and draw its new bit of trail. dt = steps (1 = 33 ms). */
function flowStep(dt) {
  if (!dt) return;
  const c = FLOW.ctx, F = modelField(), dark = APP.ui.theme === "dark";
  c.globalCompositeOperation = "destination-out";                           // fade the old trails a little
  c.fillStyle = `rgba(0,0,0,${Math.min(1, FLOW.FADE * dt)})`; c.fillRect(0, 0, MAP.W, MAP.H);
  c.globalCompositeOperation = "source-over"; c.lineWidth = FLOW.WIDTH; c.lineCap = "round";
  const rgb = dark ? "255,255,255" : "20,44,52", k = FLOW.SPEED * KT_PER_CMS * dt;
  for (const p of FLOW.parts) {
    const [lat, lon] = toLL(p.x, p.y), u = sampleField(F.U, lat, lon), v = sampleField(F.V, lat, lon);
    p.age += dt;
    if (Number.isNaN(u) || p.age > p.life || p.x < 0 || p.y < 0 || p.x > MAP.W || p.y > MAP.H || landAt(lat, lon)) { flowSpawn(p); continue; }
    const kt = Math.hypot(u, v) * KT_PER_CMS, nx = p.x + u * k, ny = p.y - v * k;
    // faster water = brighter; each dot fades in and out so they don't pop; fades near the model's edge too
    const a = Math.min(1, 0.25 + kt / 3) * Math.min(1, p.age / 8, (p.life - p.age) / 8) * edgeFade(lat, lon);
    c.strokeStyle = `rgba(${rgb},${a.toFixed(2)})`;
    c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(nx, ny); c.stroke();
    p.x = nx; p.y = ny;
  }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && typeof drawMap === "function") drawMap(); });
