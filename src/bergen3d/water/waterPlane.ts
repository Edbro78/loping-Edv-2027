import * as THREE from 'three';
import type { GridField } from '../data/grid';
import { MASK_GLSL, type MaskUniforms } from './coastMask';
import { rippleNormalMap } from './normalMap';
import { WAVE_TRAINS } from './waves';

/**
 * Fjord surface.
 *
 * Waves are four Gerstner trains (not a measured sea state). Trains marked open grow with the
 * distance from the OSM shoreline, so Vågen and the lakes stay small while Byfjorden, which is
 * wider, gets the larger ones. Ripples come from a generated normal map. The mirror pass reflects
 * the scene (sky colour, buildings, terrain) in the mean-sea-level plane.
 */

const G = 9.81;

function waveUniforms() {
  const a: THREE.Vector4[] = [];
  const b: THREE.Vector4[] = [];
  for (const t of WAVE_TRAINS) {
    const len = Math.hypot(t.dir[0], t.dir[1]);
    const k = (Math.PI * 2) / t.length;
    a.push(new THREE.Vector4(t.dir[0] / len, t.dir[1] / len, k, t.amp));
    b.push(new THREE.Vector4(t.steep, Math.sqrt(G * k), t.open ? 1 : 0, 0));
  }
  return { uWaveA: { value: a }, uWaveB: { value: b } };
}

const WAVE_GLSL = /* glsl */ `
  uniform vec4 uWaveA[4];
  uniform vec4 uWaveB[4];
  uniform float uTime;
  // 0 in a narrow harbour or lake, 1 in open water.
  float b3dShelter(float shore) { return smoothstep(20.0, 180.0, shore); }
  void b3dWave(vec2 xz, float shore, out vec3 disp, out vec3 nrm) {
    float shelter = b3dShelter(shore);
    disp = vec3(0.0);
    nrm = vec3(0.0, 1.0, 0.0);
    for (int i = 0; i < 4; i++) {
      float amp = uWaveA[i].w * (uWaveB[i].z > 0.5 ? shelter : mix(0.6, 1.0, shelter));
      vec2 d = uWaveA[i].xy;
      float k = uWaveA[i].z;
      float steep = uWaveB[i].x;
      float omega = uWaveB[i].y;
      float f = k * dot(d, xz) - omega * uTime;
      float s = sin(f);
      float c = cos(f);
      disp.x += d.x * steep * amp * c;
      disp.z += d.y * steep * amp * c;
      disp.y += amp * s;
      nrm.x -= d.x * k * amp * c;
      nrm.z -= d.y * k * amp * c;
      nrm.y -= steep * k * amp * s;
    }
  }
`;

export type WaterSurface = {
  mesh: THREE.Mesh;
  update(time: number): void;
  /** 0 day, 1 night. The mirror already reflects the darkened scene. */
  setNight(t: number): void;
  dispose(): void;
};

export function buildWater(coast: GridField, mask: MaskUniforms): WaterSurface {
  const w = coast.maxX - coast.minX;
  const d = coast.maxZ - coast.minZ;
  const step = 5;
  const geo = new THREE.PlaneGeometry(w, d, Math.round(w / step), Math.round(d / step));
  geo.rotateX(-Math.PI / 2);
  geo.translate(coast.minX + w / 2, 0, coast.minZ + d / 2);

  const pos = geo.attributes.position;
  const shore = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) shore[i] = coast.sample(pos.getX(i), pos.getZ(i));
  geo.setAttribute('aShore', new THREE.BufferAttribute(shore, 1));

  const normalMap = rippleNormalMap();
  const mirrorTarget = new THREE.WebGLRenderTarget(640, 360, { type: THREE.HalfFloatType });
  mirrorTarget.texture.colorSpace = THREE.LinearSRGBColorSpace;

  const uniforms = {
    ...mask,
    ...waveUniforms(),
    uTime: { value: 0 },
    uNight: { value: 0 },
    uSun: { value: 1 },
    uSunDir: { value: new THREE.Vector3(-1200, 700, 1400).normalize() },
    uDeep: { value: new THREE.Color('#0c1e27') },
    uShallow: { value: new THREE.Color('#1c4650') },
    uFoam: { value: new THREE.Color('#d7e3df') },
    uNormalMap: { value: normalMap },
    uMirror: { value: mirrorTarget.texture },
    uTextureMatrix: { value: new THREE.Matrix4() },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      ${WAVE_GLSL}
      attribute float aShore;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying float vShore;
      void main() {
        vec3 disp, nrm;
        b3dWave(position.xz, max(aShore, 0.0), disp, nrm);
        vec4 wpos = modelMatrix * vec4(position + disp, 1.0);
        vWorld = wpos.xyz;
        vNormal = normalize(mat3(modelMatrix) * nrm);
        vShore = aShore;
        gl_Position = projectionMatrix * viewMatrix * wpos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${MASK_GLSL}
      uniform float uTime, uNight, uSun;
      uniform vec3 uSunDir, uDeep, uShallow, uFoam;
      uniform sampler2D uNormalMap, uMirror;
      uniform mat4 uTextureMatrix;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying float vShore;
      void main() {
        float shore = b3dShore(vWorld.xz);
        if (shore <= 0.0) discard;

        vec2 flow = vec2(0.012, 0.006) * uTime;
        vec3 ripA = texture2D(uNormalMap, vWorld.xz * 0.03 + flow).xyz * 2.0 - 1.0;
        vec3 ripB = texture2D(uNormalMap, vWorld.xz * 0.09 - flow * 1.4).xyz * 2.0 - 1.0;
        float shelter = smoothstep(20.0, 180.0, max(vShore, 0.0));
        float rip = mix(0.1, 0.28, shelter);
        vec3 n = normalize(vec3(
          vNormal.x + (ripA.x + ripB.x) * rip,
          vNormal.y,
          vNormal.z + (ripA.z + ripB.z) * rip
        ));

        vec3 view = normalize(cameraPosition - vWorld);
        float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(n, view), 0.0, 1.0), 5.0);
        fres = clamp(fres, 0.05, mix(0.72, 0.86, shelter));

        vec4 mc = uTextureMatrix * vec4(vWorld, 1.0);
        vec2 uv = mc.xy / mc.w + n.xz * mix(0.004, 0.018, shelter);
        vec3 refl = texture2D(uMirror, clamp(uv, 0.001, 0.999)).rgb;

        vec3 water = mix(uShallow, uDeep, smoothstep(1.5, 30.0, shore));
        water = mix(water, water * 0.45, uNight);
        vec3 col = mix(water, refl, fres);

        vec3 sun = normalize(uSunDir);
        float spec = pow(max(dot(n, normalize(sun + view)), 0.0), mix(90.0, 220.0, shelter));
        col += vec3(1.0, 0.95, 0.85) * spec * uSun * mix(0.25, 0.7, shelter);

        float band = 1.0 - smoothstep(0.4, 5.0, shore);
        float wash = 1.0 - smoothstep(3.0, 14.0, shore);
        float lap = 0.5 + 0.5 * sin(shore * 1.7 - uTime * 1.3 + vWorld.x * 0.15);
        float crest = smoothstep(0.96, 0.84, vNormal.y) * shelter;
        float foam = clamp(band * 0.8 + wash * lap * 0.4 + crest * 0.8, 0.0, 1.0);
        col = mix(col, uFoam, foam * (1.0 - 0.55 * uNight));

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'water';
  const mirror = attachMirror(mesh, mirrorTarget, uniforms.uTextureMatrix.value);

  return {
    mesh,
    update(time) {
      uniforms.uTime.value = time;
    },
    setNight(t) {
      uniforms.uNight.value = t;
      uniforms.uSun.value = 1 - t;
    },
    dispose() {
      mirror.dispose();
      normalMap.dispose();
    },
  };
}

