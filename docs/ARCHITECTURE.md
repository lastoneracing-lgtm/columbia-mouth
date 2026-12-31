# Architecture

## The big picture

```
 NOAA / USGS / NWS / state agencies          (upstream sources, all free)
                 │
                 ▼
 ┌──────────────────────────────────────┐
 │ GitHub Actions, every ~15 minutes     │   .github/workflows/update.yml
 │                                       │
 │  1. run tests (stop if any fail)      │   tests/
 │  2. python -m pipeline.run            │   pipeline/
 │       for each source module:         │   pipeline/sources/*.py
 │         fetch → parse → validate      │
 │         write web/data/<id>.json      │
 │       write web/data/status.json      │
 │  3. publish web/ to GitHub Pages      │
 └──────────────────────────────────────┘
                 │
                 ▼
 https://lastoneracing-lgtm.github.io/columbia-mouth/
 Phone opens the page (installed to home screen) and reads
 the small JSON files. The phone never talks to NOAA directly.
```

Why this shape:
- **The phone stays simple.** Heavy work (big model files later in Stage 4) runs
  on GitHub's free computers, not the phone.
- **Free and nothing to maintain.** There are no servers to keep running. Public
  repositories get GitHub Actions and Pages for free.
- **Failures stay contained.** Each source is its own module with its own
  output file and its own status line.

## Pipeline (`pipeline/`)

| File | Job |
|---|---|
| `pipeline/config.py` | Site URL, output folder, shared settings |
| `pipeline/core/http.py` | `get_json()` / `get_text()`: one place for timeouts, retries, user-agent, and **offline mode** (reads `tests/fixtures/` instead of the internet) |
| `pipeline/core/envelope.py` | The standard wrapper every output file uses (see below) |
| `pipeline/core/units.py` | Shared conversions (m→ft, m/s→kt, °C→°F, compass labels). Stage 3+ sources use it |
| `pipeline/core/coops.py` | Shared NOAA CO-OPS tide-station fetch/parse used by all tide sources |
| `pipeline/core/previous.py` | Downloads the currently published copy of a file from the live site, so a failed run can fall back to the last good data |
| `pipeline/sources/__init__.py` | `SOURCES`: the list of active source modules. Adding a source means writing a module and adding it here |
| `pipeline/sources/<name>.py` | One upstream source. Must define `SOURCE_ID`, `NAME`, `SCHEMA_VERSION`, `MAX_AGE_MINUTES`, and `build(now) -> (data, warning)`. Raise `FetchError` (or any exception) for unusable data; return a non-empty `warning` string for "published but suspicious". Keep `fetch()` (network) separate from `parse()` (pure) so tests can feed `parse()` saved samples |
| `pipeline/run.py` | Runs every source and isolates failures. Writes each output file plus `status.json` |
| `pipeline/archive.py` | Daily: copies `web/data/*.json` to `archive/YYYY/MM/DD/*.json.gz` (committed) |

