# Decision log

Newest at the bottom. Each entry records what we chose, why, and what we gave up.
Future sessions: don't reverse one of these without a reason, and log it if you do.

## 2026-12-19: Project setup (Stage 0)
- **Web app (PWA), not a store app.** Chris uses a Samsung Galaxy S23 with service on
  the river. A home-screen web app needs no app store, updates instantly, and is
  far easier to keep working. Trade-off: no native-only features (none needed yet).
- **GitHub Actions + GitHub Pages for hosting.** Free and there's no server to babysit.
  Data is public, which Chris accepted. If the app gets shared or holds personal
  data (the Stage 7 field log), move private parts elsewhere first.
- **Python for the pipeline, plain JS for the app, no frameworks.** Python is the
  best fit for science data (NetCDF model files in Stage 4). No-build JS avoids
  dependency rot.
- **One module per upstream source, standard envelope, fallback to last good
  data.** Goal: when a source breaks, only that card goes stale, and the status
  page says exactly which one.
- **UTC everywhere in data files.** The app converts to Pacific time.
- **First source: NOAA CO-OPS Astoria (Tongue Point) 9439040**, with observed water
  level, predictions, and high/low times. It's the most reliable API, it proves the
  pipeline end to end, and it's needed by later stages anyway.
- **Test fixtures for CO-OPS are synthetic for now** (built in NOAA's exact JSON
  format) because Claude's workspace can't reach NOAA yet. Replace them with real
  captured responses once api.tidesandcurrents.noaa.gov is allowed. Tracked in ROADMAP.
- **History archive deferred to Stage 1.** The schedule needs a commit at least every
  60 days anyway, so a daily history commit solves both problems.

## 2026-12-19: Stage 1 (tides & flow)
- **Shared CO-OPS code moved to `pipeline/core/coops.py`.** Three tide sources use the
  same API. `tides_astoria` output is unchanged (schema_version stays 1), and its tests
  still pass against real fixtures.
- **Hammond is predictions-only.** NOAA has no live gauge there. It gets its own
  shape (`now` instead of `latest`/`observed`).
- **USGS flow uses the new Water Data OGC API, not waterservices.usgs.gov**, which
  shuts down 2027-02-22 (degradation already started Nov 2026).
- **Net flow computed ourselves** (24.84 h mean of instantaneous flow) because USGS's
  official tidally filtered value lags 1–2 days. Both are shown.
- **Bonneville from DART (daily) rather than USACE CWMS (hourly).** DART is reachable
  and simple. Daily is fine given the 1–2 day travel time. Revisit if hourly matters.
- **Real fixtures replaced synthetic ones for CO-OPS and DART** (captured 2026-12-20 00:18 UTC).
  USGS fixtures keep real structure with generated values until its domain is allowed.
- **Daily archive as gzipped snapshots committed to the repo** (`archive/YYYY/MM/DD/`).
  It's simple, has no extra services, and its daily commit keeps the schedule alive. Expected
  size is ~5–10 MB/year. If it grows too big, move it to a separate branch or repo.

## 2026-12-19: Stage 2a (live wind)
- **Synoptic for live wind** (Chris's free token). One request covers NOAA HADS, ODOT, NOAA
  NWLON and airport stations. Direct-from-source fallbacks are noted in SOURCES.md.
- **Primary stations: Cape D (82SW1), Clatsop Spit (3CLO3), Megler Bridge (ODT76).** Chris asked for
  Cape D + the bridge. Clatsop Spit was added because it sits right on the south side of his
  water. NOAA's Cape D tide gauge has no wind sensor (Claude's earlier research note was wrong).
- **Knots** for wind (boating standard). Easy to switch in the app if Chris prefers mph.
- **Secret redaction added** (`core/http.redact`) after noticing request errors could leak the
  token onto the public status page.
- **HADS gust 0.0 is treated as missing** (gust < speed is impossible).
- The bridge sensor's height means it likely reads high vs. the water. Not corrected yet: Chris's
  Stage 7 field notes will tell us by how much.

## 2026-12-19: Stage 2b (wind forecast)
- **NWS raw gridpoint data** (not the text or hourly forecast endpoints): it includes gusts, is
  hourly, and is the official forecast. Three cells along the river, each paired with a live station.
- **Forecast-vs-measured shown live in the app.** Measuring the bias properly (by hour, wind
  direction, tide stage) waits for archive history and Chris's field log (Stage 7).
