# Data sources

One entry per module in `pipeline/sources/`. Keep this current. When something
breaks, this is where to look for the source's URL, quirks, and expected shape.

---

## `tides_astoria`: NOAA CO-OPS, Astoria (Tongue Point), station 9439040
- **Module:** `pipeline/sources/tides_astoria.py`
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
- **Fixtures:** `tests/fixtures/coops_9439040_*.json`. **Synthetic for now**; replace
  with real captures.
