/* ⚡ Fish on button, log entries, conditions snapshot, and syncing to Chris's Google Sheet.
   Spec: docs/FISH_ON_SPEC.md.
   - Entries live on the phone (localStorage "cm2_logs") and are the source of truth there.
   - Each entry has an `id`; the sheet's Catches tab is updated by id (Apps Script v2, tools/apps_script/Code.gs).
   - Sync: entries not yet sent (and older than the 10 s undo window) are POSTed as "add";
     sent entries edited since are POSTed as "update". Works offline: it just tries again later. */

APP.logs = [];
const UNDO_MS = 10000;
const TYPE_NAME = { fish_on: "Fish on", fish_near: "Fish on near me", bite_on: "The bite is on", waypoint: "Waypoint" };

function loadLogs() { APP.logs = store("cm2_logs") || []; }
function saveLogs() { store("cm2_logs", APP.logs); }
/* Sheet URL + key: shared with the old app's Log settings on the same phone (same storage keys). */
function sheetCfg() {
  let url = null, key = null;
  try { url = localStorage.getItem("cm_log_url"); key = localStorage.getItem("cm_log_key"); } catch (e) { /* blocked */ }
  return url && key ? { url, key } : null;
}
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const localTime = ms => new Date(ms).toLocaleString("en-US", { timeZone: TZ });

