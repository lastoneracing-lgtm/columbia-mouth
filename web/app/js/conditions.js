/* Conditions tab: Basic (short sections, each with ▾ for more) / Advanced (everything open, plus extras).
   Mockup: docs/mockups/2026-12-27_conditions_v1.jpg. Plan mode adds a 5-day outlook at the top. */

const OPEN = new Set(store("cm2_open") || []);           // sections the user has opened (remembered)
const PRIMARY_WIND = [["82SW1", "Cape D", "mouth"], ["3CLO3", "Clatsop Spit", "hammond"], ["ODT76", "Megler Br.", "bridge"]];
// Bar & sea bands. "Hazardous" starts where NWS issues small-craft advisories for seas (~10 ft in our waters);
// breaking bars count as hazardous regardless (see DECISIONS 2026-12-27).
const SEA_BANDS = [5, 8, 10];                             // calm < 5 ft ≤ caution < 8 ≤ rough < 10 ≤ hazardous

// header icon per section (icons.js), drawn in the bright teal before the title (Chris, 2026-12-31)
const SEC_ICON = { wx: "weather", wind: "wind", bar: "sea", tide: "tide", water: "water", fish: "fishSolid", data: "data", plan: "plan" };
function section(id, title, sub, basic, more) {
  const open = APP.ui.condAdvanced || OPEN.has(id);
  return `<section class="csec" data-sec="${id}"><header class="ch"><span>${SEC_ICON[id] ? icon(SEC_ICON[id], 24, "var(--accent)") : ""}${title}</span><small>${sub || ""}</small><span class="ar">${open ? "▴" : "▾"}</span></header>
    ${basic}${open ? `<div class="more">${more}</div>` : ""}</section>`;
}

// ---------- tiny SVG line chart ----------
function lineChart(series, opts = {}) {
  const W = opts.w || 300, H = opts.h || 70, pad = 14;
  const all = series.flatMap(s => s.pts).filter(p => p[1] != null);
  if (all.length < 2) return "";
  const t0 = opts.t0 ?? Math.min(...all.map(p => p[0])), t1 = opts.t1 ?? Math.max(...all.map(p => p[0]));
  let lo = opts.lo ?? Math.min(...all.map(p => p[1])), hi = opts.hi ?? Math.max(...all.map(p => p[1]));
  if (hi - lo < (opts.minSpan || 1)) { const m = (hi + lo) / 2; lo = m - (opts.minSpan || 1) / 2; hi = m + (opts.minSpan || 1) / 2; }
  const x = t => (t - t0) / (t1 - t0 || 1) * W, y = v => pad / 2 + (hi - v) / (hi - lo || 1) * (H - pad);
  let out = "";
  for (const r of (opts.refs || [])) out += `<line x1="0" x2="${W}" y1="${y(r.v)}" y2="${y(r.v)}" class="ref" stroke="${r.c}"/><text x="${W - 2}" y="${y(r.v) - 2}" text-anchor="end" class="axl" fill="${r.c}">${r.label}</text>`;
  for (const s of series) {
    const pts = s.pts.filter(p => p[1] != null && p[0] >= t0 && p[0] <= t1);
    if (pts.length < 2) continue;
    out += `<path d="${pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("")}" fill="none" stroke="${s.c}" stroke-width="${s.w || 2}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>`;
  }
  const now = Date.now();
  if (now > t0 && now < t1) out += `<line x1="${x(now)}" x2="${x(now)}" y1="0" y2="${H}" class="nowl"/>`;
  for (const l of (opts.marks || [])) out += `<text x="${Math.min(W - 24, Math.max(24, x(l.t)))}" y="${y(l.v) + (l.below ? 11 : -4)}" text-anchor="middle" class="axl">${l.txt}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" class="chart">${out}</svg>`;
}

/* Sea-state gauge, style "W1" (Chris, 2026-12-31): the green/yellow/orange/red bands drawn as waves that get bigger
   toward red, with a marker line at the reading. Band edges match the old bar exactly (35 / 57 / 71 % of 0–14 ft). */
