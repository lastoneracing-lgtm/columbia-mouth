"""One-off helper: list every Synoptic weather station with wind sensors near the mouth.

Not part of the regular pipeline. Run manually from GitHub (Actions tab →
"Probe Synoptic stations" → Run workflow) to discover which wind stations exist
between Buoy 10 and Tongue Point, and whether our free token can read them.

Needs the SYNOPTIC_TOKEN environment variable (a GitHub secret). The token is
never printed: errors are reported without the request URL, which contains it.
"""

import os
import sys

import requests

# Bounding box: west, south, east, north (longitude/latitude). Covers the ocean
# side of the jetties east to Tongue Point, plus Ilwaco/Chinook/Hammond/Warrenton.
BBOX = "-124.12,46.12,-123.72,46.34"
API = "https://api.synopticdata.com/v2"


def call(endpoint: str, **params) -> dict:
    params["token"] = os.environ["SYNOPTIC_TOKEN"]
    try:
        r = requests.get(f"{API}/{endpoint}", params=params, timeout=30)
        return r.json()
    except Exception as exc:                      # never echo the URL (it holds the token)
        return {"SUMMARY": {"RESPONSE_MESSAGE": f"request failed: {type(exc).__name__}"}}


def main() -> int:
    if not os.environ.get("SYNOPTIC_TOKEN"):
        print("SYNOPTIC_TOKEN secret is not set")
        return 1

    # Latest wind observation (within the last 3 hours) for every station in the box.
    d = call("stations/latest", bbox=BBOX, vars="wind_speed,wind_gust,wind_direction",
             within=180, units="english,speed|kts", obtimezone="utc")
    summ = d.get("SUMMARY", {})
    print("API response:", summ.get("RESPONSE_CODE"), summ.get("RESPONSE_MESSAGE"))
    stations = d.get("STATION", []) or []
    print(f"{len(stations)} stations reporting wind in the last 3 h\n")
    for s in sorted(stations, key=lambda s: float(s.get("LONGITUDE", 0))):   # west → east
        obs = s.get("OBSERVATIONS", {})
        spd = obs.get("wind_speed_value_1", {})
        gst = obs.get("wind_gust_value_1", {})
        drn = obs.get("wind_direction_value_1", {})
        print(f"{s.get('STID'):<10} {s.get('NAME','')[:40]:<40} net={s.get('MNET_ID'):<4} "
              f"lat={s.get('LATITUDE')} lon={s.get('LONGITUDE')} elev={s.get('ELEVATION')}ft")
        print(f"           wind {spd.get('value')} kt gust {gst.get('value')} dir {drn.get('value')}  "
              f"at {spd.get('date_time')}")

    # Also list stations that HAVE wind sensors but haven't reported recently (might be down).
    m = call("stations/metadata", bbox=BBOX, vars="wind_speed", complete=1)
    reporting = {s.get("STID") for s in stations}
    quiet = [s for s in (m.get("STATION") or []) if s.get("STID") not in reporting]
    print(f"\n{len(quiet)} more stations with wind sensors that did NOT report in 3 h:")
    for s in quiet:
        per = s.get("PERIOD_OF_RECORD", {})
        print(f"  {s.get('STID'):<10} {s.get('NAME','')[:40]:<40} status={s.get('STATUS')} "
              f"last={per.get('end')} net={s.get('MNET_ID')}")
    # Details for the shortlisted stations: network name, sensor height, report spacing.
    shortlist = "82SW1,3CLO3,ODT76,ASTO3,KAST"
    nets = {str(n.get("ID")): f"{n.get('SHORTNAME')} – {n.get('LONGNAME')}"
            for n in (call("networks").get("MNET") or [])}
    meta = call("stations/metadata", stid=shortlist, sensorvars=1, complete=1)
    print("\nShortlist details:")
    for s in meta.get("STATION") or []:
        print(f"  {s.get('STID')}: {s.get('NAME')} | network: {nets.get(str(s.get('MNET_ID')), s.get('MNET_ID'))}")
        for name, sensors in (s.get("SENSOR_VARIABLES") or {}).items():
            if name.startswith("wind"):
                for key, info in sensors.items():
                    print(f"      {key}: height={info.get('position')} period={info.get('PERIOD_OF_RECORD')}")
    ts = call("stations/timeseries", stid=shortlist, recent=360,      # last 6 hours
              vars="wind_speed,wind_gust,wind_direction", units="english,speed|kts", obtimezone="utc")
    print("\nResponse:", ts.get("SUMMARY", {}).get("RESPONSE_MESSAGE"))
    for s in ts.get("STATION") or []:
        times = (s.get("OBSERVATIONS") or {}).get("date_time", [])
        spd = (s.get("OBSERVATIONS") or {}).get("wind_speed_set_1", [])
        print(f"  {s.get('STID')}: {len(times)} obs in 6 h; last 4 times {times[-4:]}; speeds {spd[-4:]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
