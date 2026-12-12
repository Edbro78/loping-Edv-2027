import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import GUI from 'three/examples/jsm/libs/lil-gui.module.min.js';
import Stats from 'three/examples/jsm/libs/stats.module.js';
import { createBirds } from './birds/birds';
import { createBoats, loadBoats } from './boats/boats';
import { buildBuildings, buildingAt, loadBuildings } from './buildings/buildings';
import type { BuildingProps, BuildingsMeta, CoastMeta, TerrainMeta } from './data/formats';
import type { GridField } from './data/grid';
import { localToLatLon } from './geo/area';
import { buildTerrainMesh, loadCoast, loadTerrain } from './terrain/terrain';
import { maskUniforms } from './water/coastMask';
import { buildQuayWalls } from './water/quay';
import { buildWater } from './water/waterPlane';

export type Bergen3dInfo = {
  terrain: TerrainMeta;
  coast: CoastMeta;
  buildings: BuildingsMeta;
  boats: { moored: number; ferry: string; speedNote: string; cruise: string | null; sail: string };
};
export type PointerReadout = {
  lat: number;
  lon: number;
  h: number;
  x: number;
  z: number;
  water: boolean;
  building: BuildingProps | null;
} | null;

export type Bergen3dHandle = { info: Bergen3dInfo; dispose(): void };

/** Ray march against the heightfield; cheaper than a triangle raycast on the full mesh. */
function pickGround(ray: THREE.Ray, height: GridField, coast: GridField): THREE.Vector3 | null {
  const p = new THREE.Vector3();
  let prev = ray.origin.clone();
  for (let t = 2; t < 8000; t += 2 + t * 0.004) {
    ray.at(t, p);
    if (p.x < height.minX || p.x > height.maxX || p.z < height.minZ || p.z > height.maxZ) {
      if (t > 500 && p.y < 0) return null;
      prev.copy(p);
      continue;
    }
    const ground = coast.sample(p.x, p.z) > 0 ? 0 : height.sample(p.x, p.z);
    if (p.y <= ground) return prev.lerp(p, 0.5);
    prev.copy(p);
  }
  return null;
}

