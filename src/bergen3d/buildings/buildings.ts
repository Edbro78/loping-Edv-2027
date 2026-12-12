import * as THREE from 'three';
import { publicUrl } from '../../config';
import { DATA_DIR, LEVEL_HEIGHT, type BuildingProps, type BuildingsMeta } from '../data/formats';
import { MissingDataError, type GridField } from '../data/grid';
import { latLonToLocal } from '../geo/area';
import { createFacadeMaterial } from './facadeMaterial';
import {
  clipHalfplane,
  defaultRoofHeight,
  evalLin,
  roofFrame,
  roofPlanes,
  type Frame,
  type Lin,
  type V2,
} from './roof';
import { STYLE, WINDOWS, facadeStyle, hash01, roofColour, wallColour, type FacadeStyle } from './style';

type Feature = { properties: BuildingProps; geometry: { type: 'Polygon'; coordinates: [number, number][][] } };
type Collection = { bergen3d: BuildingsMeta; features: Feature[] };

export async function loadBuildings(signal: AbortSignal): Promise<Collection> {
  const res = await fetch(publicUrl(`${DATA_DIR}/buildings.geojson`), { signal });
  if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) {
    throw new MissingDataError(`${DATA_DIR}/buildings.geojson`);
  }
  return (await res.json()) as Collection;
}

/** Edge length of the merge tiles (metres). One mesh per tile keeps draw calls low and culls by tile. */
const TILE = 250;
/** Walls start this far below the lowest ground point so slopes never show a gap. */
const SINK = 1.5;
/** Bryggen roofs are steep; used only when OSM gives neither roof:height nor roof:levels. */
const BRYGGEN_PITCH = 50;
/** Footprint area / oriented-box area above which a gable house gets a modelled roof with overhang. */
const RECTANGULAR = 0.88;

/** Per tile mesh: first triangle of each building, for picking. */
export type BuildingRanges = { starts: number[]; props: BuildingProps[] };

/** Building under a raycast hit on a buildings tile, or null. */
export function buildingAt(hit: THREE.Intersection): BuildingProps | null {
  const r = hit.object.userData.ranges as BuildingRanges | undefined;
  if (!r || hit.faceIndex == null) return null;
  let lo = 0, hi = r.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (r.starts[mid] <= hit.faceIndex) lo = mid;
    else hi = mid - 1;
  }
  return r.props[lo] ?? null;
}

/** Per-vertex facade data; see facadeMaterial.ts. */
type Surface = {
  color: THREE.Color;
  style: FacadeStyle;
  floorH: number;
  seed: number;
  windows: number;
  ground: number;
  eave: number;
};

class Batch {
  ranges: BuildingRanges = { starts: [], props: [] };
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  fac: number[] = [];
  info: number[] = [];
  private n = new THREE.Vector3();
  private e1 = new THREE.Vector3();
  private e2 = new THREE.Vector3();

  /**
   * Triangle wound so its face normal agrees with `want`. `uv` holds the facade u per vertex
   * (metres along the wall edge) and `edgeLen` the edge length; both 0 for roofs.
   */
  tri(
    a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3,
    want: THREE.Vector3, s: Surface, uv: [number, number, number] = [0, 0, 0], edgeLen = 0,
  ) {
    this.n.crossVectors(this.e1.subVectors(b, a), this.e2.subVectors(c, a));
    const len = this.n.length();
    if (len < 1e-6) return;
    this.n.divideScalar(len);
    let verts: [THREE.Vector3, number][] = [[a, uv[0]], [b, uv[1]], [c, uv[2]]];
    if (this.n.dot(want) < 0) {
      verts = [verts[0], verts[2], verts[1]];
      this.n.negate();
    }
    for (const [v, u] of verts) {
      this.pos.push(v.x, v.y, v.z);
      this.nor.push(this.n.x, this.n.y, this.n.z);
      this.col.push(s.color.r, s.color.g, s.color.b);
      this.fac.push(u, v.y - s.ground, edgeLen, s.eave - s.ground);
      this.info.push(s.style, s.floorH, s.seed, s.windows);
    }
  }

  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, want: THREE.Vector3, s: Surface) {
    this.tri(a, b, c, want, s);
    this.tri(a, c, d, want, s);
  }

  mesh(material: THREE.Material): THREE.Mesh {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setAttribute('aFacade', new THREE.Float32BufferAttribute(this.fac, 4));
    geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 4));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.userData.ranges = this.ranges;
    return mesh;
  }
}