const WAVE_BANDS = [[0, .35, "#2e7d32", "#7fb685"], [.35, .57, "#f9a825", "#f0cf6a"], [.57, .71, "#ef6c00", "#f0a05e"], [.71, 1, "#c62828", "#de7a73"]];
function waveTrack(frac) {
  const W = 300, H = 26, light = APP.ui.theme === "light"; let s = "";
  WAVE_BANDS.forEach(([a, b, dk, lt], i) => {
    const x0 = a * W, x1 = b * W, amp = 3 + i * 4.5, len = 10 + i * 5;           // each band: taller, longer waves
    let d = `M${x0} ${H}`;
    for (let x = x0; x <= x1; x += 2) d += ` L${x} ${(H - 2 - amp * (0.5 + 0.5 * Math.sin((x - x0) / len * 2 * Math.PI - Math.PI / 2))).toFixed(1)}`;
    s += `<path d="${d} L${x1} ${H} Z" fill="${light ? lt : dk}" opacity=".9"/>`;
  });
  const x = Math.max(0, Math.min(1, frac)) * W;
  return `<svg class="wt" viewBox="0 0 ${W} ${H + 4}" preserveAspectRatio="none">${s}<rect x="${(x - 3).toFixed(1)}" y="0" width="6" height="${H + 4}" rx="3" class="wtm"/></svg>`;
}
function gauge(name, frac, val, hazard) {
  return `<div class="gauge"><span class="gn">${name}</span><span class="gw">${waveTrack(frac)}</span><span class="gv${hazard ? " haz" : ""}">${val}</span></div>`;
}
const seaFrac = ft => ft / 14;                            // gauge scale 0–14 ft
const stale = iso => iso && Date.now() - Date.parse(iso) > 6 * 3600e3 ? ` <span class="badge">${ago(iso)}</span>` : "";

// ---------- sections ----------
function weatherSec() {
  const now = APP.D.weather_now_kast?.latest, fc = APP.D.weather_forecast_nws, uv = APP.D.uv_epa, sd = sunDay(Date.now());
  const hrs = (fc?.hourly || []).filter(h => Date.parse(h.t) >= Date.now() - 3600e3).slice(1, 6);
  const strip = `<div class="strip">${hrs.map(h => `<div>${fmtH(Date.parse(h.t))}<span class="ic">${wxIcon(h.weather, h.sky_pct, isDaylight(Date.parse(h.t)), 28)}</span><b>${Math.round(h.temp_f)}°</b><span class="rn">${h.rain_chance_pct >= 10 ? h.rain_chance_pct + "%" : ""}</span></div>`).join("")}</div>`;
  // 5 days from the NWS text periods: pair each day with its night.
  const days = []; for (const p of (fc?.periods || [])) {
    const key = pacDate(Date.parse(p.start)); let d = days.find(x => x.key === key);
    if (!d) { d = { key, name: p.is_day ? p.name : null }; days.push(d); }
    if (p.is_day) { d.hi = p.temp_f; d.short = p.short; d.rain = p.rain_chance_pct; d.name = p.name; } else { d.lo = p.temp_f; d.short = d.short || p.short; d.rain = Math.max(d.rain || 0, p.rain_chance_pct || 0); d.name = d.name || p.name; }
  }
  const pres = APP.D.weather_now_kast?.pressure_series || [];
  const more = `<div class="sub">Next 5 days</div>${days.slice(0, 5).map(d => `<div class="row"><span>${esc(d.name.replace("This Afternoon", "Today"))} ${wxIcon(d.short, null, true, 18)} ${esc(d.short)}</span><span>${d.hi ?? "–"}° / ${d.lo ?? "–"}°${d.rain ? " · " + d.rain + "%" : ""}</span></div>`).join("")}
    <div><a class="btn" href="https://radar.weather.gov/station/klgx/standard" target="_blank" rel="noopener">🛰️ Radar</a><a class="btn" href="https://forecast.weather.gov/MapClick.php?lat=46.2006&lon=-123.9446" target="_blank" rel="noopener">📝 Full NWS forecast</a></div>
    ${now ? `<div class="sub">Barometer · ${now.pressure_inhg} inHg · ${esc(now.pressure_trend || "")}</div>${lineChart([{ pts: pres.map(p => [Date.parse(p.t), p.hpa]), c: "var(--accent)" }], { h: 50, minSpan: 4 })}
    <div class="row"><span>Change 3 h · 24 h</span><span>${now.pressure_change_3h_hpa != null ? signed(now.pressure_change_3h_hpa) : "–"} · ${now.pressure_change_24h_hpa != null ? signed(now.pressure_change_24h_hpa) : "–"} hPa</span></div>
    <div class="row"><span>Humidity · dew point</span><span>${now.humidity_pct}% · ${Math.round(now.dewpoint_f)}°F</span></div>
    <div class="row"><span>Visibility</span><span>${now.visibility_mi} mi</span></div>` : ""}
    ${uv ? `<div class="row"><span>UV today</span><span>${uv.uv_index} · ${esc(uv.category)}${uv.peak_uv ? ` (peak ${uv.peak_uv} ~${fmtH(Date.parse(uv.peak_t))})` : ""}</span></div>` : ""}
    ${sd ? `<div class="row"><span>First light · sunrise</span><span>${fmtT(Date.parse(sd.first_light))} · ${fmtT(Date.parse(sd.sunrise))}</span></div>
    <div class="row"><span>Sunset · last light</span><span>${fmtT(Date.parse(sd.sunset))} · ${fmtT(Date.parse(sd.last_light))}</span></div>
    <div class="row"><span>Moon</span><span>${MOON[sd.moon_phase] || ""} ${esc(sd.moon_phase)} ${sd.moon_pct_lit}%</span></div>` : ""}
    <div class="src">Astoria airport (${now ? ago(now.t) : "–"}) · NWS Warrenton forecast · EPA UV</div>`;
  const sub = now ? `${Math.round(now.temp_f)}° ${esc(now.text || "")} · baro ${now.pressure_trend?.startsWith("rising") ? "↑" : now.pressure_trend?.startsWith("falling") ? "↓" : "→"}` : "";
  return section("wx", "Weather", sub, strip, more);
}

