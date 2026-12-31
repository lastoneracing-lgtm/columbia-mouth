/* Startup, tabs, the ☰ menu, settings, regulations placeholder, and the refresh loop. */

function applyTheme() {
  document.body.classList.toggle("light", APP.ui.theme === "light");
  document.querySelector('meta[name="theme-color"]').content = APP.ui.theme === "light" ? "#e4e9e7" : "#06111d";
}

function showTab(name) {
  if (name !== "map") ensureBackGuard();                                   // back from this tab returns to the map
  document.querySelectorAll(".view").forEach(v => v.hidden = v.id !== "view-" + name);
  document.querySelectorAll("nav.tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  if (name === "map") drawMap();
  if (name === "cond") renderConditions();
  if (name === "logs") { renderLogs(); syncLogs(); }
}

const FISH_TYPES = [["salmon", "🐟", "Salmon", true], ["crab", "🦀", "Crabbing", false], ["clam", "🐚", "Clamming", false], ["jetty", "🪨", "Jetty / rockfish", false]];
function openMenu() {
  const ui = APP.ui, opt = (on, html, attrs) => `<button class="opt${on ? " on" : ""}" ${attrs}>${html}${on ? "<span>✓</span>" : ""}</button>`;
  const body = sheet(`<div class="brand">Columbia Mouth</div>
    <div class="lbl">Mode</div>${opt(ui.mode === "water", "🎣 On the water", 'data-mode="water"')}${opt(ui.mode === "plan", "📅 Plan a trip", 'data-mode="plan"')}
    <div class="lbl">Fishing for</div>${FISH_TYPES.map(([id, ic, n, ready]) => ready ? opt(ui.fishType === id, `${ic} ${n}`, `data-fish="${id}"`) : `<button class="opt off" disabled>${ic} ${n}<span>soon</span></button>`).join("")}
    <div class="lbl">Appearance</div><div class="two">${opt(ui.theme === "dark", "🌙 Dark", 'data-theme="dark"')}${opt(ui.theme === "light", "☀️ Light", 'data-theme="light"')}</div>
    <div class="lbl">Testing from home</div>${opt(ui.testPick, "🎯 Pick spot with crosshair", 'id="m-test"')}
    <div class="small mut" style="margin:-2px 2px 6px">FISH ON and waypoints drop at the crosshair instead of GPS, marked as test entries.</div>
    <div class="lbl">More</div><button class="opt" id="m-settings">⚙️ Settings · Google Sheet</button><a class="opt" href="../index.html">🛠️ Workbench / data status</a>
    <div class="small mut" style="margin-top:10px">${APP.version}</div>`, { left: true });
  body.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => { ui.mode = b.dataset.mode; saveUI(); closeSheet(); applyMode(); });
  body.querySelectorAll("[data-fish]").forEach(b => b.onclick = () => { ui.fishType = b.dataset.fish; saveUI(); closeSheet(); });
  body.querySelectorAll("[data-theme]").forEach(b => b.onclick = () => { ui.theme = b.dataset.theme; saveUI(); applyTheme(); MAP.depthImg.key = null; drawMap(); renderConditions(); openMenu(); });
  body.querySelector("#m-settings").onclick = openSettings;
  body.querySelector("#m-test").onclick = () => { ui.testPick = !ui.testPick; saveUI(); closeSheet(); showTab("map"); drawMap();
    if (ui.testPick) toast("🎯 Test mode: move the map so the crosshair is on your spot, then tap FISH ON", 5000); };
}
/* Plan mode: the time slider jumps to tomorrow's first light; Conditions shows the 5-day outlook. */
function applyMode() {
  document.body.classList.toggle("plan", APP.ui.mode === "plan");
  const d = APP.D.currents_sscofs, ts = document.getElementById("timeslider");
  if (APP.ui.mode === "plan") {
    const tomorrow = (APP.D.sun_moon?.days || [])[1];
    MAP.frame = tomorrow ? frameAt(Date.parse(tomorrow.first_light)) : Math.min(d.frames.length - 1, frameAt(Date.now()) + 18);
  } else MAP.frame = frameAt(Date.now());
  ts.value = MAP.frame; drawMap(); renderConditions();
  document.getElementById("modetag").hidden = APP.ui.mode !== "plan";
}

function openSettings() {
  const cfg = sheetCfg() || {};
  const body = sheet(`<h3>Google Sheet</h3><p class="small">Your catches and waypoints are saved to your "Columbia Mouth field log" sheet.
    These are the same URL and key as the old app's Log settings (filled in automatically if you set them there on this phone).</p>
    <label class="small">Web app URL<input class="txt" id="s-url" value="${esc(cfg.url || "")}" placeholder="https://script.google.com/macros/s/…/exec"></label>
    <label class="small">Secret key (Settings tab, cell B1)<input class="txt" id="s-key" value="${esc(cfg.key || "")}" autocomplete="off"></label>
    <button class="btn wide primary" id="s-save">Save & test</button><div id="s-msg" class="small" style="margin-top:6px"></div>`);
  body.querySelector("#s-save").onclick = async () => {
    const url = body.querySelector("#s-url").value.trim(), key = body.querySelector("#s-key").value.trim(), msg = body.querySelector("#s-msg");
    try { localStorage.setItem("cm_log_url", url); localStorage.setItem("cm_log_key", key); } catch (e) { msg.textContent = "Couldn't save on this phone (storage blocked)."; return; }
    msg.textContent = "Testing…";
    try {
      const r = await fetch(`${url}?key=${encodeURIComponent(key)}&tab=catches&n=1`), j = await r.json();
      msg.textContent = j.ok ? "Connected ✓" : `Sheet said: ${j.error}`;
      if (j.ok) syncLogs();
    } catch (e) { msg.textContent = "Couldn't reach the sheet (no signal, or the URL is wrong; it should end in /exec)."; }
  };
}