- **Fixtures trimmed** to the wind fields to keep the repo small (still real data).
- **Archive limitation noted:** daily snapshots save one forecast issue per day. Fixed the same
  day (next entry).

## 2026-12-19: 6-hourly forecast archive
- Forecast sources set `ARCHIVE_INTRADAY = True` and are saved every 6 h (`<id>_HHMMZ.json.gz`),
  so accuracy can be checked by lead time (6 h ahead vs 24 h ahead). Observations stay daily
  (each snapshot covers ≥24 h). Cost: a few KB per snapshot and 3 extra bot commits a day.

## 2026-12-19: Stage 3 (bar & swell)
- **Three sources, one card:** Coast Guard observations (what it IS), NWS per-ebb bar forecast (what
  it WILL be), and buoys (open-water swell vs wind chop). Kept as separate modules, since each fails independently.
- **Coast Guard data from NWS's AllBars.xml.** It's the machine-readable feed behind the barcams page. The
  Coast Guard has no API of its own.
- **Coast Guard reports accumulate** in the published file (7-day rolling history via `fetch_previous`),
  because the feed only shows the latest report. This is a deliberate exception to "sources are
  stateless". If the live site is unreachable at run time, the history restarts. That's acceptable.
- **`pipeline/core/units.py`** added for shared conversions. Stage 2 wind modules keep their own
  `cardinal()` copy (working code left alone).
- **Card order:** wind, wind forecast, bar & ocean, tides, flow. That's the order of go/no-go importance.

## 2026-12-19: Stage 4 (currents map)
- **NOAA SSCOFS from AWS, read by byte range** (fsspec + h5py) instead of downloading 210 MB files
  or using THREDDS/OPeNDAP. It's fast (~35 s per run), needs no key, and the files are uncompressed so partial reads are efficient.
- **Regrid to 300 m squares** for the phone (~4,250 water squares × 37 hours ≈ 370 KB gzipped). Hole-filling
  from the nearest model cell for open water offshore.
- **Ebb/flood by per-cell principal axis** oriented to the residual surface flow. Simple and robust. Offshore
  cells' "seaward" is less meaningful. Revisit if Chris finds the coloring misleading out there.
- **Drawn on a plain canvas, no map library or tiles.** The model's water squares themselves show the river's
  shape, there are no external dependencies, and it works the same offline from cache. Landmarks are labeled.
- **Reuse the published file when the run hasn't changed**, so NOAA is only read every ~6 h.
- **Not archived** (NOAA keeps every run). Avoids ~500 MB/year of repo growth.
- Surface layer only for now. Depth-averaged or near-bottom current could be added if it's useful for fishing.

## 2026-12-19: Stage 5 (tide-adjusted depth)
- **NOAA BlueTopo** for depth: the best public compiled bathymetry (4 m, updated Dec 2026), covering the whole
  box including flats, not just the USACE channel.
- **Static grid built offline, not a scheduled source.** Bathymetry changes over months, not minutes. Rebuild
  seasonally with the tool.
- **50 m squares, shallowest point kept.** Conservative for grounding risk. 224 KB PNG, decoded in the browser
  with no libraries.
- **NAVD88 → MLLW via three tide-station offsets** (≤0.46 ft difference here), blended by longitude. A NOAA
  VDatum grid would be more precise but adds a dependency for <0.2 ft of difference.
- **Tide blended linearly between the Cape D and Astoria gauges.** The future uses prediction + current residual.
  The SSCOFS water level could replace this later (needs a model-datum → MLLW conversion).
- **Separate Depth card** with its own slider (−6 h to +36 h). Chris asked not to change the existing components
  while building. A combined currents/depth view belongs to Stage 8.

## 2026-12-19: Stage 6 (fish counts)
- **Oregon Buoy 10 from ODFW's season PDF** (daily estimates, the best granularity available). Parsed by word position
  and self-checked against ODFW's weekly totals.
- **Washington Buoy 10 left out on purpose.** wdfw.wa.gov blocks scripts (403). Making a script pose as a web
  browser to get past that would circumvent their block, so we don't. WDFW's open data doesn't include Buoy 10.
  Revisit if they publish it openly. (Auto mode also refused the browser-impersonation request during development.)
