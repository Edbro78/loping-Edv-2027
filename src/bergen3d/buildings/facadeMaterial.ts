import * as THREE from 'three';

/**
 * Building material: MeshStandardMaterial (so lights, fog and shadows keep working) with a facade shader
 * injected. Windows, frames, muntins and cladding are procedural; no window geometry.
 *
 * Per-vertex attributes:
 *   aFacade = (u along the wall edge m, v above ground m, edge length m, eave height m)
 *   aInfo   = (style, storey height m, seed 0..1, window mode)
 */
export function createFacadeMaterial() {
  const uniforms = {
    uNight: { value: 0 },
    uSkyTop: { value: new THREE.Color('#7f9db4') },
    uSkyHorizon: { value: new THREE.Color('#c9d4dc') },
    uGround: { value: new THREE.Color('#3a3b38') },
  };

  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aFacade;
        attribute vec4 aInfo;
        varying vec4 vFacade;
        varying vec4 vInfo;
        varying vec3 vB3dWPos;
        varying vec3 vB3dWNormal;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vFacade = aFacade;
        vInfo = aInfo;
        vB3dWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vB3dWNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FACADE_GLSL}`)
      .replace('#include <color_fragment>', '#include <color_fragment>\nb3dFacade(diffuseColor.rgb);')
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nif (b3dRough >= 0.0) roughnessFactor = b3dRough;',
      )
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += b3dEmissive;',
      );
  };
  material.customProgramCacheKey = () => 'b3d-facade-v2';
  return { material, uniforms };
}

const FACADE_GLSL = /* glsl */ `
uniform float uNight;
uniform vec3 uSkyTop, uSkyHorizon, uGround;
varying vec4 vFacade;
varying vec4 vInfo;
varying vec3 vB3dWPos;
varying vec3 vB3dWNormal;

float b3dRough = -1.0;
vec3 b3dEmissive = vec3(0.0);

