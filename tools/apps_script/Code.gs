/**
 * Columbia Mouth field log: Google Apps Script web app attached to the
 * "Columbia Mouth field log" Google Sheet (Chris's Drive).
 *
 * Two kinds of requests, both protected by the secret key in Settings!B1 (never in the public repo):
 *   1. OLD app (web/index.html, Log tab): POST {key, entry} → appends a row to the "Log" tab. Unchanged.
 *   2. NEW app (web/app/, ⚡ Fish on): POST {key, action:"add"|"update", entry} → the "Catches" tab.
 *      Every catch/waypoint has an `id` made by the phone, so it can be edited later, and a re-sent
 *      entry (phone retried after losing signal) is never added twice.
 * GET ?key=...&n=20 → last Log rows (old app). GET ?key=...&tab=catches&n=50 → last catches (new app).
 *
 * Install / update (see docs/CHRIS_GUIDE.md):
 *   Sheet → Extensions → Apps Script → replace everything with this file → Save →
 *   Deploy → Manage deployments → edit (pencil) → Version: New version → Deploy. The URL stays the same.
 * "Anyone" access means anyone with the URL can reach the script, but without the key every request is rejected.
 */

const LOG_SHEET = "Log";
const CATCH_SHEET = "Catches";
const SETTINGS_SHEET = "Settings";
const KEY_CELL = "B1";
// Old app: column order must match the Log tab's header row (A..P).
const COLUMNS = ["logged_at", "lat", "lon", "gps_accuracy_m", "wind_felt_kt", "wind_from", "chop",
                 "chinook_kept", "chinook_released", "coho_kept", "coho_released", "other_catch",
                 "notes", "app_snapshot", "app_version"];              // P = received_at (set here)

// New app: Catches tab columns (A..T). The header row is created automatically the first time.
const CATCH_COLUMNS = ["id", "type", "local_time", "event_utc", "lat", "lon", "gps_accuracy_m",
                       "result", "species", "kept", "origin", "troll_direction", "gear_depth_ft", "lure",
                       "notes", "needs_details", "snapshot_json", "app_version", "created_utc", "updated_utc"];
const CATCH_HEADERS = ["ID", "Type", "Time (Pacific)", "Time (UTC)", "Latitude", "Longitude", "GPS accuracy (m)",
                       "Result", "Species", "Kept", "Hatchery / wild", "Troll direction", "Gear depth (ft)", "Lure / bait",
                       "Notes", "Needs details", "Conditions snapshot (JSON)", "App version", "Created (UTC)", "Updated (UTC)"];
const SNAPSHOT_MAX = 49000;            // a Google Sheets cell holds at most 50,000 characters

function json_(obj) {
  // ContentService responses can be read by the web app from any origin.
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function keyOk_(key) {
  const expected = String(SpreadsheetApp.getActive().getSheetByName(SETTINGS_SHEET).getRange(KEY_CELL).getValue()).trim();
  return expected.length >= 16 && String(key || "") === expected;      // refuse if the key cell was emptied
}

function safe_(v) {
  // Stop text from being treated as a formula (a value starting with = + - @ could run in the sheet).
  if (typeof v === "string" && /^[=+\-@]/.test(v)) return "'" + v;
  return v === undefined || v === null ? "" : v;
}

/* The Catches tab, created with a frozen, bold header row if it doesn't exist yet. */
function catchSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(CATCH_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CATCH_SHEET);
    sh.getRange(1, 1, 1, CATCH_HEADERS.length).setValues([CATCH_HEADERS])
      .setFontWeight("bold").setBackground("#0b1620").setFontColor("#ffffff");
    sh.setFrozenRows(1);
  }
  return sh;
}

/* Row number (2+) of a catch id in column A, or 0 if not found. */
function findRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2 || !id) return 0;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = ids.length - 1; i >= 0; i--) if (String(ids[i][0]) === String(id)) return i + 2;   // newest first
  return 0;
}

