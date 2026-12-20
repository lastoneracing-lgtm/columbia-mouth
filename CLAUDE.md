# Instructions for Claude (read this first, every session)

This repo is **Columbia Mouth**: a personal phone web app showing live and
predicted conditions (tides, wind, bar/swell, currents, depth, fish counts) for
the mouth of the Columbia River, Buoy 10 to Tongue Point. The owner (Chris) is a
mechanical engineer with **no software experience**. Claude writes and maintains
all of the code. Chris tests it on the water and reports problems.

## Before changing anything
1. Read `docs/ARCHITECTURE.md` (how the pieces fit) and `docs/ROADMAP.md`
   (which stage we're in).
2. If you're touching a data source, read its entry in `docs/SOURCES.md`.
3. Skim the most recent entries in `docs/DECISIONS.md` so you don't reverse a
   deliberate choice.

## Rules
- **Fix, don't rebuild.** Change the smallest thing that solves the problem.
  Never rewrite a working module from scratch or "clean it up" unasked. Chris's
  main worry is AI tools that recreate things slightly differently every time.
- **Keep sources independent.** Each file in `pipeline/sources/` fetches and
  parses exactly one upstream source and returns data in its documented shape.
  A broken source must never break another source or the app.
- **Don't change a published data shape silently.** The web app reads
  `web/data/<source_id>.json`. If a shape must change, bump that source's
  `SCHEMA_VERSION`, update the web app in the same commit, and log it in
  `docs/DECISIONS.md`.
- **Tests gate everything.** Run `python -m pytest` before every push. Each
  source has saved sample responses in `tests/fixtures/` and tests that parse
  them. When an upstream format changes, save a new real sample as a fixture
  and add a test for it.
- **Comment thoroughly.** Chris asked for inline comments explaining what each
  meaningful line does and why, so the code is readable weeks later without
  this chat. Match the existing style.
- **No build tools for the web app.** Plain HTML/CSS/JS only, no npm, no
  frameworks. That keeps it stable and fixable for years.
- **Keep docs current in the same commit** as the code change: ARCHITECTURE,
  SOURCES, ROADMAP, DECISIONS (dated entry), and CHRIS_GUIDE if anything he
  does changes.
- Write for Chris in plain language. Explain jargon when you have to use it.

## Quick commands
```bash
pip install -r requirements.txt            # one-time setup
python -m pytest                           # run all tests
python -m pipeline.run --offline           # build web/data/ from test fixtures (no internet)
python -m pipeline.run                     # build web/data/ from live sources
python -m http.server -d web 8000          # preview the app at http://localhost:8000
git pull --rebase                          # ALWAYS before pushing: a bot commits archive/ daily
```

## Live site
- App: https://lastoneracing-lgtm.github.io/columbia-mouth/
- Status: https://lastoneracing-lgtm.github.io/columbia-mouth/#status
- Scheduled job: `.github/workflows/update.yml` (GitHub Actions tab)
