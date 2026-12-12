import * as THREE from 'three';
import type { GridField } from '../data/grid';

/** Range of the signed shore distance packed into the 8-bit mask texture (metres). */
export const MASK_RANGE = 50;

/**
 * R8 texture of signed shore distance, 0.5 = shoreline, >0.5 = water.
 * Texel (i, j) = grid node (i, j); row 0 is the north edge (smallest local z).
 */
export function coastMaskTexture(coast: GridField): THREE.DataTexture {
  const { width, height } = coast.spec;
  const data = new Uint8Array(width * height);
  for (let k = 0; k < data.length; k++) {
    const d = Math.max(-MASK_RANGE, Math.min(MASK_RANGE, coast.values[k]));
    data[k] = Math.round((d / MASK_RANGE) * 127.5 + 127.5);
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export type MaskUniforms = ReturnType<typeof maskUniforms>;

/** GLSL for the uniforms below; `b3dShore(xz)` = signed shore distance in metres, > 0 on water. */
export const MASK_GLSL = /* glsl */ `
  uniform sampler2D uMask;
  uniform vec2 uMaskOrigin, uMaskScale, uMaskHalfTexel;
  uniform float uMaskRange;
  float b3dShore(vec2 xz) {
    vec2 uv = (xz - uMaskOrigin) * uMaskScale + uMaskHalfTexel;
    return (texture2D(uMask, uv).r - 0.5) * 2.0 * uMaskRange;
  }
`;

/** Uniforms mapping local (x, z) to mask UV. */
export function maskUniforms(coast: GridField) {
  const { width, height, step } = coast.spec;
  return {
    uMask: { value: coastMaskTexture(coast) },
    uMaskOrigin: { value: new THREE.Vector2(coast.minX, coast.minZ) },
    uMaskScale: { value: new THREE.Vector2(1 / (step * width), 1 / (step * height)) },
    uMaskHalfTexel: { value: new THREE.Vector2(0.5 / width, 0.5 / height) },
    uMaskRange: { value: MASK_RANGE },
  };
}
