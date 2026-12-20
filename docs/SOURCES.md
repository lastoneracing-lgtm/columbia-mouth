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