// ---------- the conditions snapshot (everything we know at a place and time) ----------
/* Built from data already loaded on the phone; anything missing is recorded as null with a reason. */
async function buildSnapshot(lat, lon, ms) {
  await Promise.all([ensureDepthData(), ensureDepthGrid()].map(p => p.catch(() => null)));
  const D = APP.D, snap = { t: new Date(ms).toISOString(), local: localTime(ms), app_version: APP.version, missing: [] };
  const miss = why => snap.missing.push(why);
  snap.place = { lat, lon, map_depth_view: APP.ui.depth, map_layer: APP.ui.layer, source: APP.ui.testPick ? "test crosshair" : "gps" };
  const mot = recentMotion();
  if (mot) Object.assign(snap.place, { heading_deg: Math.round(mot.heading), speed_kt: +mot.speed_kt.toFixed(1) });
  if (MAP.you) snap.place.gps_accuracy_m = Math.round(MAP.you.acc);

  // Model at the spot (current, salinity, temperature) for the nearest model hour.
  const cur = D.currents_sscofs;
  if (cur && lat != null) {
    const k = cellAt(lat, lon), fi = frameAt(ms);
    snap.model = { run: cur.cycle, hour: cur.frames[fi]?.t, cell: k };
    if (k < 0) miss("model: spot outside the model grid");
    else {
      const one = dep => { const m = modelAt(k, fi, dep); if (!m) return null;
        const a = alongKt(m, k);
        return { kt: +(Math.hypot(m.u, m.v) * KT_PER_CMS).toFixed(2), toward_deg: Math.round(toward(m.u, m.v)),
          along_kt: a == null ? null : +a.toFixed(2), salinity: m.s, temp_f: m.tf }; };
      snap.model.surface = one("surface");
      snap.model.selected_depth = APP.ui.depth === "surface" ? null : { depth: APP.ui.depth, ...one(APP.ui.depth) };
      snap.model.bottom = one("bottom");
      snap.model.profile = DEPTH_CHOICES.filter(x => typeof x === "number").map(ft => ({ ft, ...one(ft) })).filter(x => x.kt != null);
      const turn = nextTurn(k, ms);
      snap.model.next_turn = turn ? { t: new Date(turn.t).toISOString(), to: turn.to, minutes: Math.round((turn.t - ms) / 60000) } : null;
      if (!APP.depthData) miss("below-surface model file not loaded");
    }
  } else miss("currents model not loaded");

  // Depth: chart + tide.
  const cd = lat != null ? chartDepthAt(lat, lon) : null, tNow = tideAt(ms, lon ?? -123.945);
  snap.depth = { chart_ft_mllw: cd == null ? null : +cd.toFixed(1), tide_ft: tNow == null ? null : +tNow.toFixed(2),
    water_ft: cd == null || tNow == null ? null : +(cd + tNow).toFixed(1) };

  // Tide at the three gauges.
  snap.tide = {};
  for (const id of TIDE_IDS) {
    const g = D[id]; if (!g) { miss(id + " missing"); continue; }
    const v = tideAtGauge(id, ms), v2 = tideAtGauge(id, ms + 15 * 60e3);
    const evs = tideEvents(id, ms - 14 * 3600e3, ms + 14 * 3600e3);
    const last = evs.filter(e => e.t <= ms).pop(), next = evs.find(e => e.t > ms);
    snap.tide[id.replace("tides_", "")] = { predicted_ft: v == null ? null : +v.toFixed(2), rising: v2 > v,
      last: last && { type: last.type, ft: last.v, minutes_ago: Math.round((ms - last.t) / 60000) },
      next: next && { type: next.type, ft: next.v, minutes: Math.round((next.t - ms) / 60000) },
      latest_observed: g.latest };
  }

  // Wind: live stations + the forecast for that hour.
  if (D.wind_live) snap.wind_live = D.wind_live.stations.filter(s => s.latest).map(s => ({ id: s.id, ...s.latest }));
  if (D.wind_forecast_nws) {
    const h = Math.floor(ms / 3600e3) * 3600e3;
    snap.wind_forecast = D.wind_forecast_nws.points.map(p => ({ id: p.id, ...(p.hourly.find(x => Date.parse(x.t) === h) || {}) }));
  }
  // Weather, UV, sun/moon.
  if (D.weather_now_kast) snap.weather_now = D.weather_now_kast.latest; else miss("weather_now");
  if (D.weather_forecast_nws) { const h = Math.floor(ms / 3600e3) * 3600e3; snap.weather_hour = D.weather_forecast_nws.hourly.find(x => Date.parse(x.t) === h) || null; }
  if (D.uv_epa) snap.uv = { index: D.uv_epa.uv_index, hour: (D.uv_epa.hourly || []).find(x => Math.abs(Date.parse(x.t) - ms) < 1800e3)?.uv ?? null };
  const sd = sunDay(ms);
  if (sd) snap.sun_moon = { daylight: isDaylight(ms), min_from_sunrise: Math.round((ms - Date.parse(sd.sunrise)) / 60000),
    min_to_sunset: Math.round((Date.parse(sd.sunset) - ms) / 60000), moon_phase: sd.moon_phase, moon_pct_lit: sd.moon_pct_lit,
    solunar: (sd.solunar.find(p => ms >= Date.parse(p.start) && ms < Date.parse(p.end)) || {}).kind || null };
  // Bar & sea.
  if (D.bar_status_uscg) snap.bar_uscg = D.bar_status_uscg.latest;
  if (D.bar_forecast_nws) snap.bar_forecast = { next_ebb: (D.bar_forecast_nws.ebbs || []).find(e => Date.parse(e.t) > ms - 3 * 3600e3) || null,
    alerts: (D.bar_forecast_nws.alerts || []).filter(a => ms >= Date.parse(a.onset) && ms < Date.parse(a.ends)).map(a => a.event) };
  if (D.waves_buoys) snap.buoys = D.waves_buoys.buoys.map(b => ({ id: b.id, ...b.latest, spectral: b.spectral }));
  snap.river_chop = riverChop(lat ?? 46.215, lon ?? -123.955, ms);
  // Measured water + flow.
  if (D.water_temp_mott_basin) snap.mott_basin = D.water_temp_mott_basin.latest;
  if (D.flow_port_westward) snap.flow = { now: D.flow_port_westward.latest, net: D.flow_port_westward.net_flow, turbidity: D.flow_port_westward.turbidity };
  if (D.flow_bonneville) snap.bonneville = D.flow_bonneville.latest;
  return snap;
}

/* Our own river chop estimate (no official source exists inside the river): Low / Med / High from
   wind speed, how much the wind blows against the current, and how fast that current is. */
