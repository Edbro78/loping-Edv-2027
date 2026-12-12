import * as THREE from 'three';
import { LEVEL_HEIGHT, type BuildingProps } from '../data/formats';
import type { GridField } from '../data/grid';
import { latLonToLocal } from '../geo/area';

type Feat = { properties: BuildingProps; geometry: { type: 'Polygon'; coordinates: [number, number][][] } };

const MAX = 180;
/** Gull cruise speed used for the flock. Not tracked birds. */
const SPEED = 9;

/**
 * Gulls as one InstancedMesh. Wings flap in the vertex shader.
 * Most circle a home over Vågen; some sit on roofs of real buildings near Torget.
 */
export function createBirds(
  buildings: { features: Feat[] },
  terrain: GridField,
  coast: GridField,
  home: { x: number; z: number },
) {
  const geo = gullGeometry();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = { value: 0 };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aFlap;
        attribute float aPhase;
        attribute float aAmp;
        uniform float uTime;`,
      )
      .replace(
        '#include <project_vertex>',
        `float ang = aFlap * sin(uTime * 9.0 + aPhase) * aAmp;
        float ca = cos(ang);
        float sa = sin(ang);
        float wy = transformed.y;
        float wz = transformed.z;
        transformed.y = ca * wy - sa * wz;
        transformed.z = sa * wy + ca * wz;
        #include <project_vertex>`,
      );
    material.userData.shader = shader;
  };
  material.customProgramCacheKey = () => 'b3d-gull';

  const mesh = new THREE.InstancedMesh(geo, material, MAX);
  mesh.name = 'gulls';
  mesh.count = 0;
  mesh.frustumCulled = false;

  const phase = new Float32Array(MAX);
  const amp = new Float32Array(MAX);
  for (let i = 0; i < MAX; i++) phase[i] = Math.random() * Math.PI * 2;
  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
  geo.setAttribute('aAmp', new THREE.InstancedBufferAttribute(amp, 1));

  const perches = roofPerches(buildings, terrain, coast, home);
  const flying: { x: number; y: number; z: number; vx: number; vy: number; vz: number }[] = [];
  for (let i = 0; i < MAX; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 30 + Math.random() * 140;
    flying.push({
      x: home.x + Math.cos(a) * r,
      y: 16 + Math.random() * 24,
      z: home.z + Math.sin(a) * r,
      vx: Math.cos(a + 1.2) * SPEED,
      vy: 0,
      vz: Math.sin(a + 1.2) * SPEED,
    });
  }

  const dummy = new THREE.Object3D();
  const bow = new THREE.Vector3(1, 0, 0);
  const fwd = new THREE.Vector3();
  let count = 110;
  let perched = 0;

  const applyCount = () => {
    perched = Math.min(perches.length, Math.round(count * 0.2));
    mesh.count = Math.min(MAX, count);
    for (let i = 0; i < MAX; i++) amp[i] = i < perched ? 0.15 : 0.7;
    (geo.getAttribute('aAmp') as THREE.InstancedBufferAttribute).needsUpdate = true;
  };
  applyCount();

  return {
    mesh,
    setCount(n: number) {
      count = Math.max(0, Math.min(MAX, Math.round(n)));
      applyCount();
    },
    update(time: number, dt: number) {
      const shader = material.userData.shader as { uniforms: { uTime: { value: number } } } | undefined;
      if (shader) shader.uniforms.uTime.value = time;
      const n = mesh.count;
      for (let i = 0; i < perched && i < n; i++) {
        const p = perches[i];
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.heading, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      const flyers = flying.slice(0, Math.max(0, n - perched));
      for (let i = 0; i < flyers.length; i++) {
        const b = flyers[i];
        let sx = 0, sy = 0, sz = 0, ax = 0, ay = 0, az = 0, cx = 0, cy = 0, cz = 0, neighbors = 0;
        for (let j = 0; j < flyers.length; j++) {
          if (i === j) continue;
          const o = flyers[j];
          const dx = b.x - o.x, dy = b.y - o.y, dz = b.z - o.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > 18 * 18 || d2 < 1e-4) continue;
          const d = Math.sqrt(d2);
          if (d < 7) { sx += dx / d; sy += dy / d; sz += dz / d; }
          ax += o.vx; ay += o.vy; az += o.vz;
          cx += o.x; cy += o.y; cz += o.z;
          neighbors++;
        }
        if (neighbors) {
          ax = ax / neighbors - b.vx;
          ay = ay / neighbors - b.vy;
          az = az / neighbors - b.vz;
          cx = cx / neighbors - b.x;
          cy = cy / neighbors - b.y;
          cz = cz / neighbors - b.z;
        }
        const hx = home.x - b.x;
        const hz = home.z - b.z;
        const homeDist = Math.hypot(hx, hz);
        const pull = homeDist > 90 ? (homeDist - 90) * 0.04 : 0;
        b.vx += (sx * 2.2 + ax * 0.6 + cx * 0.25 + (hx / (homeDist || 1)) * pull) * dt;
        b.vy += (sy * 2.2 + ay * 0.6 + cy * 0.25 + (22 - b.y) * 0.15) * dt;
        b.vz += (sz * 2.2 + az * 0.6 + cz * 0.25 + (hz / (homeDist || 1)) * pull) * dt;
        const sp = Math.hypot(b.vx, b.vy, b.vz) || 1;
        const want = SPEED;
        b.vx = (b.vx / sp) * want;
        b.vy = (b.vy / sp) * want * 0.35 + b.vy * 0.2;
        b.vz = (b.vz / sp) * want;
        const vsp = Math.hypot(b.vx, b.vy, b.vz) || 1;
        b.vx = (b.vx / vsp) * want;
        b.vy = (b.vy / vsp) * want;
        b.vz = (b.vz / vsp) * want;
        b.x += b.vx * dt;
        b.y = Math.min(55, Math.max(8, b.y + b.vy * dt));
        b.z += b.vz * dt;
        fwd.set(b.vx, b.vy, b.vz).normalize();
        dummy.position.set(b.x, b.y, b.z);
        dummy.quaternion.setFromUnitVectors(bow, fwd);
        dummy.updateMatrix();
        mesh.setMatrixAt(perched + i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

function gullGeometry(): THREE.BufferGeometry {
  // Bow of the bird points +x. Wings extend on z and flap around x. About 1.6 m across.
  const s = 2.2;
  const raw = [
    0.22, 0.02, 0, -0.2, 0, 0.05, -0.2, 0, -0.05,
    0.22, 0.02, 0, -0.2, 0, -0.05, -0.2, -0.03, 0,
    -0.02, 0.01, 0.04, -0.06, 0, 0.48, 0.05, 0, 0.06,
    -0.02, 0.01, -0.04, 0.05, 0, -0.06, -0.06, 0, -0.48,
  ];
  const pos = raw.map((v) => v * s);
  const flap = [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, -1, -1];
  const col = [
    0.96, 0.96, 0.94, 0.55, 0.57, 0.6, 0.55, 0.57, 0.6,
    0.96, 0.96, 0.94, 0.35, 0.37, 0.4, 0.35, 0.37, 0.4,
    0.92, 0.92, 0.9, 0.28, 0.3, 0.33, 0.92, 0.92, 0.9,
    0.92, 0.92, 0.9, 0.92, 0.92, 0.9, 0.28, 0.3, 0.33,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aFlap', new THREE.Float32BufferAttribute(flap, 1));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

function roofPerches(
  buildings: { features: Feat[] },
  terrain: GridField,
  coast: GridField,
  home: { x: number; z: number },
) {
  const out: { x: number; y: number; z: number; heading: number }[] = [];
  for (const f of buildings.features) {
    const ring = f.geometry.coordinates[0];
    if (!ring || ring.length < 4) continue;
    let lon = 0, lat = 0;
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) { lon += ring[i][0]; lat += ring[i][1]; }
    lon /= n; lat /= n;
    const p = latLonToLocal(lat, lon);
    if (Math.hypot(p.x - home.x, p.z - home.z) > 280) continue;
    if (coast.sample(p.x, p.z) > -1) continue;
    const prop = f.properties;
    if (prop.building === 'garage' || prop.building === 'shed') continue;
    const h = prop.heightSource === 'height' && prop.height ? prop.height : prop.levels * LEVEL_HEIGHT;
    if (h < 6 || h > 30) continue;
    out.push({
      x: p.x,
      y: terrain.sample(p.x, p.z) + h + 0.6,
      z: p.z,
      heading: ((prop.id.charCodeAt(prop.id.length - 1) ?? 0) / 8),
    });
    if (out.length === 36) break;
  }
  return out;
}
