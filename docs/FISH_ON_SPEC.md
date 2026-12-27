# ⚡ Fish on button: functional spec (agreed 2026-12-27)

Mockup: `docs/mockups/2026-12-27_fish_on_v1.jpg`. Lives on the map screen, lower left.

## 1. Single tap = "Fish on (me)"
- Instantly drops a 🐟 pin at the phone's GPS position and creates a log entry of type `fish_on`, result
  defaulted to **landed** (editable later). No questions asked: built for chaos.
- Saves the **full conditions snapshot** (section 4) at that moment and spot.
- Feedback: short vibration + toast "🐟 Fish on logged · 2:14 PM" with **UNDO** for 10 seconds (mis-taps).
- Entry is flagged **needs details** until edited.
- Works with no cell signal: saved on the phone first, sent to the Google Sheet when signal returns
  (same queue as today's field log).

## 2. Press and hold = quick menu
| Item | Entry type | Meaning |
|---|---|---|
| 🐟 Fish on (me) | `fish_on` | same as a single tap |
| 🎣 Fish on near me | `fish_near` | another boat hooked up close by |
| 🔥 The bite is on | `bite_on` | lots of fish being caught in this area |
| 📍 Add waypoint | `waypoint` | opens a note field |
Each one drops its own pin icon and saves the same full conditions snapshot.

## 3. Tap a pin → card → log entry page
Card: type, time, current / depth view / tide / water temp / salinity, "needs details" flag, **Add details ›**.
Log entry page fields:
- **Result:** Landed / Lost
- **Species:** Chinook / Coho / Steelhead / Other (text)
- **Kept / Released**, **Hatchery / Wild**
- **Troll direction:** Upriver / Downriver / Across. **Pre-filled from the GPS track** (heading over the last
  ~2 min vs the river's direction at that spot); Chris can override.
- **Time correction:** −15 min / −30 min / exact time. Re-pulls the conditions snapshot for the corrected time
  (forecast/model values for that hour; live readings nearest that time).
- **Location correction:** drag the pin on a small map. Re-pulls the location-based values (current, depth, salinity,
  temp at the new spot).
- **Gear depth** (actual downrigger/line depth, separate from the map's depth view), **lure/bait**, **notes**.
- Edits update the same entry (it gets an `id`); nothing is duplicated.

## 4. Conditions snapshot saved with EVERY entry (hidden from the normal log view)
Stored as JSON with the entry, for future predictions:
- **When / where:** UTC time, local time, GPS lat/lon + accuracy, speed & heading (from the GPS track),
  the map **depth view** selected at the time.
- **Current at the spot (model):** surface, the selected depth, bottom, and a top-to-bottom profile every 5 ft
  (speed, direction, along-channel ebb/flood); time until/since the last turn; distance to the turning line.
- **Water at the spot (model):** salinity and temperature at the same depths; charted depth + tide = depth now.
- **Measured water:** Mott Basin temp/salinity/turbidity, ocean buoy temps, river flow (now, net, vs normal).
- **Tide:** level at the 3 gauges, rising/falling, minutes since the last high/low, today's range, residual (surge).
- **Wind:** live at all river stations + forecast for the hour.
- **Weather:** temp, feels-like, humidity, dew point, barometer + 3 h/24 h trend, visibility, clouds, rain,
  conditions text.
- **Bar & sea:** Coast Guard status, bar forecast (next ebb), buoy wave height / swell / chop / period,
  river chop estimate (Low/Med/High), active alerts.
- **Sun & moon:** daylight or not, minutes from sunrise/sunset, moon phase and % lit, solunar period (if any).
- **UV**, plus the app version and the model run used (so later analysis knows what the app knew).

## 5. Logs tab
All entries newest first, icon per type, short summary, **needs details** flag. Tap → the entry page.
Filters later (species, date, type).

## Build notes
- Storage = the existing Google Sheet via Apps Script. Needs a **Code.gs update** so entries have an `id` and can be
  **updated** (not only appended); Chris redeploys it (Manage deployments → New version).
- Snapshot pulls from data the app already has loaded, plus the depth file at the GPS cell. If a source is missing,
  the snapshot says so (null + reason) instead of failing.
- GPS track: keep the last ~10 minutes of positions in memory while the app is open (no tracking history saved
  unless Chris turns that on later).
