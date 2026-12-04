# usage: zoom.py lon0 lat0 lon1 lat1 out.png [route.npy]
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
import sys; sys.path.insert(0, str(ROOT / 'scripts'))
from common import *
import numpy as np
from PIL import Image, ImageDraw, ImageFont
lo0,la0,lo1,la1=map(float,sys.argv[1:5]); out=sys.argv[5]
d=load()
X0,Y0=ll2xy(lo0,la0); X1,Y1=ll2xy(lo1,la1)
S=1400/(X1-X0); W=1400; H=int((Y1-Y0)*S)
im=Image.new('RGB',(W,H),'white'); dr=ImageDraw.Draw(im)
font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',11) if __import__('os').path.exists('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf') else ImageFont.load_default()
def tp(x,y): return ((x-X0)*S,(Y1-y)*S)
for p,g,t,i in d['water']:
    for poly in g[1]: dr.polygon([tp(*ll2xy(*c)) for c in poly[0]],fill=(190,215,240))
for p,g,t,i in d['building']:
    for poly in g[1]: dr.polygon([tp(*ll2xy(*c)) for c in poly[0]],fill=(225,220,210))
for p,g,t,i in d['transportation']:
    if g[0]!='MultiLineString': continue
    c=p.get('class'); w=4 if c in('primary','secondary','trunk','tertiary','motorway') else (2 if c in ('minor','service','pedestrian') else 1)
    col=(120,120,120) if p.get('brunnel')!='tunnel' else (240,190,190)
    for line in g[1]: dr.line([tp(*ll2xy(*c)) for c in line],fill=col,width=w)
if len(sys.argv)>6:
    R=np.load(sys.argv[6]); dr.line([tp(x,y) for x,y in R],fill=(0,0,255),width=3)
if len(sys.argv)>7:
    G2=np.load(sys.argv[7]); dr.line([tp(x,y) for x,y in G2],fill=(255,0,0),width=1)
seen=set()
for p,g,t,i in d['transportation_name']:
    n=p.get('name')
    if not n or g[0]!='MultiLineString': continue
    for line in g[1]:
        c=line[len(line)//2]; x,y=tp(*ll2xy(*c))
        if 0<x<W and 0<y<H and (n,int(x/150),int(y/150)) not in seen:
            seen.add((n,int(x/150),int(y/150))); dr.text((x,y),n,fill=(150,0,0),font=font)
# grid labels lon/lat
for k in range(11):
    lo=lo0+(lo1-lo0)*k/10; x,_=tp(*ll2xy(lo,la0)); dr.line([(x,0),(x,H)],fill=(0,200,0)); dr.text((x+2,2),f"{lo:.4f}",fill=(0,120,0),font=font)
    la=la0+(la1-la0)*k/10; _,y=tp(*ll2xy(lo0,la)); dr.line([(0,y),(W,y)],fill=(0,200,0)); dr.text((2,y+2),f"{la:.4f}",fill=(0,120,0),font=font)
im.save(out)
