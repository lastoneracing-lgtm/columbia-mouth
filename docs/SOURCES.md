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