const signedArea = (r: V2[]) => {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    s += p.x * q.z - q.x * p.z;
  }
  return s / 2;
};

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Axis-aligned-in-frame box (hoist beam etc.): centre, half extents along u, v and y. */
function box(batch: Batch, f: Frame, c: THREE.Vector3, hu: number, hv: number, hy: number, s: Surface) {
  const P = (a: number, d: number, y: number) => v3(c.x + a * f.ux + d * f.vx, c.y + y, c.z + a * f.uz + d * f.vz);
  const U = v3(f.ux, 0, f.uz);
  const V = v3(f.vx, 0, f.vz);
  batch.quad(P(-hu, -hv, hy), P(hu, -hv, hy), P(hu, hv, hy), P(-hu, hv, hy), UP, s);
  batch.quad(P(-hu, -hv, -hy), P(hu, -hv, -hy), P(hu, hv, -hy), P(-hu, hv, -hy), DOWN, s);
  batch.quad(P(hu, -hv, -hy), P(hu, hv, -hy), P(hu, hv, hy), P(hu, -hv, hy), U, s);
  batch.quad(P(-hu, -hv, -hy), P(-hu, hv, -hy), P(-hu, hv, hy), P(-hu, -hv, hy), U.clone().negate(), s);
  batch.quad(P(-hu, hv, -hy), P(hu, hv, -hy), P(hu, hv, hy), P(-hu, hv, hy), V, s);
  batch.quad(P(-hu, -hv, -hy), P(hu, -hv, -hy), P(hu, -hv, hy), P(-hu, -hv, hy), V.clone().negate(), s);
}

/**
 * Modelled gable roof on the oriented box: slabs with thickness, eave and verge overhang, barge boards.
 * Used for near-rectangular timber and Bryggen houses.
 */
function gableRoof(batch: Batch, f: Frame, eave: number, roofH: number, overhang: number, s: Surface) {
  const t = 0.16;
  const A = f.hl + overhang * 0.8;
  const D = f.hw + overhang;
  const yAt = (d: number) => eave + roofH * (1 - Math.abs(d) / f.hw);
  const P = (a: number, d: number, dy = 0) =>
    v3(f.cx + a * f.ux + d * f.vx, yAt(d) + dy, f.cz + a * f.uz + d * f.vz);
  const U = v3(f.ux, 0, f.uz);
  for (const side of [1, -1]) {
    const out = v3(f.vx * side, 0, f.vz * side);
    const upOut = out.clone().multiplyScalar(roofH / f.hw).add(UP).normalize();
    // Top and underside of the slab.
    batch.quad(P(-A, 0), P(A, 0), P(A, D * side), P(-A, D * side), upOut, s);
    batch.quad(P(-A, 0, -t), P(A, 0, -t), P(A, D * side, -t), P(-A, D * side, -t), upOut.clone().negate(), s);
    // Eave fascia.
    batch.quad(P(-A, D * side, -t), P(A, D * side, -t), P(A, D * side), P(-A, D * side), out, s);
    // Barge boards along both verges.
    for (const end of [1, -1]) {
      const n = U.clone().multiplyScalar(end);
      batch.quad(P(A * end, 0, -t), P(A * end, D * side, -t), P(A * end, D * side), P(A * end, 0), n, s);
    }
  }
}

