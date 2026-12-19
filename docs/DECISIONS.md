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
