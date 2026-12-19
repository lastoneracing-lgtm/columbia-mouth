# Roadmap

Area: Buoy 10 to Tongue Point first, then expand if it works well.
Approach: get each feature working **independently and robustly**, then combine and design.

| Stage | What | Status |
|---|---|---|
| 0 | Foundation: repo, docs, pipeline, scheduled job, phone app with one live card (Astoria tides) and status page | **Done 2026-12-19** (live, real NOAA data) |
| 1 | Tides & flow: add Cape Disappointment/Hammond water levels, USGS 14246900 flow, Bonneville outflow; daily history archive (also keeps the schedule alive) | Next |
| 2 | Wind live + forecast: CO-OPS Astoria & Cape Disappointment, ODOT Megler Bridge, KAST, NWS gridded forecast (needs Synoptic token from Chris) | |
| 3 | Bar & swell: NWS PZZ210 per-ebb bar forecast, CDIP 46243, NDBC 46029, Coast Guard restrictions | |
| 4 | Currents map: NOAA SSCOFS model subset Buoy 10 to Tongue Point; speed/direction contours and reversal line | |
| 5 | Tide-adjusted depth: bathymetry + modeled water level | |
| 6 | Fish counts: WDFW (data.wa.gov), ODFW Buoy 10 reports, DART Bonneville counts. Before August | |
| 7 | Field log & accuracy scoring: Chris's on-water notes vs. what the app said. Needs private storage | |
| 8 | Combine & design: overlays, go/where/when view, look and feel | |

## Open to-dos
- [x] Chris: enable GitHub Pages (Settings → Pages → Source: GitHub Actions). See CHRIS_GUIDE.
- [ ] Chris: allow `api.tidesandcurrents.noaa.gov` in Claude settings so Claude can test live
      and capture real fixtures.
- [ ] Replace synthetic CO-OPS fixtures with real captured responses.