function windSec() {
  const live = APP.D.wind_live?.stations || [], fc = APP.D.wind_forecast_nws?.points || [];
  const h = Math.floor(Date.now() / 3600e3) * 3600e3;
  const rows = PRIMARY_WIND.map(([id, name, fid]) => {
    const s = live.find(x => x.id === id), l = s?.latest, f = fc.find(p => p.id === fid)?.hourly.find(x => Date.parse(x.t) === h);
    const arrow = l?.dir_deg != null ? `<span class="warr" style="transform:rotate(${l.dir_deg + 180}deg)">↑</span>` : "";
    return `<div class="wrow"><span>${name}</span>${arrow}<b>${l ? Math.round(l.speed_kt) : "–"}</b><span class="mut">${l ? `${l.dir_from}${l.gust_kt ? " g" + Math.round(l.gust_kt) : ""}` : "no data"}${stale(l?.t)}</span><span class="mut small">fc ${f ? Math.round(f.speed_kt) : "–"}</span></div>`;
  }).join("");
  const charts = PRIMARY_WIND.map(([id, name, fid]) => {
    const s = live.find(x => x.id === id), f = fc.find(p => p.id === fid);
    const t0 = Date.now() - 12 * 3600e3, t1 = Date.now() + 24 * 3600e3;
    return `<div class="sub">${name}</div>${lineChart([{ pts: (s?.series || []).map(p => [Date.parse(p.t), p.s]), c: "var(--ink)" },
      { pts: (f?.hourly || []).map(p => [Date.parse(p.t), p.speed_kt]), c: "var(--accent)", dash: "4 3" }],
      { t0, t1, lo: 0, h: 56, minSpan: 20, refs: [{ v: 20, c: "var(--warn)", label: "20 kt" }] })}`;
  }).join("");
  const others = live.filter(s => !PRIMARY_WIND.some(p => p[0] === s.id) && s.latest)
    .map(s => `<div class="row"><span>${esc(s.short || s.name)}</span><span>${Math.round(s.latest.speed_kt)} ${s.latest.dir_from}${s.latest.gust_kt ? " g" + Math.round(s.latest.gust_kt) : ""} <span class="mut small">${ago(s.latest.t)}</span></span></div>`).join("");
  const off = (APP.D.waves_buoys?.buoys || []).find(b => b.id === "46029")?.latest;
  return section("wind", "Wind on the water", "kt · live", rows,
    `${charts}<div class="lg"><span><i style="background:var(--ink)"></i>measured, last 12 h</span><span><i style="background:var(--accent)"></i>NWS forecast</span></div>
     <div class="sub">Other stations</div>${others}${off?.wind_kt ? `<div class="row"><span>Offshore buoy 46029</span><span>${Math.round(off.wind_kt)} ${off.wind_dir_from} g${Math.round(off.gust_kt || 0)}</span></div>` : ""}`);
}

