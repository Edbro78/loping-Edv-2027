import * as THREE from 'three';
import type { CoastMeta, TerrainMeta } from '../data/formats';
import { GridField, loadGrid } from '../data/grid';
import { MASK_GLSL, type MaskUniforms } from '../water/coastMask';
import { SHORE_MIN_HEIGHT } from '../water/quay';

export const loadTerrain = (signal: AbortSignal) =>
  loadGrid<TerrainMeta>(
    'terrain',
    (buf, m) => {
      const raw = new Uint16Array(buf);
      const out = new Float32Array(raw.length);
      for (let k = 0; k < raw.length; k++) out[k] = m.offset + raw[k] * m.scale;
      return out;
    },
    signal,
  );

export const loadCoast = (signal: AbortSignal) =>
  loadGrid<CoastMeta>(
    'coast',
    (buf, m) => {
      const raw = new Int16Array(buf);
      const out = new Float32Array(raw.length);
      for (let k = 0; k < raw.length; k++) out[k] = raw[k] * m.scale;
      return out;
    },
    signal,
  );

/** Below this the seabed is pushed under the water plane so DEM noise never pokes through. */
const SEABED = -3;
/** Metres on each side of the shoreline where the terrain is held at quay height. */
const SHORE_BAND = 10;

const C_SHORE = new THREE.Color('#8d8a80');
const C_LOW = new THREE.Color('#7f8471');
const C_GREEN = new THREE.Color('#566b45');
const C_ROCK = new THREE.Color('#6f6a62');
const C_SEABED = new THREE.Color('#2c3a3c');

/**
 * Terrain mesh on the shared grid, decimated by `stride` nodes. Colours are plain height/slope tints;
 * real surface data (roads, parks) is not modelled.
 */
export function buildTerrainMesh(
  height: GridField,
  coast: GridField,
  mask: MaskUniforms,
  stride: number,
): THREE.Mesh {
  const { width, height: rows, step } = height.spec;
  const cols = Math.floor((width - 1) / stride) + 1;
  const lines = Math.floor((rows - 1) / stride) + 1;

  const pos = new Float32Array(cols * lines * 3);
  const col = new Float32Array(cols * lines * 3);
  const c = new THREE.Color();

  for (let j = 0; j < lines; j++) {
    for (let i = 0; i < cols; i++) {
      const gi = i * stride;
      const gj = j * stride;
      const x = height.minX + gi * step;
      const z = height.minZ + gj * step;
      const water = coast.at(gi, gj);
      let y = height.at(gi, gj);
      // Land continues flat a little past the shoreline; the shader clips it exactly at the contour.
      if (water > SHORE_BAND) y = Math.min(y, SEABED - Math.min(water, 30) * 0.3);
      else if (water > -SHORE_BAND) y = Math.max(y, SHORE_MIN_HEIGHT);

      const k = (j * cols + i) * 3;
      pos[k] = x;
      pos[k + 1] = y;
      pos[k + 2] = z;

      const dx = height.at(gi + stride, gj) - height.at(gi - stride, gj);
      const dz = height.at(gi, gj + stride) - height.at(gi, gj - stride);
      const slope = Math.hypot(dx, dz) / (4 * stride * step);
      if (water > SHORE_BAND) c.copy(C_SEABED);
      else {
        c.copy(C_LOW).lerp(C_GREEN, THREE.MathUtils.smoothstep(y, 25, 90));
        c.lerp(C_ROCK, THREE.MathUtils.smoothstep(slope, 0.45, 0.9));
        c.lerp(C_SHORE, 1 - THREE.MathUtils.smoothstep(-water, 0, 6));
      }
      col[k] = c.r;
      col[k + 1] = c.g;
      col[k + 2] = c.b;
    }
  }

  const index = new Uint32Array((cols - 1) * (lines - 1) * 6);
  let n = 0;
  for (let j = 0; j < lines - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const a = j * cols + i;
      const b = a + cols;
      index[n++] = a;
      index[n++] = b;
      index[n++] = a + 1;
      index[n++] = a + 1;
      index[n++] = b;
      index[n++] = b + 1;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, mask);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vB3dWorld;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvB3dWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vB3dWorld;\n${MASK_GLSL}`)
      .replace(
        '#include <clipping_planes_fragment>',
        '#include <clipping_planes_fragment>\nif (vB3dWorld.y > -0.5 && b3dShore(vB3dWorld.xz) > 0.0) discard;',
      );
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'terrain';
  return mesh;
}
