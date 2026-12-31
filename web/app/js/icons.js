/* Line icons used across the app (added 2026-12-31). Chris asked for fewer "cartoony" emoji and more simple
   symbols, so you can tell what you're looking at without reading the heading.

   Every icon is drawn on a 24 x 24 grid as SVG path data. `icon(name, size, color)` returns an <svg> for HTML;
   map.js draws the pin symbols on the map canvas from the same path data (Path2D).
   Style: 1.8 px round-cap strokes; a few shapes are filled (marked "fill" below). */

const ICONS = {
  // ---- section headers (Conditions tab) ----
  weather: { d: "M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 1 0 0-5.6z M8 1.8v1.2 M2.4 8H1.2 M3.9 3.9l.9.9 M12.1 3.9l-.9.9 M7 19h10a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.6 1.4A2.8 2.8 0 0 0 7 19z" },
  wind:    { d: "M3 8h10a2.5 2.5 0 1 0-2.5-2.5 M3 12h15a2.5 2.5 0 1 1-2.5 2.5 M3 16h8" },
  sea:     { d: "M2 15c2.2 0 2.2-2 4.4-2s2.2 2 4.4 2 2.2-2 4.4-2 2.2 2 4.4 2 M2 19.5c2.2 0 2.2-2 4.4-2s2.2 2 4.4 2 2.2-2 4.4-2 2.2 2 4.4 2 M8 11c0-4 3-7 7-7-2 1.5-2.5 3.5-1.5 5.5" },
  tide:    { d: "M6 3v9 M3.5 5.5 6 3l2.5 2.5 M18 12V3 M15.5 9.5 18 12l2.5-2.5 M2 17c2.2 0 2.2-1.6 4.4-1.6s2.2 1.6 4.4 1.6 2.2-1.6 4.4-1.6 2.2 1.6 4.4 1.6 M2 21h20" },
  water:   { d: "M9 14.5V4a2 2 0 0 1 4 0v10.5a3.5 3.5 0 1 1-4 0z M11 9v7 M18.5 6.5c1.4 1.9 2.2 3.2 2.2 4.3a2.2 2.2 0 0 1-4.4 0c0-1.1.8-2.4 2.2-4.3z" },
  fishSolid: { d: "M2.5 12c3.5-4.2 9-5.2 13.5-2.6L20.5 6l-.6 6 .6 6-4.5-3.4C11.5 17.2 6 16.2 2.5 12z", fill: true },
  data:    { d: "M4 20v-4 M9 20v-8 M14 20v-12 M19 20V4" },
  plan:    { d: "M4 5h16v15H4z M4 9h16 M8 3v4 M16 3v4 M8 13h3 M8 16h6" },
  // ---- gauge rows (Bar & sea) ----
  barGate: { d: "M3 20h18 M7 20V9l5-5 5 5v11 M10 20v-5h4v5" },
  swell:   { d: "M2 14c3 0 3-3 6-3s3 3 6 3 3-3 6-3 M2 19c3 0 3-3 6-3s3 3 6 3 3-3 6-3" },
  chop:    { d: "M2 9c2 0 2-1.5 4-1.5S8 9 10 9s2-1.5 4-1.5S16 9 18 9s2-1.5 4-1.5 M2 14c2 0 2-1.5 4-1.5S8 14 10 14s2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 4-1.5 M5 19h14" },
  restricted: { d: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M5.6 5.6l12.8 12.8" },     // circle with a slash
  // ---- log pins (map + hold menu) ----
  fish_on:   { d: "M2.5 12c3.5-4.2 9-5.2 13.5-2.6L20.5 6l-.6 6 .6 6-4.5-3.4C11.5 17.2 6 16.2 2.5 12z", fill: true },
  fish_near: { d: "M4 13.4c2.7-3.3 7-4 10.5-2L18 8.7l-.5 4.7.5 4.7-3.5-2.7C11 17.4 6.7 16.7 4 13.4z M15.5 2.5a6 6 0 0 1 6 6 M15.5 5.6a3 3 0 0 1 2.9 2.9" },
  bite_on:   { d: "M3 7c2-2.3 5-2.8 7.4-1.4L13 3.7l-.3 3.3.3 3.3-2.6-1.9C8 9.8 5 9.3 3 7z M10 13c2-2.3 5-2.8 7.4-1.4L20 9.7l-.3 3.3.3 3.3-2.6-1.9C15 15.8 12 15.3 10 13z M3 18.5c2-2.3 5-2.8 7.4-1.4l2.6-1.9-.3 3.3.3 3.3-2.6-1.9C8 21.3 5 20.8 3 18.5z", fill: true },
  waypoint:  { d: "M12 21.5C7 15.8 5 12.4 5 9.4a7 7 0 0 1 14 0c0 3-2 6.4-7 12.1z M12 7.4a2 2 0 1 0 0 4 2 2 0 1 0 0-4z" },
  // ---- map types ----
  current: { d: "M3 8h14 M14 5l3 3-3 3 M21 16H7 M10 13l-3 3 3 3" },
  salt:    { d: "M12 3.5c3 4 5 6.8 5 9.3a5 5 0 0 1-10 0c0-2.5 2-5.3 5-9.3z M10 14.5c.6.8 1.3 1.2 2 1.2 1.2 0 2-.8 2-1.7 0-2-4-1.3-4-3.3 0-.9.8-1.7 2-1.7.7 0 1.4.4 2 1.2" },
  temp:    { d: "M10 14.5V4a2 2 0 0 1 4 0v10.5a3.5 3.5 0 1 1-4 0z M12 9v7" },
  depth:   { d: "M3 6h18 M6 6v12 M6 18h4 M6 14h2.5 M6 10h2.5 M14 9v9 M11.5 15.5 14 18l2.5-2.5" },
  // ---- weather (hourly strip, 5-day list, plan grid) ----
  sun:     { d: "M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 1 0 0-9z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4" },
  moon:    { d: "M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" },
  partly:  { d: "M8 4.2a3 3 0 1 0 0 6 3 3 0 1 0 0-6z M8 1v1 M2 7.2h1 M3.6 2.8l.7.7 M12.4 2.8l-.7.7 M7.5 20h9.5a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.6 1.4 2.8 2.8 0 0 0 .1 5.6z" },
  partlyNight: { d: "M13 7.5A4.5 4.5 0 0 1 7 2.5a4.5 4.5 0 1 0 6 5z M7.5 20h9.5a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.6 1.4 2.8 2.8 0 0 0 .1 5.6z" },
  cloud:   { d: "M6.5 18.5h11a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6 3.2 3.2 0 0 0-.4 6.4z" },
  rain:    { d: "M6.5 14.5h11a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6 3.2 3.2 0 0 0-.4 6.4z M8.5 17.5l-1 3 M12.5 17.5l-1 3 M16.5 17.5l-1 3" },
  showers: { d: "M7 4.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 1 0 0-5.2z M7 1.4v1 M2 7h1 M3.4 3.4l.7.7 M8 15h9a3 3 0 0 0 0-6 4.5 4.5 0 0 0-8.6 1.2A2.4 2.4 0 0 0 8 15z M10 18l-1 2.5 M13.5 18l-1 2.5 M17 18l-1 2.5" },
  thunder: { d: "M6.5 14.5h11a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6 3.2 3.2 0 0 0-.4 6.4z M12.5 15l-2 3.5h3l-2 3.5" },
  snow:    { d: "M6.5 14.5h11a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6 3.2 3.2 0 0 0-.4 6.4z M8 18.5h.01 M12 20h.01 M16 18.5h.01 M10 21.5h.01 M14 21.5h.01" },
  fog:     { d: "M6.5 12.5h11a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6 3.2 3.2 0 0 0-.4 6.4z M4 16h16 M6 19.5h12" },
};

/* <svg> markup for an icon. size in px; color any CSS colour ("currentColor" = the text colour around it). */
function icon(name, size = 20, color = "currentColor") {
  const I = ICONS[name]; if (!I) return "";
  const paint = I.fill ? `fill="${color}" stroke="none"` : `fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`;
  return `<svg class="icn" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path d="${I.d}" ${paint}/></svg>`;
}

/* Which weather icon fits a forecast phrase (same rules as the old emoji picker in core.js). */
function wxKind(text, sky, day = true) {
  const t = (text || "").toLowerCase();
  if (t.includes("thunder")) return "thunder";
  if (t.includes("snow")) return "snow";
  if (t.includes("shower")) return day ? "showers" : "rain";
  if (t.includes("rain") || t.includes("drizzle")) return "rain";
  if (t.includes("fog") || t.includes("mist")) return "fog";
  if (t.includes("overcast") || (t.includes("cloudy") && !t.includes("partly") && !t.includes("mostly sunny"))) return "cloud";
  if (t.includes("partly") || t.includes("mostly sunny") || t.includes("few clouds")) return day ? "partly" : "partlyNight";
  if (t.includes("sunny") || t.includes("clear") || t.includes("fair")) return day ? "sun" : "moon";
  if (sky == null) return null;
  return sky < 25 ? (day ? "sun" : "moon") : sky < 60 ? (day ? "partly" : "partlyNight") : "cloud";
}
function wxIcon(text, sky, day = true, size = 26) { const k = wxKind(text, sky, day); return k ? icon(k, size) : ""; }