function barSec() {
  const cg = APP.D.bar_status_uscg?.latest, bf = APP.D.bar_forecast_nws, b = (APP.D.waves_buoys?.buoys || []).find(x => x.id === "46243");
  const main = cg?.areas?.find(a => /main/i.test(a.area)), anyBreak = cg?.areas?.some(a => a.breaks);
  const chop = riverChop(spotNow()?.lat ?? 46.215, spotNow()?.lon ?? -123.955, Date.now());
  const chopFrac = chop.level === "Low" ? 0.15 : chop.level === "Med" ? 0.5 : chop.level === "High" ? 0.85 : 0;
  const bandsNote = `<div class="src">green calm · yellow caution · orange rough · red hazardous (alert level)</div>`;
  const basic = `${gauge(`${icon("barGate", 16)} Bar · Main Ch.${cg?.restricted ? ` <span title="Coast Guard restriction">${icon("restricted", 16, "var(--bad)")}</span>` : ""}`, main ? seaFrac(main.max_ft) : 0, main ? `${main.min_ft}–${main.max_ft} ft${anyBreak ? " · breaks" : ""}` : "–", main && (main.max_ft >= SEA_BANDS[2] || anyBreak))}
    ${gauge(`${icon("swell", 16)} Ocean · buoy`, b?.latest ? seaFrac(b.latest.wave_ft) : 0, b?.latest ? `${Math.round(b.latest.wave_ft)} ft ${Math.round(b.latest.dom_period_s || b.latest.avg_period_s || 0)} s` : "–", b?.latest?.wave_ft >= SEA_BANDS[2])}
    ${gauge(`${icon("chop", 16)} River chop <em>est.</em>`, chopFrac, chop.level ? chop.level.toUpperCase() : "–", chop.level === "High")}${bandsNote}`;
  const series = (b?.series || []).map(p => [Date.parse(p.t), p.wave_ft]), sp = b?.spectral;
  const more = `${cg ? `<div class="row"><b>Coast Guard</b><span class="${cg.restricted ? "warnc" : ""}">${esc(cg.status)}${cg.recreational ? " · " + esc(cg.recreational.toLowerCase()) : ""}</span></div>
      ${cg.areas.map(a => `<div class="row"><span>${esc(a.area)}</span><span>${a.min_ft}–${a.max_ft} ft${a.breaks ? " · breaks" : ""}</span></div>`).join("")}<div class="src">Reported ${ago(cg.t)}</div>` : ""}
    <div class="sub">Bar forecast by ebb (NWS)</div>${(bf?.ebbs || []).map(e => `<div class="row"><span>${esc(fmtWd(Date.parse(e.t)))} ${fmtT(Date.parse(e.t))} · ${e.current_kt} kt</span><span>seas ${e.seas_min_ft}–${e.seas_max_ft} ft</span></div>`).join("") || "<div class='mut'>none</div>"}
    <div class="sub">Clatsop Spit buoy · last 24 h</div>${lineChart([{ pts: series, c: "var(--accent)" }], { lo: 0, h: 64, minSpan: 12, refs: [{ v: SEA_BANDS[0], c: "var(--warn)", label: "caution" }, { v: SEA_BANDS[2], c: "var(--bad)", label: "hazard" }] })}
    ${sp ? `<div class="row"><span>Now</span><span>${b.latest.wave_ft} ft total · swell ${sp.swell_ft} ft @ ${sp.swell_period_s} s ${sp.swell_dir_from} · chop ${sp.windwave_ft} ft</span></div>` : ""}
    <div class="row"><span>River chop estimate</span><span>${chop.level || "–"} · ${esc(chop.why)}</span></div>
    <div class="src">Bands: hazardous starts near the NWS small-craft advisory level (~10 ft seas) or any breaking bar. The Coast Guard restriction always wins.</div>`;
  return section("bar", "Bar & sea", "vs alert levels", basic, more);
}