function riverChop(lat, lon, ms) {
  const D = APP.D, k = cellAt(lat, lon), fi = frameAt(ms);
  const fc = D.wind_forecast_nws?.points.find(p => p.id === (lon < -123.97 ? "mouth" : lon < -123.9 ? "hammond" : "bridge"));
  const h = Math.floor(ms / 3600e3) * 3600e3, w = fc?.hourly.find(x => Date.parse(x.t) === h);
  const live = D.wind_live?.stations.find(s => s.id === (lon < -123.97 ? "82SW1" : lon < -123.9 ? "3CLO3" : "ODT76"))?.latest;
  const useLive = live && Math.abs(Date.now() - ms) < 2 * 3600e3 && Date.now() - Date.parse(live.t) < 3 * 3600e3;
  const wind = useLive ? { kt: live.speed_kt, deg: live.dir_deg } : w ? { kt: w.speed_kt, deg: w.dir_deg } : null;
  const m = modelAt(k, fi, "surface");
  if (!wind || wind.kt == null) return { level: null, why: "no wind data" };
  let score = wind.kt, against = 0, ck = 0;
  if (m && m.u != null) {
    ck = Math.hypot(m.u, m.v) * KT_PER_CMS;
    const windTo = (wind.deg + 180) % 360, curTo = toward(m.u, m.v);
    against = -Math.cos((windTo - curTo) * Math.PI / 180);                  // +1 = wind straight against the current
    if (against > 0) score *= 1 + 0.6 * against * Math.min(ck / 2, 1.5);
  }
  const level = score < 10 ? "Low" : score < 18 ? "Med" : "High";
  return { level, score: +score.toFixed(1), wind_kt: Math.round(wind.kt), current_kt: +ck.toFixed(1),
    wind_against_current: against > 0.5, why: `${Math.round(wind.kt)} kt wind${against > 0.5 ? " against " + ck.toFixed(1) + " kt current" : ""}` };
}

// ---------- creating entries ----------
async function logEntry(type, extra = {}) {
  if (!MAP.you && !APP.ui.testPick) startGPS();
  const ms = Date.now(), pos = spotNow() || null;                            // crosshair in test mode, else GPS
  if (pos?.test) extra = { test: true, notes: "[TEST] ", ...extra };
  const e = { id: newId(), type, event_ms: ms, lat: pos?.lat ?? null, lon: pos?.lon ?? null, gps_accuracy_m: pos ? Math.round(pos.acc) : null,
    result: type === "fish_on" ? "landed" : null, needs_details: type === "fish_on", notes: "", sent: false, dirty: false, created_ms: ms, ...extra };
  if (navigator.vibrate) navigator.vibrate(type === "fish_on" ? [60, 40, 60] : 40);
  APP.logs.push(e); saveLogs(); drawMap(); renderLogs();
  const t = toast(`<span><b>${icon(type, 16)} ${TYPE_NAME[type]}${e.test ? " (test)" : ""} logged</b> · ${fmtT(ms)}${pos ? "" : "<br><span class='small'>no GPS fix yet: location added when found</span>"}</span><button class="undo">UNDO</button>`, UNDO_MS);
  t.querySelector(".undo").onclick = () => { APP.logs = APP.logs.filter(x => x.id !== e.id); saveLogs(); drawMap(); renderLogs(); t.classList.remove("show"); };
  e.snapshot = await buildSnapshot(e.lat, e.lon, ms);                       // fill in conditions (may wait for data)
  if (e.test) e.snapshot.test = true;                                       // so predictions can leave test entries out
  if (!pos) waitForFix(e);
  saveLogs();
  setTimeout(syncLogs, UNDO_MS + 500);
  return e;
}
/* An entry made before GPS had a fix: give it the first fix within 2 minutes and re-pull the snapshot. */
function waitForFix(e) {
  const start = Date.now(), iv = setInterval(async () => {
    if (MAP.you && Date.now() - start < 120e3) {
      clearInterval(iv); e.lat = MAP.you.lat; e.lon = MAP.you.lon; e.gps_accuracy_m = Math.round(MAP.you.acc);
      e.snapshot = await buildSnapshot(e.lat, e.lon, e.event_ms); if (e.sent) e.dirty = true; saveLogs(); drawMap();
    } else if (Date.now() - start >= 120e3) clearInterval(iv);
  }, 3000);
}

