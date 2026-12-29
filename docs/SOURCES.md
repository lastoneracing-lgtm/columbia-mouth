# Data sources

One entry per module in `pipeline/sources/`. Keep this current. When something
breaks, this is where to look for the source's URL, quirks, and expected shape.

---

## NOAA CO-OPS tide stations (shared code: `pipeline/core/coops.py`)
`tides_astoria`, `tides_cape_disappointment` and `tides_hammond` all use the same
NOAA API through `pipeline/core/coops.py`. Station modules only hold station details
and limits. Quirks and request details below apply to all three.

## `tides_astoria`: NOAA CO-OPS, Astoria (Tongue Point), station 9439040
- **Module:** `pipeline/sources/tides_astoria.py` (logic in `pipeline/core/coops.py`)
- **Upstream:** `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter`
  (docs: https://api.tidesandcurrents.noaa.gov/api/prod/)
- **Requests made each run (3):**
  1. `product=water_level`: observed, 6-minute, last 24 h
  2. `product=predictions&interval=6`: predicted, 6-minute, yesterday through +2 days
  3. `product=predictions&interval=hilo`: predicted high/low times, today through +3 days
  All use `datum=MLLW`, `units=english` (feet), `time_zone=gmt`, `format=json`.
- **Upstream cadence:** observations every 6 min, usually posted within ~10 min.
- **Quirks:**
  - Errors come back as HTTP 200 with `{"error": {"message": ...}}`. `get_json` checks for this.
  - Missing readings have `"v": ""`. We skip them.
  - Times are `"YYYY-MM-DD HH:MM"` with no zone. We request GMT and attach `Z`.
- **Validation:** level must be between −5 and +16 ft MLLW. The newest observation
  older than 60 min produces a `warning`.
- **Output `data` shape (schema_version 1):**
  ```json
  {
    "station": {"id": "9439040", "name": "Astoria (Tongue Point)", "lat": 46.2073, "lon": -123.7683},
    "datum": "MLLW", "units": "ft",
    "latest": {"t": "...Z", "level": 5.42, "predicted": 5.10, "residual": 0.32,
               "trend": "rising", "trend_ft_per_hr": 0.8},
    "next_events": [{"t": "...Z", "type": "H", "level": 8.1}, ...],
    "observed":  [{"t": "...Z", "v": 5.4}, ...],   // last 24 h, 6-min
    "predicted": [{"t": "...Z", "v": 5.1}, ...]    // -24 h to +48 h, 6-min
  }
  ```
  `residual` = observed − predicted. Positive means the water is higher than the tide
  table says (high river flow, storm surge, low pressure).
- **Fixtures:** `tests/fixtures/coops_9439040_*.json`, real responses captured
  2026-12-20 00:18 UTC (= `config.FIXTURE_NOW`).

---

## `tides_cape_disappointment`: NOAA CO-OPS, Cape Disappointment, station 9440581
- **Module:** `pipeline/sources/tides_cape_disappointment.py`
- Live gauge inside the north jetty at the entrance. **Same requests and same output
  shape as `tides_astoria`.** Plausible band −5 to +15 ft.
- Quirk: the per-reading spread (`s` field) is bigger than at Astoria because swell
  reaches the gauge, so single readings are a bit noisy.
- No wind sensor here (checked 2026-12-19). Astoria does have wind, for Stage 2.
- **Fixtures:** `tests/fixtures/coops_9440581_*.json` (real, 2026-12-20 00:18 UTC).

---

## `tides_hammond`: NOAA CO-OPS predictions, Hammond, station 9439011
- **Module:** `pipeline/sources/tides_hammond.py`
- **Predictions only.** NOAA has no live gauge at Hammond (water_level returns "No data
  was found", checked 2026-12-19). Two requests: 6-min predictions and hilo.
- **Output `data` shape (schema_version 1):**
  ```json
  {
    "station": {...}, "datum": "MLLW", "units": "ft",
    "now": {"t": "...Z", "level": 1.61, "trend": "rising", "trend_ft_per_hr": 0.68},
    "next_events": [{"t": "...Z", "type": "H", "level": 6.1}, ...],
    "predicted": [{"t": "...Z", "v": 1.6}, ...]      // -24 h to +48 h, 6-min
  }
  ```
- **Fixtures:** `tests/fixtures/coops_9439011_*.json` (real, 2026-12-20 00:18 UTC).

---

## `flow_port_westward`: USGS gauge 14246900, Columbia River at Port Westward
- **Module:** `pipeline/sources/flow_port_westward.py`
- **Upstream:** USGS Water Data OGC API,
  `https://api.waterdata.usgs.gov/ogcapi/v1/collections/continuous/items`.
  **Do not switch back to `waterservices.usgs.gov`**: USGS shuts it down 2027-02-22.
- **Requests (3):** one per parameter code: `00060` flow (last 30 h), `72137` tidally
  filtered flow (last 5 days), `63680` turbidity (last 24 h). Query uses
  `monitoring_location_id=USGS-14246900`, `parameter_code`, `datetime=<start>/..`,
  `limit=1000`, `f=json`. Follows `rel=next` links only when a page is full (max 5 pages).
- **Optional API key:** if the GitHub secret `USGS_API_KEY` is set (free from
  api.data.gov), it's sent as `api_key` for higher rate limits. It works without one.
- **Quirks:**
  - Relative durations like `PT2H` are **rejected** in `datetime`. Use an explicit start time.
  - `value` is a string. Times are ISO with `+00:00`.
  - Errors return `{"code": ..., "description": ...}` instead of a FeatureCollection.
  - Telemetry lag: readings typically appear 1–3 h after they're taken.
  - The `00060` flow is tidal and swings 100k+ cfs per hour. It can go negative (upstream).
  - `72137` (USGS tidally filtered) lags ~1–2 days.
- **Derived:** `net_flow` = mean of `00060` over the newest 24.84 h (two tide cycles),
  published only with ≥90% coverage and labeled at the window's middle.
- **Output `data` shape (schema_version 1):**
  ```json
  {
    "station": {"id": "14246900", "name": "...", "river_mile": 53.8, "lat": ..., "lon": ...},
    "units": "cfs",
    "latest": {"t": "...Z", "cfs": 221000, "direction": "downstream"},
    "net_flow": {"t": "...Z", "cfs": 175100} | null,
    "tidally_filtered": {"t": "...Z", "cfs": 170000} | null,
    "turbidity": {"t": "...Z", "fnu": 5.3} | null,
    "flow_series": [{"t": "...Z", "v": 221000}, ...]   // last 30 h, every 15 min
  }
  ```
- **Fixtures:** `tests/fixtures/usgs_14246900_*.json`. **Structure copied from a real
  response (2026-12-19), but the values are generated** by `make_usgs_fixtures.py`.
  Replace them with real captures once `api.waterdata.usgs.gov` is allowed in Claude's
  workspace, then delete the script.

---

## `flow_bonneville`: Bonneville Dam daily outflow, via Columbia River DART
- **Module:** `pipeline/sources/flow_bonneville.py`
- **Upstream:** `https://www.cbr.washington.edu/dart/cs/php/rpt/mg.php` with
  `mgconfig=river&outputFormat=csvSingle&loc[]=BON&data[]=Outflow&year[]=YYYY&startdate=MM/DD&enddate=MM/DD`.
  (Data originates with the US Army Corps of Engineers.)
- **Cadence:** daily averages, ~1-day lag. Future days come back as `NA`.
- **Quirks:**
  - CSV columns: `year,mm-dd,location,parameter,unit,datatype,value`. Unit is `kcfs`.
    The file ends with a "Notes:" block, so only lines starting with a year and containing `,BON,` are parsed.
  - The query is month/day plus year[], so a window spanning New Year asks for both
    years over the full calendar range and filters afterwards.
  - Asking for `Outflow 10YrAvg` in the same query returned nothing (2026-12-19), so
    there's no "vs normal" yet.
- **Output `data` shape (schema_version 1):**
  ```json
  {
    "location": {"id": "BON", "name": "Bonneville Dam", "river_mile": 146.1},
    "units": "cfs",
    "latest": {"date": "2026-12-18", "cfs": 119500, "change_3day_cfs": -600 | null},
    "daily": [{"date": "2026-12-06", "cfs": 126000}, ...]     // last 14 days
  }
  ```
- **Fixtures:** `tests/fixtures/dart_bon_outflow.csv` (real, 2026-12-20).

---

## `wind_live`: live wind at stations around the mouth, via Synoptic
- **Module:** `pipeline/sources/wind_live.py`
- **Upstream:** `https://api.synopticdata.com/v2/stations/timeseries`, a single request:
  `stid=82SW1,3CLO3,ODT76,ASTO3,OD206,KAST&recent=360&vars=wind_speed,wind_gust,wind_direction&units=english,speed|kts&obtimezone=utc&token=…`
- **Token:** GitHub secret `SYNOPTIC_TOKEN` (Chris's free Synoptic account). Never logged:
  `core/http.redact()` strips it from error messages before they reach the public status page.
- **Stations** (found with `tools/probe_synoptic.py`, 2026-12-19):
  | ID | Where | Network | Cadence / quirks |
  |---|---|---|---|
  | 82SW1 | Cape Disappointment headland (~120 ft) | NOAA HADS | 15-min obs, uploaded hourly via satellite → up to ~75 min late. Sends gust 0.0 when it has no gust |
  | 3CLO3 | Clatsop Spit, south side of entrance | NOAA HADS | Same as 82SW1 |
  | ODT76 | Astoria-Megler Bridge (US101 MP 3.15) | ODOT | 10-min, near real time. Sensor high on the bridge, so it likely reads above surface wind |
  | ASTO3 | Astoria tide gauge (Tongue Point) | NOAA NWLON | 6-min |
  | OD206 | US30 at Tongue Point | ODOT | 10-min |
  | KAST | Astoria airport | ASOS | 5-min. No gust field when calm. Sheltered |
  The first three are "primary" (big readouts). Chris fishes between Cape D and the bridge.
  Not available: NOAA 9440581 (Cape D tide gauge) has **no wind sensor**, and Desdemona Sands
  Light (DMNO3) has been inactive since 2015.
- **Quirks:**
  - Errors come back in `SUMMARY.RESPONSE_CODE` (1 = OK) and `RESPONSE_MESSAGE`, not HTTP status.
  - Each variable is a list parallel to `date_time`. A station lacking a sensor omits that key.
  - Gust lower than speed is treated as missing (HADS sends 0.0).
- **Staleness:** per station (`max_age` in STATIONS: 120 min HADS, 45 min others). A stale primary
  station puts the whole source in `warning`. All stations empty is an error.
- **Output `data` shape (schema_version 1):**
  ```json
  {
    "units": "kt",
    "stations": [
      {"id": "82SW1", "name": "Cape Disappointment", "short": "Cape D", "primary": true, "note": "...",
       "lat": 46.28, "lon": -124.05,
       "latest": {"t": "...Z", "speed_kt": 6.9, "gust_kt": null, "dir_deg": 162.0, "dir_from": "SSE"} | null,
       "age_min": 57, "stale": false,
       "series": [{"t": "...Z", "s": 5.2, "g": null, "d": 160.0}, ...]     // last 6 h
      }, ...
    ]
  }
  ```
- **Fixture:** `tests/fixtures/synoptic_wind_timeseries.json`, a real response captured on
  GitHub 2026-12-20 ~00:55 UTC with `python -m tools.dump_fixture wind_live` (via the
  "Probe Synoptic stations" workflow). Tests use their own `NOW` (01:00 UTC) to match it.
- **Fallback if Synoptic stops being free:** HADS data for 82SW1/3CLO3 directly from NOAA HADS;
  ODT76 from the ODOT TripCheck API (free key).

---

## `wind_forecast_nws`: NWS hourly wind forecast at three river points
- **Module:** `pipeline/sources/wind_forecast_nws.py`
- **Upstream:** `https://api.weather.gov/gridpoints/PQR/{x},{y}` (raw ~2.5 km grid data, no key).
  NWS requires a User-Agent (ours is in `config.USER_AGENT`).
- **Points** (grid cells looked up via `/points/{lat},{lon}` on 2026-12-19):
  | id | lat, lon | grid | paired live station |
  |---|---|---|---|
  | mouth | 46.255, −124.03 | PQR/77,147 | 82SW1 Cape D |
  | hammond | 46.225, −123.94 | PQR/79,145 | 3CLO3 Clatsop Spit |
  | bridge | 46.215, −123.86 | PQR/82,144 | ODT76 Megler Bridge |
  If NWS re-grids (404 / "Data Unavailable"), redo the `/points` lookup and update `POINTS`.
- **Format quirks:** each field is a list of runs `{"validTime": "<start>/<ISO duration>", "value": ...}`,
  where the value holds for that duration (`PT1H`, `PT3H`, `P1D`, `P1DT6H`). We expand them to hourly.
  Speeds are **km/h** (÷1.852 → knots). Direction is degrees the wind comes from. Gust lower than
  speed is treated as missing.
- **Bonus for Stage 3:** the same grid response has `waveHeight`, `primarySwellHeight`,
  `windWaveHeight` (meters) at the mouth cell.
- **Output `data` shape (schema_version 1):**
  ```json
  {
    "units": "kt",
    "points": [
      {"id": "mouth", "name": "...", "lat": ..., "lon": ..., "grid": "PQR/77,147", "pairs_with": "82SW1",
       "updated": "...Z",
       "hourly": [{"t": "...Z", "speed_kt": 5.0, "gust_kt": 7.0, "dir_deg": 320, "dir_from": "NW"}, ...]}  // now → +48 h
    ]
  }
  ```
- **Fixtures:** `tests/fixtures/nws_grid_PQR_*.json`, real responses captured 2026-12-20 ~01:00 UTC,
  **trimmed** to `updateTime`, `validTimes`, `windSpeed`, `windGust`, `windDirection` (full files ~200 KB).
- **App:** the forecast card compares the current-hour forecast with the paired live station
  ("X kt windier than forecast"). This is the first step toward measuring river-vs-forecast bias.

---

## `bar_status_uscg`: Coast Guard bar observation & restrictions (Columbia River Bar)
- **Module:** `pipeline/sources/bar_status_uscg.py`
- **Upstream:** `https://www.weather.gov/source/pqr/barcams/AllBars.xml` (NWS Portland's copy of
  Coast Guard reports for every OR/WA bar; the barcams page reads this file with JavaScript).
  Our bar is the `<barstatus>` with `<name>Cape Disappointment</name>`.
- **Fields:** `time` (local Pacific, `MM/DD/YYYY HH:MM:SS`), `status` (`Restricted` / `No Restrictions`),
  `restrictions` (`Recreational:<text> / Uninspected Passenger Vessels:<text>`), `conditions` (free text).
- **Cadence:** every few hours, or when conditions or restrictions change.
- **Area parsing** (best effort, original text always kept): regex for MAIN CHANNEL, MIDDLE GROUNDS,
  PEACOCK SPIT, CLATSOP SPIT, BUOY 10, JETTY A + "N-M FEET" / "N TO M FT" + "WITH BREAKS". If a
  watchstander writes something new, add a case to `test_uscg_area_variants`.
- **Rolling history:** each run reads the previously published file and appends new reports (dedupe by
  time, keep 7 days), so the daily archive keeps every Coast Guard report. This is ground truth for
  checking bar forecasts later.
- **Output `data` (schema_version 1):**
  `{"bar", "latest": {"t", "status", "restricted", "recreational", "uninspected_passenger", "conditions",
  "areas": [{"area", "min_ft", "max_ft", "breaks"}]}, "history": [{"t", "status", "restricted", "conditions", "areas"}]}`
- **Fixture:** `tests/fixtures/uscg_allbars.xml` (real, 2026-12-20 01:23 UTC).

---

## `bar_forecast_nws`: NWS Columbia River Bar forecast (PZZ210) + active warnings
- **Module:** `pipeline/sources/bar_forecast_nws.py`. `ARCHIVE_INTRADAY = True` (forecast).
- **Upstream (api.weather.gov):**
  1. `/products/types/CWF/locations/PQR`: list of Coastal Waters Forecasts. Take the newest `@id`.
  2. `/products/{id}`: `productText`. Cut the block from `PZZ210-` to the next `$$`.
  3. `/alerts/active/zone/PZZ210`: Small Craft Advisory, Gale, Hazardous Seas, etc.
- **Text format parsed:** headlines `...X...`, then `.GENERAL SEAS...`, `.FIRST EBB...`, `.SECOND EBB...`,
  `.THIRD EBB...`. Ebb lines: `[Very strong|Strong] ebb current of K kt at HMM AM|PM Weekday. Seas N to M ft.`
  The time is resolved to the first matching weekday on or after the issuance date (local Pacific).
  If NWS changes wording, the full `raw_text` is still published, and the tests show what failed.
- **Output `data` (schema_version 1):**
  `{"zone", "issued", "headlines": [..], "general_seas": {"text", "min_ft", "max_ft"},
  "ebbs": [{"label", "t", "current_kt", "strength", "seas_min_ft", "seas_max_ft", "text"}],
  "alerts": [{"event", "severity", "onset", "ends", "what"}], "raw_text"}`
- **Fixtures:** `nws_cwf_list.json` (trimmed to 3 entries), `nws_cwf_product.json`, `nws_alerts_pzz210.json`
  (real, 2026-12-20 01:23 UTC).

---

## `waves_buoys`: NDBC realtime files for 46243 (Clatsop Spit) and 46029 (20 nm offshore)
- **Module:** `pipeline/sources/waves_buoys.py`
- **Upstream:** `https://www.ndbc.noaa.gov/data/realtime2/<id>.txt` (standard) and `<id>.spec` (spectral summary).
- **Format:** whitespace columns, header line starting `#`, units line, then rows **newest first**.
  `MM` = missing. Standard: WVHT (m), DPD/APD (s), MWD (deg), WSPD/GST (m/s), WDIR, WTMP (°C).
  Spectral: SwH/SwP/SwD (swell), WWH/WWP/WWD (wind waves), STEEPNESS (SWELL/AVERAGE/STEEP/VERY_STEEP).
- **Quirks:** 46243 (Scripps CDIP) has no wind. 46029 alternates wind-only rows (every 10 min) and wave
  rows, so each field is taken from the newest row that has it.
- **Converted to** feet, knots, °F. Series: last 24 h of wave height.
- **Output `data` (schema_version 1):**
  `{"units", "buoys": [{"id", "name", "lat", "lon", "note", "stale",
  "latest": {"t", "wave_ft", "dom_period_s", "avg_period_s", "wave_dir_deg", "wave_dir_from", "wind_kt", "gust_kt", "wind_dir_from", "water_temp_f"},
  "spectral": {"t", "swell_ft", "swell_period_s", "swell_dir_from", "windwave_ft", "windwave_period_s", "windwave_dir_from", "steepness"},
  "series": [{"t", "wave_ft"}]}]}`
- **Fixtures:** `ndbc_46243.{txt,spec}`, `ndbc_46029.{txt,spec}` (real, first 150 lines, 2026-12-20 01:23 UTC).
- **Not done yet:** a Scripps CDIP or OSU forecast for waves on the bar that accounts for currents. Look for a public feed later.

---

## `currents_sscofs`: NOAA SSCOFS model, surface currents + water level, Buoy 10 to Tongue Point
- **Module:** `pipeline/sources/currents_sscofs.py`. Not archived by us (`ARCHIVE_DAILY = False`, see below).
- **Model:** NOAA Salish Sea & Columbia River Operational Forecast System (FVCOM 4.4.7, unstructured
  triangles). It replaced CREOFS on 2024-09-16. Cycles 03/09/15/21 UTC, 72 h forecast. ~94 m cells in our box.
- **Upstream:** AWS Open Data, no key:
  `https://noaa-nos-ofs-pds.s3.amazonaws.com/sscofs/netcdf/YYYY/MM/DD/sscofs.tCCz.YYYYMMDD.fields.fHHH.nc`
  (~210 MB each, one per forecast hour). Also `.nNNN` nowcasts, `regulargrid` (1.7 GB), and `stations`.
- **How we read it:** list the day's keys (S3 `list-type=2`), pick the newest cycle whose f000–f036 all
  exist, then open files over HTTP with `fsspec` + `h5py` and read **byte ranges only**:
  - grid from f000: `lonc/latc` (433,410 element centers), `lon/lat` (239,734 nodes), `h` depth. Longitudes are 0–360 (subtract 360).
  - per hour: `u[0, 0, idx]`, `v[0, 0, idx]` (time 0, sigma layer 0 = **surface**, m/s), `zeta[0, idx]` (m), `time` (s since 2018-01-01).
  - Variables are uncompressed. u/v chunks are (1, 4, 144470), so each read pulls ~2–5 MB. A full run is ~35 s.
- **Reuse:** if the published file's `cycle` equals the newest cycle, it's republished without reading NOAA.
- **Processing:** model elements in BOX are averaged into 300 m squares. BOX (v2, 2026-12-29) is 161×100 squares:
  the v1 box (W −124.12, S 46.15, 103×64) plus 27 squares (~5 mi) seaward, 31 upriver past Tongue Point, 18 south and
  18 north, added as whole squares so every old square keeps its exact position. Outside the v1 box (except upriver)
  squares are **merged 3×3** (900 m) by `coarse_groups()`: ocean currents vary slowly, and it keeps the file ~500 KB
  as served. A merged block is stored at its center square with `size: 3`. Empty squares are filled from the nearest model cell when it's within 0.75× that cell's
  own spacing + 100 m (fills offshore, doesn't spill onto land). Per square, "seaward" axis = principal
  axis of hourly u/v, oriented toward the mean (residual) surface flow, or west if that's weak.
  The app colors along-axis speed: + ebb (red), − flood (blue). The reversal line is drawn between neighbors of
  opposite sign (both ≥ 0.25 kt).
- **Output `data` (schema_version 2; v2 = bigger box + `cells.size`):**
  ```json
  {"model", "cycle": "...Z",
   "grid": {"west", "south", "dlon", "dlat", "nx", "ny", "cell_m"},
   "cells": {"ix": [...], "iy": [...], "depth_m": [...], "seaward_deg": [...],    // water squares only
             "size": [1 | 3, ...]},           // 3 = a 3x3 merged block centred on (ix, iy); covers ix-1..ix+1, iy-1..iy+1
   "units": {"u": "cm/s east", "v": "cm/s north", "z": "cm, model datum"},
   "frames": [{"t": "...Z", "u": [int...], "v": [int...], "z": [int...]}, ...]}   // f000..f036
  ```
  ~2.2 MB JSON (~510 KB gzipped, which is how GitHub Pages serves it). v1 was ~1.6 MB / ~390 KB.
- **Fixture:** `tests/fixtures/sscofs_box_subset.npz`, real output (cycle 2026-12-19 21Z), every 4th
  element/node in the box, hours 0/3/6. Rebuild: `python -m tools.make_sscofs_fixture`.
- **Not archived** by us: NOAA keeps every run on the same S3 bucket (2024 onward). Re-read a past run
  by pointing `find_latest_cycle`'s output at that date.
- **Caveats:** model guidance, surface layer only (the fresh plume ebbs longer at the surface). zeta is
  relative to the model datum, not MLLW. Convert before using it for depth (Stage 5).
  Below-surface currents and salinity are a separate source: `currents_depth_sscofs` (next).

---

## `currents_depth_sscofs`: NOAA SSCOFS model, currents + salinity + temperature below the surface
- **Module:** `pipeline/sources/currents_depth_sscofs.py`. Same model, run finder, file reader and 300 m grid as
  `currents_sscofs` (imports its helpers, so both maps line up square-for-square). Not archived (`ARCHIVE_DAILY = False`).
- **Why separate:** ~6x the data. The phone downloads it only when Chris picks a depth or Salinity, and if this
  read fails the surface map is unaffected.
- **Reads per hour (byte ranges):** `u[0, :, idx]`, `v[0, :, idx]` all **10 sigma layers** on model cells,
  `salinity[0, :, idx]` (10 layers, PSU) and `temp[0, :, idx]` (10 layers, °C) on nodes, whole `zeta[0, :]` (one ~1 MB chunk). Grid once: `nv` (cell →
  3 corner nodes), `h`, `siglay` (10 × nodes, layer depth as a fraction of the water column, negative = down).
  Cells have no `siglay`/`h` of their own, so they use the mean of their 3 corners. A full run reads ~1 GB and
  takes ~2 min on a good connection. Reused (not re-read) when the published file has the same `cycle`.
- **Vertical interpolation (`at_depth`):** layer depth below the surface = fraction × (h + zeta). For a target
  depth, linearly blend the two layers above/below it. Above the top layer's center → top layer; between the bottom
  layer's center and the bottom → bottom layer; deeper than the water at that hour → null.
- **Levels:** 5, 10 … 100 ft below the surface (a level lists only squares that ever get that deep during the run),
  plus **Bottom** (the model's bottom layer, ~7% of the depth above the bottom) and surface salinity.
- **Output `data` (schema_version 3; v2 added temperature `tf0` / `tf`, whole °F; v3 = bigger box + `cells.size`,
  same merged squares as the surface file via the shared `coarse_groups()`):**
  ```json
  {"model", "cycle": "...Z", "grid": {same as currents_sscofs},
   "cells": {"ix": [...], "iy": [...], "max_depth_ft": [...], "size": [1 | 3, ...]},   // same squares as the surface map
   "levels": [{"ft": 5, "cells": [index into cells...]}, ...],        // which squares each depth covers
   "units": {"u": "0.1 kt east", "v": "0.1 kt north", "s": "PSU (0 fresh … ~33 ocean)"},
   "frames": [{"t": "...Z",
               "s0": [PSU...], "tf0": [°F...],                         // surface salinity + temperature, all cells
               "bottom": {"u": [...], "v": [...], "s": [...], "tf": [...]},         // all cells
               "levels": [{"u": [...], "v": [...], "s": [...], "tf": [...]}, ...]}, // aligned with levels[i].cells
              ...]}                                                     // f000..f036
  ```
  Speeds are **tenths of a knot** (not cm/s like the surface file) and temperature whole °F, to keep it ~2.3 MB as
  served (~21 MB raw JSON; v2 was ~1.9 / 16 MB). The read takes ~4–5 min in the workspace.
- **Temperature check (2026-12-21 22:00 PT run):** model surface at Mott Basin 41–42°F vs SATURN-04 measured 45.9°F
  (reading 8 h old). One data point, but the model may run cold in the upper estuary in winter. Keep comparing.
- **Fixture:** `tests/fixtures/sscofs_depth_subset.npz`, real output (cycle 2026-12-21 21Z), every 4th cell/node,
  hours 0/3/6. Rebuild: `python -m tools.make_sscofs_depth_fixture`.
- **Checked against physics (2026-12-21 run):** in the channel off Hammond at 1 AM the surface was ebbing +1.8 kt at
  7 PSU while 30 ft and deeper was flooding (−0.2 to −0.6 kt) at 25–29 PSU, the salt wedge. Upriver at Astoria it's
  fresh top to bottom with an ordinary friction profile. Not yet checked against measured currents at depth.
- **Caveats:** model guidance. 10 layers means vertical detail is ~1/10 of the water depth (≈6 ft in 60 ft of water).

---

## Static: tide-adjusted depth grids (`web/depth/depth.png` / `depth_outer.png` + `.json`), not a pipeline source
- **Two grids (2026-12-29):** `depth` = 50 m, the v1 box (detail for the fishing area). `depth_outer` = 100 m,
  W −124.25 E −123.59 S 45.84 N 46.64 (509×891, ~316 KB): the app's whole scrollable base map, roughly phone-shaped
  (Seaside → Willapa Bay). Built with `python -m tools.build_depth_grid outer` from the tiles' built-in overview
  level 2 (~16–32 m) instead of full resolution. The app's scroll limits (`MAP_BOX` in `web/app/js/map.js`) must
  match this box (a test checks).
- **Built by:** `python -m tools.build_depth_grid` (needs `requirements-tools.txt`). Re-run when BlueTopo updates
  our tiles (see `depth.json` → `tiles[].delivered`) or at least each season: the mouth shoals and gets dredged.
- **Upstream:** NOAA BlueTopo (Office of Coast Survey, CC0), `https://noaa-ocs-nationalbathymetry-pds.s3.amazonaws.com/BlueTopo/`.
  Tile index: `BlueTopo/_BlueTopo_Tile_Scheme/BlueTopo_Tile_Scheme_*.gpkg` (newest). 17 tiles cover our box,
  4 m resolution, Cloud-Optimized GeoTIFF, bands Elevation / Uncertainty / Contributor, CRS NAD83 UTM 10N + **NAVD88 height**.
- **GDAL + proxy note (Claude's workspace):** set `GDAL_CURL_CA_BUNDLE=/root/.ccr/ca-bundle.crt`.
- **Processing:** full-res Elevation, then reprojected to a 50 m lat/lon grid (617×379) with **max elevation = shallowest**
  per square. Converted to depth below **MLLW** using station offsets MLLW−NAVD88 (m): Cape D −0.141,
  Hammond −0.017, Astoria +0.066, interpolated by longitude. Cells more than 4 m above MLLW are treated as land.
- **Encoding (PNG):** value = R×256+G; depth_m = value/100 − 20; alpha 0 = land/no data. ~224 KB.
- **App:** depth now = charted depth + tide at that time and longitude. Tide comes from `tides_cape_disappointment`
  and `tides_astoria` (observed until the newest reading, then predicted + current residual), blended
  linearly by longitude between the two gauges. The "my boat needs X ft" setting is saved in the phone's browser.
- **Test:** `tests/test_depth_grid.py` checks the committed file (shape, plausible depths, deep bar channel).
- **Caveats:** survey data ages and sandbars move. Shallowest-per-square is conservative. Not for navigation.

---

## `fish_buoy10_odfw`: Oregon Buoy 10 daily catch estimates (ODFW season PDF)
- **Module:** `pipeline/sources/fish_buoy10_odfw.py` (needs `pdfplumber`)
- **Upstream:** `https://www.dfw.state.or.us/fish/OSCRP/CRM/sport_fishery_updates/docs/B10_<YEAR>.pdf`. The folder
  listing returns 403, but the files themselves download fine. This year's file is tried first, then last year's
  (off-season, or before the first report is posted).
- **Format:** "Catch Summary Report", one row per day: `D-Mon` + 13 numbers: boats, trips, kept
  Chinook/coho/steelhead/total, per-angler Chinook/coho/steelhead/total, released Chinook/coho/steelhead.
  These daily rows are **boat anglers only**. One season line, "Clatsop Spit" (12 numbers, no boats column), is
  the Oregon bank anglers; the 2024 report has no such line. A "Total" row ends each week. Dates may use `-`, `‐` (U+2010) or `–`. 2025 spans 4 pages, 2026 is 1 page.
  Plain text extraction garbles rows next to the "Week NN" label, so lines are rebuilt from word positions
  (`extract_words`, grouped by height).
- **Self-check:** daily `total_kept` must add up to each weekly Total (±3). A mismatch puts the source in `warning`.
- **Season logic:** "in season" if it's this year's report and the newest day with trips is within 7 days. Zero-trip
  padding days (late Oct) are excluded from first/last day.
- **Output `data` (schema_version 2):** `{"source_url", "season": {"year", "status", "first_day", "last_day", "trips",
  "chinook_kept", "coho_kept", "steelhead_kept", "per_angler", "released": {"chinook", "coho", "steelhead"},
  "bank": {"trips", "chinook_kept", "coho_kept", "steelhead_kept", "chinook_released", "coho_released",
  "steelhead_released"} or null}, "weeks": [{"start", "end", "boats", "trips",
  "chinook_kept", "coho_kept", "total_kept", "total_per_angler"}], "days": [{"date", "boats", "trips", "chinook_kept",
  "coho_kept", "steelhead_kept", "total_kept", "chinook_per_angler", "coho_per_angler", "total_per_angler",
  "chinook_released", "coho_released", "steelhead_released"}]}`
- **Fixtures:** `odfw_B10_2026.pdf`, `odfw_B10_2025.pdf` (real).
- **Washington side NOT included.** WDFW's Buoy 10 page has a good daily table (boats, anglers, Chinook/coho kept,
  retention rules), but `wdfw.wa.gov` returns 403 to scripts (Varnish edge block), and WDFW's open-data creel
  datasets on data.wa.gov don't cover Buoy 10 (checked 2026-12-19). **We don't circumvent blocks.** If WDFW
  publishes Buoy 10 to data.wa.gov later, add it as its own source.

---

## `web/fish/outlook.json`: season outlook and expected bite (hand-built, not a live source)
- **Built by:** `python -m tools.build_fish_outlook` (needs internet; run each winter and when new forecasts come out,
  then commit the file). Edit `SEASON`, `DATA_YEARS`, `RUNS` and `HISTORY` at the top of that script first.
- **Inputs:** ODFW Buoy 10 daily PDFs 2023-2026; NOAA high-tide predictions for Astoria (station 9439040); run
  forecasts typed from the ODFW/WDFW
  [2026 Fall Joint Staff Report](https://www.dfw.state.or.us/fish/OSCRP/CRM/reports/26_reports/2026%20OR%20WA%20Fall%20Joint%20Staff%20Report.pdf)
  (also Buoy 10 totals for both states, 2021-2025) and the
  [2027 spring/summer forecasts](https://www.dfw.state.or.us/fish/OSCRP/CRM/docs/2027/2027%20Spring-Summer%20Forecasts.pdf).
  The 2026 both-state totals are ODFW's preliminary year-end harvest summary.
- **Shape:** `{"built", "season", "data_years", "test": {...}, "days": {"YYYY-MM-DD": {"typical", "high_h", "factor"}},
  "runs": [{"name", "fc_prev", "actual_prev", "fc"}], "runs_note", "history": [{"year", "trips", "chinook", "coho"}]}`
- **Used by:** `web/app/js/fish.js`. **Test:** `tests/test_fish_outlook.py`.

---

## `fish_bonneville_dart`: Bonneville Dam daily adult counts (Columbia River DART)
- **Module:** `pipeline/sources/fish_bonneville_dart.py`
- **Upstream:** `https://www.cbr.washington.edu/dart/cs/php/rpt/adult_daily.php?sc=1&outputFormat=csv&proj=BON&span=no&year=YYYY&startdate=M/D&enddate=M/D`.
  One year per query, so windows crossing New Year are split into two requests.
- **Requests:** the last 45 days this year + the same dates last year (for "vs last year").
- **CSV:** `Project,Date,Chinook Run,Chin,JChin,Stlhd,WStlhd,Sock,Coho,JCoho,Shad,…,TempC`, then long notes
  paragraphs, so only lines starting `Project,`/`Bonneville,` are used. Blank = not counted (None). Small negative
  values happen (fallback adjustments) and are kept as published. Nov–Mar counts are from video and lag days.
- **Output `data` (schema_version 1):** `{"location", "newest_date", "days": [{"date", "chinook", "chinook_jack", "coho",
  "coho_jack", "steelhead", "steelhead_wild", "sockeye", "shad", "temp_f"}], "compare_window_days",
  "compare": {"chinook"|"chinook_jack"|"coho"|"steelhead": {"this_year", "last_year"}}}`
- **Fixtures:** `dart_bon_adults_this.csv`, `dart_bon_adults_last.csv` (real, 2026-12-20).

---

## `water_temp_mott_basin`: measured water temperature, SATURN-04 Mott Basin (CMOP / CRITFC)
- **Module:** `pipeline/sources/water_temp_mott_basin.py`
- **Upstream:** ERDDAP at `critfcweb.ohsu.edu`, dataset `saturn04_30_B_CT` (CT sensor, 30 cm below the surface)
  at 46.2036 N, 123.7586 W (Mott Basin, a side basin just east of Tongue Point). Query: last 48 h,
  `orderByClosest("time/15minutes")`, as CSV. ERDDAP queries aren't key=value pairs, so the URL is built by hand.
  ERDDAP answers **404 when the window has no rows**, which we report as "station not transmitting".
- **Cadence:** logs every 15 s, but transmissions are gappy (some days only a few hours) and often lag several hours.
  `MAX_AGE_MINUTES` = 12 h.
- **QC:** keep `temperature_qc` 0/1/2 (not checked / good / probably good) and −1…30 °C. The dataset's raw range
  includes glitches like 1731 °C. Salinity is kept only when `salinity_qc` is also 0/1/2.
- **Output `data` (schema_version 1):** `{station, place, lat, lon, depth_ft, latest: {t, temp_f, salinity},
  min_f, max_f, series: [{t, temp_f, salinity}]}` (15-min readings, oldest first).
- **Fixture:** `tests/fixtures/erddap_saturn04_ct.csv`, a real response for 2026-12-18 00:18Z → 2026-12-20 00:18Z.
- **Checked and NOT usable (2026-12-21):** NOAA tide stations 9439040 Astoria and 9440581 Cape D have no water
  temperature. USGS 14246900 Port Westward temperature ended in 2003. No active USGS temperature gauges on the
  lower Columbia. SATURN-03 (main estuary, sensors at ~2.4, 8.2 and 13 m: ideal by-depth data) has had no data since
  2025-11-14. Other SATURN-04 datasets (oxygen, turbidity) exist if wanted later.
- Ocean-side surface temperature is already in `waves_buoys` (`water_temp_f` from NDBC 46243 / 46029).

---

## `weather_now_kast`: current weather, Astoria airport (NWS observations)
- **Module:** `pipeline/sources/weather_now_kast.py`. `GET https://api.weather.gov/stations/KAST/observations?start=<now−26h>`.
- KAST is on the south shore between Hammond and Astoria, reporting every ~20 min. Uses the newest report with a
  temperature. Fields: text description, temp, feels-like (wind chill or heat index), dew point, humidity, station
  pressure (KAST is ~3 m elevation, so ≈ sea level), visibility, cloud layers, rain last hour.
- **Barometer trend:** change over ~3 h (nearest report within 45 min): <1 hPa = steady, 1–3 = rising/falling,
  ≥3 = "fast". Also 24-h change and a ~26-h pressure + temperature series for charts.
- **Output `data` (v1):** `{station, name, lat, lon, latest: {t, text, temp_f, feels_like_f, dewpoint_f, humidity_pct,
  pressure_hpa, pressure_inhg, pressure_t, pressure_change_3h_hpa, pressure_change_24h_hpa, pressure_trend,
  visibility_mi, clouds: [{cover, base_ft}], precip_last_hour_in}, pressure_series: [{t, hpa}], temp_series: [{t, f}]}`
- **Fixture:** `nws_obs_KAST.json`, real (2026-12-25 17:15Z → 12-26 18:20Z), trimmed to the properties we read.
- Wind is not taken from here (wind_live has KAST + the water stations).

## `weather_forecast_nws`: NWS forecast for Warrenton/Hammond
- **Module:** `pipeline/sources/weather_forecast_nws.py`. Two requests for grid **PQR 79,144** (land square at
  Warrenton, from `/points/46.2006,-123.9446`): the raw grid and `/forecast` (7-day text).
- **Why a land square:** NWS refuses the text forecast for marine squares (the 79,145 etc. that the wind source uses):
  "Marine Forecast Not Supported".
- Hourly for 72 h: temp, feels-like, dew point, humidity, sky cover %, chance of rain %, weather words
  (e.g. "likely light rain showers; slight chance of thunderstorms"), visibility. Rain amounts stay as NWS's 6-h blocks
  (`rain_blocks`). Text periods: name, start/end, day/night, temp, rain %, short + detailed wording.
- The NWS grid's `pressure` field is empty, so **there's no barometer forecast** (observed only). Open-Meteo could add
  one (needs `api.open-meteo.com`), not done.
- Reuses `_expand` from wind_forecast_nws. `ARCHIVE_INTRADAY = True`.
- **Fixtures:** `nws_grid_PQR_79_144.json`, `nws_forecast_PQR_79_144.json` (real, 2026-12-26).

## `uv_epa`: UV index forecast (EPA Envirofacts, made by NOAA CPC)
- **Module:** `pipeline/sources/uv_epa.py`. `getEnvirofactsUVHOURLY/ZIP/97103/JSON` (today, hourly; times are
  **Pacific clock times** like "Dec/26/2026 01 PM") and `getEnvirofactsUVDAILY/ZIP/97103/JSON` (day index + alert).
- **Output `data` (v1):** `{zip, city, date, uv_index, category, alert, peak_uv, peak_t, hourly: [{t, uv}]}`.
  Categories: Low <3, Moderate <6, High <8, Very high <11, Extreme.
- **Fixtures:** `epa_uv_hourly_97103.json`, `epa_uv_daily_97103.json` (real, 2026-12-26).

## `sun_moon`: sun and moon (calculated, no network)
- **Module:** `pipeline/sources/sun_moon.py`, using the `ephem` library (PyEphem; in requirements.txt). Point off
  Hammond. 8 Pacific days: first light/last light (civil twilight, sun 6° below), sunrise/sunset, moonrise/moonset,
  moon overhead/underfoot, phase name, % lit, waxing, solunar periods (major = overhead/underfoot ±1 h,
  minor = moonrise/set ±30 min; folklore, labeled so in the app). Plus next new/full/quarter moons.
- **Checked:** Dec 26 2026 sunrise 7:57 AM / sunset 4:35 PM PST matches almanac values for Astoria; full moon was
  Dec 24 → waning gibbous 89%.