/* Value for one Catches cell: the snapshot is stored as JSON text (trimmed if it would overflow the cell). */
function catchCell_(col, v) {
  if (col === "snapshot_json" && v && typeof v === "object") {
    let s = JSON.stringify(v);
    if (s.length > SNAPSHOT_MAX) s = JSON.stringify({ truncated: true, note: "snapshot too large for one cell", head: s.slice(0, SNAPSHOT_MAX - 200) });
    return s;
  }
  if (typeof v === "boolean") return v ? "yes" : "no";
  return safe_(v);
}

function addCatch_(entry) {
  const sh = catchSheet_();
  if (!entry.id) return { ok: false, error: "missing id" };
  const existing = findRow_(sh, entry.id);
  if (existing) return { ok: true, row: existing, duplicate: true };     // phone re-sent it: already saved
  const now = new Date().toISOString();
  entry.created_utc = now; entry.updated_utc = now;
  sh.appendRow(CATCH_COLUMNS.map(function (c) { return catchCell_(c, entry[c]); }));
  return { ok: true, row: sh.getLastRow() };
}

function updateCatch_(entry) {
  const sh = catchSheet_();
  const row = findRow_(sh, entry.id);
  if (!row) return { ok: false, error: "id not found" };
  entry.updated_utc = new Date().toISOString();
  CATCH_COLUMNS.forEach(function (c, i) {
    if (c === "id" || c === "created_utc") return;                         // never change these
    if (Object.prototype.hasOwnProperty.call(entry, c)) sh.getRange(row, i + 1).setValue(catchCell_(c, entry[c]));
  });
  return { ok: true, row: row };
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);            // apps send text/plain JSON (avoids browser preflight)
  } catch (err) {
    return json_({ ok: false, error: "bad JSON" });
  }
  if (!keyOk_(body.key)) return json_({ ok: false, error: "wrong key" });

  const lock = LockService.getScriptLock();            // two requests at once must not overwrite each other
  lock.waitLock(10000);
  try {
    // ----- new app -----
    if (body.action === "add") return json_(addCatch_(body.entry || {}));
    if (body.action === "update") return json_(updateCatch_(body.entry || {}));

    // ----- old app (no action): append to the Log tab, exactly as before -----
    const entry = body.entry || {};
    const row = COLUMNS.map(function (c) {
      const v = entry[c];
      return safe_(c === "app_snapshot" && typeof v === "object" ? JSON.stringify(v) : v);
    });
    row.push(new Date().toISOString());                // P: when the sheet received it
    const sheet = SpreadsheetApp.getActive().getSheetByName(LOG_SHEET);
    sheet.appendRow(row);
    return json_({ ok: true, row: sheet.getLastRow() });
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  if (!keyOk_(e.parameter.key)) return json_({ ok: false, error: "wrong key" });
  const n = Math.min(200, Math.max(1, Number(e.parameter.n) || 20));

  if (e.parameter.tab === "catches") {
    // New app: last n catches, newest first, WITHOUT the big snapshot column.
    const sh = catchSheet_();
    const last = sh.getLastRow();
    if (last < 2) return json_({ ok: true, entries: [] });
    const first = Math.max(2, last - n + 1);
    const values = sh.getRange(first, 1, last - first + 1, CATCH_COLUMNS.length).getValues();
    const entries = values.reverse().map(function (r) {
      const o = {};
      CATCH_COLUMNS.forEach(function (c, i) { if (c !== "snapshot_json") o[c] = r[i] instanceof Date ? r[i].toISOString() : r[i]; });
      return o;
    });
    return json_({ ok: true, entries: entries });
  }

  // Old app: last n Log rows (without the snapshot column), newest first.
  const sheet = SpreadsheetApp.getActive().getSheetByName(LOG_SHEET);
  const last = sheet.getLastRow();
  if (last < 2) return json_({ ok: true, entries: [] });
  const first = Math.max(2, last - n + 1);
  const values = sheet.getRange(first, 1, last - first + 1, 13).getDisplayValues();   // A..M
  const entries = values.reverse().map(function (r) {
    const o = {};
    COLUMNS.slice(0, 13).forEach(function (c, i) { o[c] = r[i]; });
    return o;
  });
  return json_({ ok: true, entries: entries });
}