float b3dHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void b3dFacade(inout vec3 col) {
  float style = floor(vInfo.x + 0.5);
  vec3 P = vB3dWPos;

  if (style < 0.5) {
    // Roofs: tile/sheet courses parallel to the eaves on pitched roofs, mottling on flat roofs.
    float pitched = 1.0 - step(0.97, vB3dWNormal.y);
    float course = fract(P.y / 0.32);
    float n = b3dHash(floor(P.xz * 1.5));
    float courses = mix(0.8 + 0.2 * smoothstep(0.0, 0.3, course), 0.91, smoothstep(0.03, 0.1, fwidth(P.y)));
    col *= mix(0.93 + 0.1 * n, courses, pitched);
    b3dRough = 0.8;
    return;
  }

  float u = vFacade.x;
  float v = vFacade.y;
  float L = vFacade.z;
  float eave = vFacade.w;
  float fh = max(vInfo.y, 2.4);
  float seed = vInfo.z;
  float mode = floor(vInfo.w + 0.5);
  // Metres covered by one pixel: detail finer than this is faded to its average to avoid moiré.
  float px = max(max(fwidth(u), fwidth(v)), 1e-4);

  // Cladding; each pattern fades to its mean tone once it gets smaller than a few pixels.
  if (style < 1.5) {
    col *= 0.95 + 0.06 * b3dHash(floor(vec2(u, v) * 3.0) + seed * 50.0);
    float band = 1.0 - smoothstep(0.0, 0.08, fract(v / fh) * fh);
    col *= 1.0 - 0.07 * mix(band, 0.08 / fh, smoothstep(0.03, 0.08, px));
  } else if (style < 2.5) {
    float row = floor(v / 0.075);
    float shift = 0.5 * mod(row, 2.0);
    float bu = fract(u / 0.25 + shift);
    float bv = fract(v / 0.075);
    float mortar = max(1.0 - smoothstep(0.0, 0.05, bu), 1.0 - smoothstep(0.0, 0.14, bv));
    float tone = 0.88 + 0.2 * b3dHash(vec2(floor(u / 0.25 + shift), row));
    float fade = smoothstep(0.012, 0.04, px);
    col = mix(mix(col * tone, vec3(0.55, 0.53, 0.5), mortar * 0.7), mix(col * 0.98, vec3(0.55, 0.53, 0.5), 0.14), fade);
  } else if (style < 3.5) {
    // Bergen timber house: horizontal weatherboards with a shadow line under each board.
    float boards = 0.8 + 0.2 * smoothstep(0.0, 0.18, fract(v / 0.19));
    col *= mix(boards, 0.95, smoothstep(0.02, 0.07, px));
    float corner = min(u, L - u);
    if (corner < 0.12 && L > 1.0) col = mix(col, vec3(0.93, 0.92, 0.88), 0.85 * (1.0 - smoothstep(0.06, 0.15, px)));
  } else {
    // Bryggen: vertical boards, each plank slightly different.
    float b = fract(u / 0.17);
    float plank = 0.92 + 0.12 * b3dHash(vec2(floor(u / 0.17), seed * 31.0 + floor(v / 2.6)));
    float boards = (0.84 + 0.16 * smoothstep(0.0, 0.12, b) * smoothstep(1.0, 0.86, b)) * plank;
    col *= mix(boards, 0.95, smoothstep(0.02, 0.07, px));
  }

  if (mode < 0.5 || L < 1.6) return;

  // Window grid: bays along the edge, one row per storey.
  float bayW = style > 3.5 ? 1.6 : style > 2.5 ? 2.3 : style > 1.5 ? 2.7 : 3.0;
  float bays = max(1.0, floor(L / bayW));
  float bw = L / bays;
  float bay = floor(u / bw);
  float fl = floor(v / fh);
  float wx = u - (bay + 0.5) * bw;
  float wy = v - fl * fh;
  float ww = style > 3.5 ? 0.75 : style > 2.5 ? 0.85 : style > 1.5 ? 1.2 : 1.5;
  float wh = style > 3.5 ? 1.0 : style > 2.5 ? 1.35 : 1.5;
  float sill = style > 3.5 ? 0.9 : 0.85;
  bool shop = mode > 1.5 && fl < 0.5;
  if (shop) { ww = bw * 0.82; wh = fh * 0.72; sill = 0.15; }

  bool gable = v > eave + 0.25;
  if (gable) {
    // Timber gables get a single loft window centred under the ridge.
    if (style < 2.5) return;
    wx = u - 0.5 * L;
    wy = v - eave;
    ww = style > 3.5 ? 0.7 : 0.8;
    wh = 0.9;
    sill = 0.6;
  } else if (fl < 0.0 || v > eave - 0.35 || fl * fh + sill + wh > eave - 0.15) {
    return;
  }
  wy -= sill;

  // Antialiased coverage: window, glass inside the frame, muntins.
  float hx = ww * 0.5;
  float win = (1.0 - smoothstep(hx - px, hx + px, abs(wx))) * smoothstep(-px, px, wy) * (1.0 - smoothstep(wh - px, wh + px, wy));
  float frame = shop ? 0.06 : 0.08;
  float glass = (1.0 - smoothstep(hx - frame - px, hx - frame + px, abs(wx)))
    * smoothstep(frame - px, frame + px, wy) * (1.0 - smoothstep(wh - frame - px, wh - frame + px, wy));
  if (style > 2.5) {
    // Muntins: Bryggen 2 × 3 panes, timber houses 2 × 2.
    float m = 0.025 + px;
    float bar = 1.0 - smoothstep(m - px, m, abs(wx));
    if (style > 3.5) {
      bar = max(bar, 1.0 - smoothstep(m - px, m, abs(wy - wh / 3.0)));
      bar = max(bar, 1.0 - smoothstep(m - px, m, abs(wy - 2.0 * wh / 3.0)));
    } else {
      bar = max(bar, 1.0 - smoothstep(m - px, m, abs(wy - wh * 0.55)));
    }
    glass *= 1.0 - bar * (1.0 - smoothstep(0.02, 0.06, px));
  }

  // Far away the grid becomes its average: coverage of window per bay and storey.
  float far = smoothstep(0.12, 0.45, px);
  float coverage = (gable ? 0.0 : (ww * wh) / (bw * fh));
  win = mix(win, coverage, far);
  glass = mix(glass, 0.75, far);
  if (win < 0.002) return;

  vec3 frameCol = style > 1.5 ? vec3(0.9, 0.89, 0.84) : vec3(0.17, 0.18, 0.19);
  vec3 N = normalize(vB3dWNormal);
  vec3 V = normalize(cameraPosition - P);
  vec3 R = reflect(-V, N);
  vec3 sky = R.y > 0.0
    ? mix(uSkyHorizon, uSkyTop, pow(R.y, 0.6))
    : mix(uSkyHorizon, uGround, min(1.0, -R.y * 4.0));
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);

  float lit = gable
    ? step(0.75, b3dHash(vec2(seed * 41.0, L)))
    : step(0.6, b3dHash(vec2(bay + seed * 101.0 + L * 7.31, fl + seed * 17.0)));
  vec3 lamp = mix(vec3(1.0, 0.66, 0.36), vec3(1.0, 0.85, 0.64), b3dHash(vec2(bay, fl) + seed * 3.0));
  lamp *= shop ? 2.6 : 1.7;

  // Far away, a fixed share of windows is lit instead of the per-window pick.
  lit = mix(lit, 0.3, far);
  vec3 glassCol = vec3(0.025, 0.028, 0.032);
  vec3 windowCol = mix(frameCol, glassCol, glass);
  col = mix(col, windowCol, win);
  b3dRough = mix(0.85, mix(0.6, 0.08, glass), win);
  b3dEmissive = (sky * (0.1 + 0.6 * fres) * (1.0 - 0.75 * uNight) + lamp * lit * uNight) * glass * win;
}
`;
