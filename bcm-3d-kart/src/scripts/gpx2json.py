# GPX -> data/gpx_raw.json ([lon, lat, ele] per track point). Usage: python3 gpx2json.py ../gpx/BCM-2025.gpx
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys, json, xml.etree.ElementTree as ET
ns = {'g': 'http://www.topografix.com/GPX/1/1'}
pts = []
for p in ET.parse(sys.argv[1]).getroot().iterfind('.//g:trkpt', ns):
    e = p.find('g:ele', ns)
    pts.append([float(p.get('lon')), float(p.get('lat')), float(e.text) if e is not None else 0.0])
json.dump(pts, open(ROOT / 'data' / 'gpx_raw.json', 'w')); print(len(pts), 'points')
