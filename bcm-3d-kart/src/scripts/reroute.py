from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys, json, math; sys.path.insert(0, str(ROOT / 'scripts'))
from common import *
import numpy as np, networkx as nx
from scipy.spatial import cKDTree
from shapely.geometry import Polygon, Point, LineString
from shapely.strtree import STRtree
d=load()
R=[ll2xy(*q) for q in json.load(open(ROOT / 'data' / 'route_ll.json'))]
# ---- buildings (all with ground-level walls)
B=[]
for p,g,t,i in d['building']:
    if float(p.get('render_min_height',0) or 0)>2.5: continue
    for rings in g[1]:
        try: P=Polygon([ll2xy(*c) for c in rings[0]]).buffer(0)
        except Exception: continue
        if not P.is_empty and P.area>6: B.append(P.buffer(-0.2))
BT=STRtree(B)
def inside(x,y): return len(BT.query(Point(x,y),predicate='within'))>0
# ---- walkable graph (roads + paths), edges never crossing a building
segs=[]
for L_ in ('transportation','transportation_name'):
  for p,g,t,i in d[L_]:
    if g[0]!='MultiLineString' or p.get('class') in ('rail','transit','ferry','motorway'): continue
    nm=p.get('name') if L_=='transportation_name' else None
    for L in g[1]:
        xy=[ll2xy(*c) for c in L]
        for a,b in zip(xy,xy[1:]):
            l=math.dist(a,b); n=max(1,int(l/3))
            for k in range(n): segs.append(((a[0]+(b[0]-a[0])*k/n,a[1]+(b[1]-a[1])*k/n),(a[0]+(b[0]-a[0])*(k+1)/n,a[1]+(b[1]-a[1])*(k+1)/n),nm,p.get('class')))
pts=np.array([s[0] for s in segs]+[s[1] for s in segs]); T=cKDTree(pts)
par=list(range(len(pts)))
def f(a):
    while par[a]!=a: par[a]=par[par[a]]; a=par[a]
    return a
for a,b in T.query_pairs(1.0): 
    ra,rb=f(a),f(b)
    if ra!=rb: par[ra]=rb
G=nx.Graph(); n0=len(segs)
PREF={'Dokkeskjærskaien':0.15,'Dokkeboder':0.3,'Jekteviken':0.3}
for k,(a,b,nm,c) in enumerate(segs):
    u,v=f(k),f(n0+k)
    if u==v: continue
    m=((a[0]+b[0])/2,(a[1]+b[1])/2)
    if inside(*m): continue
    L=math.dist(a,b); w=L*PREF.get(nm,1.0)
    if (not G.has_edge(u,v)) or G[u][v]['w']>w: G.add_edge(u,v,w=w,name=nm,cls=c)
for n in G.nodes: G.nodes[n]['xy']=tuple(pts[n])
nl=list(G.nodes); nxy=np.array([G.nodes[n]['xy'] for n in nl]); t0=cKDTree(nxy)
for i,n in enumerate(nl):
    if G.degree(n)==1:
        for dd,j in zip(*t0.query(nxy[i],k=6)):
            m=nl[j]
            if m!=n and dd<8 and m not in G[n] and not inside((nxy[i][0]+nxy[j][0])/2,(nxy[i][1]+nxy[j][1])/2): G.add_edge(n,m,w=dd*2+0.5,name=None,cls=None); break
G=G.subgraph(max(nx.connected_components(G),key=len)).copy()
nodes=list(G.nodes); NT=cKDTree([G.nodes[n]['xy'] for n in nodes])
def route_between(a,b,avoid_name=None):
    na=nodes[NT.query(a)[1]]; nb=nodes[NT.query(b)[1]]
    def w(u,v,dd): return dd['w']*(6 if avoid_name and dd.get('name')==avoid_name else 1)
    p=nx.shortest_path(G,na,nb,weight=w); return [G.nodes[n]['xy'] for n in p]
