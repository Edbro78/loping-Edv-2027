#!/usr/bin/env bash
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/scripts"
python3 -I gpx_route.py >/dev/null; python3 -I carsnap.py 3064 >/dev/null
python3 -I reroute.py 2>&1 | grep -E "points|sidewalk"; python3 -I fixstep.py; python3 -I fixturn.py; python3 -I fixcar.py
