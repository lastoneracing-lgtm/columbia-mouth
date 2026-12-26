"""Registry of active data sources.

To add a source: write pipeline/sources/<name>.py following the same pattern as
the others (SOURCE_ID, NAME, SCHEMA_VERSION, MAX_AGE_MINUTES, build(now)),
add it to SOURCES below, add fixtures + tests, and document it in docs/SOURCES.md.
To temporarily disable a broken source, just remove it from this list.
"""

from pipeline.sources import (
    bar_forecast_nws,
    bar_status_uscg,
    currents_depth_sscofs,
    currents_sscofs,
    fish_bonneville_dart,
    fish_buoy10_odfw,
    flow_bonneville,
    flow_port_westward,
    tides_astoria,
    tides_cape_disappointment,
    sun_moon,
    tides_hammond,
    uv_epa,
    water_temp_mott_basin,
    waves_buoys,
    weather_forecast_nws,
    weather_now_kast,
    wind_forecast_nws,
    wind_live,
)

# run.py processes these in order. Each one is isolated: one failing never
# stops the others. Order here is also the order on the status page.
SOURCES = [
    tides_astoria,
    tides_cape_disappointment,
    tides_hammond,
    flow_port_westward,
    flow_bonneville,
    wind_live,
    wind_forecast_nws,
    weather_now_kast,
    weather_forecast_nws,
    uv_epa,
    sun_moon,
    bar_status_uscg,
    bar_forecast_nws,
    waves_buoys,
    water_temp_mott_basin,
    currents_sscofs,
    currents_depth_sscofs,   # after the surface map so a slow/failed read can't delay it
    fish_buoy10_odfw,
    fish_bonneville_dart,
]
