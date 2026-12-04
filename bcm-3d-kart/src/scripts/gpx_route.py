from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys, json, math; sys.path.insert(0, str(ROOT / 'scripts'))
from common import *
import numpy as np
from scipy.spatial import cKDTree
raw=json.load(open(ROOT / 'data' / 'gpx_raw.json'))
G=np.array([ll2xy(p[0],p[1]) for p in raw])
d=load()
# centrelines (roads + paths) densified 0.5 m, with direction + name
P=[];DIR=[];NM=[]
for L_ in ('transportation','transportation_name'):
  for p,g,t,i in d[L_]:
    if g[0]!='MultiLineString' or p.get('brunnel')=='tunnel' or 'tunnel' in (p.get('name') or '').lower() or p.get('class') in ('rail','transit','ferry'): continue
    for L in g[1]:
        xy=[ll2xy(*c) for c in L]
        for a,b in zip(xy,xy[1:]):
            l=math.dist(a,b)
            if l<0.2: continue
            n=max(1,int(l/0.5)); ux,uy=(b[0]-a[0])/l,(b[1]-a[1])/l
            for k in range(n+1): P.append((a[0]+(b[0]-a[0])*k/n,a[1]+(b[1]-a[1])*k/n)); DIR.append((ux,uy)); NM.append(p.get('name') if L_=='transportation_name' else None)
P=np.array(P); DIR=np.array(DIR); T=cKDTree(P)
N=len(G); snap=G.copy(); names=[None]*N; snapped=0
for i in range(N):
    a=G[max(0,i-2)]; b=G[min(N-1,i+2)]; v=b-a; l=np.hypot(*v) or 1; v=v/l
    dd,ii=T.query(G[i],k=40,distance_upper_bound=12)
    best=None
    for dk,ik in zip(dd,ii):
        if not np.isfinite(dk): break
        if abs(v@DIR[ik])>0.8: best=ik; break
    if best is not None: snap[i]=P[best]; snapped+=1
    # street name: nearest named centreline within 20 m
    dd,ii=T.query(G[i],k=60,distance_upper_bound=20)
    for dk,ik in zip(dd,ii):
        if not np.isfinite(dk): break
        if NM[ik]: names[i]=NM[ik]; break
# light smoothing of the snapped helper line (only used for placing roadside objects)
S=snap.copy()
for i in range(2,N-2): S[i]=(snap[i-2]+snap[i-1]*2+snap[i]*3+snap[i+1]*2+snap[i+2])/9
# majority filter over ±20 points to stop flicker
from collections import Counter
nm2=[]
for i in range(N):
    c=Counter(n for n in names[max(0,i-20):i+21] if n)
    nm2.append(c.most_common(1)[0][0] if c else None)
names=nm2
# fill name gaps
last=None
for i in range(N):
    if names[i]: last=names[i]
    else: names[i]=last
print('points',N,'snapped',snapped,'(%.0f%%)'%(snapped/N*100))
json.dump([[p[0],p[1]] for p in raw],open(ROOT / 'data' / 'route_ll.json','w'))
json.dump(names,open(ROOT / 'data' / 'route_names.json','w'))
json.dump([[round(x,3),round(y,3)] for x,y in S],open(ROOT / 'data' / 'route_snap.json','w'))
seq=[]
for n in names:
    if n and (not seq or seq[-1]!=n): seq.append(n)
print(' > '.join(seq))
