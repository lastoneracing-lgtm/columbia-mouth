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

## The new app (https://lastoneracing-lgtm.github.io/columbia-mouth/app/)
- **Install:** open it in Chrome on your phone → ⋮ menu → **Add to Home screen**. (The old app at /columbia-mouth/
  stays as the "workbench" for checking every data source.)
- **Map:** drag to pan, pinch to zoom, ◎ jumps to you. Right slider = depth (Surface → Bottom). Bottom slider = time
  (▶ plays it). ◫ = map type (Current / Salinity / Water temp / Depth) and on/off for arrows, turning line, landmarks.
  Tap the water for the numbers at that spot. The map stops at its edges (Seaside to Willapa Bay, ~5–6 mi of ocean).
  Once you move the time slider, a **Now** button appears in the time bar: tap it to jump back to the current hour.
- **Flow display:** map-type button (top right) → **Flow: Arrows / Moving lines / Off**. Moving lines drift with
  the current so you can see which way it's going; they pause while you drag. The app remembers your choice.
- **Names on the map:** town names always show and stay on land (they shift a little inland if needed so they
  never cover the water). Bay names sit on the water. If the home-screen icon still shows the old salmon after the
  update, remove the app from the home screen and add it again.
- **Back button:** closes whatever is open first (menu, card, other tab). On the plain map it says "Press back
  again to exit"; a second press within ~2 seconds closes the app.
- **FISH ON button:** tap once = logs a fish right where you are, with all conditions (UNDO for 10 s).
  Press and hold = Fish on near me / The bite is on / Add waypoint. Tap a pin (or the Logs tab) to add details,
  fix the time (−15 / −30 min) or move the pin.
- **Testing from home:** ☰ → **🎯 Pick spot with crosshair**. Drag the map so the crosshair sits on a spot, then tap FISH ON
  (or hold it). The entry is saved there, marked TEST. Turn it off in the same menu before you go fishing.
- **☰ menu:** On the water / Plan a trip, fishing type, Dark / Light, Settings (Google Sheet: same URL and key as
  before; filled in automatically if you set them in the old app on this phone).
- Catches go to the **Catches** tab of your field-log sheet. Without signal they wait on the phone and send later.

## Fishing section (Conditions tab)
- **Expected today:** fish hooked (kept or released) per angler, Oregon boats. In season it uses the last 5 days
  of ODFW reports, nudged up or down by what time high tide is. It's an estimate, not a promise.
- **Tap ▾** for best and slowest tide days, this season's counts, run forecasts and past seasons.
- Before August it shows the season opening date and the best tide days.

## Weather card
- **Now**: Astoria airport (on the south shore, between Hammond and Astoria). The barometer line says whether
  pressure is steady, rising or falling over the last 3 hours ("fast" = 3+ hPa, usually weather on the way).
- **Next 48 hours**: swipe the hourly strip sideways. Blue % = chance of rain.
- **Sun & moon**: first light to last light, moon phase, next new/full moon (biggest tides follow those).
  Solunar periods are folded away; they're fishing lore, not proven.
- Every field-log entry now also saves the weather, barometer trend, moon and UV at that moment.

## Currents below the surface (currents card)
- **Depth**: Surface, 5–100 ft down, or **Bottom**. Dark squares = too shallow for that depth at that hour.
- **Salinity**: dark purple = river water, bright yellow = ocean water. Shows where the salt wedge is.
- **Temp**: the model's water temperature at that depth. Colors stretch to fit, so read the °F on the legend.
  The **Water temperature** card has the real measured readings (Mott Basin by Tongue Point, plus the ocean buoys)
  and, once you've opened Temp, what the model said at Mott Basin, so you can see whether the model is off.
- **Tap** a spot for speed at the chosen depth, plus a top-to-bottom table (every 10 ft) of ebb/flood and salinity.
- The first time you pick a depth or Salinity, the app downloads ~1.5 MB (once per model run, every 6 h).
- It's model guidance, and nobody has checked it at depth yet. Tell Claude if your gear says otherwise
  (cable angle, weights tracking).

## One-time setup steps
- [x] **Turn on GitHub Pages:** repo → **Settings** → **Pages** (left menu) → under
      *Build and deployment*, set **Source** to **GitHub Actions**. Nothing else to change.
- [ ] **Let Claude reach NOAA for testing:** on claude.ai in a web browser →
      **Settings → Capabilities** → add `api.tidesandcurrents.noaa.gov` to allowed domains.
      (More domains will be added as we reach each stage.)

## Field log (Log tab)
Your notes go to your private Google Sheet **"Columbia Mouth field log"** (in your Google Drive).
Each entry also saves what the app was showing at that time and place, so we can check the app later.
If you're out of signal, entries wait on your phone and send automatically next time the app opens.

### One-time setup (about 10 minutes, on a computer is easiest)
1. Open the sheet "Columbia Mouth field log" in Google Drive.
2. Menu **Extensions → Apps Script**. A code editor opens in a new tab.
3. Delete everything in the editor. Paste the entire contents of `tools/apps_script/Code.gs`
   (on GitHub, open that file and click the "copy raw file" button).
4. Click the **Save** icon (💾). If it asks for a project name, type `Columbia Mouth log`.
5. Click **Deploy → New deployment**. Click the gear next to "Select type" and choose **Web app**.
   - Description: `field log`
   - Execute as: **Me**
   - Who has access: **Anyone** (people still need your secret key to add anything)
6. Click **Deploy**. Google asks you to **Authorize access**: pick your account. It will warn that the app
   "isn't verified". That's normal for a script you wrote yourself: click **Advanced →
   Go to Columbia Mouth log (unsafe) → Allow**.
7. Copy the **Web app URL** (ends in `/exec`).
8. On your phone, open the app → **Log** tab → **Log settings**: paste the URL, and type the key from the
   sheet's **Settings** tab (cell B1). Tap **Save & test connection**. It should say **Connected ✓**.

### If something goes wrong
- "wrong key": the key in the app doesn't match Settings!B1 in the sheet.
- "couldn't reach the sheet": no signal, or the URL is wrong (it must end in `/exec`).
- Entries "waiting to send" will keep retrying. Nothing is lost.
- If Claude updates `Code.gs` later: Apps Script → **Deploy → Manage deployments** → pencil icon →
  Version: **New version** → **Deploy**. The URL stays the same.