function addBuilding(batch: Batch, f: Feature, terrain: GridField, coast: GridField) {
  const p = f.properties;
  const rings: V2[][] = f.geometry.coordinates.map((r) =>
    r.slice(0, -1).map(([lon, lat]) => latLonToLocal(lat, lon)),
  );
  const outer = rings[0];
  if (outer.length < 3) return;

  let ground = Infinity;
  for (const v of outer) ground = Math.min(ground, terrain.sample(v.x, v.z));

  const shape = rings.length > 1 ? 'flat' : p.roofShape;
  const frame = roofFrame(outer, p.roofDirection, p.roofAcross);
  const planes: Lin[] = shape === 'flat' ? [] : roofPlanes(shape, frame);
  let roofH =
    shape === 'flat'
      ? 0
      : (p.roofHeight ??
        (p.roofLevels > 0
          ? p.roofLevels * LEVEL_HEIGHT
          : defaultRoofHeight(shape, frame, p.bryggen ? BRYGGEN_PITCH : undefined)));

  let wallTop: number;
  let storeys: number;
  if (p.heightSource === 'height' && p.height != null) {
    roofH = Math.min(roofH, Math.max(0, p.height - p.minHeight - 2));
    wallTop = p.height - roofH;
    storeys = p.levels > 0 ? p.levels + (shape === 'flat' ? p.roofLevels : 0) : Math.max(1, Math.round(wallTop / LEVEL_HEIGHT));
  } else {
    storeys = p.levels + (shape === 'flat' ? p.roofLevels : 0);
    wallTop = storeys * LEVEL_HEIGHT;
  }
  const base = ground + p.minHeight - (p.minHeight > 0 ? 0 : SINK);
  const eave = ground + wallTop;
  const roofAt = (x: number, z: number) => {
    if (!planes.length) return eave;
    let m = Infinity;
    for (const l of planes) m = Math.min(m, evalLin(l, x, z));
    return eave + roofH * Math.max(0, m);
  };

  const area = Math.abs(signedArea(outer));
  const { style, windows } = facadeStyle(p, area, wallTop);
  const seed = hash01(p.id, 3);
  const shade = 0.94 + hash01(p.id, 4) * 0.1;
  const floorH = (wallTop - p.minHeight) / Math.max(1, storeys - Math.round(p.minHeight / LEVEL_HEIGHT));
  const wall: Surface = {
    color: wallColour(p, style).multiplyScalar(shade),
    style,
    floorH,
    seed,
    windows,
    ground,
    eave,
  };
  const roof: Surface = { ...wall, color: roofColour(p, style, shape !== 'flat'), style: STYLE.roof, windows: WINDOWS.none };

  // Walls, split where the roof function bends so the top edge follows the roof exactly.
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), d = new THREE.Vector3();
  const want = new THREE.Vector3();
  rings.forEach((ring, ri) => {
    const sign = Math.sign(signedArea(ring)) * (ri === 0 ? 1 : -1);
    for (let i = 0; i < ring.length; i++) {
      const s = ring[i];
      const e = ring[(i + 1) % ring.length];
      const ex = e.x - s.x;
      const ez = e.z - s.z;
      const len = Math.hypot(ex, ez);
      want.set(ez * sign, 0, -ex * sign);
      const ts = [0, 1];
      for (let k = 0; k < planes.length; k++) {
        for (let j = k + 1; j < planes.length; j++) {
          const f0 = evalLin(planes[k], s.x, s.z) - evalLin(planes[j], s.x, s.z);
          const f1 = evalLin(planes[k], e.x, e.z) - evalLin(planes[j], e.x, e.z);
          if (f0 !== f1) {
            const t = f0 / (f0 - f1);
            if (t > 1e-4 && t < 1 - 1e-4) ts.push(t);
          }
        }
      }
      ts.sort((x, y) => x - y);
      for (let k = 0; k + 1 < ts.length; k++) {
        const x0 = s.x + ex * ts[k], z0 = s.z + ez * ts[k];
        const x1 = s.x + ex * ts[k + 1], z1 = s.z + ez * ts[k + 1];
        const u0 = ts[k] * len;
        const u1 = ts[k + 1] * len;
        a.set(x0, base, z0);
        b.set(x1, base, z1);
        c.set(x1, roofAt(x1, z1), z1);
        d.set(x0, roofAt(x0, z0), z0);
        batch.tri(a, b, c, want, wall, [u0, u1, u1], len);
        batch.tri(a, c, d, want, wall, [u0, u1, u0], len);
      }
    }
  });

  const timber = style === STYLE.wood || style === STYLE.bryggen;
  const modelledRoof =
    shape === 'gabled' && timber && rings.length === 1 && area / (4 * frame.hl * frame.hw) > RECTANGULAR;

  if (modelledRoof) {
    gableRoof(batch, frame, eave, roofH, style === STYLE.bryggen ? 0.35 : 0.3, roof);
    if (style === STYLE.bryggen) {
      // Hoist beam (heisebjelke) under the ridge on the gable that faces the water.
      const ends = [1, -1].map((end) => ({
        end,
        x: frame.cx + frame.ux * frame.hl * end,
        z: frame.cz + frame.uz * frame.hl * end,
      }));
      const front = ends.reduce((m, e) => (coast.sample(e.x, e.z) > coast.sample(m.x, m.z) ? e : m));
      const beam: Surface = { ...wall, color: new THREE.Color('#3a2a20'), windows: WINDOWS.none };
      const reach = 0.9;
      const centre = v3(
        front.x + frame.ux * front.end * reach * 0.5,
        eave + roofH - 0.75,
        front.z + frame.uz * front.end * reach * 0.5,
      );
      box(batch, frame, centre, reach * 0.5 + 0.35, 0.12, 0.12, beam);
    }
    return;
  }

  // Generic roof: one planar piece per roof plane, each triangulated on its own.
  const pieces: V2[][] = [];
  if (!planes.length) pieces.push(outer);
  else {
    planes.forEach((lk, k) => {
      let piece = outer;
      planes.forEach((lj, j) => {
        if (j === k || piece.length < 3) return;
        piece = clipHalfplane(piece, (x, z) => evalLin(lk, x, z) - evalLin(lj, x, z));
      });
      if (piece.length >= 3) pieces.push(piece);
    });
  }
  const holes = planes.length ? [] : rings.slice(1);
  for (const piece of pieces) {
    const contour = piece.map((v) => new THREE.Vector2(v.x, v.z));
    const holeVecs = holes.map((h) => h.map((v) => new THREE.Vector2(v.x, v.z)));
    const all = [...piece, ...holes.flat()];
    const tris = THREE.ShapeUtils.triangulateShape(contour, holeVecs);
    for (const [i0, i1, i2] of tris) {
      const p0 = all[i0], p1 = all[i1], p2 = all[i2];
      a.set(p0.x, roofAt(p0.x, p0.z), p0.z);
      b.set(p1.x, roofAt(p1.x, p1.z), p1.z);
      c.set(p2.x, roofAt(p2.x, p2.z), p2.z);
      batch.tri(a, b, c, UP, roof);
    }
  }
}

export function buildBuildings(data: Collection, terrain: GridField, coast: GridField) {
  const tiles = new Map<string, Batch>();
  for (const f of data.features) {
    const [lon, lat] = f.geometry.coordinates[0][0];
    const o = latLonToLocal(lat, lon);
    const key = `${Math.floor(o.x / TILE)},${Math.floor(o.z / TILE)}`;
    let batch = tiles.get(key);
    if (!batch) tiles.set(key, (batch = new Batch()));
    batch.ranges.starts.push(batch.pos.length / 9);
    batch.ranges.props.push(f.properties);
    addBuilding(batch, f, terrain, coast);
  }
  const { material, uniforms } = createFacadeMaterial();
  const group = new THREE.Group();
  group.name = 'buildings';
  for (const [key, batch] of tiles) {
    if (!batch.pos.length) continue;
    const mesh = batch.mesh(material);
    mesh.name = `buildings ${key}`;
    group.add(mesh);
  }
  return { group, uniforms };
}