// ---------- the ⚡ button: tap = fish on, press & hold = menu ----------
function initFishButton() {
  const b = document.getElementById("fish");
  let timer = null, held = false;
  b.addEventListener("pointerdown", () => { held = false; timer = setTimeout(() => { held = true; openFishMenu(); }, 550); });
  b.addEventListener("pointerup", () => { clearTimeout(timer); if (!held) logEntry("fish_on"); });
  b.addEventListener("pointerleave", () => clearTimeout(timer));
  b.addEventListener("contextmenu", e => e.preventDefault());               // long-press shouldn't open the browser menu
}
function openFishMenu() {
  if (navigator.vibrate) navigator.vibrate(30);
  const items = [["fish_on", "Fish on (me)", "same as a single tap"], ["fish_near", "Fish on near me", "another boat hooked up"],
    ["bite_on", "The bite is on", "lots of fish being caught here"], ["waypoint", "Add waypoint", "with a note"]];
  const body = sheet(`<h3>Log here</h3>${items.map(([t, n, s]) => `<button class="mi" data-t="${t}"><span class="i">${icon(t, 26)}</span><span>${n}<small>${s}</small></span></button>`).join("")}`);
  body.querySelectorAll(".mi").forEach(x => x.onclick = async () => {
    closeSheet();
    const e = await logEntry(x.dataset.t);
    if (x.dataset.t === "waypoint") openEntry(e);                            // waypoint: go straight to the note
  });
}

// ---------- pin card + entry page ----------
function summary(e) {
  const s = e.snapshot, m = s?.model?.selected_depth?.kt != null ? s.model.selected_depth : s?.model?.surface;
  const bits = [];
  if (m?.along_kt != null) bits.push(`${Math.abs(m.along_kt) < 0.3 ? "Slack" : m.along_kt > 0 ? "Ebb" : "Flood"} ${Math.abs(m.along_kt).toFixed(1)} kt`);
  if (s?.tide?.hammond?.predicted_ft != null) bits.push(`tide ${s.tide.hammond.predicted_ft.toFixed(1)} ${s.tide.hammond.rising ? "↑" : "↓"}`);
  if (m?.temp_f != null) bits.push(`${m.temp_f}°F`);
  return bits.join(" · ");
}
function title(e) {
  // plain text (it goes through esc()); the symbol is shown next to it where there's room
  if (e.test && !e.species) return `TEST · ${TYPE_NAME[e.type]}`;
  if (e.type === "fish_on" && e.species) return `${e.species}${e.result === "lost" ? " (lost)" : ""}${e.kept ? " · " + e.kept.toLowerCase() : ""}${e.origin ? " · " + e.origin.toLowerCase() : ""}`;
  return TYPE_NAME[e.type];
}
function openPinCard(e) {
  const body = sheet(`<h3>${icon(e.type, 20)} ${esc(title(e))} · ${fmtT(e.event_ms)}</h3><div class="small">${esc(summary(e))}</div>
    ${e.notes ? `<p>${esc(e.notes)}</p>` : ""}${e.needs_details ? `<span class="badge">needs details</span>` : ""}
    <button class="btn wide primary" id="opene">Add details ›</button>`);
  body.querySelector("#opene").onclick = () => openEntry(e);
}