def route_w(a,b,wf):
    na=nodes[NT.query(a)[1]]; nb=nodes[NT.query(b)[1]]
    p=nx.shortest_path(G,na,nb,weight=lambda u,v,dd: wf(dd)); return [G.nodes[n]['xy'] for n in p]
names_in=json.load(open(ROOT / 'data' / 'route_names.json'))
cum=[0]
for a,b in zip(R,R[1:]): cum.append(cum[-1]+math.dist(a,b))
CARC={'motorway','trunk','primary','secondary','tertiary','minor'}
# ---- tail: from C. Sundts gate to the finish on car roads only (no quays / Fiskebryggen / pedestrian areas)
it0=next(i for i in range(len(R)) if cum[i]>19500 and names_in[i]=='C. Sundts gate')
def car_only(dd):
    c=dd.get('cls'); nm=dd.get('name') or ''
    if 'tunnel' in nm.lower(): return dd['w']*1000
    if nm == 'Bryggen': return dd['w']
    if c in CARC and 'brygge' not in nm.lower(): return dd['w']
    return dd['w']*(4 if c is None else 400)
# ---- forced car-road stretches (lon,lat start -> end), user-specified
FORCE=[((5.32135,60.40310),(5.32266,60.40930)), ((5.32266,60.40930),(5.32323,60.41160)), ((5.36138,60.37648),(5.35330,60.37486)), ((5.35000,60.37797),(5.35250,60.38060)), ((5.33150,60.38190),(5.31676,60.38547))]   # Haukelandsbakken bend, ~10.6-10.9 km
for (sa,sb) in FORCE:
    pa,pb=ll2xy(*sa),ll2xy(*sb)
    ia=min(range(len(R)),key=lambda i: math.dist(R[i],pa)); ib=min(range(len(R)),key=lambda i: math.dist(R[i],pb))
    if ib<=ia: continue
    seg=route_w(R[ia],R[ib],car_only); print('forced car %s: old %.0f m new %.0f m'%(sa,cum[ib]-cum[ia],sum(math.dist(x,y) for x,y in zip(seg,seg[1:]))))
    R=R[:ia]+seg+R[ib+1:]; names_in=names_in[:ia]+[names_in[ia]]*len(seg)+names_in[ib+1:]
    cum=[0]
    for a,b in zip(R,R[1:]): cum.append(cum[-1]+math.dist(a,b))
# ---- shoreline stretches: follow the water's edge (offset inland) between two points
from shapely.geometry import LineString as _LS
WATERP=[]
for p,g,t,i in d['water']:
    for rings in g[1]:
        try: WATERP.append(Polygon([ll2xy(*c) for c in rings[0]]).buffer(0))
        except Exception: pass
from shapely.ops import unary_union
WU=unary_union([w for w in WATERP if not w.is_empty])
SHORE=[((5.33410,60.38218),(5.33150,60.38190),4.0)]   # Nonnestien -> Thormøhlens gate along the water (user)
for (sa,sb,off) in SHORE:
    pa,pb=ll2xy(*sa),ll2xy(*sb)
    ia=min(range(len(R)),key=lambda i: math.dist(R[i],pa) if 15000<cum[i]<16500 else 1e9); ib=min(range(len(R)),key=lambda i: math.dist(R[i],pb) if 15000<cum[i]<16500 else 1e9)
    if ib<=ia: continue
    inland=WU.buffer(off).exterior if WU.buffer(off).geom_type=='Polygon' else None
    ring=None; best=1e9
    for g_ in (WU.buffer(off).geoms if hasattr(WU.buffer(off),'geoms') else [WU.buffer(off)]):
        for r_ in [g_.exterior]+list(g_.interiors):
            dd_=r_.distance(Point(*pa))+r_.distance(Point(*pb))
            if dd_<best: best=dd_; ring=r_
    ta=ring.project(Point(*R[ia])); tb=ring.project(Point(*R[ib])); Lr=ring.length
    def walk(t0,t1,step):
        out=[]; t=t0
        for _ in range(5000):
            out.append(ring.interpolate(t%Lr)); 
            if abs(((t1-t)%Lr))<abs(step): break
            t+=step
        return out
    fw=walk(ta,tb,2.0); bw=walk(ta,tb,-2.0)
    path=fw if len(fw)<=len(bw) else bw
    seg=[R[ia]]+[(q.x,q.y) for q in path]+[R[ib]]
    print('shore %s: old %.0f m new %.0f m'%(sa,cum[ib]-cum[ia],sum(math.dist(x,y) for x,y in zip(seg,seg[1:]))))
    R=R[:ia]+seg+R[ib+1:]; names_in=names_in[:ia]+[names_in[ia]]*len(seg)+names_in[ib+1:]
    cum=[0]
    for a,b in zip(R,R[1:]): cum.append(cum[-1]+math.dist(a,b))
