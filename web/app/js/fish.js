/* Conditions tab → "Fishing" section: expected bite, season outlook, and Oregon catch counts.
   Numbers come from two places:
     fish_buoy10_odfw.json  this season's daily Oregon reports (updated by the pipeline)
     ../fish/outlook.json   typical catch by date, tide-time factors, run forecasts
                            (built by hand: python -m tools.build_fish_outlook)
   How the estimate was tested: docs/DECISIONS.md, 2026-12-29. */

let outlookLoading = null;
function ensureOutlook() {                                   // load the outlook file once, then redraw
  if (APP.outlook || outlookLoading) return;
  outlookLoading = fetch("../fish/outlook.json", { cache: "no-cache" })
    .then(r => (r.ok ? r.json() : null))
    .then(o => { if (o) { APP.outlook = o; renderConditions(); } })
    .catch(() => {});                                        // no signal and no saved copy: section says so
}

const DAY = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const hooked = d => d.chinook_kept + d.coho_kept + d.chinook_released + d.coho_released;    // kept + let go

/* Expected fish hooked per angler on one date ("YYYY-MM-DD"), or null outside Aug 1 – Sep 30 of the outlook season.
   With fresh reports: average of the last 5 reported days, each with its own tide effect removed, then
   this date's tide effect put back. Without them: what past seasons did around this date, times the tide effect. */
function expectedBite(o, b10, date) {
  const day = o.days[date];
  if (!day) return null;
  const past = (b10?.days || []).filter(d => d.date < date && d.trips >= 100 && o.days[d.date]).slice(-5);
  const age = past.length ? (Date.parse(date) - Date.parse(past[past.length - 1].date)) / 86400e3 : Infinity;
  if (past.length < 3 || age > 7) return { rate: day.typical * day.factor, day, from: "typical" };
  const base = past.reduce((s, d) => s + hooked(d) / d.trips / o.days[d.date].factor, 0) / past.length;
  const kept = past.reduce((s, d) => s + d.chinook_kept + d.coho_kept, 0) / Math.max(1, past.reduce((s, d) => s + hooked(d), 0));
  return { rate: base * day.factor, day, from: "recent", keptShare: kept, newest: past[past.length - 1].date };
}

const tideWord = f => (f >= 1.1 ? "good" : f <= 0.9 ? "slow" : "average");
const clock = h => (h == null ? "none between 5 AM and 5 PM"
  : new Date(Date.UTC(2000, 0, 1, Math.floor(h), Math.round((h % 1) * 60))).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }));

/* Runs of back-to-back dates that pass a test, written like "Aug 4–8, Aug 20–24". */
function dateRuns(o, test) {
  const runs = []; let open = null;
  for (const [date, d] of Object.entries(o.days)) {
    if (test(d.factor)) { if (open) open[1] = date; else runs.push(open = [date, date]); }
    else open = null;
  }
  return runs.map(([a, b]) => (a === b ? DAY(a) : `${DAY(a)}–${a.slice(5, 7) === b.slice(5, 7) ? +b.slice(8) : DAY(b)}`)).join(", ");
}

function biteRows(o, b10) {
  const today = pacDate(Date.now()), e = expectedBite(o, b10, today);
  if (!e) {                                                  // off-season: say when it starts
    if (today > `${o.season}-09-30`) return `<div class="mut">The ${o.season} outlook is over. It needs to be rebuilt for next season.</div>`;
    return `<div class="row"><span>Buoy 10 season</span><span>opens Aug 1, ${o.season}</span></div>
      <div class="row"><span>Best tide days</span><span></span></div><div class="small">${dateRuns(o, f => f >= 1.15)}</div>`;
  }
  return `<div class="row"><b>Expected today</b><b>${e.rate.toFixed(1)} fish / angler</b></div>
    <div class="row"><span>Tide timing</span><span>${tideWord(e.day.factor)} (${e.day.factor >= 1 ? "+" : ""}${Math.round((e.day.factor - 1) * 100)}%) · high ${clock(e.day.high_h)}</span></div>
    <div class="small mut">${e.from === "recent"
      ? `Hooked, kept or released; about ${Math.round(e.keptShare * 100)}% kept lately. From ODFW reports through ${DAY(e.newest)}.`
      : "Hooked, kept or released. No recent reports, so this is from past seasons only: rough."}</div>`;
}

