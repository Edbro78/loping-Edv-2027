from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys; sys.path.insert(0, str(ROOT / 'scripts')); from common import *; import json, numpy as np
P=json.load(open(ROOT / 'data' / 'route_ll.json'));X=np.array([ll2xy(*q) for q in P])
j=int(np.argmin([np.hypot(*(x-np.array(ll2xy(5.34993,60.37799)))) for x in X]))
c=np.concatenate([[0],np.cumsum(np.hypot(*np.diff(X,axis=0).T))])
a=np.searchsorted(c,c[j]-25); b=np.searchsorted(c,c[j]+25)
for i in range(a+1,b): t=(c[i]-c[a])/(c[b]-c[a]); X[i]=X[a]*(1-t)+X[b]*t
json.dump([list(xy2ll(*q)) for q in X],open(ROOT / 'data' / 'route_ll.json','w'))
print('smoothed',a,b)
