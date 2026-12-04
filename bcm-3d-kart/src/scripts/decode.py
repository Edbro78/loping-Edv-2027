from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import mapbox_vector_tile as m, glob, math, pickle, os
def tile2lonlat(x,y,z):
    n=2**z; lon=x/n*360-180; lat=math.degrees(math.atan(math.sinh(math.pi*(1-2*y/n)))); return lon,lat
out={}
for f in glob.glob(str(ROOT / 'data' / 'vt' / '*.pbf')):
    tx,ty=map(int,os.path.basename(f)[:-4].split('_')); z=14
    d=m.decode(open(f,'rb').read(), default_options={'y_coord_down':True})
    for L,v in d.items():
        ext=v['extent']
        def cv(c):
            return [tile2lonlat(tx+p[0]/ext, ty+p[1]/ext, z) for p in c]
        for ft in v['features']:
            g=ft['geometry']; T=g['type']; C=g['coordinates']
            if T=='Point': geo=('Point',tile2lonlat(tx+C[0]/ext,ty+C[1]/ext,z))
            elif T=='MultiPoint': geo=('MultiPoint',cv(C))
            elif T=='LineString': geo=('MultiLineString',[cv(C)])
            elif T=='MultiLineString': geo=('MultiLineString',[cv(l) for l in C])
            elif T=='Polygon': geo=('MultiPolygon',[[cv(r) for r in C]])
            elif T=='MultiPolygon': geo=('MultiPolygon',[[cv(r) for r in p] for p in C])
            out.setdefault(L,[]).append((ft['properties'],geo,(tx,ty),ft.get('id')))
pickle.dump(out,open(ROOT / 'data' / 'osm.pkl','wb'))
print({k:len(v) for k,v in out.items()})