function chips(field, options, val) {
  return `<div class="chips" data-f="${field}">${options.map(o => `<button class="chip${o === val ? " on" : ""}" data-v="${esc(o)}">${esc(o)}</button>`).join("")}</div>`;
}
function openEntry(e) {
  // Troll direction suggestion from GPS heading vs the river's seaward direction at that spot.
  let trollGuess = null;
  const hd = e.snapshot?.place?.heading_deg, k = e.lat != null ? cellAt(e.lat, e.lon) : -1;
  if (hd != null && k >= 0) {
    const sea = APP.D.currents_sscofs.cells.seaward_deg[k], dot = Math.cos((hd - sea) * Math.PI / 180);
    trollGuess = dot > 0.5 ? "Downriver" : dot < -0.5 ? "Upriver" : "Across";
  }
  const isFish = e.type === "fish_on" || e.type === "fish_near";
  const body = sheet(`<h3>${icon(e.type, 20)} ${TYPE_NAME[e.type]} · ${fmtDay(e.event_ms)}, <span id="etime">${fmtT(e.event_ms)}</span></h3>
    ${isFish ? `<div class="lbl">Result</div>${chips("result", ["Landed", "Lost"], cap(e.result))}
    <div class="lbl">Species</div>${chips("species", ["Chinook", "Coho", "Steelhead", "Other"], e.species)}
    <div class="lbl">Kept · origin</div>${chips("kept", ["Kept", "Released"], e.kept)}${chips("origin", ["Hatchery", "Wild"], e.origin)}
    <div class="lbl">Troll direction${trollGuess ? ` <span class="mut">(GPS says ${trollGuess.toLowerCase()})</span>` : ""}</div>${chips("troll_direction", ["Upriver", "Downriver", "Across", "Anchored"], e.troll_direction || trollGuess)}` : ""}
    <div class="lbl">Time</div><div class="chips"><button class="chip" data-shift="-30">−30 min</button><button class="chip" data-shift="-15">−15 min</button>
      <input type="time" id="etimein" class="txt" value="${new Date(e.event_ms).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })}"></div>
    <div class="lbl">Location</div><div class="small">${e.lat == null ? "No GPS fix" : `${e.lat.toFixed(5)}, ${e.lon.toFixed(5)}`} <button class="chip" id="movepin">Move pin on map</button></div>
    ${isFish ? `<div class="lbl">Gear depth (ft) · lure / bait</div><div class="chips"><input class="txt" id="gear" type="number" inputmode="numeric" placeholder="ft" value="${e.gear_depth_ft ?? ""}" style="width:80px"><input class="txt" id="lure" placeholder="e.g. herring, spinner" value="${esc(e.lure || "")}"></div>` : ""}
    <div class="lbl">Notes</div><textarea class="txt" id="notes" rows="3" placeholder="anything worth remembering">${esc(e.notes || "")}</textarea>
    <button class="btn wide primary" id="esave">Save</button>
    <button class="btn wide" id="edel" style="background:none;border-color:#c62828;color:#ef5350">Delete entry</button>
    <details class="small"><summary>Saved conditions (for predictions)</summary><pre class="snap">${esc(JSON.stringify(e.snapshot || {}, null, 1)).slice(0, 6000)}</pre></details>`);
  const pending = {};
  body.querySelectorAll(".chips[data-f]").forEach(g => g.querySelectorAll(".chip").forEach(c => c.onclick = () => {
    g.querySelectorAll(".chip").forEach(x => x.classList.toggle("on", x === c)); pending[g.dataset.f] = c.dataset.v;
  }));
  const setTime = async ms => {                                                   // time correction re-pulls conditions
    e.event_ms = ms; body.querySelector("#etime").textContent = fmtT(ms);
    body.querySelector("#etimein").value = new Date(ms).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
    e.snapshot = await buildSnapshot(e.lat, e.lon, ms); e.dirty = e.sent; saveLogs();
  };
  body.querySelectorAll("[data-shift]").forEach(b => b.onclick = () => setTime(e.event_ms + Number(b.dataset.shift) * 60e3));
  body.querySelector("#etimein").onchange = ev => {
    const [h, m] = ev.target.value.split(":").map(Number), d = new Date(e.event_ms);
    const pac = new Date(d.toLocaleString("en-US", { timeZone: TZ })); const diff = (h * 60 + m) - (pac.getHours() * 60 + pac.getMinutes());
    setTime(e.event_ms + diff * 60e3);
  };
  body.querySelector("#movepin").onclick = () => { closeSheet(); showTab("map"); MAP.moveEntry = e; toast("Tap the map where the fish was hooked", 6000); };
  body.querySelector("#esave").onclick = () => {
    Object.entries(pending).forEach(([f, v]) => { e[f] = f === "result" ? v.toLowerCase() : v; });
    if (!e.troll_direction && trollGuess && isFish) e.troll_direction = trollGuess;
    const g = body.querySelector("#gear"); if (g) e.gear_depth_ft = g.value === "" ? null : Number(g.value);
    const l = body.querySelector("#lure"); if (l) e.lure = l.value.trim();
    e.notes = body.querySelector("#notes").value.trim();
    if (e.type === "fish_on") e.needs_details = !e.species;
    if (e.sent) e.dirty = true;
    saveLogs(); closeSheet(); drawMap(); renderLogs(); syncLogs(); toast("Saved", 1500);
  };
  body.querySelector("#edel").onclick = () => {
    if (!confirm("Delete this entry?")) return;
    if (e.sent) { e.deleted = true; e.dirty = true; } else APP.logs = APP.logs.filter(x => x.id !== e.id);
    saveLogs(); closeSheet(); drawMap(); renderLogs(); syncLogs();
  };
}
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
async function finishMovePin(lat, lon) {
  const e = MAP.moveEntry; MAP.moveEntry = null;
  e.lat = lat; e.lon = lon; e.snapshot = await buildSnapshot(lat, lon, e.event_ms); if (e.sent) e.dirty = true;
  saveLogs(); drawMap(); openEntry(e); toast("Pin moved", 1500);
}

