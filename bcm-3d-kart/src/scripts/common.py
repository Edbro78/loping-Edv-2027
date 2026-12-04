import math, pickle
from pathlib import Path

# bcm-3d-kart/src — resolved from this file's location (works on Windows/macOS/Linux)
ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
SCRIPTS = ROOT / 'scripts'

LON0, LAT0 = 5.3235, 60.3974
KX = 111320*math.cos(math.radians(LAT0)); KY = 110574.0
def ll2xy(lon,lat): return ((lon-LON0)*KX, (lat-LAT0)*KY)
def xy2ll(x,y): return (x/KX+LON0, y/KY+LAT0)
def load(): return pickle.load(open(DATA / 'osm.pkl', 'rb'))
