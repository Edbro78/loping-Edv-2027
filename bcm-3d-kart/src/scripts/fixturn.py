# U-turn at Nygårdstangen just before (east of) the viaduct, per user; plus straighten the return line 5.3386-5.3404
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys; sys.path.insert(0, str(ROOT / 'scripts')); from common import *; import json, numpy as np
P=json.load(open(ROOT / 'data' / 'route_ll.json'));X=np.array([ll2xy(*q) for q in P])
c=np.concatenate([[0],np.cumsum(np.hypot(*np.diff(X,axis=0).T))]); L0=c[-1]
LON=5.33835; xT=ll2xy(LON,60.3862)[0]
apex=int(np.argmin(np.where((c>14300)&(c<15100),X[:,0],1e9)))
a=max(i for i in range(apex) if c[i]>14300 and X[i,0]>=xT)
b=min(i for i in range(apex,len(X)) if X[i,0]>=xT)
A,B=X[a],X[b]; M=(A+B)/2; r=np.hypot(*(A-B))/2; u=(A-M)/r; w=np.array([-1.0,0.0])  # bulge west
arc=[M+u*r*np.cos(t)+w*r*np.sin(t)*1.0 for t in np.linspace(0,np.pi,14)[1:-1]]
X=np.vstack([X[:a+1],arc,X[b:]])
NM=json.load(open(ROOT / 'data' / 'route_names.json')); SN=json.load(open(ROOT / 'data' / 'route_snap.json'))
NM=NM[:a+1]+[NM[a]]*len(arc)+NM[b:]; SN=SN[:a+1]+[SN[a]]*len(arc)+SN[b:]
json.dump(NM,open(ROOT / 'data' / 'route_names.json','w')); json.dump(SN,open(ROOT / 'data' / 'route_snap.json','w'))
# straighten the return line between lon 5.3386 and 5.3404 (south line)
c=np.concatenate([[0],np.cumsum(np.hypot(*np.diff(X,axis=0).T))])
x0,x1=ll2xy(5.3388,60.3858)[0],ll2xy(5.3401,60.3858)[0]
ar=a+len(arc)
for seg in (range(a,0,-1), range(ar,len(X))):   # both legs, contiguous from the turn
  run=[]
  for i in seg:
    if X[i,0]>x1+5: break
    if X[i,0]>=x0: run.append(i)
  if len(run)>2:
    i0,i1=min(run),max(run)
    for i in range(i0+1,i1): t=(c[i]-c[i0])/(c[i1]-c[i0]); X[i]=X[i0]*(1-t)+X[i1]*t
json.dump([list(xy2ll(*q)) for q in X],open(ROOT / 'data' / 'route_ll.json','w'))
c=np.concatenate([[0],np.cumsum(np.hypot(*np.diff(X,axis=0).T))])
print('uturn cut %.0f m, gap %.1f m, new length %.0f'%(L0-c[-1],2*r,c[-1]))
