/**
 * Columbia Mouth field log: Google Apps Script web app attached to the
 * "Columbia Mouth field log" Google Sheet (Chris's Drive).
 *
 * The phone app POSTs one JSON entry per log; this script checks the secret
 * key (stored in the sheet's Settings!B1, never in the public repo) and appends a
 * row to the Log tab. GET with the key returns the most recent entries so the app
 * can show them.
 *
 * Install (one time, see docs/CHRIS_GUIDE.md):
 *   Sheet → Extensions → Apps Script → replace everything with this file → Save →
 *   Deploy → New deployment → type "Web app" → Execute as: Me →
 *   Who has access: Anyone → Deploy → authorize → copy the Web app URL into the app.
 * "Anyone" means anyone with the URL can reach the script, but without the key
 * every request is rejected.
 *
 * After editing this file: Deploy → Manage deployments → edit (pencil) →
 * Version: New version → Deploy. The URL stays the same.
 */

const LOG_SHEET = "Log";
const SETTINGS_SHEET = "Settings";
const KEY_CELL = "B1";
// Column order must match the Log tab's header row (A..P).
const COLUMNS = ["logged_at", "lat", "lon", "gps_accuracy_m", "wind_felt_kt", "wind_from", "chop",
                 "chinook_kept", "chinook_released", "coho_kept", "coho_released", "other_catch",
                 "notes", "app_snapshot", "app_version"];              // P = received_at (set here)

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

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);            // app sends text/plain JSON (avoids browser preflight)
  } catch (err) {
    return json_({ ok: false, error: "bad JSON" });
  }
  if (!keyOk_(body.key)) return json_({ ok: false, error: "wrong key" });

  const entry = body.entry || {};
  const row = COLUMNS.map(function (c) {
    const v = entry[c];
    return safe_(c === "app_snapshot" && typeof v === "object" ? JSON.stringify(v) : v);
  });
  row.push(new Date().toISOString());                  // P: when the sheet received it

  const lock = LockService.getScriptLock();            // two entries at once must not overwrite each other
  lock.waitLock(10000);
  try {
    const sheet = SpreadsheetApp.getActive().getSheetByName(LOG_SHEET);
    sheet.appendRow(row);
    return json_({ ok: true, row: sheet.getLastRow() });
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  // ?key=...&n=20 → last n entries (without the big snapshot column), newest first.
  if (!keyOk_(e.parameter.key)) return json_({ ok: false, error: "wrong key" });
  const n = Math.min(100, Math.max(1, Number(e.parameter.n) || 20));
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
