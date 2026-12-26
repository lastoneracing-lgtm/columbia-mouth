"""Source: sun and moon times + moon phase for the next 8 days (calculated, no internet needed).

Calculated with the `ephem` astronomy library (the standard PyEphem; accurate to well under a
minute for rise/set times) for a point off Hammond. Per Pacific-time day:
  - first light (civil dawn), sunrise, sunset, last light (civil dusk)
  - moonrise, moonset, moon overhead (upper transit) and underfoot (lower transit)
  - moon phase name, % lit, and whether the moon is growing (waxing) or shrinking (waning)
  - "solunar" periods: major = moon overhead/underfoot ± 1 h, minor = moonrise/moonset ± 30 min.
    These are fishing folklore (John Alden Knight's tables, 1926). Not proven science, but many
    anglers like to see them, so they're labeled that way in the app.
Also the next new and full moon. Those bring the biggest tides ("spring tides"), which is the
part of the moon story that unarguably matters here.

Output shape: docs/SOURCES.md → `sun_moon`.
"""

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import ephem

from pipeline.core.envelope import utc_iso

SOURCE_ID = "sun_moon"
NAME = "Sun & moon (calculated)"
SCHEMA_VERSION = 1
MAX_AGE_MINUTES = 26 * 60     # recalculated every run; only old if the whole pipeline stopped

LAT, LON = "46.22", "-123.95"  # off Hammond (strings: ephem reads them as degrees)
PACIFIC = ZoneInfo("America/Los_Angeles")
DAYS = 8


def _dt(e) -> datetime:
    """ephem date → timezone-aware UTC datetime."""
    return e.datetime().replace(tzinfo=timezone.utc)


def _obs(start: datetime, horizon="-0:34") -> ephem.Observer:
    """An observer off Hammond. horizon −0:34 = standard refraction for rise/set times."""
    o = ephem.Observer()
    o.lat, o.lon, o.elevation = LAT, LON, 0
    o.pressure = 0                    # we set refraction via the horizon instead
    o.horizon = horizon
    o.date = ephem.Date(start)
    return o


def _events(body_fn, start: datetime, end: datetime, method: str, horizon="-0:34", use_center=False):
    """All times in [start, end) of one event type (e.g. next_rising) for a sun/moon."""
    out, t = [], start
    while True:
        o = _obs(t, horizon)
        try:
            if method in ("next_rising", "next_setting"):
                e = getattr(o, method)(body_fn(), use_center=use_center)
            else:
                e = getattr(o, method)(body_fn())
        except (ephem.AlwaysUpError, ephem.NeverUpError):
            break
        when = _dt(e)
        if when >= end:
            break
        out.append(when)
        t = when + timedelta(minutes=1)
    return out


def phase_name(pct_lit: float, waxing: bool) -> str:
    """The usual 8 phase names from % lit and direction."""
    if pct_lit < 2:
        return "New moon"
    if pct_lit > 98:
        return "Full moon"
    if 45 <= pct_lit <= 55:
        return "First quarter" if waxing else "Last quarter"
    if pct_lit < 45:
        return "Waxing crescent" if waxing else "Waning crescent"
    return "Waxing gibbous" if waxing else "Waning gibbous"


def build(now: datetime) -> tuple[dict, str]:
    today = now.astimezone(PACIFIC).date()
    days = []
    for i in range(DAYS):
        d = today + timedelta(days=i)
        start = datetime(d.year, d.month, d.day, tzinfo=PACIFIC).astimezone(timezone.utc)
        end = start + timedelta(days=1)
        first = lambda xs: utc_iso(xs[0]) if xs else None
        sunrise = _events(ephem.Sun, start, end, "next_rising")
        sunset = _events(ephem.Sun, start, end, "next_setting")
        dawn = _events(ephem.Sun, start, end, "next_rising", horizon="-6", use_center=True)    # civil twilight
        dusk = _events(ephem.Sun, start, end, "next_setting", horizon="-6", use_center=True)
        mrise = _events(ephem.Moon, start, end, "next_rising")
        mset = _events(ephem.Moon, start, end, "next_setting")
        over = _events(ephem.Moon, start, end, "next_transit")
        under = _events(ephem.Moon, start, end, "next_antitransit")

        noon = start + timedelta(hours=12)                         # phase at local noon
        m = ephem.Moon(ephem.Date(noon))
        pct = float(m.phase)                                       # % of the disk lit
        m_next = ephem.Moon(ephem.Date(noon + timedelta(hours=6)))
        waxing = float(m_next.phase) > pct

        solunar = sorted(
            [{"kind": "major", "start": utc_iso(t - timedelta(hours=1)), "end": utc_iso(t + timedelta(hours=1)),
              "why": "moon overhead"} for t in over] +
            [{"kind": "major", "start": utc_iso(t - timedelta(hours=1)), "end": utc_iso(t + timedelta(hours=1)),
              "why": "moon underfoot"} for t in under] +
            [{"kind": "minor", "start": utc_iso(t - timedelta(minutes=30)), "end": utc_iso(t + timedelta(minutes=30)),
              "why": "moonrise"} for t in mrise] +
            [{"kind": "minor", "start": utc_iso(t - timedelta(minutes=30)), "end": utc_iso(t + timedelta(minutes=30)),
              "why": "moonset"} for t in mset],
            key=lambda x: x["start"])

        days.append({
            "date": d.isoformat(),                                 # Pacific calendar date
            "first_light": first(dawn), "sunrise": first(sunrise), "sunset": first(sunset), "last_light": first(dusk),
            "moonrise": first(mrise), "moonset": first(mset),
            "moon_overhead": first(over), "moon_underfoot": first(under),
            "moon_pct_lit": round(pct), "moon_waxing": waxing, "moon_phase": phase_name(pct, waxing),
            "solunar": solunar,
        })

    e_now = ephem.Date(now)
    data = {
        "lat": float(LAT), "lon": float(LON), "days": days,
        "next_new_moon": utc_iso(_dt(ephem.next_new_moon(e_now))),
        "next_full_moon": utc_iso(_dt(ephem.next_full_moon(e_now))),
        "next_first_quarter": utc_iso(_dt(ephem.next_first_quarter_moon(e_now))),
        "next_last_quarter": utc_iso(_dt(ephem.next_last_quarter_moon(e_now))),
    }
    return data, ""