function outlookRows(o) {
  const n = v => (v == null ? "–" : Math.round(v / 1000) + "k");
  const runs = o.runs.map(r => `<span>${esc(r.name)}</span><span>${n(r.fc_prev)}</span><span>${n(r.actual_prev)}</span><span>${n(r.fc)}</span>`).join("");
  const y = o.season;
  return `<div class="sub">Run forecasts (fish returning to the river)</div>
    <div class="runs"><span></span><span>${y - 1} forecast</span><span>${y - 1} actual</span><span>${y} forecast</span>${runs}</div>
    <div class="src">${esc(o.runs_note)} A big forecast has not meant better catch per angler, so it doesn't change the bite estimate.</div>
    <div class="sub">Buoy 10 season totals · both states, kept</div>
    ${o.history.slice().reverse().map(h => `<div class="row"><span>${h.year}</span><span>${n(h.trips)} trips · ${n(h.chinook)} Chinook · ${n(h.coho)} coho</span></div>`).join("")}`;
}

function countRows(b10, bon) {
  const rows = [];
  if (b10?.season) {
    const s = b10.season, bank = s.bank || { trips: 0, chinook_kept: 0, coho_kept: 0 };    // Clatsop Spit bank anglers
    rows.push(`<div class="sub">Buoy 10 ${s.year} · Oregon only (${esc(s.status)})</div>
      <div class="row"><span>Kept, ${s.bank ? "boats + bank" : "boats only"}</span><span>${(s.chinook_kept + bank.chinook_kept).toLocaleString()} Chinook · ${(s.coho_kept + bank.coho_kept).toLocaleString()} coho</span></div>`);
    const d = (b10.days || []).filter(x => x.trips > 0).slice(-5).reverse();
    if (s.status === "in season") rows.push(d.map(x => `<div class="row"><span>${DAY(x.date)} (boats)</span><span>${x.trips} trips · ${(hooked(x) / x.trips).toFixed(1)} hooked / angler</span></div>`).join(""));
  }
  if (bon?.compare) rows.push(`<div class="row"><span>Bonneville, last ${bon.compare_window_days} days vs last year</span><span>${Object.entries(bon.compare).map(([k, v]) => `${k.replace("_", " ")} ${v.this_year} (${v.last_year})`).join(" · ")}</span></div>`);
  return rows.join("");
}

function fishSec() {
  const b10 = APP.D.fish_buoy10_odfw, bon = APP.D.fish_bonneville_dart, o = APP.outlook;
  ensureOutlook();
  const basic = o ? biteRows(o, b10) : "<div class='mut'>loading…</div>";
  const month = pacDate(Date.now()).slice(5, 7);             // "08" or "09" = Buoy 10 season
  const more = o ? `${month === "08" || month === "09" ? `<div class="sub">Best tide days</div><div class="small">${dateRuns(o, f => f >= 1.15)}</div>` : ""}
    <div class="sub">Slowest tide days</div><div class="small">${dateRuns(o, f => f <= 0.85)}</div>
    <div class="src">Tide timing: past seasons did better when the first daytime high tide at Astoria fell between about 5 and 9 AM, and worse when it fell near midday. Four seasons of data, not yet proven on a new one.</div>
    ${countRows(b10, bon)}${outlookRows(o)}
    <div class="src">ODFW creel reports · DART Bonneville counts · ODFW/WDFW forecasts</div>` : countRows(b10, bon);
  return section("fish", "Fishing · Buoy 10", "", basic, more);
}
