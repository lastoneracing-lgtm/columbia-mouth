# Chris's guide

Everything you might need to do yourself. Claude does the code.

## Open the app
https://lastoneracing-lgtm.github.io/columbia-mouth/

**Install on your phone (once):** open the link in Chrome on the S23 → tap the ⋮ menu →
**Add to Home screen** (or **Install app**). After that it opens like a normal app.

## Is something broken?
1. In the app, tap **Status** (top right). Every data source has a colored dot:
   - 🟢 ok · 🟡 warning (data looks odd) · 🟠 stale (showing older data because the
     latest update failed) · 🔴 error (no data)
2. Tell Claude which line isn't green and what its message says. A screenshot is perfect.
   Start a new chat with something like: *"columbia-mouth: the Tides card is stale,
   message says X."* Claude will open the repo, read the docs, and fix just that piece.

## Force an update right now
github.com → your **columbia-mouth** repo → **Actions** tab → **Update data and publish** (left side)
→ **Run workflow** button → **Run workflow**. Takes about 1–2 minutes.

## Did the last update run?
Same **Actions** tab. Green check = good, red X = failed. You'll also get a GitHub email if
a run fails. Forward it to Claude or paste it in.

## One-time setup steps
- [x] **Turn on GitHub Pages:** repo → **Settings** → **Pages** (left menu) → under
      *Build and deployment*, set **Source** to **GitHub Actions**. Nothing else to change.
- [ ] **Let Claude reach NOAA for testing:** on claude.ai in a web browser →
      **Settings → Capabilities** → add `api.tidesandcurrents.noaa.gov` to allowed domains.
      (More domains will be added as we reach each stage.)