### The standard envelope (every `web/data/<source_id>.json`)
```json
{
  "source_id": "tides_astoria",
  "name": "Tides – Astoria (Tongue Point)",
  "schema_version": 1,
  "status": "ok",          // ok | warning | stale | error
  "message": "",           // human-readable explanation when not ok
  "generated_at": "2026-12-19T23:30:00Z",   // when this data was produced
  "data": { ... }          // source-specific shape, documented in SOURCES.md
}
```
Status meanings:
- **ok**: fresh data, passed validation.
- **warning**: fresh data, but something looks off (e.g. NOAA's newest reading is old).
- **stale**: this run failed, so we republished the last good data. The `message` says why.
- **error**: this run failed and there was no earlier data to fall back on.

All times in data files are **UTC ISO-8601 with a `Z`**. The web app converts to
Pacific time for display. This avoids daylight-saving bugs in the pipeline.

### `web/data/status.json`
One line per source: status, message, `last_success`, `last_attempt`. The
pipeline reads the previously published `status.json` to carry `last_success`
forward, because each GitHub Actions run starts with a blank slate.

## Web app (`web/`)
Plain HTML/CSS/JavaScript with no build step.
- `index.html`: page skeleton, with two views: Conditions (default) and Status (`#status`).
- `app.js`: loads the JSON files, renders cards, refreshes every 5 minutes and
  whenever the app comes back to the foreground.
- `style.css`: dark, high-contrast styling, readable in sun on a boat.
- `manifest.webmanifest` + `icons/`: lets Android "install" it to the home screen.
- `sw.js`: service worker. Network-first for everything; the cache is only an
  offline fallback, so you never get stuck on an old version.

Each data card in `app.js` is its own render function reading one source file.
Combined/overlay views (Stage 8) will read multiple files, but sources stay separate.

## Archive (`archive/`)
Once a day (13:17 UTC run) the workflow runs `pipeline.archive` and commits a full
snapshot. At 01:17, 07:17 and 19:17 UTC it also runs `pipeline.archive --forecasts`,
which saves only sources with `ARCHIVE_INTRADAY = True` (forecasts) as
`<id>_HHMMZ.json.gz`. Together that's one forecast issue every 6 h, so we can compare
forecasts made at different lead times with what was measured. When adding a new
forecast source, set `ARCHIVE_INTRADAY = True`. Sources too big to archive whose provider already keeps
history (currents_sscofs, currents_depth_sscofs) set `ARCHIVE_DAILY = False` and are skipped entirely.

### Files the app loads on demand
Most `web/data/*.json` files are loaded on every refresh. `currents_depth_sscofs.json` (~1.5 MB) is the exception:
`app.js` → `ensureDepthLayer()` downloads it only when the currents card's **Depth** is not Surface or **Salinity**
is on, once per model run, and matches its hours to the surface file by timestamp.

## Field log (Stage 7): private, not on the public site
```
 phone app (Log tab) ──POST JSON {key, entry}──▶ Google Apps Script web app ──▶ "Log" tab
                     ◀──GET ?key=…&n=10─────────  (tools/apps_script/Code.gs)   of Chris's Google Sheet
```
- Sheet: **"Columbia Mouth field log"** in Chris's Drive (id `1uSoWFVYrwDKqOkmVINOFCPAW1PtGsYscOBVD08RLIQk`).
  Tabs: `Log` (columns A–P, header row) and `Settings` (secret key in B1). **The key and the web-app URL are never
  committed**. They live in the sheet and in the phone's localStorage (`cm_log_url`, `cm_log_key`).
- Log columns: logged_at, lat, lon, gps_accuracy_m, wind_felt_kt, wind_from, chop, chinook_kept, chinook_released,
  coho_kept, coho_released, other_catch, notes, app_snapshot (JSON), app_version, received_at (set by the script).
- `app_snapshot` = what the app showed at that time/place: live wind per station, forecast for the hour, Coast
  Guard report, next ebb forecast, buoys, both tide gauges, river flow, the model current at the GPS cell (with
  `along_kt`: + ebb / − flood), and charted depth + tide at the GPS point. This is what Stage 7 scoring compares
  against Chris's observations.
- The phone sends with a `text/plain` body (no CORS preflight, which Apps Script can't answer). Entries are queued in
  localStorage (`cm_log_queue`) **before** sending and removed only when the script answers ok.
- Claude reads the sheet for analysis through the Google Sheets connector (no code path in the pipeline).
- The script rejects requests without the key, escapes text starting with `= + - @` (formula injection), and uses a
  lock so simultaneous entries don't collide.

## Static assets
`web/depth/depth.png` + `depth.json`: a 50 m depth grid built once by `tools/build_depth_grid.py` from NOAA
BlueTopo. Committed to the repo and published with the app. The depth card combines it with live tides.

## Python packages
`requirements.txt`: requests, pytest, plus numpy/h5py/fsspec/aiohttp for reading NOAA model files
by byte range (Stage 4) and pillow (depth grid test). `requirements-tools.txt` adds rasterio/pyogrio/shapely,
only for `tools/build_depth_grid.py`. Each snapshot covers ≥24 h of readings, so the archive is a continuous
record. The daily commit also keeps GitHub from disabling the schedule. Because a
bot commits to `main` daily, **always `git pull --rebase` before pushing.**

## Secrets (GitHub → Settings → Secrets and variables → Actions)
| Name | Used by | Required? |
|---|---|---|
| `USGS_API_KEY` | `flow_port_westward` (free key from api.data.gov) | No. Raises rate limits |
| `SYNOPTIC_TOKEN` | `wind_live` (Chris's free Synoptic account) | Yes, for wind |

Secrets reach code only as environment variables. `core/http.redact()` removes them from any
error text, because error messages are published on the public status page. Test: `test_run.py`.

## Helper tools (`tools/`), not part of the scheduled pipeline
| File | Use |
|---|---|
| `tools/probe_synoptic.py` | Lists Synoptic wind stations near the mouth (Actions → "Probe Synoptic stations") |
| `tools/dump_fixture.py` | Prints a source's raw live response for saving as a test fixture, when Claude's workspace can't reach that API but GitHub can |
| `tools/build_fish_outlook.py` | Builds `web/fish/outlook.json` (season outlook, tide-time factors); run by hand each winter |

## Known limitations
- GitHub's scheduled jobs can run a few minutes late, and sometimes skip at busy times.
  Fine for tides and forecasts. If live wind needs tighter timing later, we can
  move just that piece elsewhere.
- GitHub **disables scheduled jobs after 60 days with no commits** in a public
  repo. The daily archive commit prevents this. If the archive step ever breaks,
  fix it promptly.
- Claude's own workspace can't reach most data sites unless Chris allows those
  domains in Claude settings. Live fetching happens on GitHub, which is unrestricted.

## The app (`web/app/`, built 2026-12-27) and the workbench (`web/index.html`)
- `web/index.html` = the **workbench**: every source in full + the Status page. Unchanged; keep it working.
- `web/app/` = the **app** Chris uses on the water (map-first). Reads the same `web/data/*.json` files.
  - `js/core.js`: data loading (`loadAll`, lazy `ensureDepthData` for currents_depth_sscofs, `ensureDepthGrid` for
    `web/depth/depth.png`), helpers, tide at a longitude (blend of 3 gauges), model values at a cell/hour/depth
    (`modelAt`), along-channel speed, next current turn, charted depth at a point, remembered settings (`cm2_ui`).
  - `js/map.js`: canvas map (current / salinity / temp / depth layers, comet flow arrows, turning line, salmon
    landmarks from `landmarks/salmon_landmarks.geojson`, log pins, GPS dot), pan/pinch/wheel, tap readout,
    depth + time sliders, map-type sheet, GPS watch + last-10-min track.
  - Map extent (2026-12-29): the scrollable map is the wide base-map box (`MAP_BOX` in map.js = `depth_outer.json`);
    `clampView()` keeps the screen inside it (no blank space) and sets the minimum zoom. Map scale uses fixed
    constants (`DLON0`, `DLAT0`), not the data file's grid, so a bigger data box never changes the scale.
  - `js/render.js`: two depth grids (outer 100 m drawn first, inner 50 m on top; pictures overlap at the seam so
    there's no hairline); land topo always from the outer grid's distance-inland in meters so contours run across the
    seam; model colours fade out over the last ~3.6 km of model data; merged 900 m offshore cells fill their 3x3 spots;
    flow arrows sit on a grid fixed to the map (√2 spacing steps) so they move with it when dragged.
    Original notes: hi-res drawing once `web/depth/depth.png` is loaded: land mask (no data or shallower than −9 ft,
    i.e. above ~high tide), blurred "soft" mask → smooth marching-squares coastline; water pixels (50 m) coloured by
    bilinear blending of the 300 m model; stylised land (distance-inland "elevation" + value noise → contour lines,
    meant to look good, not real topography); screen-space flow arrows; turning line as a zero contour.
    Cached per hour/depth/layer/theme. map.js falls back to 300 m squares until the grid loads.
  - `js/bridge.js`: the Astoria–Megler Bridge, always drawn: deck, piers, cantilever main truss and the seven
    Washington-side trusses, heights shifted sideways (~20° oblique look), exaggerated when zoomed out.
  - `js/icons.js`: all line icons (24-unit SVG paths) + `icon(name,size,color)` and `wxIcon()` (weather phrase → icon).
    Used for Conditions headers (teal), gauge rows, the hourly weather strip, map-type menu, log pins and the hold menu.
  - `js/flow.js`: "Moving lines" flow display: ~550 particles advected through the blended current field on an overlay
    canvas with fading trails; pauses ~180 ms after any redraw (drag/zoom), stops when the tab is hidden.
    `APP.ui.flowMode` = arrows | lines | off (falls back to the old `ui.arrows` boolean).
  - `js/places.js`: town names (kept entirely on land: the dot + name slide inland up to ~56 px if they'd touch
    water, bigger towns placed first, no overlaps, never cut off at the screen edge) and bay names (on the water).
  - Icons: `icons/icon-*.png` (any) and `icons/icon-maskable-*.png` (Android crops these to a shape, so the badge sits
    inside the 80% safe zone). Built by Claude from `depth_outer.png` (coastline) + the salinity palette.
  - Back button (main.js `initBackButton`): one "guard" history entry; back closes a sheet, then returns to the map
    tab, then the spot readout, then warns; a 2nd press within 2.5 s leaves the app.
  - `js/conditions.js`: Conditions tab: Basic/Advanced, sections with ▾, alerts sheet, Plan-mode 5-day grid,
    river chop estimate lives in logs.js (`riverChop`).
  - `js/fish.js`: the Fishing section on the Conditions tab (expected bite, outlook, Oregon counts).
  - `js/logs.js`: ⚡ Fish on (tap / hold menu / undo), the conditions snapshot (`buildSnapshot`, spec in
    `docs/FISH_ON_SPEC.md`), entry page, Logs tab, sync to the Google Sheet "Catches" tab (Apps Script v2:
    add/update by id). Entries are stored on the phone (`cm2_logs`) first; sheet URL/key shared with the workbench
    (`cm_log_url`, `cm_log_key`).
  - `js/main.js`: startup, tabs, ☰ menu (mode, fishing type, dark/light, settings), Regs placeholder, 5-min refresh.
  - `app.css`: two themes via CSS variables (dark "Deep Sounding", light "Fog Line"); `fonts/` Space Grotesk (OFL).
  - `sw.js`: network-first offline cache for `/app/`; `manifest.webmanifest` for "Add to Home screen".
- `web/app/concepts/` + `web/app/frozen/`: the layout mockups from 2026-12-26 (frozen data). Not used by the app.
