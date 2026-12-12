import * as THREE from 'three';
import { publicUrl } from '../../config';
import { DATA_DIR } from '../data/formats';
import { MissingDataError, type GridField } from '../data/grid';
import { sampleWave } from '../water/waves';
import { cruiseShip, ferry, modelLength, sailboat, skiff } from './models';

type XZ = [number, number];
type Moored = { kind: 'skiff' | 'sail'; x: number; z: number; heading: number; osm: string; name: string | null };
type Ferry = {
  osm: string;
  name: string;
  from: string | null;
  to: string | null;
  points: XZ[];
  length: number;
  speedMps: number | null;
  speedNote: string;
};

export type BoatsData = {
  moored: Moored[];
  ferry: Ferry;
  cruise: { osm: string; name: string; x: number; z: number; heading: number; quayLength: number; length: number } | null;
  sailLoop: XZ[];
  sailLoopNote: string;
  osmTimestamp: string | null;
};

export async function loadBoats(signal: AbortSignal): Promise<BoatsData> {
  const res = await fetch(publicUrl(`${DATA_DIR}/boats.json`), { signal });
  if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) {
    throw new MissingDataError(`${DATA_DIR}/boats.json`);
  }
  return (await res.json()) as BoatsData;
}

const along = (pts: XZ[], dist: number) => {
  let left = dist;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dz = pts[i][1] - pts[i - 1][1];
    const len = Math.hypot(dx, dz);
    if (left <= len || i === pts.length - 1) {
      const t = len > 0 ? Math.min(1, left / len) : 0;
      return {
        x: pts[i - 1][0] + dx * t,
        z: pts[i - 1][1] + dz * t,
        heading: Math.atan2(dz, dx),
      };
    }
    left -= len;
  }
  const last = pts[pts.length - 1];
  return { x: last[0], z: last[1], heading: 0 };
};

const pathLength = (pts: XZ[]) => {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
};

/** Chosen speed where OSM gave none. Sailing boats have no mapped speed. */
const SAIL_SPEED = 2.2;
const FERRY_FALLBACK = 2.5;

class Wake {
  readonly mesh: THREE.Mesh;
  private pts: THREE.Vector3[] = [];
  private pos: THREE.BufferAttribute;
  private last = new THREE.Vector3(1e9, 0, 0);

  constructor(width: number) {
    const n = 26;
    const arr = new Float32Array(n * 2 * 3);
    const geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(arr, 3);
    geo.setAttribute('position', this.pos);
    const idx: number[] = [];
    for (let i = 0; i < n - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ color: '#e4eeea', transparent: true, opacity: 0.45, depthWrite: false }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.userData.width = width;
    this.mesh.renderOrder = 2;
  }

  push(x: number, y: number, z: number, heading: number) {
    if (this.last.distanceToSquared(new THREE.Vector3(x, y, z)) < 2.5 * 2.5 && this.pts.length > 1) return;
    this.last.set(x, y, z);
    this.pts.unshift(new THREE.Vector3(x, y + 0.05, z));
    if (this.pts.length > 26) this.pts.pop();
    const w = this.mesh.userData.width as number;
    const arr = this.pos.array as Float32Array;
    for (let i = 0; i < 26; i++) {
      const p = this.pts[Math.min(i, this.pts.length - 1)] ?? new THREE.Vector3();
      const q = this.pts[Math.min(i + 1, this.pts.length - 1)] ?? p;
      const dx = p.x - q.x;
      const dz = p.z - q.z;
      const len = Math.hypot(dx, dz) || 1;
      const ox = (-dz / len) * w * (1 - i / 26);
      const oz = (dx / len) * w * (1 - i / 26);
      const o = i * 6;
      arr[o] = p.x + ox;
      arr[o + 1] = p.y;
      arr[o + 2] = p.z + oz;
      arr[o + 3] = p.x - ox;
      arr[o + 4] = p.y;
      arr[o + 5] = p.z - oz;
    }
    if (this.pts.length < 2) {
      const ox = Math.sin(heading) * 0.2;
      const oz = -Math.cos(heading) * 0.2;
      arr[0] = x + ox; arr[2] = z + oz; arr[3] = x - ox; arr[5] = z - oz;
    }
    this.pos.needsUpdate = true;
  }
}

