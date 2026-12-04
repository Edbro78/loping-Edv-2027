from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys, json, base64, math, random, glob, os
sys.path.insert(0, str(ROOT / 'scripts'))
from common import *
import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import Polygon, MultiPolygon, LineString, box, Point
from shapely.ops import unary_union
from shapely.strtree import STRtree
from shapely import prepared
random.seed(42); np.random.seed(42)
d=load()
def tile_box(tx,ty,z=14):
    n=2**z
    def ll(x,y): return x/n*360-180, math.degrees(math.atan(math.sinh(math.pi*(1-2*y/n))))
    lo0,la1=ll(tx,ty); lo1,la0=ll(tx+1,ty+1); return box(lo0,la0,lo1,la1)
TB={}
def tb(t):
    if t not in TB: TB[t]=tile_box(*t)
    return TB[t]
def projpoly(p):
    ext=[ll2xy(*c) for c in p.exterior.coords]; ints=[[ll2xy(*c) for c in r.coords] for r in p.interiors]
    return Polygon(ext,ints)
def polys_of(geo,t):
    out=[]
    for rings in geo[1]:
        try:
            P=Polygon(rings[0],rings[1:]).buffer(0)
            P=P.intersection(tb(t))
        except Exception: continue
        if P.is_empty: continue
        for q in (P.geoms if hasattr(P,'geoms') else [P]):
            if q.geom_type=='Polygon' and q.area>0: out.append(projpoly(q))
    return out
def lines_of(geo,t):
    out=[]
    for l in geo[1]:
        if len(l)<2: continue
        L=LineString(l).intersection(tb(t))
        for q in (L.geoms if hasattr(L,'geoms') else [L]):
            if q.geom_type=='LineString' and len(q.coords)>1: out.append([ll2xy(*c) for c in q.coords])
    return out
# extents (local meters)
_R=[ll2xy(*q) for q in json.load(open(ROOT / 'data' / 'route_ll.json'))]
_xs=[p[0] for p in _R]; _ys=[p[1] for p in _R]
FX0,FY0,FX1,FY1=min(_xs)-1000,min(_ys)-1000,max(_xs)+1000,max(_ys)+1000   # course + 1 km in every direction
CX0,CY0,CX1,CY1=FX0,FY0,FX1,FY1
print('full',FX0,FY0,FX1,FY1)
# ---------- DEM
dem={}
for f in glob.glob(str(ROOT / 'data' / 'dem' / '*.png')):
    x,y=map(int,os.path.basename(f)[:-4].split('_'))
    a=np.asarray(Image.open(f).convert('RGB')).astype(np.float64)
    dem[(x,y)]=a[...,0]*256+a[...,1]+a[...,2]/256-32768