function tideSec() {
  const t0 = Date.now() - 4 * 3600e3, t1 = Date.now() + 20 * 3600e3, cols = { tides_cape_disappointment: "#ffb74d", tides_hammond: "var(--accent)", tides_astoria: "#ba68c8" };
  const pts = id => (APP.D[id]?.predicted || []).filter((_, i) => i % 3 === 0).map(p => [Date.parse(p.t), p.v]);
  const ev = tideEvents("tides_hammond", Date.now(), t1)[0];
  const basic = `${lineChart(Object.keys(cols).map(id => ({ pts: pts(id), c: cols[id] })), { t0, t1, h: 64 })}
    <div class="lg"><span><i style="background:#ffb74d"></i>Cape D</span><span><i style="background:var(--accent)"></i>Hammond</span><span><i style="background:#ba68c8"></i>Astoria</span></div>`;
  const per = Object.keys(cols).map(id => {
    const g = APP.D[id]; if (!g) return "";
    const evs = tideEvents(id, Date.now(), Date.now() + 26 * 3600e3).slice(0, 4);
    const obs = (g.observed || []).map(p => [Date.parse(p.t), p.v]);
    return `<div class="sub" style="color:${cols[id]}">${esc(g.station.name)}</div>${lineChart([{ pts: pts(id), c: cols[id] }, { pts: obs, c: "var(--ink)", dash: "1 3" }], { t0: Date.now() - 12 * 3600e3, t1: Date.now() + 12 * 3600e3, h: 54,
      marks: evs.map(e => ({ t: e.t, v: e.v, txt: `${e.type[0]} ${fmtT(e.t).replace(" ", "")}`, below: e.type === "Low" })) })}
      <div class="row"><span>${evs.map(e => `${e.type} ${e.v.toFixed(1)}′ ${fmtT(e.t)}`).join(" · ")}</span></div>
      ${g.latest?.residual != null ? `<div class="row"><span>Measured vs prediction</span><span>${signed(g.latest.residual)} ft ${Math.abs(g.latest.residual) > 0.7 ? "(surge / high river)" : ""}</span></div>` : ""}`;
  }).join("");
  return section("tide", "Tide", ev ? `${ev.type.toLowerCase()} ${ev.v.toFixed(1)} ft ${fmtT(ev.t)} (Hammond)` : "", basic,
    `${per}<div class="lg"><span><i style="background:var(--ink)"></i>dotted = measured</span></div>`);
}