# ---- sidewalk stretches: (from m, to m, street name, side) -> centre of the sidewalk on that side, next to the carriageway
HW={'motorway':6.5,'trunk':6.5,'primary':6.5,'secondary':5.5,'tertiary':4.5,'minor':3.25,'service':2.0}
SIDEWALK=[(12300,13300,'Møllendalsveien','left')]
for (s0_,s1_,street,side) in SIDEWALK:
    SP=[];SD=[];SW_=[]
    for a,b,nm,c in segs:
        if nm==street and c in HW:
            l=math.dist(a,b) or 1; n=max(1,int(l/0.3))
            for k in range(n+1): SP.append((a[0]+(b[0]-a[0])*k/n,a[1]+(b[1]-a[1])*k/n)); SD.append(((b[0]-a[0])/l,(b[1]-a[1])/l)); SW_.append(HW[c])
    if not SP: print('no street',street); continue
    ST=cKDTree(SP); moved=0
    for i in range(len(R)):
        if not (s0_<=cum[i]<=s1_): continue
        if street=='Møllendalsveien' and xy2ll(*R[i])[0]>5.3499: continue   # junction: road, not sidewalk
        a=R[max(0,i-5)]; b=R[min(len(R)-1,i+5)]; v=np.array(b)-np.array(a); l=np.hypot(*v) or 1; v=v/l
        dd,ii=ST.query(R[i],k=40,distance_upper_bound=40)
        for dk,ik in zip(dd,ii):
            if not np.isfinite(dk): break
            dx,dy=SD[ik]
            if abs(v[0]*dx+v[1]*dy)<0.6: continue
            if v[0]*dx+v[1]*dy<0: dx,dy=-dx,-dy          # road direction = running direction
            nx_,ny_=(-dy,dx) if side=='left' else (dy,-dx)
            o=SW_[ik]+1.3; R[i]=(SP[ik][0]+nx_*o, SP[ik][1]+ny_*o); moved+=1; break
    Rs=list(R)
    for _ in range(4):
        for i in range(2,len(R)-2):
            if s0_-30<=cum[i]<=s1_+30 and not (street=='Møllendalsveien' and xy2ll(*R[i])[0]>5.3499): Rs[i]=tuple((np.array(R[i-2])+2*np.array(R[i-1])+3*np.array(R[i])+2*np.array(R[i+1])+np.array(R[i+2]))/9)
        R=list(Rs)
    print('sidewalk %s %s %d-%d m: %d points'%(street,side,s0_,s1_,moved))
it0=next(i for i in range(len(R)) if cum[i]>19500 and names_in[i]=='C. Sundts gate')
tail=route_w(R[it0],R[-1],car_only)
seq=[]
for q in tail:
    pass