- **Bonneville counts from DART**, compared with the same dates last year (simpler and more honest than a
  10-year average we'd have to compute ourselves).
- **No catch location data exists in any public source.** "Where fish were caught" waits for Chris's log (Stage 7).
- `core/http.get_bytes()` added. All fetches now go through it, and a 404 no longer retries.

## 2026-12-19: Stage 7a (field log capture)
- **Chris chose a Google Sheet** for private storage (over phone-only or a private GitHub repo). Writes go through a
  tiny Apps Script web app with a shared secret key, the simplest private, free option that Chris can also open
  and edit himself, and that Claude can read via the Sheets connector.
- **The key is generated by Claude and stored only in the sheet and on the phone**, never in the repo (the repo
  and site are public).
- **Each entry saves an automatic snapshot of the app's numbers** at that time/place. Without it, grading the app
  later would mean reconstructing old data (some sources, like Coast Guard reports and forecasts, don't keep history).
- **Queue-first sending**, so nothing is lost on the river with bad signal.
- Quick-tap inputs (wind in 5-kt steps, 8 directions, 5 chop levels, catch counters) are fast to enter in a boat.
  The free-text notes catch everything else.
- Stage 7b (accuracy scoring) waits until there are real entries to score.

## 2026-12-21: Currents below the surface + salinity
- Chris asked whether below-surface current estimates exist. They do: NOAA's SSCOFS is 3-D (10 terrain-following
  layers + salinity), and we were reading only the top layer. **Use the model's layers rather than our own
  bottom-shape/friction calculation.** A friction (log) profile can't produce the salt wedge, where the bottom floods
  while the surface ebbs. The model does, and the first run showed exactly that off Hammond.
- **Separate source `currents_depth_sscofs`** instead of growing `currents_sscofs`: ~6x more data, loaded on demand
  by the phone, and a failure can't take the surface map down. It imports the surface module's helpers so the two
  grids stay identical (deliberate coupling; if those helpers change, run both test files).
- **Fixed depths below the surface** (5-ft steps to 100 ft) + the model's **bottom layer**, because Chris thinks in
  feet down. Linear blend between layers. Values deeper than the water at that hour are null, not extrapolated.
- **Speeds in tenths of a knot** in this file (surface file stays cm/s, unchanged): 2.4 → 1.5 MB served.
- Salinity mode hides arrows and the reversal line (they cover the colors). A tap shows a top-to-bottom profile.

## 2026-12-21: Water temperature
- **By depth = model** (SSCOFS `temp`, same layers and reads as salinity; `currents_depth_sscofs` schema v1 → v2,
  app updated in the same commit). No live measured temperature at depth exists in our area (SATURN-03 stopped Nov 2025).
- **Measured = SATURN-04 Mott Basin** (new source `water_temp_mott_basin`; Chris allowed `critfcweb.ohsu.edu`) + the
  ocean buoys we already had. Shown together on a new Water temperature card, with the model's surface value at
  Mott Basin when the depth file is loaded, so Chris can see if the model drifts.
- Temp colors stretch to the 2nd–98th percentile of the chosen depth over the whole run (not min/max: a few shallow
  side-bay squares would squash the river into two shades). Whole °F in the file (size).
- Field-log snapshot now also records measured water temps (Mott Basin + buoys). APP_VERSION stage7-3.

## 2026-12-26: Weather fundamentals
- Four small independent sources instead of one: `weather_now_kast`, `weather_forecast_nws`, `uv_epa` (Chris allowed
  data.epa.gov), `sun_moon`. Any one failing leaves the rest of the card working.
- **KAST for "now"**: the official station closest to the water (south shore). On-the-water wind stays in wind_live.
- **Land grid square for the forecast** (PQR 79,144) because NWS won't make text forecasts for marine squares.
- **Moon/sun calculated locally** with ephem (accurate, no API to break). Solunar periods shown but folded away
  and labeled folklore. New/full moon dates are framed around tides, which do matter.
- No barometer forecast (NWS grid has none). Observed trend only, for now.
- Field-log snapshot adds weather, moon/daylight/solunar state and UV. APP_VERSION stage7-4.

## 2026-12-26: Plan for the polished app (Stage 8)
- Chris's plan, agreed: keep the current app as the **data engine + workbench/status view**, and build the polished app
  separately on top of the same data files. It lives in the **same repo** at `web/app/` (same data, same deploy, shape
  changes updated in one commit), served at `/columbia-mouth/app/`.
- **Mode-driven app:** the user picks a fishing type (salmon now; crabbing, clamming, jetty/rockfish later), remembered on
  the phone, and the layout and data shown change with it. Two views: **On the water** (main) and **Plan** (the night
  before: go/no-go, where to start, best window). Regulations + "identify your catch" will be added.
- **Layout first, data later:** three rough concepts in `web/app/concepts/` (A dashboard, B map-first, C timeline) using a
  **frozen copy of real data** (`web/app/frozen/`, captured 2026-12-26 20:51Z) instead of fake numbers, so layouts meet real
  edge cases and connecting live data later is a path change (`../frozen/` → `../../data/`) plus the real clock.
- The Plan "fishability" score in `concepts/shared.js` is a placeholder (wind, gale warnings, rain, late flood). To be
  designed with Chris and checked against the field log before it's trusted.

## 2026-12-26: Layout direction: map first (Chris's sketch)
- Chris picked concept B (map first) and sketched the screen: ☰ menu top-left, current & tide summary top-center,
  map-type button top-right, vertical depth slider on the right, ⚡ Fish on / waypoint button lower-left,
  zoom-to-my-location lower-right, time slider with play above a 4-tab bar (Map, Conditions, Regulations, Logs).
  Mode (On the water / Plan) and fishing type move into the ☰ menu to keep the map open.
- Layout rounds now use static mockup images (cheaper than working pages): `docs/mockups/2026-12-26_layout_v1.jpg`.
- 2026-12-27 follow-up: alerts (gale warning, bar restriction) stay on the **Conditions** tab only, not the map screen.
  Wind on the map = toggleable arrows only. Menu gets a **Dark / Light** appearance toggle (remembered).

## 2026-12-27: Conditions tab direction (mockup `docs/mockups/2026-12-27_conditions_v1.jpg`)
- Chris: only useful info; **Basic / Advanced** toggle; each Basic section has a ▾ that opens its advanced detail.
  Sections: Weather (next 5 h strip → 5 days, radar, barometer, UV, sun/moon), Wind at the 3 highlighted spots
  (→ last 12 h + next 24 h + other stations), Bar & sea (Bar / Ocean / River gauges vs hazard bands for a 20–25 ft
  boat; ⚠️ Alerts button; → CG detail, ebb forecasts, buoy swell + chop chart, forecast waves), Tide (3 gauges on one
  chart → separately, measured vs predicted), Water (temp, salinity, turbidity, flow vs normal).
- Plan mode's Conditions = now snapshot + a 2–5 day outlook grid.
- New data this needs: SATURN-04 turbidity, a "normal flow" baseline (DART 10-yr average), NWS marine-grid wave forecast,
  a radar image, and an estimated in-river chop (from wind, fetch and wind-against-current). Hazard bands = user-set boat
  limits, not official; the Coast Guard restriction always wins.
- 2026-12-27 follow-up (Chris): hazard bands follow the levels where **official alerts start** (or slightly below),
  not boat size. River chop: use an official source if one exists, otherwise our own estimate shown as **Low / Med /
  High** (no feet), from wind speed, fetch and wind-against-current. **Advanced** = every section expanded + all other
  sensible data, even if overwhelming. Check SATURN-04 turbidity.
- 2026-12-27: SATURN-04 turbidity checked: dataset `saturn04_30_F_Turbidity`, ~3–4 NTU recently, ~12-min samples,
  gappy (last reading 2026-12-19). Usable as "clarity" with an age label. 12 look-and-feel options for the Conditions
  screen: `docs/mockups/2026-12-27_looks_v1.jpg` (fonts from @fontsource via npm, all open-license).
- 2026-12-27: **Theme picked.** Light = "Fog Line" (#5: soft grey/sea-green, Space Grotesk, no boxes) with the same faint
  depth-ring background as dark; Dark = "Deep Sounding" (#8: navy, glowing cyan numbers, depth rings). Menu toggle
  switches between them. Mockup: `docs/mockups/2026-12-27_theme_light_dark.jpg`.
- 2026-12-27: map color + flow-line options rendered from real model data (2 PM Dec 26) in both themes:
  `docs/mockups/2026-12-27_map_colors_v1.jpg` (red/blue, coral/teal, speed glow, rust/slate, soft red/blue; arrows,
  flow lines, particle trails, comet ticks, 1-kt speed contours; salinity river→ocean palette; water temp).
- 2026-12-27: **Map colors chosen** (`docs/mockups/2026-12-27_map_final_colors.jpg`): current = red ebb / blue flood
  (defined squares, no smoothing); salinity = purple → blue → green → yellow (as in the original app); water temp =
  blue → green → orange → red; depth = the original depth colors (tide-adjusted). Flow arrows = "comet ticks"
  (tapered strokes, longer = faster), toggleable on every layer. Light theme uses the same palettes lifted ~30% toward
  white (pastel, not washed out).

## 2026-12-27: Map landmarks (two toggles)
- **Navigation aids** (buoys, markers, lights): to come from NOAA's official chart data (ENC). Needs a domain Chris
  allows (`encdirect.noaa.gov`); not built yet.
- **Salmon fishing landmarks** ("tribal knowledge"): `web/app/landmarks/salmon_landmarks.geojson`, a hand-editable
  file. Draft from guide and fishing-report articles (source per feature). The Green Line / Red Line (edges of the
  30-ft ship channel), Desdemona Sands (shallower than ~4 ft at MLLW) and Church Hole (deep slot by Fort Columbia) are
  traced from NOAA BlueTopo depth. Other points are rough. Chris will move/rename them; the Red Line's name/usage is
  unconfirmed. Mockup: `docs/mockups/2026-12-27_landmarks_v1.jpg`.

## 2026-12-27: App v1 built (`web/app/`)
- Built from the agreed mockups: map-first screen, Conditions (Basic/Advanced), Regs placeholder, Logs, ⚡ Fish on.
- Bar & sea "hazardous" band starts at ~10 ft seas (NWS small-craft-advisory level in our waters) or any breaking
  bar; gauges scale 0–14 ft. River chop = our estimate (Low < 10 ≤ Med < 18 ≤ High), score = wind kt × (1 + 0.6 ×
  against × min(current/2, 1.5)) where `against` = how directly the wind opposes the current.
- Clarity uses USGS turbidity at Port Westward (already in flow_port_westward; live) rather than gappy SATURN-04.
- Catches go to a new "Catches" sheet tab (Apps Script v2), keyed by an id made on the phone; a 10-second undo
  window before the first send; edits are sent as updates; deletes are sent as type "deleted".
- Flow "vs normal" not built yet (needs a long-term daily average); navigation aids wait on encdirect.noaa.gov.
- 2026-12-27: **Two installable apps.** Chrome treated /app/ as part of the old app (its scope "./" covered /app/).
  The workbench manifest is now scoped to `./index.html` (start_url `./index.html`, name "Columbia Mouth Workbench",
  id unchanged "./"), so /app/ is outside it. The app has its own manifest/scope and a new icon (cyan salmon on night
  navy, `web/app/icons/`). The workbench keeps the wave icon.

## 2026-12-27: Map polish + test crosshair
- Map draws at the 50 m depth-grid resolution: smooth blended colours, crisp smoothed coastline, stylised topo land
  (looks, not accuracy, per Chris), evenly spaced arrows, smooth turning line. ~80 ms full redraw on a laptop.
- **Test mode** (☰ → "Pick spot with crosshair"): a crosshair at the map centre; ⚡ and the hold-menu entries drop
  there instead of at GPS. Entries are marked `test: true` (snapshot `test: true`, `place.source: "test crosshair"`,
  notes start with "[TEST]") so later prediction work can leave them out. The top pill and Conditions "here" follow
  the crosshair in test mode.

## 2026-12-29: Bigger phone-shaped map, bridge, back button, Now
- **Map extent:** scrollable area = W −124.25 E −123.59 S 45.84 N 46.64 (~32 × 55 mi, roughly phone-shaped).
  Base map (water, land topo, coast) from a new 100 m grid `depth_outer.png` (~316 KB once, cached). The 50 m grid
  stays for the fishing area. Panning stops at the edges and you can't zoom out past "fills the screen" (Chris: scrolling
  into blank space felt wrong).
- **Currents box grew** ~5 mi seaward, ~5.5 mi upriver, ~3 mi north/south. To keep data small, squares outside the old
  box (except upriver) are merged 3×3 (900 m): `currents_sscofs` schema 1 → 2 (~390 → ~510 KB as served),
  `currents_depth_sscofs` schema 2 → 3 (~1.9 → ~2.3 MB). Both apps updated in the same commit (workbench draws merged
  cells as 3x squares). Chris was told ~500–600 KB / ~3 MB before agreeing.
- **Edge fade:** model colours fade over the last ~3.6 km so the data area has no hard edge.
- **Arrows** are now on a map-fixed grid (move with the map while dragging; Chris found screen-fixed arrows odd).
- **Bridge** always drawn (bridge.js); the landmark line for it is no longer drawn. Heights shift sideways, not up,
  because the bridge runs N–S. Path: Astoria 46.1898/−123.8555 → Point Ellice 46.2445/−123.8715 (midpoint matches the
  published 46.2173/−123.8629). Layout from published span lengths.
- **Time bar** moved down to the bottom of the map area (the 62 px gap under it is gone); **Now** chip added.
- **Back button:** history "guard" entry; closes menus/cards/tabs first, then double-press to exit.

## 2026-12-29: Town/bay labels, new app icon
- **Town labels** always on (places.js). Rule from Chris: text must stay over land so it never hides river data; it's
  fine to move a town's dot to make that work. Bays (Baker, Youngs, Cathlamet, Grays) are labeled on the water.
  The Hammond "place" point was removed from salmon_landmarks.geojson (it's a town label now).
- **App icon:** Chris picked concept "D": round badge of the real river-mouth coastline, water coloured with the
  salinity palette (green ocean → purple river), thin gradient ring, #101e2c background (also the opening-screen colour).
  Separate maskable icons so Android's circle crop doesn't cut the ring. The workbench keeps its old icon.
- ⚡ Fish on button replaced by the stacked "FISH / ON" text badge (concept 4), same tap / hold behaviour (done 12-29).
- Town names also avoid the on-screen buttons and bars.
- **Bug fix:** map went blank after visiting another tab: a redraw while the map tab was hidden (GPS fix, 5-min refresh)
  ran with a 0-size canvas and set the map center to NaN. drawNow now skips drawing when hidden; clampView resets a
  bad center to the opening view as a safety net.

## 2026-12-29: Fishing outlook and expected bite
- **Catch counts now include Oregon bank anglers** (ODFW's "Clatsop Spit" line) and released fish, labeled
  "Oregon only". Washington is left out for now (Chris is looking at ways to get it).
- **Tide tests** on daily catch per angler, Aug 1 to Sep 30, 2023-2026 (season trend and weekday removed,
  each season predicted from the others):
  - Tide *size*: no useful effect.
  - *Clock time* of the first daytime high tide: real-looking effect. About 25% better than normal when the high
    is around 5-9 AM, about 20% worse around 11 AM-1 PM. Every held-out season improved. Cause unknown.
- **Expected bite = average of the last 5 reported days, adjusted by high-tide time.** Average miss on fish
  hooked per angler (mean 1.16, 207 days): typical-for-date 0.56, last 5 days 0.37, last 5 + tide 0.31.
  With reports 3 days old it was 0.39, 7 days old 0.51. Older than 7 days falls back to typical-for-date.
- **Run forecasts are shown but do not change the estimate.** 2015-2026 the fall Chinook forecast did not predict
  catch per angler better than a plain average, and coho forecasts did no better.
- **Caveats:** four seasons of daily (not hourly) data, and several ideas were tried before this one worked.
  August 2027 is the real test: compare the estimate with ODFW's reports, and drop the factor if it doesn't help.
- **Hand-built file, not a pipeline source** (`web/fish/outlook.json`): these inputs change a few times a year.

## 2026-12-31: Less cartoony icons, wave gauges, moving lines, green bridge
Chris wanted fewer cartoon emoji and more symbols so screens read without the headings. All picked from mockups first.
- **Icons:** one set of white/teal line icons (icons.js). Conditions headers get a 24 px bright-teal icon before the
  title (Chris preferred that over a separate wind symbol). Gauge rows get small icons; the bar-restricted 🚧 became
  a red circle-slash. Hourly weather and 5-day list use line weather icons. Map-type menu uses line icons.
- **Log pins:** style "B": white symbol in a small dark disc with a white ring (fish on = solid fish, near me = outline
  fish + signal arcs, bite on = three fish, waypoint = pin). Titles are plain text now (test entries say "TEST ·").
- **Sea gauges:** style "W1": the same band colours/edges drawn as waves that grow toward red, marker line at the reading.
- **Bridge:** "B" deep antique green; deck drawn as a thin band with two 1 px railing edges; finer truss panels.
- **Moving lines:** new Flow choice (Arrows / Moving lines / Off) in the map-type menu, style "A" (many fine lines).
  Arrows stay the default. Not drawn on the depth view.

## 2026-12-31: Updates now reach the phone reliably
Chris's installed app kept showing the old version after a release. The service worker fetched files through the
phone's normal web cache (GitHub Pages allows 10 min, and Android can keep the old page alive). Now: every file is
re-checked with the server (`cache: "no-cache"`; unchanged files get a tiny "same" reply), sw.js itself is never
cached (`updateViaCache: "none"`), the app checks for a new version each time it comes to the front, old caches are
deleted, and the page reloads itself once when a new version takes over. The ☰ menu shows the version (app-1.3).
Rule: bump `CACHE` in sw.js and `APP.version` with each release.
