"""Registry of active data sources.

To add a source: write pipeline/sources/<name>.py following the same pattern as
tides_astoria.py (SOURCE_ID, NAME, SCHEMA_VERSION, MAX_AGE_MINUTES, build(now)),
add it to SOURCES below, add fixtures + tests, and document it in docs/SOURCES.md.
To temporarily disable a broken source, just remove it from this list.
"""

from pipeline.sources import tides_astoria

# run.py processes these in order. Each one is isolated: one failing never
# stops the others.
SOURCES = [
    tides_astoria,
]
