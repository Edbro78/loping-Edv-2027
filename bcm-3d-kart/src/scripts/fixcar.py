# project stretches onto the nearest real car road (primary..minor) centreline, per user
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys; sys.path.insert(0, str(ROOT / 'scripts')); from common import *; import json, numpy as np
from shapely.geometry import LineString,Point,MultiLineString
d=load();L=[];LM=[]
for p,g,t,i in d['transportation']:
  if g[0]=='MultiLineString' and p.get('class') in ('motorway','trunk','primary','secondary','tertiary','minor') and p.get('brunnel')!='tunnel':
    for l in g[1]:
      L.append(LineString([ll2xy(*c) for c in l]))
      if p.get('class')!='minor': LM.append(L[-1])
M=MultiLineString(L); MM=MultiLineString(LM)
YS=ll2xy(5.3225,60.40875)[1]   # north of here: Sandviksveien main carriageway only
P=json.load(open(ROOT / 'data' / 'route_ll.json'));X=np.array([ll2xy(*q) for q in P]);c=np.concatenate([[0],np.cumsum(np.hypot(*np.diff(X,axis=0).T))])
STRETCH=[(1130,2160)]   # Sjøgaten / Sandviksveien: in the road (user)
for s0,s1 in STRETCH:
  idx=[i for i in range(len(X)) if s0<=c[i]<=s1]; n=0
  for i in idx:
    q=Point(X[i]); MX=MM if X[i,1]>YS else M; dist=MX.distance(q)
    if dist>0.3 and dist<30:
      from shapely.ops import nearest_points
      X[i]=np.array(nearest_points(MX,q)[0].coords[0]); n+=1
  # light smoothing inside, blend ends
  for _ in range(3):
    Y=X.copy()
    for i in idx[2:-2]: Y[i]=(X[i-2]+2*X[i-1]+3*X[i]+2*X[i+1]+X[i+2])/9
    X=Y
  print('fixcar %d-%d: moved %d of %d'%(s0,s1,n,len(idx)))
json.dump([list(xy2ll(*q)) for q in X],open(ROOT / 'data' / 'route_ll.json','w'))