function waterSec() {
  const mott = APP.D.water_temp_mott_basin?.latest, buoy = (APP.D.waves_buoys?.buoys || []).find(b => b.id === "46243")?.latest;
  const pw = APP.D.flow_port_westward, bon = APP.D.flow_bonneville;
  const spot = spotNow() || { lat: 46.215, lon: -123.955 }, k = cellAt(spot.lat, spot.lon), fi = frameAt(Date.now());
  const top = APP.depthData ? modelAt(k, fi, "surface") : null, bot = APP.depthData ? modelAt(k, fi, "bottom") : null;
  if (!APP.depthData) ensureDepthData().then(() => renderConditions());
  const turb = pw?.turbidity;
  const clarity = turb ? (turb.fnu < 5 ? "Clear" : turb.fnu < 20 ? "Slightly murky" : turb.fnu < 50 ? "Murky" : "Muddy") : null;
  const basic = `<div class="row"><span>Temp · river / ocean</span><span>${mott ? Math.round(mott.temp_f) + "°" : "–"}${stale(mott?.t)} / ${buoy?.water_temp_f ? Math.round(buoy.water_temp_f) + "°F" : "–"}</span></div>
    <div class="row"><span>Salinity ${spotNow() ? (APP.ui.testPick ? "at crosshair" : "here") : "off Hammond"} · top / bottom</span><span>${top?.s ?? "–"} / ${bot?.s ?? "–"}${top?.s != null && bot?.s != null && bot.s - top.s > 8 ? " <span class='mut small'>salt wedge</span>" : ""}</span></div>
    <div class="row"><span>Clarity</span><span>${clarity ? `${clarity} <span class="mut small">${turb.fnu} FNU</span>` : "–"}</span></div>
    <div class="row"><span>River flow</span><span>${pw?.net_flow ? Math.round(pw.net_flow.cfs / 1000) + "k cfs net" : "–"}${bon?.latest ? ` · dam ${bon.latest.change_3day_cfs > 0 ? "rising" : "falling"}` : ""}</span></div>`;
  const more = `<div class="row"><span>River temp · Mott Basin</span><span>${mott ? mott.temp_f + "°F, " + ago(mott.t) : "–"}</span></div>
    <div class="row"><span>Ocean temp · Clatsop Spit buoy</span><span>${buoy?.water_temp_f ?? "–"}°F</span></div>
    <div class="row"><span>Model ${spotNow() ? (APP.ui.testPick ? "at crosshair" : "here") : "off Hammond"} · top / bottom</span><span>${top?.tf ?? "–"}° / ${bot?.tf ?? "–"}°F</span></div>
    <div class="row"><span>Turbidity · Port Westward (USGS)</span><span>${turb ? turb.fnu + " FNU, " + ago(turb.t) : "–"}</span></div>
    <div class="row"><span>Mott Basin salinity</span><span>${mott?.salinity ?? "–"}</span></div>
    <div class="row"><span>Flow now (tidal) · net</span><span>${pw?.latest ? Math.round(pw.latest.cfs / 1000) + "k " + pw.latest.direction : "–"} · ${pw?.net_flow ? Math.round(pw.net_flow.cfs / 1000) + "k cfs" : "–"}</span></div>
    <div class="row"><span>Bonneville outflow</span><span>${bon?.latest ? Math.round(bon.latest.cfs / 1000) + "k cfs (" + signed(bon.latest.change_3day_cfs / 1000, 1) + "k in 3 days)" : "–"}</span></div>
    ${lineChart([{ pts: (bon?.daily || []).map(p => [Date.parse(p.date + "T12:00:00Z"), p.cfs / 1000]), c: "var(--accent)" }], { h: 48, minSpan: 20 })}
    <div class="src">"vs normal for the date" is coming (needs a long-term average). Clarity from USGS turbidity at Port Westward.</div>`;
  return section("water", "Water", "", basic, more);
}

function dataSec() {
  const st = APP.D.status?.sources || [];
  return section("data", "Data status", "", `<div class="small">${st.filter(s => s.status !== "ok").length ? `${st.filter(s => s.status !== "ok").length} sources need attention` : "All sources OK"}</div>`,
    st.map(s => `<div class="row"><span>${esc(s.name || s.source_id)}</span><span class="small ${s.status === "ok" ? "" : "warnc"}">${esc(s.status)} · ${ago(s.last_success)}</span></div>`).join("") +
    `<a class="btn" href="../index.html#status">Open the workbench</a>`);
}