function renderRegs() {
  document.getElementById("regs").innerHTML = `<h2>Regulations · Buoy 10 salmon</h2>
    <div class="sample">SAMPLE LAYOUT · NOT REAL RULES</div>
    <div class="row"><b>Season</b><span>open / closed today, with dates</span></div>
    <div class="row"><b>Daily limit</b><span>species, hatchery-only rules</span></div>
    <div class="row"><b>Gear</b><span>barbless, hook limits</span></div>
    <div class="row"><b>Area</b><span>Buoy 10 line to Tongue Point / Rocky Point</span></div>
    <div class="row"><b>Emergency changes</b><span>latest rule updates, dated</span></div>
    <p class="small mut">Coming: the current ODFW / WDFW rules and emergency changes, with links to the official pages. Until then, check
      <a href="https://myodfw.com/fishing/regulations" target="_blank" rel="noopener">ODFW</a> and
      <a href="https://wdfw.wa.gov/fishing/regulations" target="_blank" rel="noopener">WDFW</a>.</p>
    <button class="btn wide primary" id="idbtn">🔍 Identify your catch</button>`;
  document.getElementById("idbtn").onclick = () => sheet(`<h3>Identify your catch</h3><div class="sample">DRAFT · PHOTOS COMING</div>
    <div class="idgrid"><div class="idcard"><b>Chinook (king)</b><ul><li>Black gums at the base of the teeth</li><li>Spots on both lobes of the tail</li></ul></div>
    <div class="idcard"><b>Coho (silver)</b><ul><li>White/grey gums at the base of the teeth</li><li>Spots on the upper tail lobe only</li></ul></div></div>
    <div class="idcard"><b>Hatchery or wild?</b><ul><li>Hatchery fish have the adipose fin (small fin on the back near the tail) clipped, leaving a healed scar</li></ul></div>`);
}

async function refresh() {
  await loadAll();
  if (!APP.D.currents_sscofs) { document.getElementById("pill").innerHTML = "<b>Couldn't load data</b><br>check your signal"; return; }
  if (APP.depthData && APP.depthData.cycle !== APP.D.currents_sscofs.cycle) ensureDepthData().then(drawMap);   // new model run
  drawMap();
  if (!document.getElementById("view-cond").hidden) renderConditions();
  syncLogs();
}

/* Android back button (2026-12-29): first close whatever is open (a menu/sheet, the spot readout, another tab),
   and only leave the app after two presses in a row on the bare map.
   How: the app keeps one extra "guard" entry in the browser history. Pressing back pops it (a popstate event);
   we do our step and put the guard back. To exit we simply DON'T put it back, so the next press leaves the app. */
let backArmed = 0;                                                          // time of the last "press again to exit" press
function initBackButton() {
  history.pushState({ guard: true }, "");
  window.addEventListener("popstate", () => {
    const sheetOpen = document.getElementById("sheet")?.classList.contains("open");
    const onMap = !document.getElementById("view-map").hidden;
    if (sheetOpen) closeSheet();                                            // 1) close the open menu / card
    else if (!onMap) showTab("map");                                        // 2) other tab → back to the map
    else if (MAP.tapInfo) { MAP.tapInfo = null; showSpotInfo(); drawMap(); } // 3) close the spot readout
    else if (Date.now() - backArmed > 2500) {                               // 4) first press on the bare map: warn
      backArmed = Date.now();
      toast("Press back again to exit", 2500);
      setTimeout(() => { if (Date.now() - backArmed >= 2500 && !history.state?.guard) history.pushState({ guard: true }, ""); }, 2600);
      return;                                                               // no guard now: a 2nd press within 2.5 s exits
    }
    else return;                                                            // (2nd press: let the app close)
    history.pushState({ guard: true }, "");                                 // put the guard back for next time
  });
}

async function start() {
  loadUI(); applyTheme(); loadLogs();
  document.getElementById("menu").onclick = openMenu;
  document.querySelectorAll("nav.tabs button").forEach(b => b.onclick = () => showTab(b.dataset.tab));
  initFishButton(); renderRegs(); initBackButton();
  await loadAll();
  if (!APP.D.currents_sscofs) { document.getElementById("pill").innerHTML = "<b>Couldn't load data</b><br>check your signal and reopen"; return; }
  await initMap();
  applyMode();
  showTab("map");
  startGPS();
  setInterval(refresh, 5 * 60e3);                                        // the pipeline updates every 15 min
  window.addEventListener("online", syncLogs);
  syncLogs();
  // Offline support + updates. updateViaCache "none" = always fetch sw.js fresh to see if there's a new version;
  // check again whenever the app comes back to the front; when a new version takes over, reload once to show it.
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => {
      reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController && !reloaded) { reloaded = true; location.reload(); }   // new version installed: show it
    });
  }
}
start();
