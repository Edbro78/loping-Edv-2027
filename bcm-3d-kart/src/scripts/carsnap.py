from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys, json, math; sys.path.insert(0, str(ROOT / 'scripts'))
from common import *
import numpy as np
from scipy.spatial import cKDTree
d=load()
raw=json.load(open(ROOT / 'data' / 'gpx_raw.json')); G=np.array([ll2xy(p[0],p[1]) for p in raw])
cum=np.r_[0,np.cumsum(np.hypot(*np.diff(G,axis=0).T))]
CUT=float(sys.argv[1]) if len(sys.argv)>1 else 3064.0
CAR={'motorway','trunk','primary','secondary','tertiary','minor','service'}
P=[];DIR=[]
for p,g,t,i in d['transportation']:
    if g[0]!='MultiLineString' or p.get('class') not in CAR or p.get('brunnel')=='tunnel': continue
    for L in g[1]:
        xy=[ll2xy(*c) for c in L]
        for a,b in zip(xy,xy[1:]):
            l=math.dist(a,b)
            if l<0.2: continue
            n=max(1,int(l/0.25)); ux,uy=(b[0]-a[0])/l,(b[1]-a[1])/l
            for k in range(n+1): P.append((a[0]+(b[0]-a[0])*k/n,a[1]+(b[1]-a[1])*k/n)); DIR.append((ux,uy))
P=np.array(P); DIR=np.array(DIR); T=cKDTree(P)
names_=json.load(open(ROOT / 'data' / 'route_names.json')); N=len(G); out=G.copy(); snapped=0; dev=[]
for i in range(N):
    if 16200 < cum[i] < 17950: continue
    if names_[i] == 'Haugeveien': continue   # course runs on the sidewalk here   # container port (Dokkeskjærskaien): the course really runs through the port – keep the GPX
    lim=25 if (cum[i]<=CUT or cum[i]>=20200) else 10
    a=G[max(0,i-4)]; b=G[min(N-1,i+4)]; v=b-a; l=np.hypot(*v) or 1; v=v/l
    dd,ii=T.query(G[i],k=60,distance_upper_bound=lim)
    for dk,ik in zip(dd,ii):
        if not np.isfinite(dk): break
        if abs(v@DIR[ik])>0.75: out[i]=P[ik]; snapped+=1; dev.append(dk); break
# smooth only the snapped part (keeps corners rounded, removes 0.25 m steps)
iC=N; S=out.copy()
for _ in range(3):
    T2=S.copy()
    for i in range(2,min(iC,N-2)): T2[i]=(S[i-2]+S[i-1]*2+S[i]*3+S[i+1]*2+S[i+2])/9
    S=T2
# blend over 40 m after the cut back into the GPX so there is no jump

# ---- never through a building: points inside a footprint go to the nearest walkable centreline outside buildings
from shapely.geometry import Polygon, Point
from shapely.strtree import STRtree
polys=[]
for p,g,t,i in d['building']:
    if float(p.get('render_height',5) or 5)<3 or float(p.get('render_min_height',0) or 0)>2.5: continue   # skip arcades/passages over the street
    for rings in g[1]:
        try: P=Polygon([ll2xy(*c) for c in rings[0]]).buffer(-0.3)
        except Exception: continue
        if not P.is_empty and P.area>8: polys.append(P)
bt=STRtree(polys)
W=[];
for p,g,t,i in d['transportation']:
    if g[0]!='MultiLineString' or p.get('brunnel')=='tunnel' or p.get('class') in ('rail','transit','ferry'): continue
    for L in g[1]:
        xy=[ll2xy(*c) for c in L]
        for a_,b_ in zip(xy,xy[1:]):
            l=math.dist(a_,b_); n=max(1,int(l/0.5))
            for k in range(n+1): W.append((a_[0]+(b_[0]-a_[0])*k/n,a_[1]+(b_[1]-a_[1])*k/n))
W=np.array(W); Wok=np.array([len(bt.query(Point(*w),predicate='within'))==0 for w in W]); W=W[Wok]; TW=cKDTree(W)
moved=0
for i in range(N):
    q=Point(*S[i])
    if len(bt.query(q,predicate='within')): S[i]=W[TW.query(S[i])[1]]; moved+=1
print('points moved out of buildings:',moved)
ll=[list(xy2ll(*q)) for q in S]
json.dump(ll,open(ROOT / 'data' / 'route_ll.json','w'))
print('points %d, snapped %d (%.0f%%), median shift %.1f m, max %.1f m'%(N,snapped,snapped/N*100,np.median(dev),max(dev)))