print('tail from %.0f m: old %.0f m, new %.0f m'%(cum[it0],cum[-1]-cum[it0],sum(math.dist(x,y) for x,y in zip(tail,tail[1:]))))
R=R[:it0]+tail
cum=[0]
for a,b in zip(R,R[1:]): cum.append(cum[-1]+math.dist(a,b))
def idx(dist): return int(np.searchsorted(cum,dist))
# ---- 1) port stretch via Dokkeskjærskaien: replace from the start of Dokkeskjærskaien to Nøstegaten
s0=ll2xy(5.31676,60.38547); e0=ll2xy(5.31314,60.3904)
i0=min(range(len(R)),key=lambda i: math.dist(R[i],s0) if 16000<cum[i]<17600 else 1e9)
i1=min(range(len(R)),key=lambda i: math.dist(R[i],e0) if 16800<cum[i]<18400 else 1e9)
def port_w(dd):
    c=dd.get('cls'); nm=dd.get('name') or ''
    if nm in ('Dokkeskjærskaien','Dokkeboder','Jekteviken'): return dd['w']*0.7
    if c in ('trunk','primary','secondary','tertiary') or nm in ("Torborg Nedreaas' gate","O.J. Brochs gate"): return dd['w']*50
    return dd['w']
# end of the port route = westmost point of the GPX turnaround loop at Jektevik terminal
tgt=ll2xy(5.3121,60.39185)
cand=[i for i in range(i0,min(len(R),i0+900)) if math.dist(R[i],tgt)<7]
iw=cand[-1] if cand else min(range(i0,min(len(R),i0+900)),key=lambda i: math.dist(R[i],tgt))
i1=iw
WP=[R[i0], ll2xy(5.31622,60.38661), ll2xy(5.3156,60.387), ll2xy(5.31324,60.38916), ll2xy(5.31055,60.39135)]
port=[]
for a,b in zip(WP,WP[1:]): seg=route_w(a,b,port_w); port+= seg if not port else seg[1:]
for lo,la in [(5.31065,60.39152),(5.3108,60.39158),(5.3110,60.39160),(5.31155,60.39163),(5.31175,60.39178)]: port.append(ll2xy(lo,la))
port.append(R[iw])
print('port reroute: idx %d-%d, old %.0f m new %.0f m'%(i0,i1,cum[i1]-cum[i0],sum(math.dist(a,b) for a,b in zip(port,port[1:]))))
pn=[]
for q in port:
    dd_,ii_=None,None
R=R[:i0]+port+R[i1+1:]
# ---- 2) densify and remove every crossing of a building by local rerouting
def dens(P,step=1.0):
    out=[P[0]]
    for a,b in zip(P,P[1:]):
        n=max(1,int(math.dist(a,b)/step))
        for k in range(1,n+1): out.append((a[0]+(b[0]-a[0])*k/n,a[1]+(b[1]-a[1])*k/n))
    return out