// ---------- Logs tab ----------
function renderLogs() {
  const el = document.getElementById("logs-list");
  if (!el) return;
  const list = APP.logs.filter(e => !e.deleted).slice().sort((a, b) => b.event_ms - a.event_ms);
  const cfg = sheetCfg(), unsent = APP.logs.filter(e => !e.sent || e.dirty).length;
  el.innerHTML = `<div class="small mut" style="margin:0 2px 8px">${cfg ? (unsent ? `${unsent} waiting to send to your sheet` : "All saved to your Google Sheet ✓") : "⚠️ Sheet not connected: ☰ menu → Settings"}</div>` +
    (list.length ? list.map(e => `<button class="logrow" data-id="${e.id}"><span><b>${icon(e.type, 16)} ${esc(title(e))}</b>${e.needs_details ? `<span class="badge">needs details</span>` : ""}<br><span class="small mut">${esc(summary(e) || e.notes || "")}</span></span><span class="small mut">${fmtWd(e.event_ms)} ${fmtT(e.event_ms)}</span></button>`).join("")
      : `<p class="mut">No entries yet. Tap FISH ON on the map when a fish is on.</p>`);
  el.querySelectorAll(".logrow").forEach(r => r.onclick = () => openEntry(APP.logs.find(x => x.id === r.dataset.id)));
}

// ---------- sync to the Google Sheet ----------
let syncing = false;
function rowFor(e) {
  return { id: e.id, type: e.deleted ? "deleted" : e.type, local_time: localTime(e.event_ms), event_utc: new Date(e.event_ms).toISOString(),
    lat: e.lat, lon: e.lon, gps_accuracy_m: e.gps_accuracy_m, result: e.result || "", species: e.species || "", kept: e.kept || "",
    origin: e.origin || "", troll_direction: e.troll_direction || "", gear_depth_ft: e.gear_depth_ft ?? "", lure: e.lure || "",
    notes: e.notes || "", needs_details: !!e.needs_details, snapshot_json: e.snapshot || {}, app_version: APP.version };
}
async function syncLogs() {
  const cfg = sheetCfg();
  if (!cfg || syncing || !navigator.onLine) return;
  syncing = true;
  try {
    for (const e of APP.logs) {
      const action = !e.sent ? "add" : e.dirty ? "update" : null;
      if (!action || (action === "add" && (e.deleted || Date.now() - e.created_ms < UNDO_MS))) continue;
      const r = await fetch(cfg.url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ key: cfg.key, action, entry: rowFor(e) }) });
      const j = await r.json();
      if (!j.ok) { if (j.error === "id not found") { e.sent = false; continue; } throw new Error(j.error || "sheet error"); }
      e.sent = true; e.dirty = false; saveLogs();
    }
  } catch (err) { /* offline or sheet problem: try again on the next refresh */ }
  syncing = false; renderLogs();
}
