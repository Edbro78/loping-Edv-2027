from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import math,os,subprocess,concurrent.futures as cf
def t(lon,lat,z):
    n=2**z; x=int((lon+180)/360*n); y=int((1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2*n); return x,y
jobs=[]
z=14; x0,y1=t(5.270,60.365,z); x1,y0=t(5.395,60.430,z)
for x in range(x0,x1+1):
  for y in range(y0,y1+1):
    jobs.append((f"https://tiles.openfreemap.org/planet/20261122_124456_pt/{z}/{x}/{y}.pbf",str(ROOT / 'data' / 'vt' / f'{x}_{y}.pbf')))
z=14; x0,y1=t(5.20,60.33,z); x1,y0=t(5.47,60.46,z)
for x in range(x0,x1+1):
  for y in range(y0,y1+1):
    jobs.append((f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",str(ROOT / 'data' / 'dem' / f'{x}_{y}.png')))
print(len(jobs))
def g(j):
    if os.path.exists(j[1]) and os.path.getsize(j[1])>0: return 0
    return subprocess.call(['curl','-s','-f','--retry','3','-m','60','-o',j[1],j[0]])
with cf.ThreadPoolExecutor(8) as ex: r=list(ex.map(g,jobs))
print('fail',sum(1 for x in r if x))