for it in range(12):
    D=dens(R,1.0); bad=[inside(*p) for p in D]
    spans=[]; k=0
    while k<len(D):
        if bad[k]:
            j=k
            while j<len(D) and bad[j]: j+=1
            spans.append((max(0,k-8),min(len(D)-1,j+8))); k=j
        else: k+=1
    print('pass',it,'building crossings:',len(spans))
    if not spans: break
    out=[]; last=0
    for a,b in spans:
        if a<last: continue
        p=route_between(D[a],D[b]); Lp=sum(math.dist(x,y) for x,y in zip(p,p[1:])); Lo=b-a
        mid_ll=xy2ll(*D[(a+b)//2]); nostet = 5.3080<mid_ll[0]<5.3175 and 60.3840<mid_ll[1]<60.3940
        if nostet or Lp > max(1.6*Lo, Lo+12) or it >= 1:   # detour too long (or path itself crosses): push the points out of the building instead
            seg=[]
            for q in D[a:b+1]:
                if inside(*q):
                    done=False
                    for r in np.arange(0.5,25,0.5):
                        for k in range(24):
                            c=(q[0]+math.cos(k*math.pi/12)*r, q[1]+math.sin(k*math.pi/12)*r)
                            if not inside(*c) and not inside(c[0]+0.6,c[1]) and not inside(c[0]-0.6,c[1]) and not inside(c[0],c[1]+0.6) and not inside(c[0],c[1]-0.6): q=c; done=True; break
                        if done: break
                seg.append(q)
            p=seg
        out+=D[last:a]; out+=p; last=b+1
    out+=D[last:]; R=out
# ---- bridges the course crosses: put the line exactly on the bridge deck
BRIDGES=[[(5.33873,60.38394),(5.33916,60.38459)]]   # footbridge by AdO (Nonnestien)
for br in BRIDGES:
    A_=np.array(ll2xy(*br[0])); B_=np.array(ll2xy(*br[1])); v_=B_-A_; L2=v_@v_; nb=0
    for i in range(len(R)):
        p=np.array(R[i]); t=np.clip((p-A_)@v_/L2,-0.15,1.15); q=A_+v_*t
        if np.hypot(*(p-q))<9: R[i]=tuple(q); nb+=1
    print('bridge snap: %d points'%nb)
# final guard: anything still inside a building is pushed to the nearest free point
def push(q):
    if not inside(*q): return q
    for r in np.arange(0.5,30,0.5):
        for k in range(24):
            c=(q[0]+math.cos(k*math.pi/12)*r, q[1]+math.sin(k*math.pi/12)*r)
            if not any(inside(c[0]+ox,c[1]+oy) for ox,oy in ((0,0),(0.7,0),(-0.7,0),(0,0.7),(0,-0.7))): return c
    return q
R=[push(q) for q in dens(R,0.5)]
R=[push(q) for q in R]
# thin to ~2 m
F=[R[0]]
for q in R[1:]:
    if math.dist(q,F[-1])>=0.95 or inside(*((q[0]+F[-1][0])/2,(q[1]+F[-1][1])/2)): F.append(q)
F.append(R[-1])
# names: nearest named centreline
NM=[]; NP=[]; 
for a,b,nm,c in segs:
    if nm: NP.append(((a[0]+b[0])/2,(a[1]+b[1])/2)); NM.append(nm)
NTn=cKDTree(NP); names=[NM[NTn.query(p)[1]] if NTn.query(p)[0]<20 else None for p in F]
from collections import Counter
names=[Counter(n for n in names[max(0,i-15):i+16] if n).most_common(1)[0][0] if any(names[max(0,i-15):i+16]) else None for i in range(len(F))]
json.dump([list(xy2ll(*q)) for q in F],open(ROOT / 'data' / 'route_ll.json','w'))
json.dump(names,open(ROOT / 'data' / 'route_names.json','w'))
json.dump([[round(x,3),round(y,3)] for x,y in F],open(ROOT / 'data' / 'route_snap.json','w'))
L=sum(math.dist(a,b) for a,b in zip(F,F[1:])); print('points',len(F),'length %.0f m'%L, 'remaining inside buildings:', sum(inside(*p) for p in dens(F,1.0)))
Dd=dens(F,1.0); cumD=np.r_[0,np.cumsum([math.dist(a,b) for a,b in zip(Dd,Dd[1:])])]
prev=-99
for i,p in enumerate(Dd):
    if inside(*p) and i-prev>5: print('  still inside at %.0f m'%cumD[i],[round(v,5) for v in xy2ll(*p)])
    if inside(*p): prev=i

D2=dens(F,2.0); rd=cKDTree(np.array([((a[0]+b[0])/2,(a[1]+b[1])/2) for a,b,nm,c in segs]))
dd2,_=rd.query(D2); c2=np.r_[0,np.cumsum([math.dist(a,b) for a,b in zip(D2,D2[1:])])]
k=0
while k<len(D2):
    if dd2[k]>7:
        j=k
        while j<len(D2) and dd2[j]>7: j+=1
        if c2[j-1]-c2[k]>15: print('  off-road %.2f-%.2f km max %.0f m at %s'%(c2[k]/1000,c2[j-1]/1000,dd2[k:j].max(),[round(v,5) for v in xy2ll(*D2[(k+j)//2])]))
        k=j
    else: k+=1