// ---------- Plan mode: snapshot + 5-day outlook ----------
function planGrid() {
  const fc = APP.D.weather_forecast_nws, wf = APP.D.wind_forecast_nws?.points.find(p => p.id === "hammond"), bf = APP.D.bar_forecast_nws;
  const days = []; for (let i = 0; i < 5; i++) {
    const day = pacDate(Date.now() + i * 86400e3);
    const hrs = (wf?.hourly || []).filter(h => pacDate(Date.parse(h.t)) === day && isDaylight(Date.parse(h.t)));
    const wx = (fc?.periods || []).find(p => p.is_day && pacDate(Date.parse(p.start)) === day) || (fc?.periods || []).find(p => pacDate(Date.parse(p.start)) === day);
    const ebbs = (bf?.ebbs || []).filter(e => pacDate(Date.parse(e.t)) === day);
    const ev = tideEvents("tides_hammond", Date.parse(day + "T08:00:00Z"), Date.parse(day + "T08:00:00Z") + 86400e3);
    const range = ev.length ? Math.max(...ev.map(e => e.v)) - Math.min(...ev.map(e => e.v)) : null;
    days.push({ day, name: i === 0 ? "Today" : fmtWd(Date.parse(day + "T20:00:00Z")),
      wind: hrs.length ? `${Math.round(Math.min(...hrs.map(h => h.speed_kt)))}–${Math.round(Math.max(...hrs.map(h => h.speed_kt)))}` : "?",
      seas: ebbs.length ? `${Math.min(...ebbs.map(e => e.seas_min_ft))}–${Math.max(...ebbs.map(e => e.seas_max_ft))}′` : "?",
      wx: wx ? wxIcon(wx.short, null, true, 18) : "", temp: wx ? `${wx.temp_f}°` : "", range: range ? range.toFixed(1) + "′" : "?" });
  }
  const r = (lab, f) => `<span class="h">${lab}</span>${days.map(d => `<span>${f(d)}</span>`).join("")}`;
  return `<section class="csec"><header class="ch"><span>Next 5 days</span><small>daylight hours, Hammond</small></header>
    <div class="dgrid">${r("", d => `<b>${d.name}</b>`)}${r("Wind kt", d => d.wind)}${r("Bar seas", d => d.seas)}${r("Weather", d => d.wx + " " + d.temp)}${r("Tide range", d => d.range)}</div>
    <div class="src">"?" = past what the forecast covers (bar forecast ≈ 2 days, wind ≈ 2 days).</div></section>`;
}

function alertsList() {
  const out = [], now = Date.now(), cg = APP.D.bar_status_uscg?.latest;
  for (const a of (APP.D.bar_forecast_nws?.alerts || [])) if (now < Date.parse(a.ends)) out.push({ cls: "", t: a.event, sub: `${now < Date.parse(a.onset) ? "from " + fmtT(Date.parse(a.onset)) + " " : ""}until ${fmtWd(Date.parse(a.ends))} ${fmtT(Date.parse(a.ends))}`, body: a.what || "" });
  if (cg?.restricted) out.push({ cls: "o", t: `Bar ${cg.status.toLowerCase()}`, sub: `Coast Guard, ${ago(cg.t)}`, body: cg.conditions || cg.recreational || "" });
  return out;
}
function openAlerts() {
  const a = alertsList();
  sheet(`<h3>Alerts</h3>${a.length ? a.map(x => `<details class="al ${x.cls}"><summary><b>${esc(x.t)}</b> · ${esc(x.sub)}</summary><p class="small">${esc(x.body)}</p></details>`).join("")
    : "<p>No active warnings or bar restrictions.</p>"}<p class="small mut">Shows NWS marine warnings/advisories for the bar and Coast Guard bar restrictions.</p>`);
}

function renderConditions() {
  const el = document.getElementById("cond");
  if (!el) return;
  const a = alertsList(), adv = APP.ui.condAdvanced;
  el.innerHTML = `<div class="ctop"><div class="seg"><button data-adv="0" class="${adv ? "" : "on"}">Basic</button><button data-adv="1" class="${adv ? "on" : ""}">Advanced</button></div>
    <button class="albtn ${a.length ? "" : "none"}" id="albtn">⚠️ Alerts${a.length ? " " + a.length : ""}</button></div>
    ${APP.ui.mode === "plan" ? planGrid() : ""}${weatherSec()}${windSec()}${barSec()}${tideSec()}${waterSec()}${fishSec()}${adv ? dataSec() : ""}`;
  el.querySelectorAll("[data-adv]").forEach(b => b.onclick = () => { APP.ui.condAdvanced = b.dataset.adv === "1"; saveUI(); renderConditions(); });
  el.querySelector("#albtn").onclick = openAlerts;
  el.querySelectorAll(".csec[data-sec] > .ch").forEach(h => h.onclick = () => {
    const id = h.parentElement.dataset.sec;
    if (OPEN.has(id)) OPEN.delete(id); else OPEN.add(id);
    store("cm2_open", [...OPEN]); renderConditions();
  });
}