export async function createBergen3d(
  container: HTMLElement,
  signal: AbortSignal,
  onPointer: (r: PointerReadout) => void,
): Promise<Bergen3dHandle> {
  const [terrain, coast, buildings, boatsData] = await Promise.all([
    loadTerrain(signal),
    loadCoast(signal),
    loadBuildings(signal),
    loadBoats(signal),
  ]);
  signal.throwIfAborted();

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#aebcc6');

  const camera = new THREE.PerspectiveCamera(45, 1, 1, 20000);
  camera.position.set(-900, 1050, 1250);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(-150, 0, -50);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 30;
  controls.maxDistance = 6000;
  controls.update();

  // Low, cold Bergen light: sun from the south-west, a few degrees above the horizon.
  const sun = new THREE.DirectionalLight('#f1ead8', 2.2);
  sun.position.set(-1200, 700, 1400);
  scene.add(sun);
  const hemi = new THREE.HemisphereLight('#c7d6e2', '#3d4038', 1.1);
  scene.add(hemi);

  const stride = Math.min(window.innerWidth, window.innerHeight) < 700 ? 3 : 2;
  const mask = maskUniforms(coast.field);
  const terrainMesh = buildTerrainMesh(terrain.field, coast.field, mask, stride);
  const water = buildWater(coast.field, mask);
  const quays = buildQuayWalls(coast.field, terrain.field);
  const { group: buildingGroup, uniforms: facade } = buildBuildings(buildings, terrain.field, coast.field);
  const boats = createBoats(boatsData, coast.field);
  const ferryPts = boatsData.ferry.points;
  const home = ferryPts.reduce((a, p) => ({ x: a.x + p[0], z: a.z + p[1] }), { x: 0, z: 0 });
  const birds = createBirds(buildings, terrain.field, coast.field, {
    x: ferryPts.length ? home.x / ferryPts.length : -350,
    z: ferryPts.length ? home.z / ferryPts.length : -380,
  });
  scene.add(terrainMesh, water.mesh, quays, buildingGroup, boats.group, birds.mesh);

  // Temporary day/night test; replaced by the day cycle in phase 6.
  const DAY = { bg: new THREE.Color('#aebcc6'), top: new THREE.Color('#7f9db4'), hor: new THREE.Color('#c9d4dc') };
  const NIGHT = { bg: new THREE.Color('#0e1620'), top: new THREE.Color('#0a1220'), hor: new THREE.Color('#1b2633') };
  const setNight = (t: number) => {
    (scene.background as THREE.Color).lerpColors(DAY.bg, NIGHT.bg, t);
    facade.uSkyTop.value.lerpColors(DAY.top, NIGHT.top, t);
    facade.uSkyHorizon.value.lerpColors(DAY.hor, NIGHT.hor, t);
    facade.uNight.value = t;
    water.setNight(t);
    sun.intensity = 2.2 * (1 - t) + 0.03 * t;
    hemi.intensity = 1.1 * (1 - t) + 0.12 * t;
  };
  const test = { natt: 0 };
  const gui = new GUI({ container, title: 'Test (fase 5)' });
  gui.domElement.classList.add('b3d-gui');
  gui.add(test, 'natt', 0, 1, 0.01).name('Dag → natt').onChange(setNight);
  const flock = { fugler: 110 };
  gui.add(flock, 'fugler', 0, 180, 1).name('Måker').onChange((n: number) => birds.setCount(n));

  let stats: Stats | null = null;
  if (import.meta.env.DEV) {
    stats = new Stats();
    stats.dom.style.position = 'absolute';
    stats.dom.style.left = 'auto';
    stats.dom.style.right = '0';
    container.appendChild(stats.dom);
    (window as Window & { __b3d?: unknown }).__b3d = { camera, controls, scene };
  }

  const resize = () => {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let pickQueued = false;
  const onMove = (ev: PointerEvent) => {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    if (pickQueued) return;
    pickQueued = true;
    requestAnimationFrame(() => {
      pickQueued = false;
      raycaster.setFromCamera(ndc, camera);
      const ground = pickGround(raycaster.ray, terrain.field, coast.field);
      const hit = raycaster.intersectObject(buildingGroup, true)[0];
      const onBuilding = hit && (!ground || hit.distance < ground.distanceTo(raycaster.ray.origin) + 1);
      const p = onBuilding ? hit.point : ground;
      if (!p) return onPointer(null);
      const ll = localToLatLon(p.x, p.z);
      const isWater = !onBuilding && coast.field.sample(p.x, p.z) > 0;
      onPointer({
        ...ll,
        h: onBuilding ? p.y : isWater ? 0 : terrain.field.sample(p.x, p.z),
        x: p.x,
        z: p.z,
        water: isWater,
        building: onBuilding ? buildingAt(hit) : null,
      });
    });
  };
  const onLeave = () => onPointer(null);
  renderer.domElement.addEventListener('pointermove', onMove);
  renderer.domElement.addEventListener('pointerleave', onLeave);

  const clock = new THREE.Clock();
  let last = 0;
  renderer.setAnimationLoop(() => {
    controls.update();
    const time = clock.getElapsedTime();
    const dt = Math.min(0.05, time - last);
    last = time;
    water.update(time);
    boats.update(time);
    birds.update(time, dt);
    renderer.render(scene, camera);
    stats?.update();
  });

  return {
    info: {
      terrain: terrain.meta,
      coast: coast.meta,
      buildings: buildings.bergen3d,
      boats: {
        moored: boatsData.moored.length,
        ferry: `${boatsData.ferry.name} (${boatsData.ferry.from ?? '?'}–${boatsData.ferry.to ?? '?'})`,
        speedNote: boatsData.ferry.speedNote,
        cruise: boatsData.cruise ? `${boatsData.cruise.name}, ${boatsData.cruise.length} m` : null,
        sail: boatsData.sailLoopNote,
      },
    },
    dispose() {
      renderer.setAnimationLoop(null);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerleave', onLeave);
      controls.dispose();
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            if (m instanceof THREE.ShaderMaterial) {
              for (const u of Object.values(m.uniforms)) if (u.value instanceof THREE.Texture) u.value.dispose();
            }
            m.dispose();
          }
        }
      });
      water.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      stats?.dom.remove();
      gui.destroy();
    },
  };
}
