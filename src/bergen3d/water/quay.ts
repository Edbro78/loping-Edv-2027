import * as THREE from 'three';
import type { GridField } from '../data/grid';

/** Land height at the shoreline never drops below this (quays stand above mean sea level). */
export const SHORE_MIN_HEIGHT = 0.6;
const WALL_BOTTOM = -4;

/**
 * Vertical quay/shore wall along the zero contour of the coast distance field (marching squares on
 * the 2 m grid). The terrain is clipped at the same contour, so land ends in a clean edge.
 */
export function buildQuayWalls(coast: GridField, terrain: GridField): THREE.Mesh {
  const { width, height, step } = coast.spec;
  const pos: number[] = [];
  const nor: number[] = [];

  const edgePoint = (ia: number, ja: number, ib: number, jb: number) => {
    const va = coast.at(ia, ja);
    const vb = coast.at(ib, jb);
    const t = va / (va - vb);
    return {
      x: coast.minX + (ia + (ib - ia) * t) * step,
      z: coast.minZ + (ja + (jb - ja) * t) * step,
    };
  };

  const wall = (p: { x: number; z: number }, q: { x: number; z: number }) => {
    const mx = (p.x + q.x) / 2;
    const mz = (p.z + q.z) / 2;
    // Normal faces the water: towards increasing signed distance.
    let nx = coast.sample(mx + 0.5, mz) - coast.sample(mx - 0.5, mz);
    let nz = coast.sample(mx, mz + 0.5) - coast.sample(mx, mz - 0.5);
    const l = Math.hypot(nx, nz) || 1;
    nx /= l;
    nz /= l;
    const tp = Math.max(terrain.sample(p.x, p.z), SHORE_MIN_HEIGHT) + 0.05;
    const tq = Math.max(terrain.sample(q.x, q.z), SHORE_MIN_HEIGHT) + 0.05;
    // Wind so the face normal (b - a) × (c - a) points along (nx, nz).
    const ex = q.x - p.x;
    const ez = q.z - p.z;
    const flip = ex * nz - ez * nx < 0;
    const [s, e, ts, te] = flip ? [q, p, tq, tp] : [p, q, tp, tq];
    const quad = [
      [s.x, WALL_BOTTOM, s.z], [e.x, WALL_BOTTOM, e.z], [e.x, te, e.z],
      [s.x, WALL_BOTTOM, s.z], [e.x, te, e.z], [s.x, ts, s.z],
    ];
    for (const v of quad) {
      pos.push(v[0], v[1], v[2]);
      nor.push(nx, 0, nz);
    }
  };

  for (let j = 0; j < height - 1; j++) {
    for (let i = 0; i < width - 1; i++) {
      const c = [coast.at(i, j), coast.at(i + 1, j), coast.at(i + 1, j + 1), coast.at(i, j + 1)];
      const w = c.map((v) => v > 0);
      if (w.every((x) => x === w[0])) continue;
      const corners: [number, number][] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
      const cross: ({ x: number; z: number } | null)[] = [0, 1, 2, 3].map((k) => {
        const n = (k + 1) % 4;
        if (w[k] === w[n]) return null;
        return edgePoint(corners[k][0], corners[k][1], corners[n][0], corners[n][1]);
      });
      const hits = cross.filter((p): p is { x: number; z: number } => !!p);
      if (hits.length === 2) wall(hits[0], hits[1]);
      else if (hits.length === 4) {
        const centreWater = (c[0] + c[1] + c[2] + c[3]) / 4 > 0;
        if (centreWater === w[0]) {
          wall(cross[0]!, cross[1]!);
          wall(cross[2]!, cross[3]!);
        } else {
          wall(cross[0]!, cross[3]!);
          wall(cross[1]!, cross[2]!);
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#6b6862', roughness: 0.95 }));
  mesh.name = 'quay walls';
  return mesh;
}