/** Planar reflection in y = 0, following three/examples Water (oblique clip, Slayvin/Lengyel). */
function attachMirror(mesh: THREE.Mesh, target: THREE.WebGLRenderTarget, textureMatrix: THREE.Matrix4) {
  const mirrorCamera = new THREE.PerspectiveCamera();
  const normal = new THREE.Vector3(0, 1, 0);
  const mirrorPos = new THREE.Vector3(0, 0, 0);
  const rotationMatrix = new THREE.Matrix4();
  const view = new THREE.Vector3();
  const targetPos = new THREE.Vector3();
  const lookAtPosition = new THREE.Vector3();
  const cameraPos = new THREE.Vector3();
  const clipPlane = new THREE.Vector4();
  const q = new THREE.Vector4();
  const mirrorPlane = new THREE.Plane();
  let rendering = false;

  mesh.onBeforeRender = (renderer, scene, camera) => {
    if (rendering) return;
    cameraPos.setFromMatrixPosition(camera.matrixWorld);
    view.subVectors(mirrorPos, cameraPos);
    if (view.dot(normal) > 0) return;

    rotationMatrix.extractRotation(camera.matrixWorld);
    lookAtPosition.set(0, 0, -1).applyMatrix4(rotationMatrix).add(cameraPos);
    view.reflect(normal).negate();
    targetPos.subVectors(mirrorPos, lookAtPosition).reflect(normal).negate();
    mirrorCamera.position.copy(view);
    mirrorCamera.up.set(0, 1, 0).applyMatrix4(rotationMatrix).reflect(normal);
    mirrorCamera.lookAt(targetPos);
    mirrorCamera.far = camera instanceof THREE.PerspectiveCamera ? camera.far : 20000;
    mirrorCamera.updateMatrixWorld();
    mirrorCamera.projectionMatrix.copy(camera.projectionMatrix);

    textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    textureMatrix.multiply(mirrorCamera.projectionMatrix);
    textureMatrix.multiply(mirrorCamera.matrixWorldInverse);

    mirrorPlane.setFromNormalAndCoplanarPoint(normal, mirrorPos);
    mirrorPlane.applyMatrix4(mirrorCamera.matrixWorldInverse);
    clipPlane.set(mirrorPlane.normal.x, mirrorPlane.normal.y, mirrorPlane.normal.z, mirrorPlane.constant);
    const p = mirrorCamera.projectionMatrix.elements;
    q.set((Math.sign(clipPlane.x) + p[8]) / p[0], (Math.sign(clipPlane.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
    clipPlane.multiplyScalar(2 / clipPlane.dot(q));
    p[2] = clipPlane.x;
    p[6] = clipPlane.y;
    p[10] = clipPlane.z + 1;
    p[14] = clipPlane.w;

    const prevTarget = renderer.getRenderTarget();
    const prevTone = renderer.toneMapping;
    const prevShadow = renderer.shadowMap.autoUpdate;
    rendering = true;
    mesh.visible = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(target);
    renderer.render(scene, mirrorCamera);
    mesh.visible = true;
    rendering = false;
    renderer.toneMapping = prevTone;
    renderer.shadowMap.autoUpdate = prevShadow;
    renderer.setRenderTarget(prevTarget);
  };

  return { dispose: () => target.dispose() };
}
