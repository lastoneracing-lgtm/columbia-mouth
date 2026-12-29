# Roadmap

Area: Buoy 10 to Tongue Point first, then expand if it works well.
Approach: get each feature working **independently and robustly**, then combine and design.

| Stage | What | Status |
|---|---|---|
| 0 | Foundation: repo, docs, pipeline, scheduled job, phone app with one live card (Astoria tides) and status page | **Done 2026-12-19** (live, real NOAA data) |
| 1 | Tides & flow: Cape Disappointment live, Hammond predicted, USGS 14246900 flow + turbidity, Bonneville outflow; daily archive | **Done 2026-12-19** (all 5 sources live; archive commit verified) |
| 2 | Wind: **2a live** via Synoptic (Cape D 82SW1, Clatsop Spit 3CLO3, Megler Br ODT76 + Astoria, Tongue Pt, KAST); **2b forecast** (NWS gridded, compare vs live) | **Done 2026-12-19** (2a live + 2b forecast, with forecast-vs-measured line) |
| 3 | Bar & swell: Coast Guard report + restrictions (with history), NWS PZZ210 per-ebb forecast + warnings, buoys 46243/46029 (swell vs chop) | **Done 2026-12-19** |
| 4 | Currents map: NOAA SSCOFS surface currents, 300 m squares, ebb/flood colors, arrows, reversal line, 36 h slider, tap readout | **Done 2026-12-19** |
| 4b | Currents below the surface: depth selector (Surface, 5–100 ft, Bottom), salinity view, tap → top-to-bottom profile. Separate source `currents_depth_sscofs`, loaded only when used | **Done 2026-12-21** |
| 4c | Water temperature: model temperature by depth (currents card **Temp**), Water temperature card with measured Mott Basin (SATURN-04) + ocean buoys, model-vs-measured line | **Done 2026-12-21** |
| 4d | Weather card: now (KAST: temp, feels-like, humidity, dew point, barometer + 3 h/24 h trend, visibility, clouds), 48-h hourly strip + NWS text forecast, UV (EPA), sun & moon (+ solunar). Field-log snapshot records weather, moon and UV | **Done 2026-12-26** |
| 8a | Polished app, step 1: three layout concepts (salmon mode) on frozen real data at `/app/concepts/`. Waiting on Chris's pick | **2026-12-26** |
| 8b | **App v1** at `/app/`: map (4 layers, depth + time sliders, arrows, landmarks, pins, GPS), Conditions, Logs, ⚡ Fish on with full snapshot → Google Sheet "Catches" | **Built 2026-12-27**, testing on the water |
| 8c | Map polish: 50 m map, stylised topo land, test crosshair (12-27); bigger phone-shaped map with edge stops, 5 mi more ocean currents, permanent bridge, map-fixed arrows, Now chip, back-button guard (12-29) | **Built 2026-12-29** |
| 5 | Tide-adjusted depth: BlueTopo 50 m grid (shallowest), live/predicted tide blended Cape D→Astoria, "my boat needs X ft" highlight, tap readout | **Done 2026-12-19** |
| 6 | Fish: ODFW Buoy 10 daily estimates (season stats, weekly catch/angler chart, recent days in season), Bonneville daily counts vs last year. WDFW Buoy 10 not available (site blocks scripts) | **Done 2026-12-19** (verify in-season behavior in Aug) |
| 6b | Fishing section in the new app: expected bite (recent reports + high-tide time), season outlook, Oregon bank anglers added | **Built 2026-12-29**; check against reports in Aug 2027; rebuild outlook when fall 2027 forecasts are out |
| 7 | **7a field log** (Log tab → private Google Sheet via Apps Script, GPS + auto snapshot, offline queue): **built 2026-12-19**, waiting on Chris's one-time script deploy. **7b accuracy scoring**: after real entries exist | 7a built |
| 8 | Combine & design: overlays, go/where/when view, look and feel | |

## Open to-dos
- [ ] Chris: deploy the Apps Script web app and connect the Log tab (CHRIS_GUIDE → Field log).
- [ ] August 2027: watch the first in-season ODFW Buoy 10 report parse (layout could change between seasons).
- [ ] Rebuild the depth grid each season, or when BlueTopo re-delivers our tiles (`python -m tools.build_depth_grid`).
- [x] Chris: enable GitHub Pages (Settings → Pages → Source: GitHub Actions). See CHRIS_GUIDE.
- [x] Chris: allow `api.tidesandcurrents.noaa.gov`, `waterservices.usgs.gov`, `www.cbr.washington.edu`.
- [x] Replace synthetic CO-OPS fixtures with real captured responses.
- [ ] Chris: allow `api.waterdata.usgs.gov` so Claude can capture real USGS fixtures
      (then delete `tests/fixtures/make_usgs_fixtures.py`).
- [ ] Optional, Chris: free USGS API key → GitHub secret `USGS_API_KEY` (only if USGS rate-limits us).
- [x] `api.weather.gov` allowed (2026-12-19).
- [ ] Check the depth currents on the water (gear behavior: downrigger cable angle, weights tracking). Maybe add a field-log chip.
- [ ] A few offshore squares have no model value (dark dots, most visible in Salinity view). Fill in Stage 8 with the smoother rendering.
- [ ] Watch model vs measured water temp at Mott Basin (first check: model ~4°F cold). If it stays off, show a correction
      or a warning. Good input for Stage 7b scoring.
- [ ] If SATURN-03 (by-depth sensors in the main estuary) comes back on CMOP's ERDDAP, add it. Best ground truth for depth.
- [ ] GPS: "you are here" dot on the currents and depth maps; one-tap **Fish on** button that saves GPS + snapshot
      (including model current/salinity/temp at depth at that spot) without filling the form.
- [ ] Optional barometer forecast (NWS has none; Open-Meteo would, needs api.open-meteo.com).
- [ ] App: navigation aids layer (needs `encdirect.noaa.gov`); flow vs normal; NWS marine wave forecast; real regs + ID photos;
      tweak landmark positions with Chris; crab/clam/jetty modes.
- [ ] Workflow uses actions on Node 20 (deprecation warning only). Bump versions when convenient.

## Stage 8 visual ideas (Chris, 2026-12-19: "contour map is exactly what I was envisioning; make it fancier later")
- Smooth interpolated color field (or render the model's native ~94 m triangles) instead of 300 m squares.
- Animated flow-particle streaks (windy.com / "earth" style) showing where water moves and where it's slack.
- Real basemap (vector map or satellite) with crisp shoreline, jetties, channel markers, labels, pinch-zoom, GPS dot.
  Likely a map library (e.g. MapLibre) + free tiles; keep the current zero-dependency canvas as automatic fallback.
- Smooth contour line for the reversal (marching squares) plus optional 1/2/3 kt speed contours.
- Retina-sharp rendering, smooth slider scrubbing. Iterate via screenshots with Chris before changing his app.