type Mover = { mesh: THREE.Object3D; wake: Wake; at: (time: number) => { x: number; z: number; heading: number } };

export type BoatLayer = {
  group: THREE.Group;
  data: BoatsData;
  update(time: number): void;
};

export function createBoats(data: BoatsData, coast: GridField): BoatLayer {
  const group = new THREE.Group();
  group.name = 'boats';
  const movers: Mover[] = [];

  const place = (obj: THREE.Object3D, x: number, z: number, heading: number, time: number) => {
    const shore = coast.sample(x, z);
    const wave = sampleWave(x, z, shore, time);
    obj.position.set(x, wave.y, z);
    obj.rotation.order = 'YXZ';
    obj.rotation.y = -heading;
    obj.rotation.x = wave.nz * 0.35;
    obj.rotation.z = -wave.nx * 0.35;
  };

  for (const b of data.moored) {
    const mesh = b.kind === 'sail' ? sailboat() : skiff();
    mesh.name = `${b.kind} ${b.osm}`;
    mesh.userData.boat = b;
    group.add(mesh);
    movers.push({
      mesh,
      wake: new Wake(0),
      at: () => ({ x: b.x, z: b.z, heading: b.heading }),
    });
  }
  // Moored boats have no wake; drop the unused wake meshes.
  for (const m of movers) m.wake.mesh.removeFromParent();

  if (data.ferry.points.length > 2) {
    const mesh = ferry();
    mesh.name = data.ferry.name;
    const speed = data.ferry.speedMps ?? FERRY_FALLBACK;
    const len = Math.max(1, data.ferry.length);
    const thereAndBack = len * 2;
    group.add(mesh);
    const wake = new Wake(2.2);
    group.add(wake.mesh);
    movers.push({
      mesh,
      wake,
      at: (time) => {
        let d = (time * speed) % thereAndBack;
        let flip = false;
        if (d > len) { d = thereAndBack - d; flip = true; }
        const p = along(data.ferry.points, d);
        return { ...p, heading: p.heading + (flip ? Math.PI : 0) };
      },
    });
  }

  if (data.cruise) {
    const mesh = cruiseShip(data.cruise.length);
    mesh.name = data.cruise.name;
    mesh.userData.boat = data.cruise;
    group.add(mesh);
    movers.push({
      mesh,
      wake: new Wake(0),
      at: () => ({ x: data.cruise!.x, z: data.cruise!.z, heading: data.cruise!.heading }),
    });
  }

  if (data.sailLoop.length > 3) {
    const len = pathLength(data.sailLoop);
    const trip = len * 2;
    for (let i = 0; i < 3; i++) {
      const mesh = sailboat();
      mesh.name = `sail ${i + 1}`;
      const phase = (i / 3) * trip;
      group.add(mesh);
      const wake = new Wake(1.1);
      group.add(wake.mesh);
      movers.push({
        mesh,
        wake,
        at: (time) => {
          let d = (time * SAIL_SPEED + phase) % trip;
          let flip = false;
          if (d > len) { d = trip - d; flip = true; }
          const p = along(data.sailLoop, d);
          return { ...p, heading: p.heading + (flip ? Math.PI : 0) };
        },
      });
    }
  }

  return {
    group,
    data,
    update(time) {
      for (const m of movers) {
        const p = m.at(time);
        place(m.mesh, p.x, p.z, p.heading, time);
        if ((m.wake.mesh.userData.width as number) > 0) {
          m.wake.push(m.mesh.position.x, m.mesh.position.y, m.mesh.position.z, p.heading);
        }
      }
    },
  };
}

export { modelLength };