def elev(lon,lat):
    n=2**14; fx=(lon+180)/360*n; fy=(1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2*n
    tx,ty=int(fx),int(fy); px=(fx-tx)*256-0.5; py=(fy-ty)*256-0.5
    def g(ix,iy):
        X,Y=tx,ty
        if ix<0: X-=1; ix+=256
        if ix>255: X+=1; ix-=256
        if iy<0: Y-=1; iy+=256
        if iy>255: Y+=1; iy-=256
        t=dem.get((X,Y)); return 0.0 if t is None else t[iy,ix]
    x0,y0=int(math.floor(px)),int(math.floor(py)); ax,ay=px-x0,py-y0
    return (g(x0,y0)*(1-ax)+g(x0+1,y0)*ax)*(1-ay)+(g(x0,y0+1)*(1-ax)+g(x0+1,y0+1)*ax)*ay
def elev_xy(x,y): return elev(*xy2ll(x,y))
STEP=10.0
NX=int((FX1-FX0)/STEP)+1; NY=int((FY1-FY0)/STEP)+1
H=np.zeros((NY,NX))
for j in range(NY):
    for i in range(NX):
        H[j,i]=elev_xy(FX0+i*STEP, FY1-j*STEP)
print('grid',NX,NY,'hmin',H.min(),'hmax',H.max())
water_polys=[]
for p,g,t,i in d['water']:
    for P in polys_of(g,t): water_polys.append((p.get('class'),P))
wm=Image.new('L',(NX,NY),0); dr=ImageDraw.Draw(wm)
def gp(x,y): return ((x-FX0)/STEP,(FY1-y)/STEP)
for c,P in water_polys:
    cen=P.representative_point(); e=elev_xy(cen.x,cen.y)
    if c in('ocean','river','dock') or e<4:
        dr.polygon([gp(*q) for q in P.exterior.coords],fill=255)
        for r in P.interiors: dr.polygon([gp(*q) for q in r.coords],fill=0)
W=np.asarray(wm)>128
H[W]=0.3
H[~W]=np.maximum(H[~W],1.6)
Hq=np.round(H*10).astype(np.int16)
# ---------- buildings
BX0,BY0,BX1,BY1=CX0,CY0,CX1,CY1
bl=[]
for p,g,t,i in d['building']:
    for P in polys_of(g,t):
        c=P.centroid
        if not (BX0<c.x<BX1 and BY0<c.y<BY1): continue
        P=P.simplify(0.25)
        if P.is_empty or P.area<4 or P.geom_type!='Polygon': continue
        h=float(p.get('render_height',6) or 6); mh=float(p.get('render_min_height',0) or 0)
        if h<=mh: h=mh+3
        col=p.get('colour','#d8d0c4')
        base=min(elev_xy(x,y) for x,y in P.exterior.coords)
        if base< -1: base=0.5
        bl.append((P,h,mh,base,col))
print('buildings',len(bl))
def rgb565(hexc):
    from PIL import ImageColor
    try: r,g,b=ImageColor.getrgb(hexc.strip().replace(' ',''))[:3]
    except Exception: r,g,b=216,208,196
    return ((r>>3)<<11)|((g>>2)<<5)|(b>>3)
B=[]
for P,h,mh,base,col in bl:
    rings=[list(P.exterior.coords)[:-1]]+[list(r.coords)[:-1] for r in P.interiors]
    rings=[r for r in rings if len(r)>=3]
    B+= [len(rings), rgb565(col)-32768, int(round(h*4)), int(round(mh*4)), int(round(base*4))]
    for r in rings:
        B.append(len(r))
        for x,y in r: B+=[int(round(x*4)),int(round(y*4))]
B=np.array(B); assert B.max()<32768 and B.min()>=-32768
B=B.astype(np.int16)
# ---------- 2D map layers
layers={}
def addpoly(key,P,tol):
    P=P.simplify(tol)
    if P.is_empty or P.geom_type!='Polygon': return
    layers.setdefault(key,[]).append([list(P.exterior.coords)]+[list(r.coords) for r in P.interiors])
def addline(key,L,tol):
    LS=LineString(L).simplify(tol)
    layers.setdefault(key,[]).append([list(LS.coords)])
def incore(P):
    b=P.bounds; return b[2]>CX0-300 and b[0]<CX1+300 and b[3]>CY0-300 and b[1]<CY1+300
LC={'wood':'wood','forest':'wood','scrub':'scrub','heath':'scrub','shrubbery':'scrub','grass':'grass','grassland':'grass','meadow':'grass','village_green':'grass','recreation_ground':'grass','park':'park','garden':'garden','allotments':'garden','flowerbed':'garden','farmland':'farm','orchard':'farm','wetland':'wet','fell':'fell','rock':'rock','bare_rock':'rock','scree':'rock','sand':'sand','beach':'sand'}
LU={'residential':'resid','suburb':None,'neighbourhood':None,'industrial':'indust','commercial':'commer','retail':'commer','school':'school','university':'school','college':'school','kindergarten':'school','hospital':'school','cemetery':'cemetery','pitch':'pitch','playground':'playground','stadium':'pitch','track':'track','railway':'indust','quarry':'rock','military':'indust','dam':None}
treeareas=[]
for p,g,t,i in d['landuse']:
    k=LU.get(p.get('class'))
    if not k: continue
    for P in polys_of(g,t):
        if incore(P): addpoly(k,P,1.0)
for p,g,t,i in d['landcover']:
    k=LC.get(p.get('class') or p.get('subclass'))
    k=LC.get(p.get('subclass'),k)
    if not k: continue
    for P in polys_of(g,t):
        if not incore(P): continue
        addpoly(k,P,1.0)
        if k in('wood','scrub','park','garden','grass','cemetery','wet'): treeareas.append((k,P))
for c,P in water_polys:
    if incore(P): addpoly('water',P,0.8)
RC={'motorway':'r_major','trunk':'r_major','primary':'r_major','secondary':'r_sec','tertiary':'r_ter','minor':'r_minor','service':'r_service','pedestrian':'r_ped','path':'r_path','footway':'r_path','cycleway':'r_cycle','steps':'r_steps','track':'r_path','rail':'rail','light_rail':'tram','tram':'tram','pier':'pier','bridge':'r_minor'}
for p,g,t,i in d['transportation']:
    c=p.get('class'); k=RC.get(c)
    if not k or p.get('brunnel')=='tunnel': continue
    if g[0]=='MultiPolygon':
        for P in polys_of(g,t):
            if incore(P): addpoly('area_'+('pier' if c=='pier' else 'ped'),P,0.5)
        continue
    for L in lines_of(g,t):
        inC=any(CX0-300<x<CX1+300 and CY0-300<y<CY1+300 for x,y in L)
        if not inC: continue
        addline(k,L,0.4)
for p,g,t,i in d['waterway']:
    for L in lines_of(g,t):
        if any(CX0-300<x<CX1+300 and CY0-300<y<CY1+300 for x,y in L): addline('stream',L,1.0)
def enc(arr_list):
    out=[len(arr_list)]
    for rings in arr_list:
        out.append(len(rings))
        for r in rings:
            out.append(len(r))
            for x,y in r: out+= [int(round(x*2)),int(round(y*2))]
    a=np.array(out); assert a.max()<32768 and a.min()>=-32768, (a.max(),a.min())
    return base64.b64encode(a.astype(np.int16).tobytes()).decode()
print({k:len(v) for k,v in layers.items()})
# ---------- 3D road network
RCL={'motorway':5,'trunk':5,'primary':5,'secondary':4,'tertiary':3,'minor':2,'service':1,'pedestrian':6,'path':7,'footway':7,'cycleway':8,'steps':9,'track':7,'bridge':2}
R3=[]
for p,g,t,i in d['transportation']:
    c=p.get('class'); code=RCL.get(c)
    if code is None or g[0]!='MultiLineString' or p.get('brunnel')=='tunnel': continue
    br=1 if p.get('brunnel')=='bridge' else 0
    for L in lines_of(g,t):
        if not any(CX0<x<CX1 and CY0<y<CY1 for x,y in L): continue
        LS=LineString(L).simplify(0.3)
        R3.append((code,br,list(LS.coords)))
print('roads3d',len(R3))
def encR(items):
    out=[len(items)]
    for code,br,pts in items:
        out+= [code, br, len(pts)]
        for x,y in pts: out+=[int(round(x*4)),int(round(y*4))]
    a=np.array(out); assert a.max()<32768 and a.min()>=-32768
    return base64.b64encode(a.astype(np.int16).tobytes()).decode()
ROADS3D=encR(R3)
# ---------- specials: funicular, cable car, ferries
SPEC={'funicular':[], 'cable':[], 'ferry':[]}
for p,g,t,i in d['transportation']:
    if g[0]!='MultiLineString': continue
    sub=p.get('subclass'); c=p.get('class')
    key='funicular' if sub=='funicular' else 'cable' if c=='aerialway' else 'ferry' if c=='ferry' else None
    if not key: continue
    for L in lines_of(g,t):
        if key=='ferry' and not any(CX0<x<CX1 and CY0<y<CY1 for x,y in L): continue
        SPEC[key].append([[round(x,1),round(y,1)] for x,y in L])
def chain(lines):
    pts=[q for L in lines for q in L]
    if not pts: return []
    a=np.array(pts); c=a.mean(0); u,s_,vt=np.linalg.svd(a-c); dvec=vt[0]
    order=np.argsort((a-c)@dvec); out=[]
    for k in order:
        q=list(a[k])
        if not out or math.dist(q,out[-1])>1.5: out.append(q)
    return [[round(x,1),round(y,1),round(elev_xy(x,y),1)] for x,y in out]
SPEC['funicular']=chain(SPEC['funicular']); SPEC['cable']=chain(SPEC['cable'])
fer=[]
for L in SPEC['ferry']:
    Ls=LineString(L)
    if Ls.length>250: fer.append([[round(x,1),round(y,1)] for x,y in Ls.simplify(2).coords])
SPEC['ferry']=fer
# ---------- trees
bt=STRtree([b[0] for b in bl])
rd_lines=[LineString(r[0]) for k in ('r_major','r_sec','r_ter','r_minor','r_service','r_ped','rail','tram') for r in layers.get(k,[])]
rt=STRtree(rd_lines)
wt=STRtree([P for c,P in water_polys])
DENS={k:v*1.4 for k,v in {'wood':1/38,'scrub':1/160,'park':1/260,'garden':1/320,'grass':1/1400,'cemetery':1/300,'wet':1/900}.items()}
trees=[]
for k,P in treeareas:
    n=np.random.poisson(P.area*DENS[k])
    if n==0: continue
    n=min(n,56000)
    pp=prepared.prep(P); bx=P.bounds; got=0; tries=0
    while got<n and tries<n*4:
        tries+=1
        x=random.uniform(bx[0],bx[2]); y=random.uniform(bx[1],bx[3]); pt=Point(x,y)
        if not (FX0<x<FX1 and FY0<y<FY1): continue
        if not pp.contains(pt): continue
        if any(bl[j][0].contains(pt) for j in bt.query(pt.buffer(1.5))): continue
        if len(rt.query(pt.buffer(4.5),predicate='intersects'))>0: continue
        if len(wt.query(pt,predicate='intersects'))>0: continue
        e=elev_xy(x,y)
        if e<0.5: continue
        r=random.random()
        if k=='wood':
            pp_pine=0.15+min(0.4,max(0,(e-120)/400))
            kind=2 if r<pp_pine else (3 if r<pp_pine+0.25 else 1)
        elif k in ('scrub','wet'): kind=3 if r<0.6 else 2
        else: kind=0 if r<0.55 else (3 if r<0.8 else 1)
        s=random.uniform(0.65,1.45)*(1.1 if k=='wood' else 1.0)
        trees.append((x,y,e,kind,s)); got+=1
print('trees',len(trees))
T=np.array([[int(round(x*2)),int(round(y*2)),int(round(e*4)),(kind<<6)+int(min(63,s*40))] for x,y,e,kind,s in trees],dtype=np.int32)
assert np.abs(T[:,:3]).max()<32768
T=T.astype(np.int16)
# ---------- route (GPX, exact)
R=[ll2xy(*q) for q in json.load(open(ROOT / 'data' / 'route_ll.json'))]
RN=json.load(open(ROOT / 'data' / 'route_names.json')); RS=json.load(open(ROOT / 'data' / 'route_snap.json'))
assert len(RN)==len(R)==len(RS),(len(RN),len(R),len(RS))
Rz=[[round(x,3),round(y,3),round(elev_xy(x,y),2)] for x,y in R]   # GPX exactly (mm precision)
RNN=RN; RSN=[[round(a,3),round(b,3)] for a,b in RS]
# ---------- labels / pois
lab=[]
want_place={'Sandviken','Nordnes','Møhlenpris','Kalfaret','Fjellsiden','Bryggen','Skuteviken','Nøstet','Møllendal','Fløen','Sentrum','Engen','Marken','Vågen','Nygård','Solheimsviken','Laksevåg','Årstad','Store Lungegårdsvann','Puddefjorden','Byfjorden'}
seen=set()
for p,g,t,i in d['place']+d['water_name']:
    n=p.get('name')
    if n in want_place and n not in seen and g[0]=='Point':
        x,y=ll2xy(*g[1]); lab.append([n,round(x),round(y),'place']); seen.add(n)
for p,g,t,i in d['mountain_peak']:
    n=p.get('name')
    if p.get('class')=='peak' and n and n not in seen and g[0]=='Point' and (p.get('ele') or 0)>380:
        x,y=ll2xy(*g[1])
        if FX0<x<FX1 and FY0<y<FY1: lab.append([f"{n} {p.get('ele')} moh",round(x),round(y),'peak']); seen.add(n)
for p,g,t,i in d['poi']:
    n=p.get('name')
    if n in ('Bryggen','Bergenhus festning','Rosenkrantztårnet','Håkonshallen','Fløibanen','AdO arena','Vikinghallen','Haukeland universitetssjukehus','Haraldsplass diakonale sykehus','Nordnesparken','Fisketorget','Akvariet i Bergen','Grieghallen','Bergen jernbanestasjon','Domkirken','Mariakirken','Brann stadion','Fløyen') and n not in seen and g[0]=='Point':
        x,y=ll2xy(*g[1]); lab.append([n,round(x),round(y),'poi']); seen.add(n)
for n,lo,la in [('Sandviken',5.3175,60.4115),('Nordnes',5.3065,60.3985),('Møhlenpris',5.3215,60.3855),('Kalfaret',5.3450,60.3885),('Svartediket',5.3675,60.3860),('Store Lungegårdsvann',5.3440,60.3825),('Haukeland',5.3580,60.3725),('Vågen',5.3215,60.3960),('Skuteviken',5.3215,60.4030),('Puddefjorden',5.3170,60.3850),('Byfjorden',5.3000,60.4100)]:
    if n not in seen: x,y=ll2xy(lo,la); lab.append([n,round(x),round(y),'place']); seen.add(n)
print('labels',len(lab), [l[0] for l in lab])
out=dict(origin=[LON0,LAT0],full=[FX0,FY0,FX1,FY1],core=[CX0,CY0,CX1,CY1],grid=dict(nx=NX,ny=NY,step=STEP,x0=FX0,y1=FY1,h=base64.b64encode(Hq.tobytes()).decode()),
 buildings=base64.b64encode(B.tobytes()).decode(), nb=len(bl), layers={k:enc(v) for k,v in layers.items()},
 trees=base64.b64encode(T.tobytes()).decode(), route=Rz, rnames=RNN, rsnap=RSN, roads3d=ROADS3D, spec=SPEC, labels=lab)
scene_path = ROOT / 'data' / 'scene.json'
json.dump(out, open(scene_path, 'w'))
print('size MB', os.path.getsize(scene_path) / 1e6)
