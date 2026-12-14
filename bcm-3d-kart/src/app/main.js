import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { N8AOPass } from 'n8ao';

const D = window.SCENE_DATA;
const $ = (id) => document.getElementById(id);
const setStatus = (t, pct) => {
  if (typeof window.setKartLoad === 'function' && pct != null) window.setKartLoad(pct, t);
  else {
    const e = $('loadtxt');
    if (e && t) e.textContent = t;
  }
};
function showLoadRetry(msg) {
  setStatus(msg || 'Kunne ikke laste 3D-kartet');
  const meter = $('loadmeter');
  if (meter && !meter.querySelector('#loadretry')) {
    const btn = document.createElement('button');
    btn.id = 'loadretry';
    btn.type = 'button';
    btn.textContent = 'Prøv igjen';
    btn.style.cssText =
      'margin-top:14px;background:var(--o,#ff6a1a);border:none;color:#fff;font-weight:700;padding:10px 18px;border-radius:10px;cursor:pointer';
    btn.onclick = () => location.reload();
    meter.appendChild(btn);
  }
  const box = $('loading');
  if (box) box.classList.remove('done');
}

function b64i16(s) {
  const bin = atob(s); const n = bin.length;
  const buf = new Uint8Array(n);
  for (let i = 0; i < n; i++) buf[i] = bin.charCodeAt(i);
  return new Int16Array(buf.buffer);
}
function hash(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

const isIOS =
  /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMobile =
  isIOS ||
  /Android/i.test(navigator.userAgent) ||
  Math.min(screen.width, screen.height) < 600 ||
  window.matchMedia('(max-width: 840px), (pointer: coarse)').matches;
// Mobil: svært lav LOD — WebGL OOM / context-lost er vanlig i alle telefonnettlesere
const DETAIL = isMobile ? 0.14 : 1.4;
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, isMobile ? 24 : 0)));

// ---------------------------------------------------------------- renderer
let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    antialias: !isMobile,
    powerPreference: isMobile ? 'low-power' : 'high-performance',
    logarithmicDepthBuffer: !isMobile,
    preserveDrawingBuffer: false,
    failIfMajorPerformanceCaveat: false,
  });
} catch (err) {
  setStatus('Denne enheten støtter ikke 3D-kartet (WebGL).');
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1 : 1.75));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = !isMobile;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.domElement.addEventListener(
  'webglcontextlost',
  (e) => {
    e.preventDefault();
    window.__pause = true;
    if (window.__api?.state) window.__api.state.playing = false;
    const box = $('loading');
    showLoadRetry('Lite minne i nettleseren — trykk Prøv igjen.');
  },
  false,
);
renderer.domElement.style.width = '100%';
renderer.domElement.style.height = '100%';
renderer.domElement.style.display = 'block';
$('app').appendChild(renderer.domElement);
const maxTex = renderer.capabilities.maxTextureSize;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 2, 60000);
camera.position.set(0, 2500, 4500);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.49; controls.minDistance = 30; controls.maxDistance = 20000;
controls.target.set(800, 0, 0);

// ---------------------------------------------------------------- post-processing (photoreal pipeline)
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uContrast: { value: 1.02 }, uSat: { value: 1.08 }, uVig: { value: 0.16 }, uGrain: { value: 0.008 }, uWarm: { value: 0.01 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime, uContrast, uSat, uVig, uGrain, uWarm; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + uTime*0.0) * 43758.5453 + uTime); }
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float l = dot(c, vec3(0.2126,0.7152,0.0722));
      c = mix(vec3(l), c, uSat);                                  // saturation
      c = (c - 0.5) * uContrast + 0.5;                            // contrast (S-curve-ish)
      c += vec3(uWarm, uWarm*0.4, -uWarm) * (l - 0.35);           // split toning: warm highlights, cool shadows
      vec2 q = vUv - 0.5; c *= 1.0 - uVig * dot(q, q) * 2.2;      // vignette
      c += (h(vUv * 1000.0) - 0.5) * uGrain;                      // film grain
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};
let composer = null, aoPass = null, bloomPass = null, gradePass = null, smaaPass = null, quality = isMobile ? 'rask' : 'ultra';
function setupComposer() {
  const w = window.innerWidth, h = window.innerHeight;
  if (composer) { composer.dispose(); composer = null; }
  if (quality === 'rask') { renderer.setPixelRatio(1); renderer.setSize(w, h); return; }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality === 'ultra' ? 1.5 : 1.15)); renderer.setSize(w, h);
  composer = new EffectComposer(renderer);
  aoPass = new N8AOPass(scene, camera, w, h);
  Object.assign(aoPass.configuration, { aoRadius: 3.2, distanceFalloff: 1.2, intensity: 1.5, halfRes: quality !== 'ultra', aoSamples: quality === 'ultra' ? 16 : 8, denoiseSamples: 8, denoiseRadius: 10, color: new THREE.Color(0x3a4558), gammaCorrection: false });
  composer.addPass(aoPass);
  bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.22, 0.45, 6.0); composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  gradePass = new ShaderPass(GradeShader); composer.addPass(gradePass);
  if (quality === 'ultra') { smaaPass = new SMAAPass(w * renderer.getPixelRatio(), h * renderer.getPixelRatio()); composer.addPass(smaaPass); }
  composer.setSize(w, h);
}
function renderFrame() { if (composer) { gradePass.uniforms.uTime.value = performance.now() * 0.001; composer.render(); } else renderer.render(scene, camera); }

// ---------------------------------------------------------------- terrain grid
const G = D.grid; const NX = G.nx, NY = G.ny, STEP = G.step, GX0 = G.x0, GY1 = G.y1;
const HQ = b64i16(G.h);
function hAt(x, y) { // local x east, y north (meters)
  const fi = (x - GX0) / STEP, fj = (GY1 - y) / STEP;
  let i = Math.floor(fi), j = Math.floor(fj);
  if (i < 0 || j < 0 || i >= NX - 1 || j >= NY - 1) return 0;
  const ax = fi - i, ay = fj - j; const k = j * NX + i;
  const h = (HQ[k] * (1 - ax) + HQ[k + 1] * ax) * (1 - ay) + (HQ[k + NX] * (1 - ax) + HQ[k + NX + 1] * ax) * ay;
  return h / 10;
}
const [CX0, CY0, CX1, CY1] = D.core; const [FX0, FY0, FX1, FY1] = D.full;

// ---------------------------------------------------------------- sky + light
const sky = new Sky(); sky.scale.setScalar(50000); scene.add(sky);
const sun = new THREE.Vector3();
const sunLight = new THREE.DirectionalLight(0xfff1dc, 3.2);
sunLight.castShadow = !isMobile;
if (!isMobile) sunLight.shadow.mapSize.set(4096, 4096);
// SH_EXT må ligge i modul-scope: frame() bruker den alltid (ikke inne i if).
const SH_EXT = 900 * Math.sqrt(DETAIL);
const SC = sunLight.shadow.camera; SC.left = -SH_EXT; SC.right = SH_EXT; SC.top = SH_EXT; SC.bottom = -SH_EXT; SC.near = 10; SC.far = 6000;
sunLight.shadow.bias = -0.0004; sunLight.shadow.normalBias = 1.2;
scene.add(sunLight); scene.add(sunLight.target);
const hemi = new THREE.HemisphereLight(0xd7e8ff, 0x6b7a55, 1.9); scene.add(hemi);
scene.fog = new THREE.FogExp2(0xb7d4ea, 0.000035);
const pmrem = new THREE.PMREMGenerator(renderer);
let envRT = null; const glassMats = []; let lampPool = null; const winMats = []; let waterMat = null;
/** Fast belysning: klart solskinn (ingen lysvalg i UI). */
const LIGHT = isMobile
  ? { elev: 50, azim: 220, turb: 1.8, ray: 0.9, exp: 1.28, fog: 0xc4dced, sunC: 0xfff6e4, sunI: 5.2, hemi: 2.2, lamps: 0.04, win: 0.02 }
  : { elev: 48, azim: 220, turb: 2.0, ray: 1.0, exp: 1.15, fog: 0xb7d4ea, sunC: 0xfff4dc, sunI: 4.6, hemi: 1.9, lamps: 0.06, win: 0.02 };
function applyLight() {
  const L = LIGHT;
  const u = sky.material.uniforms;
  u.turbidity.value = L.turb; u.rayleigh.value = L.ray; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.82;
  const phi = THREE.MathUtils.degToRad(90 - L.elev), theta = THREE.MathUtils.degToRad(180 - L.azim);
  sun.setFromSphericalCoords(1, phi, theta);
  u.sunPosition.value.copy(sun);
  renderer.toneMappingExposure = L.exp;
  scene.fog.color.setHex(L.fog); scene.fog.density = 0.000035;
  if (gradePass) { gradePass.uniforms.uWarm.value = 0.01; gradePass.uniforms.uVig.value = 0.14; }
  if (bloomPass) { bloomPass.strength = 0.12; bloomPass.threshold = 6.0; }
  for (const m of glassMats) { m.envMap = envRT ? envRT.texture : null; m.needsUpdate = true; }
  sunLight.color.setHex(L.sunC); sunLight.intensity = L.sunI; hemi.intensity = L.hemi;
  const envScene = new THREE.Scene(); const s2 = new Sky(); s2.scale.setScalar(1000);
  Object.assign(s2.material.uniforms.turbidity, { value: L.turb }); s2.material.uniforms.rayleigh.value = L.ray;
  s2.material.uniforms.sunPosition.value.copy(sun); envScene.add(s2);
  if (envRT) envRT.dispose();
  envRT = null;
  if (isMobile) {
    scene.environment = null;
    scene.environmentIntensity = 0;
    if (waterMat) { waterMat.envMap = null; waterMat.needsUpdate = true; }
  } else {
    envRT = pmrem.fromScene(envScene, 0, 1, 2000);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.06;
    if (waterMat) { waterMat.envMap = envRT.texture; waterMat.needsUpdate = true; }
  }
  if (lampHeadMat) lampHeadMat.emissiveIntensity = 0.1 + L.lamps;
  if (routeMat) routeMat.uniforms.uGlow.value = 1;
  if (lampPool) { lampPool.visible = false; }
  for (const m of winMats) m.emissiveIntensity = L.win;
}

// ---------------------------------------------------------------- map textures (canvas)
function decodeLayer(s) {
  const a = b64i16(s); let p = 0; const n = a[p++]; const items = [];
  for (let i = 0; i < n; i++) {
    const nr = a[p++]; const rings = [];
    for (let r = 0; r < nr; r++) { const m = a[p++]; const ring = new Float32Array(m * 2); for (let k = 0; k < m * 2; k++) ring[k] = a[p++] / 2; rings.push(ring); }
    items.push(rings);
  }
  return items;
}
const LAY = {}; for (const k in D.layers) LAY[k] = decodeLayer(D.layers[k]);

function noisePattern(ctx, base, dots, size = 64, n = 900, rmin = 0.6, rmax = 1.8) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, size, size);
  for (let i = 0; i < n; i++) { g.fillStyle = dots[(Math.random() * dots.length) | 0]; g.globalAlpha = 0.35 + Math.random() * 0.5; g.beginPath(); g.arc(Math.random() * size, Math.random() * size, rmin + Math.random() * (rmax - rmin), 0, 6.283); g.fill(); }
  g.globalAlpha = 1; return ctx.createPattern(c, 'repeat');
}
function drawMap(W, Hh, X0, Y0, X1, Y1, detail) {
  const cv = document.createElement('canvas'); cv.width = W; cv.height = Hh; const ctx = cv.getContext('2d');
  const sx = W / (X1 - X0), sy = Hh / (Y1 - Y0); const ppm = sx;
  const P = {
    base: noisePattern(ctx, '#6f7a4b', ['#5c6a3c', '#7d8656', '#646b48', '#86825e'], 64, 500),
    wood: noisePattern(ctx, '#2f4a24', ['#24391b', '#3b5a2c', '#1d2f16', '#446332'], 64, 900, 1, 3),
    scrub: noisePattern(ctx, '#5b6c3a', ['#4a5a2e', '#6d7c45', '#3e4d26'], 64, 600),
    grass: noisePattern(ctx, '#7f9d4f', ['#8fae5a', '#728f45', '#94b062'], 64, 400),
    park: noisePattern(ctx, '#6f9445', ['#7ea552', '#628639', '#86ad5c'], 64, 400),
    garden: noisePattern(ctx, '#7c9653', ['#6c8746', '#8ba460', '#9aa86b'], 64, 300),
    resid: noisePattern(ctx, '#a39d91', ['#958f83', '#aea89c', '#8a857a'], 64, 200),
    rock: noisePattern(ctx, '#8b877b', ['#77736a', '#9d998e', '#6a675f'], 64, 500),
    fell: noisePattern(ctx, '#7c7d5a', ['#6b6c4c', '#8d8c68', '#868173'], 64, 500),
    wet: noisePattern(ctx, '#6b7d55', ['#5b6e4a', '#7a8a63', '#4d6b62'], 64, 400),
  };
  const tx = (x) => (x - X0) * sx, ty = (y) => (Y1 - y) * sy;
  function pathRings(rings) {
    ctx.beginPath();
    for (const r of rings) { for (let k = 0; k < r.length; k += 2) { const X = tx(r[k]), Y = ty(r[k + 1]); if (k === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); } ctx.closePath(); }
  }
  function fillLayer(key, style) { const L = LAY[key]; if (!L) return; ctx.fillStyle = style; ctx.strokeStyle = style; ctx.lineWidth = 1.5; ctx.setLineDash([]); for (const it of L) { pathRings(it); ctx.fill('evenodd'); if (key !== 'water') ctx.stroke(); } }
  function strokeLayer(key, style, wm, minpx = 0.6, dash = null, cap = 'round') {
    const L = LAY[key]; if (!L) return; ctx.strokeStyle = style; ctx.lineWidth = Math.max(minpx, wm * ppm); ctx.lineCap = cap; ctx.lineJoin = 'round';
    ctx.setLineDash(dash ? dash.map((v) => v * ppm) : []);
    for (const it of L) { const r = it[0]; ctx.beginPath(); for (let k = 0; k < r.length; k += 2) { const X = tx(r[k]), Y = ty(r[k + 1]); if (k === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); } ctx.stroke(); }
    ctx.setLineDash([]);
  }
  ctx.fillStyle = P.base; ctx.fillRect(0, 0, W, Hh);
  fillLayer('fell', P.fell); fillLayer('rock', P.rock); fillLayer('wet', P.wet); fillLayer('farm', '#a3ad6b');
  fillLayer('scrub', P.scrub); fillLayer('wood', P.wood);
  fillLayer('resid', P.resid); fillLayer('commer', '#c9bdb0'); fillLayer('indust', '#b9b3ab'); fillLayer('school', '#cfc4ae');
  fillLayer('cemetery', noisePattern(ctx, '#5d7a45', ['#4f6b3a', '#6a8650', '#56713f'], 64, 500)); fillLayer('grass', P.grass); fillLayer('garden', P.garden); fillLayer('park', P.park);
  fillLayer('pitch', '#4f9a3f');
  for (const it of LAY.pitch || []) { // proper football pitch markings, mowing stripes
    const r = it[0]; const ring = []; for (let k = 0; k < r.length; k += 2) ring.push(new THREE.Vector2(r[k], r[k + 1])); const R = minRect(ring); if (!R) continue;
    const L = R.u1 - R.u0, W = R.v1 - R.v0; if (L < 30 || W < 18 || L / W > 2.4) continue;
    const pt = (u, v) => [tx(u * R.ux - v * R.uy), ty(u * R.uy + v * R.ux)]; const m = 2.2; const u0 = R.u0 + m, u1 = R.u1 - m, v0 = R.v0 + m, v1 = R.v1 - m, um = (u0 + u1) / 2, vm = (v0 + v1) / 2, l = u1 - u0, w = v1 - v0;
    const poly = (P, fill) => { ctx.beginPath(); P.forEach(([u, v], i) => { const [X, Y] = pt(u, v); i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); }); ctx.closePath(); if (fill) { ctx.fillStyle = fill; ctx.fill(); } else ctx.stroke(); };
    for (let k = 0; k < 12; k++) if (k % 2) poly([[u0 + l * k / 12, v0], [u0 + l * (k + 1) / 12, v0], [u0 + l * (k + 1) / 12, v1], [u0 + l * k / 12, v1]], 'rgba(255,255,255,0.07)');
    ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = Math.max(1, 0.14 * ppm);
    poly([[u0, v0], [u1, v0], [u1, v1], [u0, v1]]); poly([[um, v0], [um, v1]]);
    const sc = Math.min(1, w / 68), pa = 16.5 * sc * (l / 105 < 1 ? l / 105 : 1), pw = 40.3 * sc, ga = 5.5 * sc, gw = 18.3 * sc;
    for (const [e, d] of [[u0, 1], [u1, -1]]) { poly([[e, vm - pw / 2], [e + d * pa, vm - pw / 2], [e + d * pa, vm + pw / 2], [e, vm + pw / 2]]); poly([[e, vm - gw / 2], [e + d * ga, vm - gw / 2], [e + d * ga, vm + gw / 2], [e, vm + gw / 2]]); }
    ctx.beginPath(); for (let a = 0; a <= 40; a++) { const t = a / 40 * 6.283; const [X, Y] = pt(um + Math.cos(t) * 9.15 * sc, vm + Math.sin(t) * 9.15 * sc); a ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); } ctx.stroke();
  } fillLayer('track', '#b5553f'); fillLayer('playground', '#c7b98f'); fillLayer('sand', '#d9cc9f');
  fillLayer('area_ped', '#d8d2c6'); fillLayer('area_pier', '#a99f8f');
  { const bx = LUNGEGARD_BOX; ctx.save(); ctx.beginPath(); ctx.rect(tx(bx[0]), ty(bx[3]), (bx[2] - bx[0]) * sx, (bx[3] - bx[1]) * sy); ctx.clip();
    const shore = noisePattern(ctx, '#9a9282', ['#7d7668', '#b8b0a0', '#6b665c', '#c9c2b2', '#5a564e'], 64, 1400, 0.5, 2.4);
    ctx.fillStyle = shore; ctx.beginPath(); SHORE_POLY().forEach(([x, y], i) => i ? ctx.lineTo(tx(x), ty(y)) : ctx.moveTo(tx(x), ty(y))); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = shore; ctx.lineWidth = 9 * ppm; ctx.lineJoin = 'round'; for (const it of LAY.water || []) { pathRings(it); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(70,64,55,0.55)'; ctx.lineWidth = 2.5 * ppm; for (const it of LAY.water || []) { pathRings(it); ctx.stroke(); } ctx.restore(); }
  ctx.globalCompositeOperation = 'destination-out'; fillLayer('water', '#000'); ctx.globalCompositeOperation = 'source-over';
  strokeLayer('stream', '#2e6382', 2.2, 0.5);
  // roads: casing then fill
  const roads = [['r_major', 15, '#f3f0e8'], ['r_sec', 12, '#f6f2ea'], ['r_ter', 10, '#f7f4ee'], ['r_minor', 7, '#efebe4'], ['r_service', 4.5, '#e7e2d8'], ['r_ped', 5, '#e6ddcc']];
  if (detail) {
    strokeLayer('r_path', '#cdb88f', 2.0, 0.6, [3, 1.5]); strokeLayer('r_cycle', '#b9c7cf', 2.2, 0.6); strokeLayer('r_steps', '#b8a586', 2.2, 0.6, [0.6, 0.6], 'butt');
  } else strokeLayer('r_path', '#b4a07a', 1.6, 0.4);
  for (const [k, w] of roads) strokeLayer(k, '#7d776d', w + 2.2, 0.8);
  for (const [k, w, c] of roads) strokeLayer(k, k === 'r_major' || k === 'r_sec' ? '#5e5f63' : '#6b6b6e', w, 0.6);
  if (detail) { // lane markings
    strokeLayer('r_major', 'rgba(255,255,255,0.75)', 0.25, 0.4, [3, 4], 'butt'); strokeLayer('r_sec', 'rgba(255,255,255,0.7)', 0.22, 0.4, [3, 5], 'butt');
  }
  strokeLayer('pier', '#9d917f', 5, 0.6);
  strokeLayer('rail', '#5d5650', 3.2, 0.6); strokeLayer('rail', '#b9b1a5', 1.2, 0.4, [1.5, 1.2], 'butt'); strokeLayer('tram', '#7a6f66', 2.4, 0.5);
  return cv;
}

// ---------------------------------------------------------------- terrain mesh
function buildTerrain() {
  // Mobil: hvert 2. gridpunkt → ~4× færre vertices (ellers OOM under normal-compute)
  const stride = isMobile ? 2 : 1;
  const nx = Math.floor((NX - 1) / stride) + 1;
  const ny = Math.floor((NY - 1) / stride) + 1;
  const pos = new Float32Array(nx * ny * 3);
  const uvC = new Float32Array(nx * ny * 2);
  const uvF = new Float32Array(nx * ny * 2);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const gi = Math.min(i * stride, NX - 1);
    const gj = Math.min(j * stride, NY - 1);
    const k = j * nx + i;
    const hk = gj * NX + gi;
    const x = GX0 + gi * STEP;
    const y = GY1 - gj * STEP;
    pos[k * 3] = x;
    pos[k * 3 + 1] = HQ[hk] / 10;
    pos[k * 3 + 2] = -y;
    uvC[k * 2] = (x - CX0) / (CX1 - CX0);
    uvC[k * 2 + 1] = (y - CY0) / (CY1 - CY0);
    uvF[k * 2] = (x - FX0) / (FX1 - FX0);
    uvF[k * 2 + 1] = (y - FY0) / (FY1 - FY0);
  }
  const idxC = [];
  const idxF = [];
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i;
    const b = a + 1;
    const c = a + nx;
    const d = c + 1;
    const x = GX0 + (Math.min(i * stride, NX - 1) + 0.5 * stride) * STEP;
    const y = GY1 - (Math.min(j * stride, NY - 1) + 0.5 * stride) * STEP;
    const inC = x > CX0 + STEP && x < CX1 - STEP && y > CY0 + STEP && y < CY1 - STEP;
    (inC ? idxC : idxF).push(a, c, b, b, c, d);
  }
  const posA = new THREE.BufferAttribute(pos, 3);
  const g0 = new THREE.BufferGeometry();
  g0.setAttribute('position', posA);
  g0.setIndex(idxC.concat(idxF));
  g0.computeVertexNormals();
  const nrm = g0.getAttribute('normal');
  const mk = (idx, uv) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', posA);
    g.setAttribute('normal', nrm);
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  };
  return { core: mk(idxC, uvC), far: mk(idxF, uvF) };
}

// ---------------------------------------------------------------- buildings
const inGrid = (x, y) => x >= GX0 + 1 && x <= GX0 + (NX - 1) * STEP - 1 && y <= GY1 - 1 && y >= GY1 - (NY - 1) * STEP + 1;
function hMesh(x, y) { // exact height of the rendered terrain triangle
  const fi = (x - GX0) / STEP, fj = (GY1 - y) / STEP;
  const i = Math.floor(fi), j = Math.floor(fj);
  if (i < 0 || j < 0 || i >= NX - 1 || j >= NY - 1) return 0;
  const ax = fi - i, ay = fj - j, k = j * NX + i;
  const a = HQ[k] / 10, b = HQ[k + 1] / 10, c = HQ[k + NX] / 10, d = HQ[k + NX + 1] / 10;
  if (ax + ay < 1) return a + (b - a) * ax + (c - a) * ay;
  return d + (c - d) * (1 - ax) + (b - d) * (1 - ay);
}
function canvasTex(w, h, draw, rep = true, hiRes = true) {
  const k = (!isMobile && hiRes && w <= 512 && h <= 512 && w * h >= 4096) ? 2 : 1;
  const c = document.createElement('canvas'); c.width = w * k; c.height = h * k; const g = c.getContext('2d'); g.scale(k, k); draw(g, w, h);
  const t = new THREE.CanvasTexture(c); if (rep) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = isMobile ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());
  t.generateMipmaps = !isMobile;
  if (isMobile) t.minFilter = THREE.LinearFilter;
  return t;
}
function speckle(g, w, h, n, cols, a0 = 0.05, a1 = 0.2, r0 = 0.5, r1 = 1.6) {
  for (let i = 0; i < n; i++) { g.globalAlpha = a0 + Math.random() * (a1 - a0); g.fillStyle = cols[(Math.random() * cols.length) | 0]; g.beginPath(); g.arc(Math.random() * w, Math.random() * h, r0 + Math.random() * (r1 - r0), 0, 6.283); g.fill(); }
  g.globalAlpha = 1;
}
// one texture tile = 7 m wide x 3.2 m (one storey) tall
function shopAtlasTiles(g, v, lit) { // tile = 7 m x 4 m storefront
  const signC = ['#1f2937', '#7f1d1d', '#14532d', '#1e3a8a', '#0f172a', '#78350f', '#4c1d95', '#111827'][v % 8];
  const names = ['KAFÉ', 'BAKERI', 'APOTEK', 'KIOSK', 'SKO', 'BOKHANDEL', 'BLOMSTER', 'RESTAURANT', 'FRISØR', 'OPTIKER', 'SPORT', 'VINMONOPOL', 'GULL', 'MOTE', 'BAR', 'DELI'];
  if (!lit) { g.fillStyle = '#d8d2c6'; g.fillRect(0, 0, 256, 128); g.fillStyle = 'rgba(0,0,0,0.12)'; for (let y = 0; y < 128; y += 16) g.fillRect(0, y, 256, 1); }
  else { g.fillStyle = '#000'; g.fillRect(0, 0, 256, 128); }
  if (!lit) { g.fillStyle = signC; g.fillRect(6, 6, 244, 24); g.fillStyle = '#f8fafc'; g.font = '800 16px system-ui, Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(names[v], 128, 19); }
  const door = v % 3 === 0;
  for (const [x, w] of door ? [[12, 150], [196, 48]] : [[12, 112], [132, 112]]) {
    if (!lit) { g.fillStyle = '#2b2b2b'; g.fillRect(x - 3, 34, w + 6, 90); }
    const gr = g.createLinearGradient(0, 38, 0, 120);
    if (lit) { gr.addColorStop(0, '#ffe2a8'); gr.addColorStop(1, '#c98a3a'); } else { gr.addColorStop(0, '#3a4a58'); gr.addColorStop(0.55, '#6b5a45'); gr.addColorStop(1, '#a3855c'); }
    g.fillStyle = gr; g.fillRect(x, 38, w, 82);
    if (!lit) { g.fillStyle = 'rgba(255,255,255,0.16)'; g.beginPath(); g.moveTo(x + 8, 38); g.lineTo(x + w * 0.45, 38); g.lineTo(x, 100); g.lineTo(x, 70); g.fill();
      for (let k = 0; k < 4; k++) { g.fillStyle = ['#e11d48', '#f59e0b', '#22c55e', '#3b82f6', '#f8fafc'][(v + k) % 5]; g.fillRect(x + 10 + k * (w / 4.5), 96, w / 7, 18); } // goods on display
      g.fillStyle = '#2b2b2b'; g.fillRect(x + w / 2 - 1.5, 38, 3, 82); }
  }
  if (!lit) { g.fillStyle = '#bfb8ab'; g.fillRect(0, 120, 256, 8); }
}
function atlasTex(drawTile) { // 4x4 tiles, each 256x128 logical (512x256 px)
  const c = document.createElement('canvas'); c.width = 2048; c.height = 1024; const g = c.getContext('2d'); g.scale(2, 2);
  for (let ty = 0; ty < 4; ty++) for (let tx = 0; tx < 4; tx++) { g.save(); g.translate(tx * 256, ty * 128); g.beginPath(); g.rect(0, 0, 256, 128); g.clip(); drawTile(g, tx + ty * 4); g.restore(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(0.25, 0.25); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); return t;
}
function windowPane(g, x, y, w, h, v) { // glass with one of several interiors
  const gr = g.createLinearGradient(0, y, 0, y + h); const tint = [['#2c3d4f', '#8aa0b4'], ['#26323e', '#6c8093'], ['#334454', '#9fb2c2'], ['#1f2b36', '#58697a']][v % 4];
  gr.addColorStop(0, tint[0]); gr.addColorStop(1, tint[1]); g.fillStyle = gr; g.fillRect(x, y, w, h);
  const k = v % 7;
  if (k === 1) { g.fillStyle = '#e9e1d0'; g.fillRect(x, y, w * 0.22, h); g.fillRect(x + w * 0.78, y, w * 0.22, h); }                 // curtains
  if (k === 2) { g.fillStyle = '#d9d4c8'; g.fillRect(x, y, w, h * (0.25 + (v % 3) * 0.2)); for (let yy = y; yy < y + h * 0.6; yy += 3) { g.fillStyle = 'rgba(0,0,0,0.08)'; g.fillRect(x, yy, w, 1); } } // blinds
  if (k === 3) { g.fillStyle = '#b5473a'; g.fillRect(x, y, w * 0.3, h); g.fillRect(x + w * 0.7, y, w * 0.3, h); }                  // red curtains
  if (k === 4) { g.fillStyle = '#3d6b2f'; g.beginPath(); g.ellipse(x + w * 0.5, y + h - 6, w * 0.25, 6, 0, 0, 6.283); g.fill(); g.fillStyle = '#c0392b'; g.fillRect(x + w * 0.4, y + h - 10, 3, 3); } // plant
  if (k === 5) { g.fillStyle = 'rgba(10,10,10,0.55)'; g.fillRect(x, y, w, h); }                                                     // dark / open
  if (k === 6) { g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.moveTo(x + 6, y); g.lineTo(x + w * 0.5, y); g.lineTo(x, y + h * 0.7); g.lineTo(x, y + h * 0.3); g.fill(); } // reflection
}
function texApartment() {
  return canvasTex(256, 128, (g, W, H) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); speckle(g, W, H, 900, ['#000', '#777'], 0.02, 0.08);
    for (const wx of [30, 158]) {
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(wx - 4, 30, 76, 70);         // reveal shadow
      g.fillStyle = '#f3f1ec'; g.fillRect(wx - 3, 28, 74, 68);                  // frame
      const gr = g.createLinearGradient(0, 32, 0, 92); gr.addColorStop(0, '#2c3d4f'); gr.addColorStop(0.55, '#53697f'); gr.addColorStop(1, '#8aa0b4');
      g.fillStyle = gr; g.fillRect(wx + 1, 32, 66, 60);
      g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.moveTo(wx + 8, 32); g.lineTo(wx + 26, 32); g.lineTo(wx + 1, 70); g.lineTo(wx + 1, 50); g.fill();
      g.fillStyle = '#f3f1ec'; g.fillRect(wx + 32, 32, 4, 60); g.fillRect(wx + 1, 56, 66, 3);
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(wx - 6, 96, 80, 5);          // sill shadow
      g.fillStyle = '#d9d6d0'; g.fillRect(wx - 6, 94, 80, 3);
    }
    g.fillStyle = 'rgba(0,0,0,0.13)'; g.fillRect(0, H - 6, W, 6);               // floor band
  });
}
function texWoodHouse() {
  return canvasTex(256, 128, (g, W, H) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    for (let y = 0; y < H; y += 6) { g.fillStyle = 'rgba(0,0,0,0.10)'; g.fillRect(0, y, W, 1); g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(0, y + 1, W, 1); }
    speckle(g, W, H, 400, ['#000'], 0.02, 0.06);
    g.fillStyle = 'rgba(255,255,255,0.95)'; g.fillRect(0, 0, 6, H); g.fillRect(W - 6, 0, 6, H);  // corner boards
    for (const wx of [44, 170]) {
      g.fillStyle = '#fbfaf7'; g.fillRect(wx - 8, 22, 58, 82);
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(wx - 8, 104, 58, 3);
      const gr = g.createLinearGradient(0, 28, 0, 98); gr.addColorStop(0, '#26323e'); gr.addColorStop(1, '#6c8093');
      g.fillStyle = gr; g.fillRect(wx - 2, 28, 46, 70);
      g.fillStyle = '#fbfaf7'; g.fillRect(wx + 19, 28, 4, 70); g.fillRect(wx - 2, 52, 46, 3); g.fillRect(wx - 2, 74, 46, 3);
    }
  });
}
function roughMap(wins, w = 256, h = 128) { // white = rough wall, black = glossy glass (green channel)
  return canvasTex(w, h, (g) => { g.fillStyle = '#e0e0e0'; g.fillRect(0, 0, w, h); g.fillStyle = '#0d0d0d'; for (const [x, y, ww, hh] of wins) g.fillRect(x, y, ww, hh); });
}
function texWindowsLit(wins) { // 4x4 tiles of the facade with random lit windows (night)
  const t = canvasTex(1024, 512, (g) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 512);
    const warm = ['#ffcf7a', '#ffd99a', '#ffe7b8', '#fff1d6', '#bcd6ff', '#ffb86b'];
    for (let ty = 0; ty < 4; ty++) for (let tx = 0; tx < 4; tx++) for (const [x, y, w, h] of wins) {
      if (Math.random() > 0.38) continue;
      const gr = g.createLinearGradient(0, ty * 128 + y, 0, ty * 128 + y + h); const c = warm[(Math.random() * warm.length) | 0];
      gr.addColorStop(0, c); gr.addColorStop(1, 'rgba(120,80,30,0.6)'); g.fillStyle = gr; g.fillRect(tx * 256 + x, ty * 128 + y, w, h);
    }
  });
  t.repeat.set(0.25, 0.25); return t;
}
function texSlate() { // 2 m x 2 m natural slate: 30 x 25 cm exposed slates, staggered courses
  return canvasTex(256, 256, (g, W, H) => {
    g.fillStyle = '#1c1f23'; g.fillRect(0, 0, W, H);
    const rows = 8, rh = H / rows, sw = 256 / 6.6;
    for (let r = 0; r < rows; r++) {
      const y = r * rh; const off = (r % 2) * sw * 0.5;
      for (let x = -off; x < W; x += sw) {
        const l = 34 + Math.random() * 16, hue = 205 + Math.random() * 15, sat = 6 + Math.random() * 8;
        g.fillStyle = `hsl(${hue},${sat}%,${l}%)`; g.fillRect(x + 1.2, y + 1, sw - 2.4, rh - 1.5);
        const gr = g.createLinearGradient(0, y, 0, y + rh); gr.addColorStop(0, 'rgba(255,255,255,0.10)'); gr.addColorStop(0.7, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.35)'); g.fillStyle = gr; g.fillRect(x + 1.2, y + 1, sw - 2.4, rh - 1.5);
        if (Math.random() < 0.25) { g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 0.6; g.beginPath(); g.moveTo(x + 3, y + 3 + Math.random() * rh * 0.6); g.lineTo(x + sw - 3, y + 3 + Math.random() * rh * 0.6); g.stroke(); }
        if (Math.random() < 0.06) { g.fillStyle = 'rgba(120,140,90,0.25)'; g.fillRect(x + 2, y + rh * 0.6, sw * 0.5, rh * 0.35); }
      }
    }
  });
}
function texRoofTiles() { // 2 m x 2 m
  return canvasTex(128, 128, (g, W, H) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    const rows = 6, rh = H / rows;
    for (let r = 0; r < rows; r++) {
      const y = r * rh; const off = (r % 2) * 10;
      const gr = g.createLinearGradient(0, y, 0, y + rh); gr.addColorStop(0, 'rgba(0,0,0,0.0)'); gr.addColorStop(0.75, 'rgba(0,0,0,0.12)'); gr.addColorStop(1, 'rgba(0,0,0,0.45)');
      g.fillStyle = gr; g.fillRect(0, y, W, rh);
      for (let x = -off; x < W; x += 21) { g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(x, y, 1.5, rh); g.fillStyle = `rgba(${Math.random() < 0.5 ? '0,0,0' : '255,255,255'},${Math.random() * 0.12})`; g.fillRect(x + 1.5, y, 19.5, rh - 2); }
    }
    speckle(g, W, H, 300, ['#000', '#4a4'], 0.03, 0.1);
  });
}
function texFlatRoof() { // 8 m x 8 m
  return canvasTex(256, 256, (g, W, H) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); speckle(g, W, H, 5000, ['#000', '#444', '#fff'], 0.03, 0.12, 0.4, 1.2);
    g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = 1; for (let x = 0; x < W; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let i = 0; i < 6; i++) { g.fillStyle = `rgba(0,0,0,${0.04 + Math.random() * 0.06})`; g.beginPath(); g.ellipse(Math.random() * W, Math.random() * H, 20 + Math.random() * 40, 10 + Math.random() * 25, Math.random() * 3, 0, 6.283); g.fill(); }
  });
}
class GeoBucket {
  constructor() { this.p = []; this.u = []; this.c = []; }
  tri(a, b, c, ua, ub, uc, col) { this.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); this.u.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]); for (let i = 0; i < 3; i++) this.c.push(col[0], col[1], col[2]); }
  quad(a, b, c, d, ua, ub, uc, ud, col) { this.tri(a, b, c, ua, ub, uc, col); this.tri(a, c, d, ua, uc, ud, col); }
  mesh(mat) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3)); g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat); m.castShadow = true; m.receiveShadow = true; scene.add(m); return m;
  }
  get tris() { return this.p.length / 9; }
}
function boxInto(B, cx, cz, w, d, y0, y1, ang, col) { // box centered (cx, cz world), rotated by ang around Y
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const P = (u, v, y) => [cx + u * ca - v * sa, y, cz + u * sa + v * ca];
  const c = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
  for (let k = 0; k < 4; k++) { const a = c[k], b = c[(k + 1) % 4]; B.quad(P(a[0], a[1], y0), P(b[0], b[1], y0), P(b[0], b[1], y1), P(a[0], a[1], y1), [0.02, 0.4], [0.06, 0.4], [0.06, 0.5], [0.02, 0.5], col); }
  B.quad(P(c[0][0], c[0][1], y1), P(c[1][0], c[1][1], y1), P(c[2][0], c[2][1], y1), P(c[3][0], c[3][1], y1), [0.02, 0.4], [0.06, 0.4], [0.06, 0.5], [0.02, 0.5], col);
}
function minRect(pts) {
  let best = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length]; const L = Math.hypot(b.x - a.x, b.y - a.y); if (L < 0.5) continue;
    const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const p of pts) { const u = p.x * ux + p.y * uy, v = -p.x * uy + p.y * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const A = (u1 - u0) * (v1 - v0); if (!best || A < best.A) best = { A, ux, uy, u0, u1, v0, v1 };
  }
  if (!best) return null;
  if (best.u1 - best.u0 < best.v1 - best.v0) { // make u the long axis
    const { ux, uy, u0, u1, v0, v1 } = best; Object.assign(best, { ux: -uy, uy: ux, u0: v0, u1: v1, v0: -u1, v1: -u0 });
  }
  return best;
}
function pip(x, y, ring) { let ins = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) ins = !ins; } return ins; }

const HOUSE_COLS = ['#f4f1ea', '#f4f1ea', '#f2eee6', '#efe2c2', '#ead7a6', '#e3c46a', '#b8432f', '#9e3a2b', '#c9d3d6', '#93a8b8', '#a9b89a', '#d9b59a', '#f4f1ea', '#e8e2d4'];
const BIG_COLS = ['#f2efe8', '#ece7dc', '#e6e2da', '#d9d6d0', '#c9c7c2', '#efe0b8', '#e8d29a', '#dcc08a', '#d7e0d8', '#cfd9e3', '#e7d3c8', '#d3cbbf', '#b59f86', '#a0533e', '#f4f1ea', '#bfc5c9'];
const TILE_COLS = ['#ffffff', '#f2f4f7', '#e6e9ee', '#dfe3e8', '#f7f7f7', '#e9ebee'];
const FLAT_COLS = ['#8d8b87', '#7a7874', '#9a968f', '#6e6c69', '#a5a29c'];
const LIN = (hex, k = 1) => { const c = new THREE.Color(hex).convertSRGBToLinear(); return [c.r * k, c.g * k, c.b * k]; };
let buildingStats = { pitched: 0, flat: 0, chimneys: 0, units: 0 };
function buildBuildings() {
  const A = b64i16(D.buildings); let p = 0;
  const WH = new GeoBucket(), WB = new GeoBucket(), RP = new GeoBucket(), RF = new GeoBucket(), DR = new GeoBucket(), SHP = new GeoBucket(), WBR = new GeoBucket(); const PLAIN = [[0.004, 0.55], [0.012, 0.55], [0.012, 0.6], [0.004, 0.6]];
  const col = new THREE.Color();
  for (let b = 0; b < D.nb; b++) {
    const nr = A[p++]; const c565 = A[p++] + 32768; const h = A[p++] / 4, mh = A[p++] / 4, base = A[p++] / 4;
    const rings = [];
    for (let r = 0; r < nr; r++) { const m = A[p++]; const ring = []; for (let k = 0; k < m; k++) { ring.push(new THREE.Vector2(A[p] / 4, A[p + 1] / 4)); p += 2; } rings.push(ring); }
    if (!rings.length || rings[0].length < 3) continue;
    {
      // Mobil: bare bygg nær løypa (+ litt bykjerne) — resten er for dyrt i GPU-minne
      const ox = rings[0][0].x;
      const oy = rings[0][0].y;
      const near = NEARC.has(Math.floor(ox / 50) + ',' + Math.floor(oy / 50));
      if (isMobile && !near) continue;
      if (isMobile && h < 13.5 && (b & 1)) continue;
    }
    const rnd = hash(b + 0.5), rnd2 = hash(b * 3.1 + 7), rnd3 = hash(b * 7.7 + 1);
    const r5 = ((c565 >> 11) & 31) * 255 / 31, g6 = ((c565 >> 5) & 63) * 255 / 63, b5 = (c565 & 31) * 255 / 31;
    const isDefault = Math.abs(r5 - 180) < 10 && Math.abs(g6 - 169) < 10 && Math.abs(b5 - 149) < 10;
    const small = h < 13.5;
    let wc = !isDefault ? `rgb(${r5 | 0},${g6 | 0},${b5 | 0})` : small ? HOUSE_COLS[(rnd * HOUSE_COLS.length) | 0] : BIG_COLS[(rnd * BIG_COLS.length) | 0];
    col.set(wc).convertSRGBToLinear(); const sh = 0.9 + rnd2 * 0.16; const WC = [col.r * sh, col.g * sh, col.b * sh];
    const brick = !small && isDefault && hash(b * 4.1) < 0.3; const W = small ? WH : brick ? WBR : WB; if (brick) { WC[0] = WC[1] = WC[2] = 0.9 + rnd * 0.15; }
    const shopGF = !isMobile && !small && h >= 7 && mh === 0 && hash(b * 2.7) < 0.75; const kS = (hash(b * 5.3) * 4) | 0;
    let outer = rings[0]; if (THREE.ShapeUtils.isClockWise(outer)) outer = outer.slice().reverse();
    const holes = rings.slice(1).map((hh) => (THREE.ShapeUtils.isClockWise(hh) ? hh : hh.slice().reverse()));
    const area = Math.abs(THREE.ShapeUtils.area(outer));
    addBuildingToGrid(outer, { base, h, small, id: b });
    if (buildSpecial(b, outer, holes, base, h, mh, area, isDefault ? null : nearestOsmColour(r5, g6, b5), isDefault)) { bldList[bldList.length - 1].special = true; continue; }
    const y0 = base + mh - (mh > 0 ? 0 : 2);
    let y1 = base + h;
    // ---- decide roof type (skip pitched roofs on mobile)
    let R = null;
    if (!isMobile && !holes.length && mh === 0 && h <= 15 && area < 520 && outer.length <= 14) {
      R = minRect(outer);
      if (R) { const L = R.u1 - R.u0, Wd = R.v1 - R.v0; if (!(area / R.A > 0.76 && Wd > 3.2 && Wd < 17)) R = null; }
    }
    const floors = Math.max(1, (y1 - y0) / 3.2);
    let roofH = 0, yE = y1, parapet = 0;
    if (R) { const Wd = R.v1 - R.v0; roofH = THREE.MathUtils.clamp(Wd * (0.38 + rnd3 * 0.14), 1.6, 5.5); yE = Math.max(base + 2.4, y1 - roofH * 0.45); }
    else if (h > 6.5) parapet = 0.55 + rnd3 * 0.5;
    // ---- walls
    const wallTop = R ? yE : y1 + parapet;
    for (const ring of [outer, ...holes]) {
      let u = 0;
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k], c = ring[(k + 1) % ring.length]; const L = a.distanceTo(c); if (L < 0.05) continue;
        const u2 = u + L / 7; const vt = h > 4.2 ? (wallTop - y0) / 3.2 : 0.05;
        if (shopGF && ring === outer && L > 3.5 && wallTop > base + 5) {
          const yg = base + 4; const vg = (yg - y0) / 3.2;
          SHP.quad([a.x, y0, -a.y], [c.x, y0, -c.y], [c.x, yg, -c.y], [a.x, yg, -a.y], [u, kS - 0.5], [u2, kS - 0.5], [u2, kS + 1], [u, kS + 1], [1, 1, 1]);
          W.quad([a.x, yg, -a.y], [c.x, yg, -c.y], [c.x, wallTop, -c.y], [a.x, wallTop, -a.y], [u, vg], [u2, vg], [u2, vt], [u, vt], WC);
        } else W.quad([a.x, y0, -a.y], [c.x, y0, -c.y], [c.x, wallTop, -c.y], [a.x, wallTop, -a.y], [u, 0], [u2, 0], [u2, vt], [u, vt], WC);
        u = u2;
      }
    }
    // ---- plinth band + entrance door with canopy on the longest wall
    if (!isMobile) {
      const plC = small ? LIN('#6b6560', 0.9 + rnd * 0.2) : LIN('#8a847c', 0.85 + rnd * 0.2); let bestK = 0, bestL = 0;
      for (let k = 0; k < outer.length; k++) {
        const a = outer[k], c = outer[(k + 1) % outer.length]; const L = a.distanceTo(c); if (L < 0.3) continue; if (L > bestL) { bestL = L; bestK = k; }
        const nx = (c.y - a.y) / L * 0.05, ny = -(c.x - a.x) / L * 0.05;
        DR.quad([a.x + nx, y0, -(a.y + ny)], [c.x + nx, y0, -(c.y + ny)], [c.x + nx, base + 0.75, -(c.y + ny)], [a.x + nx, base + 0.75, -(a.y + ny)], [0, 0], [1, 0], [1, 1], [0, 1], plC);
      }
      if (bestL > 3 && mh === 0) {
        const a = outer[bestK], c = outer[(bestK + 1) % outer.length]; const ux = (c.x - a.x) / bestL, uy = (c.y - a.y) / bestL, nx = uy, ny = -ux; const m = 0.5 + (rnd3 - 0.5) * 0.3;
        const cx = a.x + ux * bestL * m, cy = a.y + uy * bestL * m; const dw = small ? 1.0 : 1.8, dh = small ? 2.1 : 2.5;
        const doorC = LIN(['#4a2f1d', '#1e3a2f', '#1f2a44', '#7a1f1f', '#2b2b2b', '#e5e1d8'][(rnd2 * 6) | 0]);
        const P0 = (u, y, o) => [cx + ux * u + nx * o, y, -(cy + uy * u + ny * o)];
        DR.quad(P0(-dw / 2, base, 0.08), P0(dw / 2, base, 0.08), P0(dw / 2, base + dh, 0.08), P0(-dw / 2, base + dh, 0.08), [0, 0], [1, 0], [1, 1], [0, 1], doorC);
        DR.quad(P0(-dw / 2 - 0.12, base + dh, 0.09), P0(dw / 2 + 0.12, base + dh, 0.09), P0(dw / 2 + 0.12, base + dh + 0.12, 0.09), P0(-dw / 2 - 0.12, base + dh + 0.12, 0.09), [0, 0], [1, 0], [1, 1], [0, 1], LIN('#f2efe8'));
        boxInto(DR, cx + nx * 0.55, -(cy + ny * 0.55), dw + 0.8, 1.1, base - 0.3, base + 0.12, -Math.atan2(uy, ux), LIN('#9a958c'));           // step
        if (!small || rnd < 0.5) boxInto(DR, cx + nx * 0.7, -(cy + ny * 0.7), dw + 1.0, 1.4, base + dh + 0.25, base + dh + 0.37, -Math.atan2(uy, ux), LIN('#4b5563')); // canopy
        buildingStats.doors = (buildingStats.doors || 0) + 1;
      }
    }
    if (R) {
      // ---- pitched roof (gable or hipped) on the minimum rectangle
      buildingStats.pitched++;
      const { ux, uy, u0, u1, v0, v1 } = R; const o = 0.45; const vm = (v0 + v1) / 2, Wd = v1 - v0, L = u1 - u0;
      const yR = yE + roofH; const slope = roofH / (Wd / 2); const yO = yE - o * slope;
      const P = (u, v, y) => [u * ux - v * uy, y, -(u * uy + v * ux)];
      const tc = LIN(TILE_COLS[(rnd2 * TILE_COLS.length) | 0], 0.92 + rnd * 0.16);
      const sl = Math.hypot(Wd / 2 + o, roofH + o * slope) / 2; // slope length in texture units (2 m)
      const hip = rnd3 < 0.3 && L > Wd * 0.9;
      const ua = (u0 - o) / 2, ub = (u1 + o) / 2;
      if (!hip) {
        RP.quad(P(u0 - o, v0 - o, yO), P(u1 + o, v0 - o, yO), P(u1 + o, vm, yR), P(u0 - o, vm, yR), [ua, 0], [ub, 0], [ub, sl], [ua, sl], tc);
        RP.quad(P(u1 + o, v1 + o, yO), P(u0 - o, v1 + o, yO), P(u0 - o, vm, yR), P(u1 + o, vm, yR), [ub, 0], [ua, 0], [ua, sl], [ub, sl], tc);
        // gable end walls
        const gv = (yR - y0) / 3.2, ev = (yE - y0) / 3.2;
        for (const uu of [u0, u1]) W.tri(P(uu, v0, yE), P(uu, v1, yE), P(uu, vm, yR), [0, ev], [Wd / 7, ev], [Wd / 14, gv], WC);
      } else {
        const r0 = Math.min(u0 + Wd / 2, (u0 + u1) / 2), r1 = Math.max(u1 - Wd / 2, (u0 + u1) / 2);
        RP.quad(P(u0 - o, v0 - o, yO), P(u1 + o, v0 - o, yO), P(r1, vm, yR), P(r0, vm, yR), [ua, 0], [ub, 0], [r1 / 2, sl], [r0 / 2, sl], tc);
        RP.quad(P(u1 + o, v1 + o, yO), P(u0 - o, v1 + o, yO), P(r0, vm, yR), P(r1, vm, yR), [ub, 0], [ua, 0], [r0 / 2, sl], [r1 / 2, sl], tc);
        RP.tri(P(u0 - o, v1 + o, yO), P(u0 - o, v0 - o, yO), P(r0, vm, yR), [0, 0], [Wd / 2, 0], [Wd / 4, sl], tc);
        RP.tri(P(u1 + o, v0 - o, yO), P(u1 + o, v1 + o, yO), P(r1, vm, yR), [0, 0], [Wd / 2, 0], [Wd / 4, sl], tc);
      }
      // gutters along both eaves
      for (const vv of [v0 - o, v1 + o]) { const gx = ((u0 + u1) / 2) * ux - vv * uy, gy = ((u0 + u1) / 2) * uy + vv * ux; boxInto(RP, gx, -gy, L + 2 * o, 0.16, yO - 0.16, yO + 0.02, -Math.atan2(uy, ux), LIN('#3f4246')); }
      // dormers on larger gable roofs
      if (!hip && L > 8 && Wd > 6 && rnd2 > 0.35) {
        const nD = L > 15 ? 2 : 1;
        for (const sideV of (rnd3 < 0.5 ? [v0] : [v0, v1])) for (let k = 0; k < nD; k++) {
          const du = u0 + L * ((k + 1) / (nD + 1)); const inward = sideV === v0 ? 1 : -1; const vf = sideV + inward * 0.9; // dormer front plane
          const yb = yE + 0.9 * slope + 0.05, yt = yb + 1.55; const vb = vm - inward * 0.2; const dwid = 2.2;
          const Q = (u, v, y) => P(u, v, y); const fu0 = du - dwid / 2, fu1 = du + dwid / 2;
          W.quad(Q(fu0, vf, yb), Q(fu1, vf, yb), Q(fu1, vf, yt), Q(fu0, vf, yt), [0.33, 0], [0.62, 0], [0.62, 0.48], [0.33, 0.48], WC);   // front with window
          for (const fu of [fu0, fu1]) W.quad(Q(fu, vf, yb), Q(fu, vb, yb + Math.abs(vb - vf) * slope), Q(fu, vb, yt), Q(fu, vf, yt), [0.01, 0.4], [0.02, 0.4], [0.02, 0.5], [0.01, 0.5], WC); // cheeks
          const yr = yt + 0.7; RP.quad(Q(fu0 - 0.2, vf - inward * 0.2, yt - 0.05), Q(du, vf - inward * 0.2, yr), Q(du, vb, yr), Q(fu0 - 0.2, vb, yt - 0.05), [0, 0], [1, 0], [1, 1], [0, 1], tc);
          RP.quad(Q(fu1 + 0.2, vf - inward * 0.2, yt - 0.05), Q(du, vf - inward * 0.2, yr), Q(du, vb, yr), Q(fu1 + 0.2, vb, yt - 0.05), [0, 0], [1, 0], [1, 1], [0, 1], tc);
          W.tri(Q(fu0, vf, yt), Q(fu1, vf, yt), Q(du, vf, yr), [0.01, 0.4], [0.02, 0.4], [0.015, 0.5], WC);
          buildingStats.dormers = (buildingStats.dormers || 0) + 1;
        }
      }
      // ridge cap
      RP.quad(P(u0 - o, vm - 0.12, yR + 0.02), P(u1 + o, vm - 0.12, yR + 0.02), P(u1 + o, vm + 0.12, yR + 0.08), P(u0 - o, vm + 0.12, yR + 0.08), [0, 0], [1, 0], [1, 0.02], [0, 0.02], tc.map((v) => v * 0.7));
      // chimney
      if (rnd < 0.65) {
        buildingStats.chimneys++;
        const cu = u0 + L * (0.25 + rnd2 * 0.5), cv = vm + (rnd3 - 0.5) * Wd * 0.35;
        const cx = cu * ux - cv * uy, cy = cu * uy + cv * ux;
        const ch = rnd2 < 0.5 ? LIN('#8e4a3a') : LIN('#d8d4cc');
        boxInto(W, cx, -cy, 0.7, 0.7, yE, yR + 0.9, -Math.atan2(uy, ux), ch);
        boxInto(W, cx, -cy, 0.85, 0.85, yR + 0.9, yR + 1.05, -Math.atan2(uy, ux), LIN('#3a3a3a'));
      }
    } else {
      // ---- flat roof with parapet + rooftop units
      buildingStats.flat++;
      let tris; try { tris = THREE.ShapeUtils.triangulateShape(outer, holes); } catch (e) { tris = []; }
      const all = outer.concat(...holes);
      const fc = LIN(FLAT_COLS[(rnd2 * FLAT_COLS.length) | 0], 0.9 + rnd * 0.2);
      for (const t of tris) { const pts = [t[0], t[2], t[1]].map((ix) => all[ix]); RF.tri(...pts.map((v) => [v.x, y1, -v.y]), ...pts.map((v) => [v.x / 8, v.y / 8]), fc); }
      if (h > 6.5) { // cornice (gesims) just below the roof line
        const cc = LIN(small ? '#e8e4dc' : '#d6d1c8', 0.9 + rnd * 0.15);
        for (const ring of [outer]) for (let k = 0; k < ring.length; k++) {
          const a = ring[k], c = ring[(k + 1) % ring.length]; const L = a.distanceTo(c); if (L < 0.3) continue;
          const nx = (c.y - a.y) / L * 0.35, ny = -(c.x - a.x) / L * 0.35; const yb = y1 - 0.45, yt = y1 - 0.05;
          DR.quad([a.x + nx, yb, -(a.y + ny)], [c.x + nx, yb, -(c.y + ny)], [c.x + nx, yt, -(c.y + ny)], [a.x + nx, yt, -(a.y + ny)], [0, 0], [1, 0], [1, 1], [0, 1], cc);
          DR.quad([a.x, yb, -a.y], [c.x, yb, -c.y], [c.x + nx, yb, -(c.y + ny)], [a.x + nx, yb, -(a.y + ny)], [0, 0], [1, 0], [1, 1], [0, 1], cc.map((v) => v * 0.6));
          DR.quad([a.x, yt, -a.y], [c.x, yt, -c.y], [c.x + nx, yt, -(c.y + ny)], [a.x + nx, yt, -(a.y + ny)], [0, 0], [1, 0], [1, 1], [0, 1], cc);
        }
        buildingStats.cornices = (buildingStats.cornices || 0) + 1;
      }
      if (area > 150 && area < 2500 && hash(b * 9.7) < 0.06) { // solar panel rows
        let x0 = 1e9, x1 = -1e9, yy0 = 1e9, yy1 = -1e9; for (const v of outer) { x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); yy0 = Math.min(yy0, v.y); yy1 = Math.max(yy1, v.y); }
        let np = 0;
        for (let yy = yy0 + 2; yy < Math.min(yy1 - 2, yy0 + 2 + 2.4 * 5); yy += 2.4) for (let xx = x0 + 2; xx < Math.min(x1 - 2, x0 + 2 + 1.8 * 10); xx += 1.8) {
          if (!pip(xx, yy, outer) || !pip(xx + 1, yy + 1, outer) || !pip(xx - 1, yy - 1, outer)) continue;
          boxInto(DR, xx, -yy, 1.7, 1.05, y1 + 0.25, y1 + 0.55, 0, LIN('#1e3a5f')); boxInto(DR, xx, -yy, 1.72, 1.07, y1 + 0.55, y1 + 0.58, 0, LIN('#9fb4c8', 0.6)); np++;
        }
        buildingStats.solar = (buildingStats.solar || 0) + np;
      }
      if (parapet > 0) { // parapet cap
        for (const ring of [outer, ...holes]) for (let k = 0; k < ring.length; k++) {
          const a = ring[k], c = ring[(k + 1) % ring.length]; const dx = c.x - a.x, dy = c.y - a.y, L = Math.hypot(dx, dy); if (L < 0.1) continue;
          const nx = -dy / L * 0.3, ny = dx / L * 0.3; const yt = y1 + parapet;
          RF.quad([a.x, yt, -a.y], [c.x, yt, -c.y], [c.x + nx, yt, -(c.y + ny)], [a.x + nx, yt, -(a.y + ny)], [0, 0], [0.1, 0], [0.1, 0.01], [0, 0.01], LIN('#bdb8b0'));
        }
      }
      if (area > 220 && h > 7) { // HVAC boxes, stair houses
        const n = Math.min(6, 1 + Math.floor(area / 500)); let x0 = 1e9, x1 = -1e9, yy0 = 1e9, yy1 = -1e9;
        for (const v of outer) { x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); yy0 = Math.min(yy0, v.y); yy1 = Math.max(yy1, v.y); }
        for (let k = 0; k < n * 3 && k < 18; k++) {
          const x = x0 + hash(b * 13 + k) * (x1 - x0), y = yy0 + hash(b * 17 + k * 3) * (yy1 - yy0);
          if (!pip(x, y, outer) || !pip(x + 2, y + 2, outer) || !pip(x - 2, y - 2, outer)) continue;
          const big = hash(b + k * 5) < 0.3; const w = big ? 3 + hash(k + b) * 2 : 1.2 + hash(k * 2 + b) * 1.5;
          boxInto(WB, x, -y, w, w * (0.6 + hash(k + 9) * 0.6), y1, y1 + (big ? 2.6 : 1.0 + hash(k * 3) * 0.6), hash(b) * 0.3, big ? LIN('#cfcac2') : LIN('#9ea3a6'));
          buildingStats.units++;
        }
      }
    }
  }
  const tA = texApartment(), tW = texWoodHouse(), tR = texSlate(), tF = texFlatRoof();
  const mk = (map, rough, em, rm) => { const m = new THREE.MeshStandardMaterial({ vertexColors: true, map, roughness: rough, metalness: 0, side: THREE.DoubleSide }); if (em) { m.emissive = new THREE.Color(0xffffff); m.emissiveMap = em; m.emissiveIntensity = 0; winMats.push(m); } if (rm) { m.roughnessMap = rm; m.roughness = 1; m.envMapIntensity = 0.85; if (envRT) m.envMap = envRT.texture; glassMats.push(m); } return m; };
  const winA = [[30, 32, 66, 60], [158, 32, 66, 60]], winW = [[42, 28, 46, 70], [168, 28, 46, 70]];
  const atlA = atlasTex((g, v) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, 256, 128); for (let i = 0; i < 160; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`; g.fillRect(Math.random() * 256, Math.random() * 128, 2, 2); }
    for (const [x, y, w, h] of winA) {
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x - 4, y - 2, w + 8, h + 8); g.fillStyle = '#f3f1ec'; g.fillRect(x - 3, y - 4, w + 6, h + 8);
      windowPane(g, x + 1, y, w - 2, h, (v * 7 + x) % 29); g.fillStyle = '#f3f1ec'; g.fillRect(x + 32, y, 4, h); g.fillRect(x + 1, y + 24, w - 2, 3);
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(x - 6, y + h + 4, w + 12, 4); g.fillStyle = '#d9d6d0'; g.fillRect(x - 6, y + h + 2, w + 12, 3);
    }
    g.fillStyle = 'rgba(0,0,0,0.13)'; g.fillRect(0, 122, 256, 6);
  });
  const atlW = atlasTex((g, v) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, 256, 128);
    for (let y = 0; y < 128; y += 6) { g.fillStyle = 'rgba(0,0,0,0.10)'; g.fillRect(0, y, 256, 1); g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(0, y + 1, 256, 1); }
    g.fillStyle = 'rgba(255,255,255,0.95)'; g.fillRect(0, 0, 6, 128); g.fillRect(250, 0, 6, 128);
    for (const [x, y, w, h] of winW) {
      g.fillStyle = '#fbfaf7'; g.fillRect(x - 8, y - 6, w + 16, h + 12); g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x - 8, y + h + 6, w + 16, 3);
      windowPane(g, x, y, w, h, (v * 5 + x * 3) % 31); g.fillStyle = '#fbfaf7'; g.fillRect(x + 21, y, 4, h); g.fillRect(x, y + 24, w, 3); g.fillRect(x, y + 46, w, 3);
      if ((v + x) % 5 === 0) { g.fillStyle = '#6b4a2a'; g.fillRect(x - 4, y + h + 2, w + 8, 6); for (let f = 0; f < 6; f++) { g.fillStyle = ['#e11d48', '#facc15', '#a855f7', '#f97316'][f % 4]; g.beginPath(); g.arc(x + f * 8 + 2, y + h + 1, 3, 0, 6.283); g.fill(); } } // flower box
    }
  });
  finishLandmarks();
  const winS = [[12, 38, 112, 82], [132, 38, 112, 82]];
  const atlS = atlasTex((g, v) => shopAtlasTiles(g, v, false)); const litS = atlasTex((g, v) => shopAtlasTiles(g, v, true)); litS.repeat.set(0.25, 0.25);
  SHP.mesh(mk(atlS, 0.55, litS, roughMap(winS)));
  const atlB = atlasTex((g, v) => {
    const bc = [['#8e3b2a', '#7a3324', '#9c4532'], ['#6b4a3a', '#5e4033', '#7a5544'], ['#a8733f', '#93632f', '#b58149'], ['#7f2d22', '#6e271d', '#8c3529']][v % 4];
    g.fillStyle = '#c9c2b5'; g.fillRect(0, 0, 256, 128);
    for (let y = 0, r = 0; y < 128; y += 5.3, r++) for (let x = -(r % 2) * 7; x < 256; x += 14) { g.fillStyle = bc[(Math.random() * 3) | 0]; g.fillRect(x + 0.6, y + 0.6, 12.8, 4.3); }
    for (const [x, y, w, h] of winA) { g.fillStyle = '#e8e2d4'; g.fillRect(x - 5, y - 6, w + 10, h + 12); windowPane(g, x + 1, y, w - 2, h, (v * 7 + x) % 29); g.fillStyle = '#efe9dc'; g.fillRect(x + 32, y, 4, h); g.fillRect(x + 1, y + 24, w - 2, 3); g.fillStyle = '#d6cfc0'; g.fillRect(x - 7, y + h + 4, w + 14, 5); }
  });
  WBR.mesh(mk(atlB, 0.85, texWindowsLit(winA), roughMap(winA)));
  WB.mesh(mk(atlA, 0.8, texWindowsLit(winA), roughMap(winA))); WH.mesh(mk(atlW, 0.85, texWindowsLit(winW), roughMap(winW)));
  DR.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide })); RP.mesh(mk(tR, 0.5)); RF.mesh(mk(tF, 0.95));
  return WB.tris + WH.tris + RP.tris + RF.tris;
}

// ---------------------------------------------------------------- trees (4 species, 2 LODs, wind)
const treeChunks = []; let undergrowthCount = 0; const treeUniforms = { uTime: { value: 0 } };
function treeGeo(parts) {
  const pos = [], nor = [], col = [], leaf = [];
  for (const [geo, c, isLeaf, shade] of parts) {
    const g0 = geo.clone(); g0.computeVertexNormals(); const g = g0.index ? g0.toNonIndexed() : g0;
    const P = g.getAttribute('position').array, N = g.getAttribute('normal').array;
    g.computeBoundingBox(); const bb = g.boundingBox;
    for (let i = 0; i < P.length / 3; i++) {
      pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); nor.push(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
      const t = (P[i * 3 + 1] - bb.min.y) / Math.max(0.01, bb.max.y - bb.min.y);
      const k = shade ? 0.85 + 0.4 * t + 0.08 * Math.sin(i * 12.9898) : 1;  // fake AO: darker inside/below
      col.push(c.r * k, c.g * k, c.b * k); leaf.push(isLeaf ? 1 : 0);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('leaf', new THREE.Float32BufferAttribute(leaf, 1));
  return g;
}
function jitter(geo, amt, seed) { const p = geo.getAttribute('position'); for (let i = 0; i < p.count; i++) { const k = hash(i * 1.7 + seed); p.setXYZ(i, p.getX(i) + (k - 0.5) * amt, p.getY(i) + (hash(i * 3.1 + seed) - 0.5) * amt * 0.6, p.getZ(i) + (hash(i * 5.3 + seed) - 0.5) * amt); } return geo; }
function buildTrees() {
  const T = b64i16(D.trees); const n = T.length / 4;
  const W = new THREE.Color(1, 1, 1), bark = LIN('#4a3626'), pineBark = LIN('#7a4a30'), birchBark = LIN('#e8e4da');
  const C = (a) => new THREE.Color(a[0], a[1], a[2]);
  const ico = (r, d, x, y, z, sy = 1, seed = 1) => jitter(new THREE.IcosahedronGeometry(r, d + (DETAIL > 1.2 && d > 0 ? 1 : 0)).scale(1, sy, 1).translate(x, y, z), r * 0.35, seed);
  const near = isMobile ? null : treeModelsHi(C, W, bark, pineBark, birchBark);
  const far = [
    treeGeo([[new THREE.IcosahedronGeometry(2.9, 0).scale(1, 0.95, 1).translate(0, 6.8, 0), W, true, true], [new THREE.CylinderGeometry(0.3, 0.3, 4, 3).translate(0, 2, 0), C(bark), false, false]]),
    treeGeo([[new THREE.ConeGeometry(2.6, 11, 6).translate(0, 6.5, 0), W, true, true]]),
    treeGeo([[new THREE.IcosahedronGeometry(2.3, 0).scale(1, 0.6, 1).translate(0, 10, 0), W, true, true], [new THREE.CylinderGeometry(0.25, 0.25, 9, 3).translate(0, 4.5, 0), C(pineBark), false, false]]),
    treeGeo([[new THREE.IcosahedronGeometry(1.9, 0).scale(1, 1.3, 1).translate(0, 7, 0), W, true, true], [new THREE.CylinderGeometry(0.15, 0.15, 6, 3).translate(0, 3, 0), C(birchBark), false, false]]),
  ];
  const mat = isMobile
    ? new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })
    : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, flatShading: false });
  if (!isMobile) mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = treeUniforms.uTime;
    sh.fragmentShader = 'varying float vLeaf;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', 'outgoingLight += diffuseColor.rgb * vLeaf * (0.22 + 0.25 * max(0.0, dot(normalize(vViewPosition), vec3(0.0, 0.0, 1.0))));\n#include <opaque_fragment>');
    sh.vertexShader = 'attribute float leaf;\nuniform float uTime;\nvarying float vLeaf;\n' + sh.vertexShader.replace('#include <color_vertex>', 'vLeaf = leaf;\n#include <color_vertex>')
      .replace('#include <color_vertex>', `vColor = vec4(color, 1.0);
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb = mix(vColor.rgb, vColor.rgb * instanceColor.rgb, leaf);
        #endif`)
      .replace('#include <begin_vertex>', `vec3 transformed = vec3(position);
        float sway = max(0.0, position.y - 2.5) * 0.022;
        float ph = instanceMatrix[3].x * 0.07 + instanceMatrix[3].z * 0.05;
        transformed.x += sin(uTime * 1.4 + ph) * sway; transformed.z += cos(uTime * 1.1 + ph * 1.3) * sway * 0.7;`);
  };
  let bushG, saplingG, stoneG;
  if (!isMobile) {
    const ico2 = (r, d, x, y, z, sy, seed) => jitter(new THREE.IcosahedronGeometry(r, d).scale(1, sy, 1).translate(x, y, z), r * 0.3, seed);
    bushG = treeGeo([[ico2(0.9, 1, 0, 0.55, 0, 0.7, 91), W, true, true], [ico2(0.65, 1, 0.6, 0.45, 0.3, 0.75, 92), W, true, true], [ico2(0.6, 1, -0.5, 0.4, -0.3, 0.75, 93), W, true, true]]);
    saplingG = treeGeo([[new THREE.CylinderGeometry(0.03, 0.06, 1.6, 5).translate(0, 0.8, 0), C(bark), false, false], [ico2(0.7, 1, 0, 1.9, 0, 1.2, 94), W, true, true]]);
    stoneG = treeGeo([[jitter(new THREE.IcosahedronGeometry(0.55, 1).scale(1.3, 0.6, 1), 0.2, 95), W, true, false]]);
  }
  const PAL = [['#5c8a3a', '#6e9a42', '#4f7a33', '#7a9e44', '#8a9a3e', '#668f3c'], ['#3d7046', '#467a4c', '#36673f', '#4f8050', '#41744a'], ['#5f8248', '#6a8c50', '#567a42', '#73924f'], ['#7fa04a', '#8bab52', '#6f9142', '#9ab65c', '#a6b85a']];
  const CH = 400; const chunks = new Map();
  let cleared = 0;
  const treeStep = isMobile ? 10 : 1;
  for (let i = 0; i < n; i += treeStep) { const x = T[i * 4] / 2, y = T[i * 4 + 1] / 2; if (!inGrid(x, y)) continue;
    if (isMobile && !NEARC.has(Math.floor(x / 50) + ',' + Math.floor(y / 50))) continue;
    { const [dr, along] = distRoute(x, y, 30); if (dr < 22 && along > 3400 && along < 10300) { cleared++; continue; } } // open view of the course along Fjellveien
    if (nearFunicular(x, y, 9)) { cleared++; continue; } // open strip along Fløibanen
    if (inShoreGravel(x, y)) { cleared++; continue; } // gravel/stone shore at Store Lungegårdsvann
    const key = Math.floor(x / CH) + ',' + Math.floor(y / CH); if (!chunks.has(key)) chunks.set(key, []); chunks.get(key).push(i); }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3(), c = new THREE.Color(), e = new THREE.Euler();
  for (const [key, ids] of chunks) {
    const groups = [[], [], [], []];
    for (const i of ids) groups[(T[i * 4 + 3] >> 6) & 3].push(i);
    const [kx, ky] = key.split(',').map(Number); const center = new THREE.Vector3((kx + 0.5) * CH, 0, -(ky + 0.5) * CH);
    const nearM = [], farM = [];
    groups.forEach((g, kind) => {
      if (!g.length) return;
      // Mobil: bare far-LOD (halvert GPU-minne for tre-instanser)
      const geo = isMobile || !near ? far[kind] : near[kind];
      const imN = new THREE.InstancedMesh(geo, mat, g.length);
      g.forEach((i, j) => {
        const x = T[i * 4] / 2, y = T[i * 4 + 1] / 2, s = (T[i * 4 + 3] & 63) / 40;
        const he = hMesh(x, y);
        e.set((hash(i + 21) - 0.5) * 0.08, hash(i) * 6.28, (hash(i + 23) - 0.5) * 0.08); q.setFromEuler(e);
        const sxz = s * (0.85 + hash(i + 3) * 0.3); sc.set(sxz, s * (0.8 + hash(i + 7) * 0.45), sxz); ps.set(x, he - 0.25, -y);
        m4.compose(ps, q, sc); imN.setMatrixAt(j, m4);
        const pal = PAL[kind]; c.set(pal[Math.floor(hash(i + 11) * pal.length)]).convertSRGBToLinear(); c.multiplyScalar(0.82 + hash(i + 5) * 0.36); imN.setColorAt(j, c);
      });
      imN.computeBoundingSphere(); imN.receiveShadow = !isMobile;
      scene.add(imN); nearM.push(imN);
      if (!isMobile) {
        const imF = new THREE.InstancedMesh(far[kind], mat, g.length); imF.instanceMatrix = imN.instanceMatrix; imF.instanceColor = imN.instanceColor; imF.boundingSphere = imN.boundingSphere;
        imF.receiveShadow = true;
        scene.add(imF); farM.push(imF);
      }
    });
    if (!isMobile) { // undergrowth
      const ug = []; for (const i of ids) { const kind = (T[i * 4 + 3] >> 6) & 3; if (kind === 0 || hash(i * 1.37) > 0.55) continue; const x = T[i * 4] / 2, y = T[i * 4 + 1] / 2; { const [dr, al] = distRoute(x, y, 30); if (dr < 24 && al > 3400 && al < 10300) continue; } for (let q = 0; q < 2; q++) { const a = hash(i + q * 7) * 6.283, r = 1.8 + hash(i * 3 + q) * 2.5; ug.push([x + Math.cos(a) * r, y + Math.sin(a) * r, (i + q) % 7]); } }
      const kinds = [[bushG, ug.filter((u) => u[2] < 4)], [saplingG, ug.filter((u) => u[2] === 4 || u[2] === 5)], [stoneG, ug.filter((u) => u[2] === 6)]];
      for (const [geo, list] of kinds) { if (!list.length) continue; const im = new THREE.InstancedMesh(geo, mat, list.length);
        list.forEach(([x, y], j) => { const sc2 = 0.7 + hash(x * 3 + y) * 0.8; q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), hash(x + y) * 6.28); sc.set(sc2, sc2 * (0.8 + hash(y) * 0.4), sc2); ps.set(x, hMesh(x, y) - 0.15, -y); m4.compose(ps, q, sc); im.setMatrixAt(j, m4); c.set(geo === stoneG ? '#8b8b86' : PAL[geo === saplingG ? 3 : 0][(hash(x) * 4) | 0]).convertSRGBToLinear(); c.multiplyScalar(0.7 + hash(y) * 0.4); im.setColorAt(j, c); });
        im.computeBoundingSphere(); im.receiveShadow = true; scene.add(im); nearM.push(im); undergrowthCount += list.length; }
    }
    treeChunks.push({ center, nearM, farM });
  }
  window.__treesCleared = cleared;
  return n - cleared;
}
let cloudGroup = null;
function buildMapBase() {
  const BOT = -90; const pos = [], col = [], uv = [];
  const strata = canvasTex(64, 512, (g) => { const L = ['#6b5a45', '#5a4a3a', '#7a6a55', '#4e4136', '#665746', '#3f352d', '#57493c', '#2f2925']; let y = 0; while (y < 512) { const h = 8 + Math.random() * 40; g.fillStyle = L[(Math.random() * L.length) | 0]; g.fillRect(0, y, 64, h); y += h; } for (let k = 0; k < 900; k++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.25})`; g.fillRect(Math.random() * 64, Math.random() * 512, 2, 1 + Math.random() * 3); } }, true);
  const sea = new THREE.Color('#1c4f6b').convertSRGBToLinear(), seaDeep = new THREE.Color('#0b2230').convertSRGBToLinear(), soil = new THREE.Color('#ffffff'), white = [1, 1, 1];
  const edge = (pts) => { // pts: [x,y] along an edge, outward facing
    for (let k = 0; k < pts.length - 1; k++) {
      const [ax, ay] = pts[k], [bx, by] = pts[k + 1]; const ha = Math.max(hMesh(ax, ay), 0), hb = Math.max(hMesh(bx, by), 0);
      const wa = ha < 0.6, wb = ha < 0.6 && hb < 0.6; const u0 = k * STEP / 40, u1 = (k + 1) * STEP / 40;
      const quad = (p1, p2, p3, p4, c1, c2, c3, c4, uvs) => { pos.push(...p1, ...p2, ...p3, ...p1, ...p3, ...p4); col.push(...c1, ...c2, ...c3, ...c1, ...c3, ...c4); uv.push(...uvs[0], ...uvs[1], ...uvs[2], ...uvs[0], ...uvs[2], ...uvs[3]); };
      if (wa && wb) { // sea cross-section: water column then seabed rock
        quad([ax, 0, -ay], [bx, 0, -by], [bx, -28, -by], [ax, -28, -ay], [sea.r, sea.g, sea.b], [sea.r, sea.g, sea.b], [seaDeep.r, seaDeep.g, seaDeep.b], [seaDeep.r, seaDeep.g, seaDeep.b], [[0, 0.99], [0, 0.99], [0, 0.99], [0, 0.99]]);
        quad([ax, -28, -ay], [bx, -28, -by], [bx, BOT, -by], [ax, BOT, -ay], white, white, white, white, [[u0, 0.6], [u1, 0.6], [u1, 0], [u0, 0]]);
      } else quad([ax, ha, -ay], [bx, hb, -by], [bx, BOT, -by], [ax, BOT, -ay], white, white, white, white, [[u0, (ha - BOT) / 200], [u1, (hb - BOT) / 200], [u1, 0], [u0, 0]]);
    }
  };
  const xs = [], ys = []; for (let i = 0; i < NX; i++) xs.push(GX0 + i * STEP); for (let j = 0; j < NY; j++) ys.push(GY1 - j * STEP);
  const e = 0.01;
  edge(xs.map((x) => [x, ys[0] - e]));                 // north
  edge(xs.slice().reverse().map((x) => [x, ys[NY - 1] + e]));  // south
  edge(ys.map((y) => [xs[0] + e, y]));                 // west
  edge(ys.slice().reverse().map((y) => [xs[NX - 1] - e, y]));  // east
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: strata, vertexColors: true, roughness: 0.95, side: THREE.DoubleSide })); m.receiveShadow = true; scene.add(m);
  const plate = new THREE.Mesh(new THREE.BoxGeometry(xs[NX - 1] - xs[0] + 40, 6, ys[0] - ys[NY - 1] + 40), new THREE.MeshStandardMaterial({ color: 0x1f2328, roughness: 0.6, metalness: 0.2 }));
  plate.position.set((xs[0] + xs[NX - 1]) / 2, BOT - 3, -(ys[0] + ys[NY - 1]) / 2); scene.add(plate);
}
function buildClouds() {
  const tex = canvasTex(256, 256, (g) => { for (let k = 0; k < 28; k++) { const x = 60 + Math.random() * 136, y = 80 + Math.random() * 90, r = 30 + Math.random() * 50; const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, 'rgba(255,255,255,0.55)'); gr.addColorStop(0.6, 'rgba(245,247,250,0.25)'); gr.addColorStop(1, 'rgba(240,244,248,0)'); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 6.283); g.fill(); } }, false);
  cloudGroup = new THREE.Group(); scene.add(cloudGroup);
  for (let k = 0; k < 26; k++) {
    let x, y, tries = 0; do { x = FX0 + Math.random() * (FX1 - FX0); y = FY0 + Math.random() * (FY1 - FY0); tries++; } while (tries < 20 && (distRoute(x, y, 900)[0] < 450));
    const h = Math.max(hAt(x, y) + 120, 520 + Math.random() * 520);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.5 + Math.random() * 0.35, fog: true }));
    const s = 500 + Math.random() * 900; sp.scale.set(s, s * 0.45, 1); sp.position.set(x, h, -y); sp.userData.v = 1.5 + Math.random() * 2; cloudGroup.add(sp);
  }
}
function updateTrees(cp, t) {
  treeUniforms.uTime.value = t;
  for (const ch of treeChunks) {
    const dd = Math.hypot(ch.center.x - cp.x, ch.center.z - cp.z);
    if (isMobile) {
      const vis = dd < 4800;
      for (const m of ch.nearM) { m.visible = vis; m.castShadow = false; }
      continue;
    }
    const nearV = dd < 1300 * DETAIL, farV = !nearV && dd < 5600 * DETAIL;
    for (const m of ch.nearM) { m.visible = nearV; m.castShadow = dd < 900 * DETAIL; }
    for (const m of ch.farM) m.visible = farV;
  }
}

// ---------------------------------------------------------------- 3D roads, sidewalks, bridges, street lights
// class codes: 5 major 4 secondary 3 tertiary 2 minor 1 service 6 pedestrian 7 path 8 cycleway 9 steps
const RW = { 5: 13, 4: 11, 3: 9, 2: 6.5, 1: 4, 6: 6, 7: 2.2, 8: 3, 9: 2.4 };
const RY = { 5: 0.46, 4: 0.44, 3: 0.42, 2: 0.38, 1: 0.35, 6: 0.36, 7: 0.24, 8: 0.32, 9: 0.33 };
function texAsphalt(kind) { // u along road: 1 unit = 12 m, v across 0..1
  return canvasTex(512, 128, (g, W, H) => {
    g.fillStyle = kind === 'service' ? '#5a5a5c' : kind === 'cycle' ? '#6b6461' : '#505153'; g.fillRect(0, 0, W, H);
    speckle(g, W, H, 4000, ['#000', '#888', '#3a3a3a', '#6d6d6d'], 0.08, 0.3, 0.3, 1.1);
    for (let i = 0; i < 5; i++) { g.fillStyle = `rgba(0,0,0,${0.05 + Math.random() * 0.08})`; g.fillRect(Math.random() * W, Math.random() * H, 20 + Math.random() * 80, 8 + Math.random() * 30); } // patches
    g.strokeStyle = 'rgba(20,20,20,0.35)'; g.lineWidth = 0.8; for (let i = 0; i < 6; i++) { g.beginPath(); let x = Math.random() * W, y = Math.random() * H; g.moveTo(x, y); for (let k = 0; k < 6; k++) { x += (Math.random() - 0.3) * 20; y += (Math.random() - 0.5) * 10; g.lineTo(x, y); } g.stroke(); } // cracks
    g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(0, H * 0.3, W, H * 0.08); g.fillRect(0, H * 0.62, W, H * 0.08); // wheel tracks
    if (kind === 'major' || kind === 'tertiary') {
      g.fillStyle = '#f2f0e8'; const dash = kind === 'major' ? 0.5 : 0.25; g.fillRect(0, H / 2 - 2, W * dash, 4);
      if (kind === 'major') { g.fillRect(0, 5, W, 3); g.fillRect(0, H - 8, W, 3); }
    }
  });
}
function texPaving() { return canvasTex(128, 128, (g, W, H) => { g.fillStyle = '#9b958b'; g.fillRect(0, 0, W, H); for (let y = 0; y < H; y += 8) for (let x = (y / 8 % 2) * 6; x < W; x += 12) { g.fillStyle = `hsl(35,${6 + Math.random() * 8}%,${45 + Math.random() * 14}%)`; g.fillRect(x + 0.5, y + 0.5, 11, 7); } speckle(g, W, H, 300, ['#000'], 0.05, 0.15); }); }
function texFjGravel() { // compacted gravel road, 12 m x 1 across: lighter centre, wheel ruts, loose stones at the edges, grass verge
  return canvasTex(512, 128, (g, W, H) => {
    const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, '#6f6a4a'); gr.addColorStop(0.08, '#9c8f73'); gr.addColorStop(0.5, '#b3a68a'); gr.addColorStop(0.92, '#9c8f73'); gr.addColorStop(1, '#6f6a4a'); g.fillStyle = gr; g.fillRect(0, 0, W, H);
    speckle(g, W, H, 9000, ['#7d7058', '#d2c6ab', '#8f8268', '#e6dcc4', '#5f5545'], 0.25, 0.7, 0.4, 1.3);
    g.fillStyle = 'rgba(70,58,40,0.18)'; g.fillRect(0, H * 0.28, W, H * 0.1); g.fillRect(0, H * 0.62, W, H * 0.1); // ruts
    for (let k = 0; k < 6; k++) { g.fillStyle = 'rgba(60,50,35,0.12)'; g.beginPath(); g.ellipse(Math.random() * W, H * (0.3 + Math.random() * 0.4), 10 + Math.random() * 25, 3 + Math.random() * 5, 0, 0, 6.283); g.fill(); } // puddle marks
    g.fillStyle = 'rgba(70,110,50,0.55)'; g.fillRect(0, 0, W, 4); g.fillRect(0, H - 4, W, 4); // grass verge
  }, true, false);
}
function texGravel() { return canvasTex(128, 128, (g, W, H) => { g.fillStyle = '#a28f6c'; g.fillRect(0, 0, W, H); speckle(g, W, H, 2500, ['#6f5f45', '#c9b996', '#8a7a5c', '#dccfb0'], 0.2, 0.6, 0.4, 1.4); }); }
function texSidewalk() { return canvasTex(128, 128, (g, W, H) => { g.fillStyle = '#b4b0a8'; g.fillRect(0, 0, W, H); speckle(g, W, H, 900, ['#000', '#fff'], 0.03, 0.1); g.fillStyle = 'rgba(0,0,0,0.25)'; for (let x = 0; x < W; x += 32) g.fillRect(x, 0, 1, H); g.fillRect(0, 0, W, 1); g.fillStyle = '#d8d4cc'; g.fillRect(0, H - 10, W, 10); }); }
function texSteps() { return canvasTex(128, 64, (g, W, H) => { g.fillStyle = '#9a958d'; g.fillRect(0, 0, W, H); for (let x = 0; x < W; x += 16) { g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(x, 0, 3, H); g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillRect(x + 3, 0, 2, H); } }); }

function buildRoads() {
  const A = b64i16(D.roads3d); let p = 0; const n = A[p++]; const roads = [];
  for (let r = 0; r < n; r++) { const code = A[p++], br = A[p++], m = A[p++]; const pts = []; for (let k = 0; k < m; k++) { pts.push([A[p] / 4, A[p + 1] / 4]); p += 2; } roads.push({ code, br, pts }); }
  { const bx = BRYGGEN_BOX; for (let i = roads.length - 1; i >= 0; i--) { const r = roads[i]; if (r.code < 6) continue; const m = r.pts[(r.pts.length / 2) | 0]; if (m[0] > bx[0] - 25 && m[0] < bx[2] + 10 && m[1] > bx[1] - 10 && m[1] < bx[3] + 10) roads.splice(i, 1); } }
  // clip to the map tile (split where a road leaves it)
  { const out = []; for (const r of roads) { let cur = []; for (const pt of r.pts) { if (inGrid(pt[0], pt[1])) cur.push(pt); else { if (cur.length > 1) out.push({ ...r, pts: cur }); cur = []; } } if (cur.length > 1) out.push({ ...r, pts: cur }); } roads.length = 0; roads.push(...out); }
  // densify every <= 4 m (8 m on mobile)
  const densifyMax = isMobile ? 8 : 4;
  for (const r of roads) {
    const out = [r.pts[0]];
    for (let k = 1; k < r.pts.length; k++) { const a = r.pts[k - 1], b = r.pts[k]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]); const s = Math.max(1, Math.ceil(L / densifyMax)); for (let q = 1; q <= s; q++) out.push([a[0] + (b[0] - a[0]) * q / s, a[1] + (b[1] - a[1]) * q / s]); }
    r.pts = out;
  }
  // building density grid (50 m) for sidewalks + spatial hash of carriageways for sidewalk clipping
  const bd = new Map(); { const Bd = b64i16(D.buildings); let q = 0; for (let b = 0; b < D.nb; b++) { const nr = Bd[q++]; q += 4; for (let r = 0; r < nr; r++) { const m = Bd[q++]; if (r === 0) { const k = Math.floor(Bd[q] / 200) + ',' + Math.floor(Bd[q + 1] / 200); bd.set(k, (bd.get(k) || 0) + 1); } q += m * 2; } } }
  const dens = (x, y) => { let s = 0; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) s += bd.get((Math.floor(x / 50) + i) + ',' + (Math.floor(y / 50) + j)) || 0; return s; };
  const CG = 20; const grid = new Map(); ROADGRID = grid; ROADS = roads;
  roads.forEach((r, id) => { if (r.code < 1 || r.code > 6) return; for (const pt of r.pts) { const k = Math.floor(pt[0] / CG) + ',' + Math.floor(pt[1] / CG); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(pt[0], pt[1], RW[r.code] / 2, id); } });
  const nearOther = (x, y, id, extra) => { const gx = Math.floor(x / CG), gy = Math.floor(y / CG); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const L = grid.get((gx + i) + ',' + (gy + j)); if (!L) continue; for (let k = 0; k < L.length; k += 4) { if (L[k + 3] === id) continue; const dd = Math.hypot(L[k] - x, L[k + 1] - y); if (dd < L[k + 2] + extra) return true; } } return false; };

  const B = { major: new GeoBucket(), tertiary: new GeoBucket(), minor: new GeoBucket(), service: new GeoBucket(), cycle: new GeoBucket(), paving: new GeoBucket(), gravel: new GeoBucket(), steps: new GeoBucket(), side: new GeoBucket(), struct: new GeoBucket(), fjgravel: new GeoBucket() };
  const bucketOf = { 5: 'major', 4: 'major', 3: 'tertiary', 2: 'minor', 1: 'service', 6: 'paving', 7: 'gravel', 8: 'cycle', 9: 'steps' };
  const texLen = { major: 12, tertiary: 12, minor: 12, service: 12, cycle: 12, paving: 4, gravel: 4, steps: 3, side: 4, struct: 4 };
  const white = [1, 1, 1]; const concrete = LIN('#a7a39b'); const curbC = LIN('#c9c5bd');
  const lamps = [];
  let nSide = 0, nBridge = 0, nSkirt = 0, nGravel = 0; const skirtC = LIN('#8f8a80');
  roads.forEach((r, id) => {
    const P = r.pts; const N = P.length; if (N < 2) return;
    // Fjellveien (course 3.4–10.3 km) is a gravel road: any road that mostly follows the course there gets gravel
    let onFj = 0; for (const [x, y] of P) { const [dr, al] = distRoute(x, y, 12); if (dr < 7 && al > 3400 && al < 10300) onFj++; }
    const gravelRoad = r.code >= 1 && r.code <= 6 && !r.br && onFj >= Math.max(2, P.length * 0.5); if (gravelRoad) nGravel++;
    const w = RW[r.code] / 2, off = RY[r.code]; const bk = gravelRoad ? B.fjgravel : B[bucketOf[r.code]]; const tl = gravelRoad ? 4 : texLen[bucketOf[r.code]];
    // normals
    const nrm = P.map((_, k) => { const a = P[Math.max(0, k - 1)], b = P[Math.min(N - 1, k + 1)]; const dx = b[0] - a[0], dy = b[1] - a[1]; const L = Math.hypot(dx, dy) || 1; return [-dy / L, dx / L]; });
    // heights
    let yC;
    if (r.br) {
      nBridge++;
      const h0 = hMesh(P[0][0], P[0][1]), h1 = hMesh(P[N - 1][0], P[N - 1][1]); let acc = [0]; for (let k = 1; k < N; k++) acc.push(acc[k - 1] + Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]));
      const tot = acc[N - 1] || 1; yC = P.map((pt, k) => { const t = acc[k] / tot; const arch = Math.sin(t * Math.PI) * Math.min(6, tot * 0.02); return Math.max(h0 + (h1 - h0) * t + arch, hMesh(pt[0], pt[1])) + 0.9; });
      P.forEach((pt, k) => { const key = Math.floor(pt[0] / 20) + ',' + Math.floor(pt[1] / 20); if (!bridgeHash.has(key)) bridgeHash.set(key, []); bridgeHash.get(key).push([pt[0], pt[1], yC[k], w, nrm[k][1], -nrm[k][0]]); });
    }
    if (!r.br) { // level cross-section: highest terrain point across the road (land only), smoothed along the road, never below the ground
      const land = (x, y) => { const v = hMesh(x, y); return v < 0.6 ? -1e9 : v; };
      const raw = P.map(([x, y], k) => { const [nx, ny] = nrm[k]; let m = -1e9; for (const t of [-1, -0.5, 0, 0.5, 1]) m = Math.max(m, land(x + nx * w * t, y + ny * w * t)); return m < -1e8 ? Math.max(0.6, hMesh(x, y)) : m; });
      yC = raw.map((_, k) => { let sm = 0, c = 0; for (let j = Math.max(0, k - 3); j <= Math.min(N - 1, k + 3); j++) { sm += raw[j]; c++; } return Math.max(sm / c, raw[k] - 0.05) + off; });
      P.forEach((pt, k) => { const key = Math.floor(pt[0] / 10) + ',' + Math.floor(pt[1] / 10); if (!roadHash.has(key)) roadHash.set(key, []); roadHash.get(key).push(pt[0], pt[1], yC[k], w); });
    }
    let u = 0; let lampAcc = hash(id) * 20, lampSide = 1;
    const sidewalk = !isMobile && r.code >= 2 && r.code <= 5 && !r.br && !gravelRoad;
    const L = [], Rr = [];
    for (let k = 0; k < N; k++) {
      const [x, y] = P[k], [nx, ny] = nrm[k];
      const lx = x + nx * w, ly = y + ny * w, rx = x - nx * w, ry = y - ny * w;
      const yl = yC[k], yr = yC[k];
      L.push([lx, yl, -ly]); Rr.push([rx, yr, -ry]);
      if (k > 0) {
        const du = Math.hypot(x - P[k - 1][0], y - P[k - 1][1]) / tl; const u2 = u + du;
        bk.quad(Rr[k - 1], Rr[k], L[k], L[k - 1], [u, 0], [u2, 0], [u2, 1], [u, 1], white);
        if (!r.br && r.code <= 6) for (const S of [L, Rr]) { const a = S[k - 1], b = S[k]; const ga = hMesh(a[0], -a[2]), gb = hMesh(b[0], -b[2]);
          if (a[1] - ga > 0.25 || b[1] - gb > 0.25) { B.struct.quad([a[0], Math.min(ga, a[1]) - 0.3, a[2]], [b[0], Math.min(gb, b[1]) - 0.3, b[2]], [b[0], b[1] - 0.02, b[2]], [a[0], a[1] - 0.02, a[2]], [0, 0], [1, 0], [1, 0.3], [0, 0.3], skirtC); nSkirt++; } }
        if (r.br) { // deck sides + parapets
          for (const [S, sg] of [[L, 1], [Rr, -1]]) {
            const a = S[k - 1], b = S[k];
            B.struct.quad([a[0], a[1] - 1.4, a[2]], [b[0], b[1] - 1.4, b[2]], b, a, [0, 0], [1, 0], [1, 0.3], [0, 0.3], concrete);
            B.struct.quad(a, b, [b[0], b[1] + 1.1, b[2]], [a[0], a[1] + 1.1, a[2]], [0, 0], [1, 0], [1, 0.3], [0, 0.3], LIN('#8e8c88'));
          }
          B.struct.quad([Rr[k - 1][0], Rr[k - 1][1] - 1.4, Rr[k - 1][2]], [L[k - 1][0], L[k - 1][1] - 1.4, L[k - 1][2]], [L[k][0], L[k][1] - 1.4, L[k][2]], [Rr[k][0], Rr[k][1] - 1.4, Rr[k][2]], [0, 0], [1, 0], [1, 1], [0, 1], LIN('#6f6d69'));
          if (k % 10 === 0) { const gy = Math.min(hMesh(x, y), 0) - 2; if (yC[k] - gy > 5) boxInto(B.struct, x, -y, 2.2, w * 1.4, gy, yC[k] - 1.4, -Math.atan2(ny, nx), concrete); }
        }
        // sidewalks with curb, clipped at junctions and only where there are buildings
        if (sidewalk && dens(x, y) >= 3) {
          for (const sg of [1, -1]) {
            const pts = [P[k - 1], P[k]].map((pp, q) => { const nn = nrm[k - 1 + q]; return [pp[0] + nn[0] * sg * w, pp[1] + nn[1] * sg * w, pp[0] + nn[0] * sg * (w + 2.6), pp[1] + nn[1] * sg * (w + 2.6), nn]; });
            if (nearOther(pts[0][2], pts[0][3], id, 1.0) || nearOther(pts[1][2], pts[1][3], id, 1.0) || nearOther(pts[0][0], pts[0][1], id, 0.2)) continue;
            const yi0 = yC[k - 1] + 0.16, yi1 = yC[k] + 0.16; const yo0 = yi0, yo1 = yi1;
            { const g0 = hMesh(pts[0][2], pts[0][3]), g1 = hMesh(pts[1][2], pts[1][3]); if (yo0 - g0 > 0.2 || yo1 - g1 > 0.2) B.struct.quad([pts[0][2], Math.min(g0, yo0) - 0.3, -pts[0][3]], [pts[1][2], Math.min(g1, yo1) - 0.3, -pts[1][3]], [pts[1][2], yo1, -pts[1][3]], [pts[0][2], yo0, -pts[0][3]], [0, 0], [1, 0], [1, 0.3], [0, 0.3], skirtC); }
            const a = [pts[0][0], yi0, -pts[0][1]], b = [pts[1][0], yi1, -pts[1][1]], c = [pts[1][2], yo1, -pts[1][3]], d = [pts[0][2], yo0, -pts[0][3]];
            const uu = u * tl / 4, uu2 = u2 * tl / 4;
            B.side.quad(a, b, c, d, [uu, 0.08], [uu2, 0.08], [uu2, 1], [uu, 1], white);
            B.side.quad([a[0], a[1] - 0.2, a[2]], [b[0], b[1] - 0.2, b[2]], b, a, [uu, 0], [uu2, 0], [uu2, 0.08], [uu, 0.08], curbC);
            nSide++;
          }
        }
        // street lights (sparse on mobile, only near course)
        if (r.code >= 2 && r.code <= 6 && !r.br) {
          lampAcc += Math.hypot(x - P[k - 1][0], y - P[k - 1][1]);
          const every = isMobile ? 90 : (r.code >= 4 ? 30 : r.code === 3 ? 34 : 42) / DETAIL;
          if (lampAcc > every && dens(x, y) >= 1 && (!isMobile || NEARC.has(Math.floor(x / 50) + ',' + Math.floor(y / 50)))) {
            lampAcc = 0; const sg = r.code >= 4 ? (lampSide = -lampSide) : 1; const ox = x + nx * sg * (w + 1.2), oy = y + ny * sg * (w + 1.2); if (!nearOther(ox, oy, id, 0.5)) lamps.push([ox, oy, Math.max(hMesh(ox, oy), yC[k] - off) + (sidewalk ? off + 0.16 : 0.05), Math.atan2(-ny * sg, -nx * sg), r.code >= 4]);
          }
        }
        u = u2;
      }
    }
  });
  const mats = {
    major: texAsphalt('major'), tertiary: texAsphalt('tertiary'), minor: texAsphalt('minor'), service: texAsphalt('service'), cycle: texAsphalt('cycle'),
    paving: texPaving(), gravel: texGravel(), fjgravel: texFjGravel(), steps: texSteps(), side: texSidewalk(), struct: null,
  };
  let tris = 0;
  for (const k in B) {
    if (!B[k].p.length) continue;
    const m = B[k].mesh(new THREE.MeshStandardMaterial({ vertexColors: true, map: mats[k], roughness: k === 'major' || k === 'minor' || k === 'tertiary' ? 0.78 : 0.92, metalness: 0, side: THREE.DoubleSide }));
    m.castShadow = k === 'struct'; tris += B[k].tris;
  }
  // street lights: instanced pole + arm + head
  if (lamps.length) {
    const pole = new THREE.CylinderGeometry(0.07, 0.11, 8, 6).translate(0, 4, 0);
    const arm = new THREE.BoxGeometry(1.6, 0.08, 0.08).translate(0.8, 7.9, 0);
    const head = new THREE.BoxGeometry(0.7, 0.16, 0.32).translate(1.55, 7.8, 0);
    const merged = treeGeo([[pole, C2('#3b3e42'), false, false], [arm, C2('#3b3e42'), false, false]]);
    const im = new THREE.InstancedMesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.6 }), lamps.length);
    lampHeadMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffd9a0, emissiveIntensity: 0.15, roughness: 0.4 });
    const imH = new THREE.InstancedMesh(head, lampHeadMat, lamps.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), ps = new THREE.Vector3();
    lamps.forEach(([x, y, h, ang], i) => { q.setFromAxisAngle(up, ang); ps.set(x, h - 0.2, -y); m4.compose(ps, q, one); im.setMatrixAt(i, m4); imH.setMatrixAt(i, m4); });
    im.castShadow = !isMobile; scene.add(im); scene.add(imH);
    lampPositions = lamps;
    if (!isMobile) {
      // warm light pools on the ground (visible at dusk/night)
      const pt = canvasTex(128, 128, (g) => { const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,205,130,1)'); gr.addColorStop(0.3, 'rgba(255,185,100,0.5)'); gr.addColorStop(1, 'rgba(255,170,80,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }, false);
      const pool = new THREE.InstancedMesh(new THREE.PlaneGeometry(22, 22).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: pt, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }), lamps.length);
      lamps.forEach(([x, y, h, ang], i) => { const hx = x + Math.cos(ang) * 1.55, hz = -y - Math.sin(ang) * 1.55; ps.set(hx, Math.max(h, hMesh(hx, -hz) + RY[2]) + 0.12, hz); m4.compose(ps, new THREE.Quaternion(), one); pool.setMatrixAt(i, m4); });
      pool.renderOrder = 3; pool.visible = false; pool.frustumCulled = false; scene.add(pool); lampPool = pool;
    }
  }
  { // self-check: cross slope of every road segment + terrain poking through the asphalt
    let seg = 0, tiltMax = 0, poke = 0; for (const k of ['major', 'tertiary', 'minor', 'service', 'paving']) { const p = B[k].p; for (let i = 0; i < p.length; i += 18) { const dyA = Math.abs(p[i + 1] - p[i + 16]), dyB = Math.abs(p[i + 4] - p[i + 7]); const wA = Math.hypot(p[i] - p[i + 15], p[i + 2] - p[i + 17]) || 1; tiltMax = Math.max(tiltMax, dyA / wA, dyB / wA); seg++;
      for (const t of [0.25, 0.5, 0.75]) { const x = p[i] + (p[i + 15] - p[i]) * t, z = p[i + 2] + (p[i + 17] - p[i + 2]) * t, y = p[i + 1] + (p[i + 16] - p[i + 1]) * t; if (hMesh(x, -z) > y + 0.02) poke++; } } }
    window.__levelCheck = { segments: seg, maxCrossSlopePct: +(tiltMax * 100).toFixed(4), terrainAboveRoadSamples: poke };
  }
  return { tris, lamps: lamps.length, sidewalks: nSide, bridges: nBridge, roads: roads.length, skirts: nSkirt, gravel: nGravel };
}
function C2(hex) { const c = new THREE.Color(hex).convertSRGBToLinear(); return c; }
let lampHeadMat = null, lampPositions = []; const bridgeHash = new Map(); const roadHash = new Map();

// ================================================================ COURSE CORRIDOR DETAIL
// spatial hash of the raw route (available before prepRoute)
const RH = new Map(); const RHC = 25;
function buildRouteHash() {
  const R = D.route; let acc = 0;
  for (let i = 0; i < R.length; i++) {
    if (i) acc += Math.hypot(R[i][0] - R[i - 1][0], R[i][1] - R[i - 1][1]);
    const k = Math.floor(R[i][0] / RHC) + ',' + Math.floor(R[i][1] / RHC); if (!RH.has(k)) RH.set(k, []); RH.get(k).push(R[i][0], R[i][1], acc);
  }
}
const NEARC = new Set();
function markNearCourse() { for (const L of RH.values()) for (let k = 0; k < L.length; k += 3) { const gx = Math.floor(L[k] / 50), gy = Math.floor(L[k + 1] / 50); for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) NEARC.add((gx + i) + ',' + (gy + j)); } }
function distRoute(x, y, rad = 80) {
  if (NEARC.size && !NEARC.has(Math.floor(x / 50) + ',' + Math.floor(y / 50))) return [1e9, 0]; // -> [distance, distance-along-route]
  const r = Math.ceil(rad / RHC), gx = Math.floor(x / RHC), gy = Math.floor(y / RHC); let best = 1e9, bd = 0;
  for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) { const L = RH.get((gx + i) + ',' + (gy + j)); if (!L) continue; for (let k = 0; k < L.length; k += 3) { const d = Math.hypot(L[k] - x, L[k + 1] - y); if (d < best) { best = d; bd = L[k + 2]; } } }
  return [best, bd];
}
// building footprints grid (filled by buildBuildings)
const BG = new Map(); const BGC = 40; const bldList = [];
function addBuildingToGrid(ring, info) {
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const v of ring) { x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
  const rec = { ring, x0, x1, y0, y1, ...info }; bldList.push(rec);
  for (let i = Math.floor(x0 / BGC); i <= Math.floor(x1 / BGC); i++) for (let j = Math.floor(y0 / BGC); j <= Math.floor(y1 / BGC); j++) { const k = i + ',' + j; if (!BG.has(k)) BG.set(k, []); BG.get(k).push(rec); }
}
function buildingTop(x, y, pad = 6) { // highest roof within pad metres (for camera collision)
  let top = -1e9; for (const [ox, oy] of [[0, 0], [pad, 0], [-pad, 0], [0, pad], [0, -pad]]) { const L = BG.get(Math.floor((x + ox) / BGC) + ',' + Math.floor((y + oy) / BGC)); if (!L) continue;
    for (const b of L) { if (x + ox < b.x0 || x + ox > b.x1 || y + oy < b.y0 || y + oy > b.y1) continue; if (pip(x + ox, y + oy, b.ring)) top = Math.max(top, b.base + b.h + 3); } }
  return top;
}
function inBuilding(x, y, pad = 0.6) {
  const L = BG.get(Math.floor(x / BGC) + ',' + Math.floor(y / BGC)); if (!L) return false;
  for (const b of L) { if (x < b.x0 - pad || x > b.x1 + pad || y < b.y0 - pad || y > b.y1 + pad) continue; if (pip(x, y, b.ring) || pip(x + pad, y, b.ring) || pip(x - pad, y, b.ring) || pip(x, y + pad, b.ring) || pip(x, y - pad, b.ring)) return true; }
  return false;
}
let ROADGRID = null, ROADS = null; let CARSEG = null;
function buildCarSeg() { CARSEG = new Map(); if (!ROADS) return; ROADS.forEach((r) => { if (r.code < 1 || r.code > 5) return; const hw = RW[r.code] / 2; const P = r.pts;
  for (let k = 1; k < P.length; k++) { const ax = P[k - 1][0], ay = P[k - 1][1], bx = P[k][0], by = P[k][1]; const rec = [ax, ay, bx, by, hw];
    for (let i = Math.floor((Math.min(ax, bx) - hw) / 10); i <= Math.floor((Math.max(ax, bx) + hw) / 10); i++) for (let j = Math.floor((Math.min(ay, by) - hw) / 10); j <= Math.floor((Math.max(ay, by) + hw) / 10); j++) { const key = i + ',' + j; if (!CARSEG.has(key)) CARSEG.set(key, []); CARSEG.get(key).push(rec); } } }); }
function onCarriageway(x, y, margin = 0.25) { // true if (x,y) lies on the driving surface of a car road
  if (!CARSEG) buildCarSeg(); const L = CARSEG.get(Math.floor(x / 10) + ',' + Math.floor(y / 10)); if (!L) return false;
  for (const [ax, ay, bx, by, hw] of L) { const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)); if (Math.hypot(ax + dx * t - x, ay + dy * t - y) < hw + margin) return true; }
  return false;
}
function roadAt(x, y) { // nearest road record [halfwidth, id, dist]
  if (!ROADGRID) return null; const gx = Math.floor(x / 20), gy = Math.floor(y / 20); let best = null;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const L = ROADGRID.get((gx + i) + ',' + (gy + j)); if (!L) continue; for (let k = 0; k < L.length; k += 4) { const d = Math.hypot(L[k] - x, L[k + 1] - y); if (!best || d < best[2]) best = [L[k + 2], L[k + 3], d]; } }
  return best;
}
function onOtherRoad(x, y, id, extra = 0.3) {
  const gx = Math.floor(x / 20), gy = Math.floor(y / 20);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const L = ROADGRID.get((gx + i) + ',' + (gy + j)); if (!L) continue; for (let k = 0; k < L.length; k += 4) { if (L[k + 3] === id) continue; if (Math.hypot(L[k] - x, L[k + 1] - y) < L[k + 2] + extra) return true; } }
  return false;
}

// ---------------------------------------------------------------- generic instancing helpers
const courseUniforms = { uTime: { value: 0 } };
function partGeo(parts) { // [geometry, color(THREE.Color|hex), tint(0/1), part id]
  const pos = [], nor = [], col = [], leaf = [], prt = [], uv = [];
  for (const [geo, c0, tint, part] of parts) {
    const c = typeof c0 === 'string' ? C2(c0) : c0;
    const g0 = geo.clone(); if (!g0.getAttribute('normal')) g0.computeVertexNormals(); const g = g0.index ? g0.toNonIndexed() : g0;
    const P = g.getAttribute('position').array, N = g.getAttribute('normal').array, U = g.getAttribute('uv') ? g.getAttribute('uv').array : null;
    for (let i = 0; i < P.length / 3; i++) { pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); nor.push(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]); col.push(c.r, c.g, c.b); leaf.push(tint ? 1 : 0); prt.push(part || 0); uv.push(U ? U[i * 2] : 0, U ? U[i * 2 + 1] : 0); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('leaf', new THREE.Float32BufferAttribute(leaf, 1)); g.setAttribute('part', new THREE.Float32BufferAttribute(prt, 1));
  return g;
}
function tintMaterial(opts = {}, vertexMod = '') {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, ...opts });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = courseUniforms.uTime;
    sh.vertexShader = 'attribute float leaf;\nattribute float part;\nuniform float uTime;\n' + sh.vertexShader
      .replace('#include <color_vertex>', `vColor = vec4(color, 1.0);
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb = mix(vColor.rgb, vColor.rgb * instanceColor.rgb, leaf);
        #endif`)
      .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position);\n' + vertexMod);
  };
  return m;
}
const BOX = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const CYL = (r0, r1, h, x, y, z, s = 8) => new THREE.CylinderGeometry(r0, r1, h, s).translate(x, y, z);
class Inst { // collects transforms, builds InstancedMesh(es) in spatial chunks with optional LOD
  constructor(geoNear, mat, opts = {}) { this.gn = geoNear; this.gf = opts.far || null; this.mat = mat; this.items = []; this.chunk = opts.chunk || 300; this.near = opts.near || 1400; this.farD = opts.farD || 3500; this.minD = opts.minD || 0; this.shadow = !!opts.shadow; }
  add(x, y, z, yaw = 0, s = 1, color = null, sy = null) { this.items.push([x, y, z, yaw, s, color, sy ?? s]); }
  build() {
    const groups = new Map();
    for (const it of this.items) { const k = Math.floor(it[0] / this.chunk) + ',' + Math.floor(it[2] / this.chunk); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); }
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), ps = new THREE.Vector3(), c = new THREE.Color();
    for (const [k, list] of groups) {
      const im = new THREE.InstancedMesh(this.gn, this.mat, list.length); let cx = 0, cz = 0;
      list.forEach((it, i) => { q.setFromAxisAngle(up, it[3]); sc.set(it[4], it[6], it[4]); ps.set(it[0], it[1], it[2]); m4.compose(ps, q, sc); im.setMatrixAt(i, m4); c.set(it[5] || 0xffffff); im.setColorAt(i, c); cx += it[0]; cz += it[2]; });
      im.computeBoundingSphere(); im.receiveShadow = true; im.castShadow = this.shadow; scene.add(im);
      let imF = null;
      if (this.gf) { imF = new THREE.InstancedMesh(this.gf, this.mat, list.length); imF.instanceMatrix = im.instanceMatrix; imF.instanceColor = im.instanceColor; imF.boundingSphere = im.boundingSphere; scene.add(imF); }
      courseChunks.push({ x: cx / list.length, z: cz / list.length, im, imF, near: this.near, far: this.farD, minD: this.minD });
    }
    return this.items.length;
  }
}
const courseChunks = [];
function updateCourseChunks(cp) {
  for (const ch of courseChunks) {
    const d = Math.hypot(ch.x - cp.x, ch.z - cp.z);
    if (ch.imF) { ch.im.visible = d < ch.near * DETAIL; ch.imF.visible = d >= ch.near * DETAIL && d < ch.far * DETAIL; }
    else ch.im.visible = d < ch.far * DETAIL && d >= (ch.minD || 0) * DETAIL;
  }
}

// ---------------------------------------------------------------- people
function personGeoHi(kind) { // rounded body: capsule limbs, shaped torso, head with hair, shoes; same pivots as personGeo
  const skin = ['#f1c9a5', '#e0ac82', '#c68a5e', '#8d5a3b'][kind === 'runner' ? 0 : 1];
  const pants = kind === 'runner' ? '#1d1f24' : '#2c3442';
  const cap = (r, len, x, y, z, rs = 7) => new THREE.CapsuleGeometry(r, len, 2, rs).translate(x, y, z);
  const parts = [
    [cap(0.072, 0.66, -0.095, 0.47, 0), pants, 0, 3], [cap(0.072, 0.66, 0.095, 0.47, 0), pants, 0, 4],
    [new THREE.CapsuleGeometry(0.16, 0.34, 3, 10).scale(1.18, 1, 0.68).translate(0, 1.15, 0), '#ffffff', 1, 0],
    [new THREE.SphereGeometry(0.15, 10, 6).scale(1.15, 0.7, 0.8).translate(0, 0.9, 0), kind === 'runner' ? '#1d1f24' : pants, 0, 0], // hips
    [cap(0.052, 0.46, -0.255, 1.15, 0), '#ffffff', 1, 1], [cap(0.052, 0.46, 0.255, 1.15, 0), '#ffffff', 1, 2],
    [new THREE.SphereGeometry(0.045, 6, 4).translate(-0.255, 0.86, 0.01), skin, 0, 1], [new THREE.SphereGeometry(0.045, 6, 4).translate(0.255, 0.86, 0.01), skin, 0, 2], // hands
    [new THREE.CylinderGeometry(0.045, 0.05, 0.08, 8).translate(0, 1.48, 0), skin, 0, 0],
    [new THREE.SphereGeometry(0.108, 12, 9).scale(0.92, 1.08, 1).translate(0, 1.6, 0), skin, 0, 0],
    [new THREE.SphereGeometry(0.114, 12, 6, 0, 6.283, 0, 1.55).scale(0.95, 1.05, 1.02).translate(0, 1.615, -0.012), ['#2a1d15', '#5a3a22', '#c9a36a', '#1a1a1a', '#8a5a2b'][kind === 'runner' ? 2 : 0], 0, 0],
    [new THREE.CapsuleGeometry(0.05, 0.16, 2, 6).rotateX(Math.PI / 2).translate(-0.095, 0.05, 0.05), kind === 'runner' ? '#f4f4f4' : '#2b2b2b', 0, 3],
    [new THREE.CapsuleGeometry(0.05, 0.16, 2, 6).rotateX(Math.PI / 2).translate(0.095, 0.05, 0.05), kind === 'runner' ? '#f4f4f4' : '#2b2b2b', 0, 4],
  ];
  if (kind === 'runner') parts.push([BOX(0.22, 0.16, 0.01, 0, 1.2, 0.118), '#ffffff', 0, 0]);
  if (kind === 'vol') parts.push([new THREE.CapsuleGeometry(0.168, 0.3, 3, 10).scale(1.2, 0.9, 0.72).translate(0, 1.17, 0), '#d9ff3a', 0, 0]);
  return partGeo(parts);
}
function personGeo(detail, kind) { // kind: 'spect' | 'runner' | 'vol'
  const skin = ['#f1c9a5', '#e0ac82', '#c68a5e', '#8d5a3b'][kind === 'runner' ? 0 : 1];
  const pants = kind === 'runner' ? '#1d1f24' : '#2c3442';
  const seg = detail ? Math.round(8 * DETAIL) : 4;
  const parts = [
    [BOX(0.15, 0.86, 0.17, -0.1, 0.43, 0), pants, 0, 3], [BOX(0.15, 0.86, 0.17, 0.1, 0.43, 0), pants, 0, 4],
    [BOX(0.42, 0.62, 0.24, 0, 1.15, 0), '#ffffff', 1, 0],
    [BOX(0.1, 0.6, 0.12, -0.27, 1.13, 0), '#ffffff', 1, 1], [BOX(0.1, 0.6, 0.12, 0.27, 1.13, 0), '#ffffff', 1, 2],
    [new THREE.SphereGeometry(0.12, seg, seg - 2).translate(0, 1.6, 0), skin, 0, 0],
  ];
  if (detail) {
    parts.push([new THREE.SphereGeometry(0.125, Math.round(8 * DETAIL), 5, 0, 6.283, 0, 1.4).translate(0, 1.62, -0.01), ['#2a1d15', '#5a3a22', '#c9a36a', '#1a1a1a'][kind === 'runner' ? 2 : 0], 0, 0]);
    parts.push([BOX(0.11, 0.08, 0.26, -0.1, 0.04, 0.04), kind === 'runner' ? '#f4f4f4' : '#3a3a3a', 0, 3], [BOX(0.11, 0.08, 0.26, 0.1, 0.04, 0.04), kind === 'runner' ? '#f4f4f4' : '#3a3a3a', 0, 4]);
    if (kind === 'runner') parts.push([BOX(0.22, 0.16, 0.01, 0, 1.2, 0.125), '#ffffff', 0, 0]); // start number
    if (kind === 'vol') parts.push([BOX(0.44, 0.4, 0.26, 0, 1.2, 0), '#d9ff3a', 0, 0]);  // hi-vis vest
  }
  return partGeo(parts);
}
const ROT = `vec3 rotX(vec3 p, vec3 o, float a){ p-=o; return vec3(p.x, p.y*cos(a)-p.z*sin(a), p.y*sin(a)+p.z*cos(a))+o; }
vec3 rotZ(vec3 p, vec3 o, float a){ p-=o; return vec3(p.x*cos(a)-p.y*sin(a), p.x*sin(a)+p.y*cos(a), p.z)+o; }
`;
function peopleMaterial(run) {
  const m = tintMaterial({ roughness: 0.85 }, run ? `
      float ph = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233)))*43758.5453)*6.2831;
      float s = sin(uTime*9.5 + ph);
      if (part > 2.5) transformed = rotX(transformed, vec3(0.0,0.86,0.0), (part < 3.5 ? 1.0 : -1.0) * s * 0.65);
      else if (part > 0.5) transformed = rotX(transformed, vec3(0.0,1.42,0.0), (part < 1.5 ? -1.0 : 1.0) * s * 0.85 - 0.35);
      transformed.y += abs(s) * 0.07; transformed.z += (transformed.y - 0.8) * 0.12;` : `
      float ph = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233)))*43758.5453);
      float cheer = step(0.62, ph);
      float s = sin(uTime*(2.5 + ph*4.0) + ph*40.0);
      if (part > 0.5 && part < 2.5) { float a = cheer * (1.25 + 0.175*s); transformed = rotZ(transformed, vec3((part < 1.5 ? -0.27 : 0.27),1.42,0.0), (part < 1.5 ? -a : a)); }
      if (part < 0.5 && position.y > 0.9) transformed.x += sin(uTime * 0.7 + ph * 30.0) * 0.006 * (position.y - 0.9);`);
  const ob = m.onBeforeCompile;
  m.onBeforeCompile = (sh) => { ob(sh); sh.vertexShader = sh.vertexShader.replace('void main() {', ROT + 'void main() {'); };
  return m;
}
const SHIRTS = ['#e8452c', '#ff7a1a', '#ffd23f', '#3b82f6', '#1e40af', '#10b981', '#f472b6', '#ffffff', '#111827', '#7c3aed', '#ef4444', '#06b6d4', '#84cc16', '#f97316'];
const JACKETS = ['#1f2937', '#374151', '#7f1d1d', '#1e3a8a', '#065f46', '#f59e0b', '#be123c', '#e5e7eb', '#0f766e', '#4c1d95', '#b45309', '#334155'];
let runnersIM = null; const runnerData = [];

// ---------------------------------------------------------------- textures for the event
function textTex(w, h, bg, lines, opts = {}) {
  return canvasTex(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    if (opts.stripe) { g.fillStyle = opts.stripe; g.fillRect(0, h - h * 0.12, w, h * 0.12); g.fillRect(0, 0, w, h * 0.06); }
    for (const [txt, size, y, color, font] of lines) { g.fillStyle = color || '#fff'; g.font = `${font || 800} ${size}px system-ui, Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, w / 2, y); }
  }, false);
}
function fenceTex(banner) {
  const t = canvasTex(256, 128, (g) => {
    g.clearRect(0, 0, 256, 128); g.fillStyle = '#c9ccd0';
    g.fillRect(0, 4, 256, 7); g.fillRect(0, 112, 256, 7); g.fillRect(0, 4, 7, 120); g.fillRect(249, 4, 7, 120);
    for (let x = 16; x < 250; x += 13) g.fillRect(x, 10, 3, 104);
    if (banner) { g.fillStyle = banner[0]; g.fillRect(4, 22, 248, 72); g.fillStyle = banner[1]; g.font = '800 30px system-ui, Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(banner[2], 128, 58); }
  }, false);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t;
}

// ---------------------------------------------------------------- build everything along the course
let clockTex = [], clockCanvas = []; const flagsStartA = [], flagsStartB = []; let screenCanvas = null, screenTex = null;
const courseStats = {};
function roadFrame(x, y, dx, dy) { // nearest road centreline segment roughly parallel to (dx,dy): returns projected centre, unit axis, half width
  if (!ROADS) return null; let best = null;
  const gx = Math.floor(x / 20), gy = Math.floor(y / 20); const ids = new Set();
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const L = ROADGRID.get((gx + i) + ',' + (gy + j)); if (L) for (let k = 3; k < L.length; k += 4) ids.add(L[k]); }
  for (const id of ids) {
    const r = ROADS[id]; if (!r || r.code < 1 || r.code > 6) continue; const P = r.pts;
    for (let k = 1; k < P.length; k++) {
      const ax = P[k - 1][0], ay = P[k - 1][1], bx = P[k][0], by = P[k][1]; const L = Math.hypot(bx - ax, by - ay); if (L < 0.01) continue;
      const ux = (bx - ax) / L, uy = (by - ay) / L; const t = Math.max(0, Math.min(L, (x - ax) * ux + (y - ay) * uy)); const px = ax + ux * t, py = ay + uy * t; const d = Math.hypot(px - x, py - y);
      if (d > 25 || Math.abs(ux * dx + uy * dy) < 0.6) continue;
      const score = d - RW[r.code] * 0.1; if (!best || score < best.score) { const sgn = (ux * dx + uy * dy) < 0 ? -1 : 1; best = { score, x: px, y: py, dx: ux * sgn, dy: uy * sgn, hw: RW[r.code] / 2, id }; }
    }
  }
  return best;
}
function landOK(x, y) { return hMesh(x, y) > 0.6 && !inBuilding(x, y, 0.3) && !(typeof inWater === 'function' && waterPolys.length && inWater(x, y)); }
function placeGantry(x, y, dx, dy, extra) { // fit a gantry across the road: legs on land, centred on the street axis
  const f = roadFrame(x, y, dx, dy) || { x, y, dx, dy, hw: 3.5 };
  let cx = f.x, cy = f.y, half = f.hw + extra; const nx = -f.dy, ny = f.dx;
  for (let tries = 0; tries < 30; tries++) {
    const okL = landOK(cx + nx * half, cy + ny * half), okR = landOK(cx - nx * half, cy - ny * half);
    if (okL && okR) break;
    if (!okL && !okR) { half = Math.max(f.hw + 0.3, half - 0.4); continue; }
    const s = okL ? 1 : -1; cx += nx * s * 0.4; cy += ny * s * 0.4; // shift towards land
  }
  return { x: cx, y: cy, dx: f.dx, dy: f.dy, half };
}
let stationInfo = []; const OFFICIAL_KM = [3.5, 7.2, 10, 14, 19];
const STATION_PLACES = [[5.31539, 60.41837], null, [5.36217, 60.37898], [5.33834, 60.38521], [5.30787, 60.39737]]; // Sandviken sjukehus, (Fjellveien by km), Haraldsplass, AdO arena, Nordnes skole
function stationIndices() {
  return STATION_PLACES.map((ll, k) => { if (k === 3) return idxAt(14884); // AdO: in front of the hall on Nonnestien (third pass), as marked by the organiser's local knowledge
    if (!ll) return idxAt(OFFICIAL_KM[k] * 1000 * route.total / 21097.5);
    const x = llx(ll[0]), y = lly(ll[1]); const lo = OFFICIAL_KM[k] * 1000 - 2500, hi = OFFICIAL_KM[k] * 1000 + 2500; let best = 0, bd = 1e18;
    route.pts.forEach((p, i) => { const dd = route.dist[i]; if (dd < lo || dd > hi) return; const d2 = (p.x - x) ** 2 + (p.z + y) ** 2; if (d2 < bd) { bd = d2; best = i; } }); return best; });
} const stationMarkers = [];
function buildCourseDetailLite() {
  const stations = stationIndices();
  const names = ['Sandviken', 'Fjellveien', 'Kalfaret', 'AdO arena', 'Nordnes'];
  stationInfo.length = 0;
  stations.forEach((si, sIdx) => {
    const p = route.spts[si];
    const d = route.dist[si];
    stationInfo.push({ d, name: names[sIdx] || `km ${(d / 1000).toFixed(1)}`, i: si });
    const drop = new THREE.Mesh(
      new THREE.SphereGeometry(1.4, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 1.2, roughness: 0.2 }),
    );
    drop.position.set(p.x, p.y + 4, p.z);
    scene.add(drop);
    stationMarkers.push(drop);
  });
  courseStats.stations = stations.length;
  const nRun = Math.max(40, Math.round(80 * DETAIL / 0.14));
  const rg = personVariant(7, 'runner');
  runnersIM = new THREE.InstancedMesh(rg, peopleMaterial(true), nRun);
  runnersIM.frustumCulled = false;
  scene.add(runnersIM);
  const c = new THREE.Color();
  const rnd = (k) => hash(k * 1.618 + 0.37);
  for (let k = 0; k < nRun; k++) {
    const gap = k < 4 ? k * 3 : 20 + Math.pow(rnd(k + 5), 1.5) * 1600;
    runnerData.push({ gap, lat: (rnd(k * 3) - 0.5), spd: (rnd(k * 7) - 0.5) * 0.06, ph: rnd(k * 11) * 100, s: 0.94 + rnd(k * 13) * 0.12 });
    c.set(SHIRTS[(rnd(k * 17) * SHIRTS.length) | 0]);
    runnersIM.setColorAt(k, c);
  }
  // Enkel start/mål-markør uten tribune/publikum
  const p0 = route.pts[0];
  const startM = new THREE.Mesh(
    new THREE.CylinderGeometry(2.2, 2.2, 0.4, 16),
    new THREE.MeshStandardMaterial({ color: 0xff6a1a, emissive: 0x401000 }),
  );
  startM.position.set(p0.x, p0.y + 0.2, p0.z);
  scene.add(startM);
  const pe = route.pts[route.pts.length - 1];
  const finM = new THREE.Mesh(
    new THREE.CylinderGeometry(2.2, 2.2, 0.4, 16),
    new THREE.MeshStandardMaterial({ color: 0x1e40af, emissive: 0x0a1440 }),
  );
  finM.position.set(pe.x, pe.y + 0.2, pe.z);
  scene.add(finM);
  courseStats.spectators = 0;
  courseStats.fences = 0;
  courseStats.standSeats = 0;
  return courseStats;
}

function buildCourseDetail() {
  if (isMobile) return buildCourseDetailLite();
  const pts = route.spts, dist = route.dist, N = pts.length, total = route.total;
  const dirAt = (i) => { const a = pts[Math.max(0, i - 3)], b = pts[Math.min(N - 1, i + 3)]; const L = Math.hypot(b.x - a.x, b.z - a.z) || 1; return [(b.x - a.x) / L, (b.z - a.z) / L]; };
  const hwAt = (i) => { const p = pts[i]; const r = roadAt(p.x, -p.z); return [Math.max(2.6, r && r[2] < 6 ? r[0] : 3), r ? r[1] : -1]; };
  const dens = (x, y) => { const L = BG.get(Math.floor(x / BGC) + ',' + Math.floor(y / BGC)); return L ? L.length : 0; };
  const known = { 3500: [5.3108, 60.4176], 7200: [5.3335, 60.4005], 10000: [5.3622, 60.3790], 14000: [5.3383, 60.3852], 19000: [5.3080, 60.3975] };
  const KX = 111320 * Math.cos(D.origin[1] * Math.PI / 180), KY = 110574;
  const stations = stationIndices(); // anchored to the real places (OSM), not to a distance
  const stationD = stations.map((i) => dist[i]);
  const adoD = stationD[3];
  const zone = (d) => (d < 400 || d > total - 520) ? 'core' : (d < 700 || d > total - 900) ? 'start' : Math.abs(d - adoD) < 220 ? 'ado' : stationD.some((s) => Math.abs(d - s) < 90) ? 'station' : null;
  const rnd = (k) => hash(k * 1.618 + 0.37);

  // ---- fences + spectators
  const fenceGeo = new THREE.PlaneGeometry(2.2, 1.1).translate(0, 0.62, 0);
  const fenceFeet = partGeo([[BOX(0.06, 0.06, 0.7, -1.05, 0.03, 0), '#9aa0a6'], [BOX(0.06, 0.06, 0.7, 1.05, 0.03, 0), '#9aa0a6']]);
  const fenceMats = [fenceTex(null), fenceTex(['#ff6a1a', '#ffffff', 'BERGEN CITY MARATHON']), fenceTex(['#1e3a8a', '#ffffff', 'HEIA HEIA!']), fenceTex(['#ffffff', '#ff6a1a', 'BCM 2027'])]
    .map((t) => new THREE.MeshStandardMaterial({ map: t, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.3 }));
  const fences = fenceMats.map((m) => new Inst(fenceGeo, m, { near: 1600, farD: 2600 }));
  const feet = new Inst(fenceFeet, tintMaterial({ metalness: 0.4, roughness: 0.5 }), { near: 900, farD: 900 });
  const spect = new PeopleCrowd('spect', 16, 260, 2600);
  const vols = new PeopleCrowd('vol', 3, 260, 2600);
  let nf = 0, ns = 0;
  const routeStep = isMobile ? 4 : 1;
  for (let i = 0; i < N; i += routeStep) {
    const d = dist[i]; const p = pts[i]; const [dx, dz] = dirAt(i); const z = zone(d);
    const urban = dens(p.x, -p.z) >= 3;
    if (!(urban || z)) { // forest stretches: occasional small groups of spectators / hikers
      if (i % 9 === 0 && rnd(i) < 0.12 * DETAIL) { const [hw] = hwAt(i); const sg = rnd(i + 1) < 0.5 ? 1 : -1; for (let k = 0; k < 1 + (rnd(i + 2) * 4 | 0); k++) { const o = hw + 0.8 + rnd(i + k) * 2; const x = p.x - dz * sg * o + dx * (k * 0.7), zz = p.z + dx * sg * o + dz * (k * 0.7); spect.add(x, hMesh(x, -zz), zz, Math.atan2(dz * sg, -dx * sg) + (rnd(i + k) - 0.5), 0.92 + rnd(k + i * 3) * 0.16, JACKETS[(rnd(i * 7 + k) * JACKETS.length) | 0]); ns++; } }
      continue;
    }
    if (i % 1 !== 0) continue;
    const [hw, rid] = hwAt(i);
    for (const sg of [1, -1]) {
      // fence every ~2.2 m (route points are 2 m apart; use every point, slight overlap)
      let fo = hw + 0.35; while (fo < hw + 9 && onCarriageway(p.x - dz * sg * fo, -(p.z + dx * sg * fo), 0.25)) fo += 0.4; // out to the kerb
      const fx = p.x - dz * sg * fo, fz = p.z + dx * sg * fo;
      if (onOtherRoad(fx, -fz, rid, 0.5) || inBuilding(fx, -fz, 0.2) || hMesh(fx, -fz) < 0.6 || onCarriageway(fx, -fz, 0.05)) continue;
      const fy = hMesh(fx, -fz) + 0.38; const yaw = Math.atan2(-dz, dx);
      const fk = z ? (rnd(i + sg) < 0.55 ? 1 + ((rnd(i * 3 + sg) * 3) | 0) : 0) : (rnd(i + sg * 5) < 0.25 ? 1 + ((rnd(i * 5 + sg) * 3) | 0) : 0);
      fences[fk].add(fx, fy, fz, yaw); feet.add(fx, fy, fz, yaw); nf++;
      // spectators behind the fence
      const rows = Math.round((z === 'core' ? 8 : z === 'ado' ? 6 : z === 'start' ? 5 : z === 'station' ? 2 : 2) * (z ? DETAIL : 1)); const prob = z ? (z === 'core' ? 0.98 : z === 'ado' ? 0.97 : z === 'start' ? 0.95 : 0.8) : 0.45 * DETAIL;
      for (let r = 0; r < rows; r++) for (let q = 0; q < 3; q++) {
        if (rnd(i * 13 + r * 7 + q * 3 + sg) > prob * (r === 0 || z === 'ado' || z === 'start' || z === 'core' ? 1 : 0.6)) continue;
        const o = fo + 0.55 + r * 0.75 + rnd(i + r + q) * 0.25, along = (q - 1) * 0.7 + (rnd(i * 3 + q) - 0.5) * 0.3;
        const x = p.x - dz * sg * o + dx * along, zz = p.z + dx * sg * o + dz * along;
        if (onOtherRoad(x, -zz, rid, 0.2) || inBuilding(x, -zz, 0.3) || hMesh(x, -zz) < 0.6) continue;
        const face = Math.atan2(dz * sg, -dx * sg) + (rnd(i + q + r * 5) - 0.5) * 0.9; // face the road
        const kid = rnd(i * 17 + q + r) < 0.12;
        spect.add(x, Math.max(hMesh(x, -zz) + 0.42, routeSurface(x, -zz) - 0.38 + 0.16), zz, face, kid ? 0.6 : 0.92 + rnd(i * 11 + q) * 0.17, (rnd(i * 5 + q + r) < 0.5 ? SHIRTS : JACKETS)[(rnd(i * 19 + q * 7 + r) * 14) | 0 % 12] || '#334155');
        ns++;
      }
    }
  }
  courseStats.fences = nf;

  // ---- grandstands packed with people: finish area on Bryggen + AdO arena
  const standMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.7, metalness: 0.2 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x1e40af, roughness: 0.6 });
  let nStand = 0;
  const placeStand = (d0, len) => {
    for (const sg of [1, -1]) {
      const i = idxAt(d0); const p = pts[i]; const [dx, dz] = dirAt(i); const [hw, rid] = hwAt(i); const o = hw + 5.5;
      const cx = p.x - dz * sg * o, cz = p.z + dx * sg * o; let ok = true;
      for (const a of [-len / 2, 0, len / 2]) for (const b of [-2, 2]) { const x = cx + dx * a - dz * sg * b, z = cz + dz * a + dx * sg * b; if (inBuilding(x, -z, 0.2) || hMesh(x, -z) < 0.6 || onOtherRoad(x, -z, rid, 0.5)) ok = false; }
      if (!ok) continue;
      const g = new THREE.Group(); g.position.set(cx, hMesh(cx, -cz) + 0.35, cz); g.rotation.y = Math.atan2(dz * sg, -dx * sg); scene.add(g); // local +z faces the road
      for (let r = 0; r < 7; r++) {
        const step = new THREE.Mesh(new THREE.BoxGeometry(len, 0.45 * (r + 1), 0.8), standMat); step.position.set(0, 0.225 * (r + 1), 2.4 - r * 0.8); step.castShadow = step.receiveShadow = true; g.add(step);
        const seat = new THREE.Mesh(new THREE.BoxGeometry(len, 0.08, 0.35), seatMat); seat.position.set(0, 0.45 * (r + 1) + 0.04, 2.55 - r * 0.8); g.add(seat);
        for (let q = -len / 2 + 0.3; q < len / 2; q += 0.55 / Math.sqrt(DETAIL)) {
          if (rnd(q * 7 + r * 13 + sg + d0) > 0.93) continue;
          const v = new THREE.Vector3(q + (rnd(q + r) - 0.5) * 0.15, 0.45 * (r + 1) + 0.05, 2.5 - r * 0.8).applyAxisAngle(_up, g.rotation.y).add(g.position);
          spect.add(v.x, v.y - 0.45, v.z, g.rotation.y + (rnd(q * 3 + r) - 0.5) * 0.5, 0.95 + rnd(q + r * 3) * 0.1, (rnd(q * 5 + r) < 0.35 ? '#ff6a1a' : rnd(q * 9 + r) < 0.5 ? SHIRTS[(rnd(q * 11 + r) * SHIRTS.length) | 0] : JACKETS[(rnd(q * 13 + r) * JACKETS.length) | 0])); ns++; nStand++;
        }
      }
      const roof = new THREE.Mesh(new THREE.BoxGeometry(len + 0.6, 0.15, 6.4), new THREE.MeshStandardMaterial({ color: 0xff6a1a, roughness: 0.5 })); roof.position.set(0, 5.2, -0.2); roof.castShadow = true; g.add(roof);
      for (const x of [-len / 2, len / 2]) for (const z of [-2.9, 2.6]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 5.2, 6), standMat); post.position.set(x, 2.6, z); g.add(post); }
      const sgn = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.9), new THREE.MeshStandardMaterial({ map: textTex(1024, 96, '#1e3a8a', [['HEIA BERGEN!  ·  BERGEN CITY MARATHON  ·  HEIA HEIA!', 54, 50, '#ffffff', 900]]), side: THREE.DoubleSide })); sgn.position.set(0, 4.7, 3.05); g.add(sgn);
    }
  };
  placeStand(total - 140, 26); placeStand(total - 320, 22); placeStand(adoD - 60, 30); placeStand(adoD + 70, 30); placeStand(adoD + 180, 24);
  courseStats.standSeats = nStand;
  // ---- START / FINISH DRESSING: overhead banners, dense flags, LED screen, inflatable pillars
  const bannerSpecs = [[60, 'VELKOMMEN TIL BERGEN CITY MARATHON', '#1e3a8a', '#ffffff'], [150, 'LYKKE TIL! · GOOD LUCK!', '#ff6a1a', '#ffffff'], [260, 'BERGEN CITY MARATHON 2027', '#ffffff', '#ff6a1a'],
    [total - 50, '50 M IGJEN – GI ALT!', '#ff6a1a', '#ffffff'], [total - 100, '100 M IGJEN', '#1e3a8a', '#ffffff'], [total - 200, '200 M IGJEN', '#ffffff', '#1e3a8a'], [total - 400, 'SNART I MÅL – HEIA!', '#ff6a1a', '#ffffff'], [total - 700, 'BERGEN CITY MARATHON', '#1e3a8a', '#ff9a5a']];
  const trussMat = new THREE.MeshStandardMaterial({ color: 0xd1d5db, metalness: 0.7, roughness: 0.3 });
  for (const [d0, txt, bg, fg] of bannerSpecs) {
    const i = idxAt(d0); const p = pts[i]; const [ddx, ddz] = dirAt(i); const Gf = placeGantry(p.x, -p.z, ddx, -ddz, 0.8); const W = Gf.half * 2;
    const dx = Gf.dx, dz = -Gf.dy;
    const g = new THREE.Group(); g.position.set(Gf.x, routeSurface(Gf.x, Gf.y) - 0.38, -Gf.y); g.rotation.y = Math.atan2(dx, dz); scene.add(g);
    for (const sx of [-W / 2, W / 2]) { const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, 6.4, 0.3), trussMat); post.position.set(sx, 3.2, 0); post.castShadow = true; g.add(post); const foot = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.2, 0.9), trussMat); foot.position.set(sx, 0.1, 0); g.add(foot); }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(W, 0.3, 0.3), trussMat); beam.position.y = 6.3; g.add(beam);
    const t = textTex(1024, 128, bg, [[txt, txt.length > 26 ? 50 : 66, 64, fg, 900]], { stripe: bg === '#ffffff' ? '#ff6a1a' : 'rgba(0,0,0,0.25)' });
    const ban = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.4, (W - 0.4) / 8), new THREE.MeshStandardMaterial({ map: t, side: THREE.DoubleSide, roughness: 0.6 }));
    ban.position.y = 6.1 - (W - 0.4) / 16; ban.castShadow = true; g.add(ban);
  }
  // dense feather flags every 8 m in the start/finish area
  for (const [a, b] of [[0, 420], [total - 600, total]]) for (let d0 = a; d0 < b; d0 += 8 / DETAIL) {
    const i = idxAt(d0); const p = pts[i]; const [dx, dz] = dirAt(i); const [hw, rid] = hwAt(i);
    for (const sg of [1, -1]) { const o = hw + 0.05; const x = p.x - dz * sg * o, zz = p.z + dx * sg * o; if (onOtherRoad(x, -zz, rid, 0.3) || inBuilding(x, -zz, 0.3) || hMesh(x, -zz) < 0.6) continue;
      const yaw = Math.atan2(-dz, dx) + (sg > 0 ? Math.PI : 0); const y = hMesh(x, -zz) + 0.38; (((d0 / 8) | 0) % 2 ? flagsStartA : flagsStartB).push([x, y, zz, yaw]); }
  }
  // LED screen + inflatable pillars near the start
  {
    const i = idxAt(90); const p = pts[i]; const [dx, dz] = dirAt(i); const [hw, rid] = hwAt(i);
    for (const sg of [1, -1]) {
      const o = hw + 4.5; const x = p.x - dz * sg * o, zz = p.z + dx * sg * o; if (inBuilding(x, -zz, 3) || hMesh(x, -zz) < 0.6 || onOtherRoad(x, -zz, rid, 1)) continue;
      const g = new THREE.Group(); g.position.set(x, hMesh(x, -zz) + 0.35, zz); g.rotation.y = Math.atan2(dz * sg, -dx * sg) + (sg > 0 ? -0.5 : 0.5); scene.add(g);
      const cv = document.createElement('canvas'); cv.width = 512; cv.height = 288; screenCanvas = cv; screenTex = new THREE.CanvasTexture(cv); screenTex.colorSpace = THREE.SRGBColorSpace;
      const scr = new THREE.Mesh(new THREE.BoxGeometry(6.4, 3.6, 0.3), [0, 0, 0, 0, 1, 0].map((k) => k ? new THREE.MeshStandardMaterial({ color: 0, emissive: 0xffffff, emissiveMap: screenTex, emissiveIntensity: 1.3 }) : new THREE.MeshStandardMaterial({ color: 0x111111 })));
      scr.position.y = 5.0; scr.castShadow = true; g.add(scr);
      for (const sx of [-2.6, 2.6]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.35, 3.3, 0.35), trussMat); leg.position.set(sx, 1.65, 0); g.add(leg); }
      break;
    }
    const pillarT = textTex(256, 512, '#ff6a1a', []); { const g2 = pillarT.image.getContext('2d'); g2.save(); g2.translate(128, 256); g2.rotate(-Math.PI / 2); g2.fillStyle = '#fff'; g2.font = '900 64px system-ui, Arial'; g2.textAlign = 'center'; g2.textBaseline = 'middle'; g2.fillText('BCM 2027', 0, 0); g2.restore(); pillarT.needsUpdate = true; }
    for (const d0 of [25, 120, 210, total - 30, total - 140, total - 260]) { const i2 = idxAt(d0); const p2 = pts[i2]; const [dx2, dz2] = dirAt(i2); const [hw2, rid2] = hwAt(i2);
      for (const sg of [1, -1]) { const o = hw2 + 1.2; const x = p2.x - dz2 * sg * o, zz = p2.z + dx2 * sg * o; if (inBuilding(x, -zz, 0.8) || hMesh(x, -zz) < 0.6 || onOtherRoad(x, -zz, rid2, 0.5)) continue;
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.85, 5.5, 20), new THREE.MeshStandardMaterial({ map: pillarT, roughness: 0.35 })); m.position.set(x, hMesh(x, -zz) + 0.35 + 2.75, zz); m.castShadow = true; scene.add(m);
        const top = new THREE.Mesh(new THREE.SphereGeometry(0.8, 16, 10), new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.3 })); top.position.set(x, m.position.y + 2.9, zz); scene.add(top); } }
  }
  // ---- flags (feather flags) along urban stretches every ~40 m, alternate sides
  const flagGeo = (() => { const g = new THREE.PlaneGeometry(0.85, 3.2, 3, 10); g.translate(0.45, 2.6, 0); return g; })();
  const flagTexs = [textTex(128, 512, '#ff6a1a', []), textTex(128, 512, '#1e3a8a', [])];
  for (const [t, c] of [[flagTexs[0], '#ffffff'], [flagTexs[1], '#ff6a1a']]) { const cv = t.image; const g = cv.getContext('2d'); g.save(); g.translate(64, 256); g.rotate(-Math.PI / 2); g.fillStyle = c; g.font = '900 46px system-ui, Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('BERGEN CITY MARATHON', 0, 0); g.restore(); t.needsUpdate = true; }
  const flagMat = (t) => { const m = tintMaterial({ map: t, side: THREE.DoubleSide, roughness: 0.7 }, `
      float ph = instanceMatrix[3].x*0.13 + instanceMatrix[3].z*0.07;
      float k = clamp(position.x/0.9, 0.0, 1.0);
      transformed.z += sin(uTime*4.0 + position.y*1.6 + position.x*3.0 + ph) * 0.16 * k;`); return m; };
  const poleGeo = partGeo([[CYL(0.025, 0.03, 4.3, 0, 2.15, 0, 6), '#d9d9d9'], [BOX(0.5, 0.05, 0.5, 0, 0.025, 0), '#555']]);
  const flagsA = new Inst(partGeo([[flagGeo, '#ffffff', 0, 0]]), flagMat(flagTexs[0]), { near: 2200, farD: 2200 });
  const flagsB = new Inst(partGeo([[flagGeo, '#ffffff', 0, 0]]), flagMat(flagTexs[1]), { near: 2200, farD: 2200 });
  const poles = new Inst(poleGeo, tintMaterial({ metalness: 0.5, roughness: 0.4 }), { near: 2200, farD: 2200 });
  let nflag = 0;
  for (let i = 10; i < N; i += Math.round(20 / DETAIL)) {
    const p = pts[i]; const z = zone(dist[i]); if (!(dens(p.x, -p.z) >= 3 || z)) continue;
    const [dx, dz] = dirAt(i); const [hw, rid] = hwAt(i); const sg = Math.round(i / 14) % 2 ? 1 : -1; const o = hw + (z ? 0.1 : 0.9);
    const x = p.x - dz * sg * o, zz = p.z + dx * sg * o; if (onOtherRoad(x, -zz, rid, 0.3) || inBuilding(x, -zz, 0.4) || onCarriageway(x, -zz, 0.1)) continue;
    const yaw = Math.atan2(-dz, dx) + (sg > 0 ? Math.PI : 0); const y = hMesh(x, -zz) + 0.38;
    (Math.round(i / 14) % 4 < 2 ? flagsA : flagsB).add(x, y, zz, yaw); poles.add(x, y, zz, 0); nflag++;
  }
  for (const f of flagsStartA) { flagsA.add(...f); poles.add(f[0], f[1], f[2], 0); nflag++; }
  for (const f of flagsStartB) { flagsB.add(...f); poles.add(f[0], f[1], f[2], 0); nflag++; }
  courseStats.flags = nflag;

  // ---- km signs + race clocks
  const signGroup = new THREE.Group(); scene.add(signGroup);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.5, roughness: 0.4 });
  for (let km = 1; km <= Math.floor(total / 1000); km++) {
    const i = idxAt(km * 1000); const p = pts[i]; const [dx, dz] = dirAt(i); const [hw] = hwAt(i); const o = hw + 1.2;
    const x = p.x - dz * o, zz = p.z + dx * o; const y = hMesh(x, -zz) + 0.3;
    const g = new THREE.Group(); g.position.set(x, y, zz); g.rotation.y = Math.atan2(-dx, -dz);
    const tex = textTex(512, 256, '#ff6a1a', [[km + ' KM', 150, 118, '#ffffff', 900], ['BERGEN CITY MARATHON', 34, 222, '#ffe3cc', 700]], { stripe: '#c2410c' });
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.3, 0.08), [postMat, postMat, postMat, postMat, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 }), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 })]);
    board.position.y = 2.6; g.add(board);
    for (const sx of [-1.1, 1.1]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.3, 8), postMat); post.position.set(sx, 1.65, 0); g.add(post); }
    if (km % 5 === 0) addClock(g, 0, 3.75, 0);
    g.traverse((m) => { m.castShadow = true; m.receiveShadow = true; }); signGroup.add(g);
  }

  // ---- drink stations: tents, tables, cups, pallets, volunteers, dropped cups
  const tentGeo = partGeo([
    [new THREE.ConeGeometry(2.25, 1.1, 4, 1).rotateY(Math.PI / 4).translate(0, 3.05, 0), '#ffffff', 1, 0],
    [BOX(3.0, 0.3, 3.0, 0, 2.35, 0), '#ffffff', 1, 0],
    ...[[-1.45, -1.45], [1.45, -1.45], [-1.45, 1.45], [1.45, 1.45]].map(([a, b]) => [CYL(0.03, 0.03, 2.35, a, 1.17, b, 6), '#c0c4c8', 0, 0]),
  ]);
  const tableGeo = partGeo([[BOX(2.4, 0.05, 0.75, 0, 0.75, 0), '#f3f4f6'], ...[[-1.1, -0.3], [1.1, -0.3], [-1.1, 0.3], [1.1, 0.3]].map(([a, b]) => [CYL(0.02, 0.02, 0.75, a, 0.375, b, 4), '#9ca3af'])]);
  const cupGeo = partGeo([[CYL(0.04, 0.032, 0.1, 0, 0.05, 0, 7), '#ffffff', 1, 0]]);
  const palletGeo = partGeo([[BOX(1.2, 0.14, 0.8, 0, 0.07, 0), '#b08a5a'], [BOX(1.15, 0.95, 0.75, 0, 0.62, 0), '#ffffff', 1, 0]]);
  const binGeo = partGeo([[CYL(0.32, 0.28, 0.95, 0, 0.47, 0, 10), '#ffffff', 1, 0]]);
  const tents = new Inst(tentGeo, tintMaterial({ roughness: 0.7, side: THREE.DoubleSide }), { near: 3000, farD: 3000, shadow: true });
  const tables = new Inst(tableGeo, tintMaterial(), { near: 1500, farD: 1500 });
  const cups = new Inst(cupGeo, tintMaterial({ roughness: 0.4 }), { near: 600, farD: 600 });
  const pallets = new Inst(palletGeo, tintMaterial(), { near: 1500, farD: 1500 });
  const bins = new Inst(binGeo, tintMaterial(), { near: 1200, farD: 1200 });
  stations.forEach((i0, sIdx) => {
    for (let t = 0; t < 3; t++) {
      const i = Math.min(N - 1, i0 + t * 2 - 2); const p = pts[i]; const [dx, dz] = dirAt(i); const [hw] = hwAt(i); const sg = 1;
      const o = hw + 2.0; const x = p.x - dz * sg * o + dx * (t - 1) * 3.4, zz = p.z + dx * sg * o + dz * (t - 1) * 3.4; const y = hMesh(x, -zz) + 0.36; const yaw = Math.atan2(-dz, dx);
      tents.add(x, y, zz, yaw, 1, t === 1 ? '#ff6a1a' : '#1e40af');
      const tx = x + dz * sg * 1.2, tz = zz - dx * sg * 1.2; tables.add(tx, y, tz, yaw);
      for (let c = 0; c < 26; c++) { const u = -1.1 + (c % 13) * 0.18, v = c < 13 ? -0.15 : 0.15; cups.add(tx + dx * u - dz * v * sg, y + 0.775, tz + dz * u + dx * v * sg, 0, 1, rnd(sIdx * 99 + t * 31 + c) < 0.5 ? '#ffffff' : '#ff8a3d'); }
      pallets.add(x - dz * sg * 1.0 + dx * 0.4, y, zz + dx * sg * 1.0 + dz * 0.4, yaw + 0.2, 1, t === 2 ? '#38bdf8' : '#e5e7eb');
      for (let v = 0; v < 3; v++) vols.add(tx + dz * sg * 0.9 + dx * (v - 1) * 0.8, y, tz - dx * sg * 0.9 + dz * (v - 1) * 0.8, Math.atan2(-dz * sg, dx * sg) + Math.PI / 2 + (rnd(v + t) - 0.5) * 0.6, 0.95 + rnd(v * 3 + t) * 0.1, '#facc15');
    }
    // bins + dropped cups on the road for 120 m after the station
    for (let b = 0; b < 4; b++) { const i = Math.min(N - 1, i0 + 10 + b * 12); const p = pts[i]; const [dx, dz] = dirAt(i); const [hw] = hwAt(i); const o = hw - 0.2; bins.add(p.x - dz * o, p.y - 0.1, p.z + dx * o, 0, 1, b % 2 ? '#16a34a' : '#ff6a1a'); }
    for (let c = 0; c < Math.round(220 * DETAIL); c++) {
      const i = Math.min(N - 1, i0 + 2 + Math.floor(Math.pow(rnd(c + sIdx * 1000), 1.6) * 60)); const p = pts[i]; const [dx, dz] = dirAt(i); const [hw] = hwAt(i);
      const lat = (rnd(c * 3 + sIdx) - 0.5) * 2 * (hw - 0.3); const x = p.x - dz * lat + dx * rnd(c * 7) * 2, zz = p.z + dx * lat + dz * rnd(c * 7) * 2;
      cups.add(x, routeSurface(x, -zz) - 0.38 + 0.04, zz, rnd(c) * 6.28, 1, rnd(c * 5) < 0.5 ? '#ffffff' : '#ff8a3d', 1);
    }
  });
  // ---- make drink stations unmistakable: glowing drop + light column + gantry banner + blue zone on the road
  const dropGeo = (() => { const pts2 = []; for (let k = 0; k <= 24; k++) { const t = k / 24; const a = t * Math.PI; const r = Math.sin(a) * (1 - 0.55 * Math.pow(1 - t, 3)) * 2.2; pts2.push(new THREE.Vector2(Math.max(0.001, r), 2.6 - t * 5.4 + (t < 0.15 ? 0 : 0))); } return new THREE.LatheGeometry(pts2.reverse(), 32); })();
  const dropMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 1.6, roughness: 0.15, metalness: 0.1 });
  const beamMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.38, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
  const zoneTex = canvasTex(256, 1024, (c) => { c.fillStyle = 'rgba(14,116,144,0.85)'; c.fillRect(0, 0, 256, 1024); c.fillStyle = 'rgba(255,255,255,0.9)'; c.fillRect(6, 0, 8, 1024); c.fillRect(242, 0, 8, 1024); c.save(); c.translate(128, 512); c.rotate(-Math.PI / 2); c.font = '900 120px system-ui, Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('💧 DRIKKE', 0, 0); c.restore(); }, false, false);
  const names = ['Sandviken', 'Fjellveien', 'Haraldsplass', 'AdO arena', 'Nordnes skole'];
  stations.forEach((i0, sIdx) => {
    const p = pts[i0]; const d = dist[i0]; const [dx, dz] = dirAt(i0);
    // floating drop + column
    const grp = new THREE.Group(); grp.position.set(p.x, p.y + 30, p.z); grp.scale.setScalar(3); scene.add(grp);
    const drop = new THREE.Mesh(dropGeo, dropMat); drop.castShadow = true; grp.add(drop);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.18, 10, 48), new THREE.MeshBasicMaterial({ color: 0xe0f2fe, toneMapped: false })); ring.rotation.x = Math.PI / 2; grp.add(ring);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 160, 20, 1, true), beamMat); beam.position.y = 80 - 10; grp.add(beam);
    stationMarkers.push(grp);
    // gantry banner across the road
    const Gs = placeGantry(p.x, -p.z, dx, -dz, 0.8); const Wd = Gs.half * 2; const gg = new THREE.Group(); gg.position.set(Gs.x, routeSurface(Gs.x, Gs.y) - 0.38, -Gs.y); gg.rotation.y = Math.atan2(Gs.dx, -Gs.dy); scene.add(gg);
    const tm = new THREE.MeshStandardMaterial({ color: 0xe5e7eb, metalness: 0.6, roughness: 0.3 });
    for (const sx of [-Wd / 2, Wd / 2]) { const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, 6.6, 0.3), tm); post.position.set(sx, 3.3, 0); post.castShadow = true; gg.add(post); }
    const bt = textTex(1024, 160, '#0369a1', [[`💧 DRIKKESTASJON  ·  ${OFFICIAL_KM[sIdx].toFixed(1).replace('.', ',')} KM`, 58, 64, '#ffffff', 900], [names[sIdx].toUpperCase() + ' · VANN · SPORTSDRIKK · BANAN', 30, 128, '#bae6fd', 800]]);
    const ban = new THREE.Mesh(new THREE.PlaneGeometry(Wd, Wd / 6.4), new THREE.MeshStandardMaterial({ map: bt, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: bt, emissiveIntensity: 0.25 })); ban.position.y = 6.4 - Wd / 12.8; ban.castShadow = true; gg.add(ban);
    // blue zone on the road (60 m before -> 40 m after)
    const zs = Math.max(0, d - 60), ze = Math.min(total, d + 40); const pos = [], uv = []; let first = true;
    for (let dd = zs; dd <= ze; dd += 2) { const q = pointAt(dd, pts); const k = idxAt(dd); const [ex, ez] = dirAt(k); const rz = roadAt(q.x, -q.z); const hwz = Math.max(2.2, (rz && rz[2] < 8 ? rz[0] : 3) - 0.3); const y = q.y - 0.355;
      pos.push(q.x - ez * hwz, y, q.z + ex * hwz, q.x + ez * hwz, y, q.z - ex * hwz); uv.push(0, (dd - zs) / 25, 1, (dd - zs) / 25); }
    const zi = []; for (let k = 0; k < pos.length / 6 - 1; k++) { const a = k * 2; zi.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const zg = new THREE.BufferGeometry(); zg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); zg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); zg.setIndex(zi); zg.computeVertexNormals();
    zoneTex.wrapT = THREE.RepeatWrapping; const zm = new THREE.Mesh(zg, new THREE.MeshStandardMaterial({ map: zoneTex, transparent: true, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })); zm.renderOrder = 4; scene.add(zm);
    stationInfo.push({ d, km: OFFICIAL_KM[sIdx], name: names[sIdx] });
  });
  courseStats.stations = stations.length;

  // ---- start / finish arena on Bryggen
  buildStartFinish(pts, dirAt, hwAt, spect, vols, fences);

  // ---- street furniture + parked cars along roads near the course
  buildStreetFurniture();

  // ---- runner field (animated)
  const rg = personVariant(7, 'runner');
  runnersIM = new THREE.InstancedMesh(rg, peopleMaterial(true), Math.round(700 * DETAIL)); runnersIM.frustumCulled = false; runnersIM.castShadow = true; scene.add(runnersIM);
  const c = new THREE.Color();
  for (let k = 0; k < Math.round(700 * DETAIL); k++) {
    const gap = k < 6 ? k * 2.5 : 15 + Math.pow(rnd(k + 5), 1.5) * 1400;
    runnerData.push({ gap, lat: (rnd(k * 3) - 0.5), spd: (rnd(k * 7) - 0.5) * 0.06, ph: rnd(k * 11) * 100, s: 0.94 + rnd(k * 13) * 0.12 });
    c.set(SHIRTS[(rnd(k * 17) * SHIRTS.length) | 0]); runnersIM.setColorAt(k, c);
  }
  for (const it of [...fences, feet, spect, vols, flagsA, flagsB, poles, tents, tables, cups, pallets, bins]) it.build();
  courseStats.spectators = spect.items; courseStats.rejectedOnRoad = (spect.rejected || 0) + (vols.rejected || 0);
  return courseStats;
}
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
function updateRunners(t) {
  if (!runnersIM) return;
  const lead = state.d; const total = route.total;
  runnerData.forEach((r, k) => {
    let d = lead - r.gap * (1 + Math.sin(t * 0.05 + r.ph) * r.spd) - (state.playing ? 0 : 0);
    let standing = false; if (d < 1) { d = total + d - 1; standing = true; if (d < total - 300) d = total - 300 + (k % 50) * 0.5; }
    const i = idxAt(d); const p = pointAt(d, route.spts); const a = route.spts[Math.max(0, i - 3)], b = route.spts[Math.min(route.spts.length - 1, i + 3)];
    const L = Math.hypot(b.x - a.x, b.z - a.z) || 1; const dx = (b.x - a.x) / L, dz = (b.z - a.z) / L;
    const hw = 2.4; const lat = r.lat * 2 * hw;
    _p.set(p.x - dz * lat, p.y - 0.38, p.z + dx * lat); _q.setFromAxisAngle(_up, Math.atan2(dx, dz) + (standing ? Math.PI : 0)); _s.set(r.s, r.s, r.s);
    _m4.compose(_p, _q, _s); runnersIM.setMatrixAt(k, _m4);
  });
  runnersIM.instanceMatrix.needsUpdate = true;
}

// ---------------------------------------------------------------- clocks
function addClock(parent, x, y, z) {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 96; const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  clockCanvas.push(cv); clockTex.push(t);
  const body = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.4 });
  const face = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 1.6, map: t });
  const m = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.72, 0.25), [body, body, body, body, face, face]); m.position.set(x, y, z); parent.add(m);
  drawClocks(0);
}
let lastClock = -1;
function drawClocks(sec) {
  const s = Math.floor(sec); if (s === lastClock) return; lastClock = s;
  const txt = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  if (screenCanvas) { const g = screenCanvas.getContext('2d'); const gr = g.createLinearGradient(0, 0, 512, 288); gr.addColorStop(0, '#1e3a8a'); gr.addColorStop(1, '#ff6a1a'); g.fillStyle = gr; g.fillRect(0, 0, 512, 288);
    g.fillStyle = '#fff'; g.font = '900 40px system-ui, Arial'; g.textAlign = 'center'; g.fillText('BERGEN CITY MARATHON', 256, 62); g.font = '800 96px ui-monospace, Menlo, monospace'; g.fillText(txt, 256, 170);
    g.fillStyle = '#ef4444'; g.beginPath(); g.arc(196, 236, 10, 0, 6.283); g.fill(); g.fillStyle = '#fff'; g.font = '800 32px system-ui'; g.fillText('LIVE', 250, 248); screenTex.needsUpdate = true; }
  clockCanvas.forEach((cv, i) => { const g = cv.getContext('2d'); g.fillStyle = '#050505'; g.fillRect(0, 0, 256, 96); g.fillStyle = '#ff3b1f'; g.font = '700 64px ui-monospace, Menlo, Consolas, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, 128, 52); clockTex[i].needsUpdate = true; });
}

// ---------------------------------------------------------------- start / finish
function buildStartFinish(pts, dirAt, hwAt, spect, vols, fences) {
  const p0 = route.pts[0], p1 = route.pts[idxAt(45)]; const L0 = Math.hypot(p1.x - p0.x, p1.z - p0.z) || 1;
  const G = placeGantry(p0.x, -p0.z, (p1.x - p0.x) / L0, -(p1.z - p0.z) / L0, 1.4);
  const R = G.half, hw = Math.max(2.6, G.half - 1.4); const dx = G.dx, dz = -G.dy; const gy = routeSurface(G.x, G.y) - 0.38;
  const g = new THREE.Group(); g.position.set(G.x, gy, -G.y); g.rotation.y = Math.atan2(dx, dz); scene.add(g);
  // inflatable arch (local x = across road)
  const curve = new THREE.CatmullRomCurve3(Array.from({ length: 21 }, (_, k) => { const a = Math.PI * k / 20; return new THREE.Vector3(Math.cos(a) * R, Math.sin(a) * R * 1.05, 0); }));
  const arch = new THREE.Mesh(new THREE.TubeGeometry(curve, 60, 1.0, 16, false), new THREE.MeshStandardMaterial({ color: 0xff6a1a, roughness: 0.35, emissive: 0x401000 }));
  arch.castShadow = true; g.add(arch);
  for (const sx of [-R, R]) { const foot = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.3, 0.5, 16), new THREE.MeshStandardMaterial({ color: 0x1e3a8a })); foot.position.set(sx, 0.25, 0); g.add(foot); }
  const bannerT = textTex(1024, 192, '#1e3a8a', [['START', 100, 78, '#ffffff', 900], ['BERGEN CITY MARATHON 2027', 40, 156, '#ffb27a', 800]]);
  const banner = new THREE.Mesh(new THREE.BoxGeometry(R * 1.5, 1.5, 0.3), [0, 0, 0, 0, 0, 0].map((_, k) => k >= 4 ? new THREE.MeshStandardMaterial({ map: bannerT }) : new THREE.MeshStandardMaterial({ color: 0x1e3a8a })));
  banner.position.set(0, R * 1.05 - 1.2, 0); g.add(banner);
  addClock(g, 0, R * 1.05 + 1.25, 0);
  // timing mats + finish carpet
  const matT = canvasTex(256, 64, (c) => { c.fillStyle = '#111'; c.fillRect(0, 0, 256, 64); c.fillStyle = '#facc15'; for (let x = 0; x < 256; x += 32) c.fillRect(x, 0, 14, 64); }, false);
  for (const zz of [0, 8]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 - 0.4, 1.4).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: matT })); m.position.set(0, 0.47, zz); g.add(m); }
  const carpetT = canvasTex(256, 1024, (c) => { c.fillStyle = '#1e40af'; c.fillRect(0, 0, 256, 1024); c.fillStyle = '#ffffff'; c.fillRect(8, 0, 6, 1024); c.fillRect(242, 0, 6, 1024); c.save(); c.translate(128, 512); c.rotate(-Math.PI / 2); c.font = '900 90px system-ui, Arial'; c.textAlign = 'center'; c.fillStyle = 'rgba(255,255,255,0.85)'; c.fillText('MÅL', -250, 30); c.fillText('BCM', 250, 30); c.restore(); }, false);
  // separate MÅL gate where the GPX ends (start and finish are ~45 m apart on Bryggen)
  {
    const T = route.total, pe = route.pts[route.pts.length - 1], pb = route.pts[idxAt(T - 10)]; const Le = Math.hypot(pe.x - pb.x, pe.z - pb.z) || 1;
    const F = placeGantry(pe.x, -pe.z, (pe.x - pb.x) / Le, -(pe.z - pb.z) / Le, 1.4); const Rf = F.half;
    const gf = new THREE.Group(); gf.position.set(F.x, routeSurface(F.x, F.y) - 0.38, -F.y); gf.rotation.y = Math.atan2(F.dx, -F.dy); scene.add(gf);
    const cf = new THREE.CatmullRomCurve3(Array.from({ length: 21 }, (_, k) => { const a = Math.PI * k / 20; return new THREE.Vector3(Math.cos(a) * Rf, Math.sin(a) * Rf * 1.05, 0); }));
    const af = new THREE.Mesh(new THREE.TubeGeometry(cf, 60, 1.0, 16, false), new THREE.MeshStandardMaterial({ color: 0x1e40af, roughness: 0.35, emissive: 0x0a1440 })); af.castShadow = true; gf.add(af);
    for (const sx of [-Rf, Rf]) { const foot = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.3, 0.5, 16), new THREE.MeshStandardMaterial({ color: 0xff6a1a })); foot.position.set(sx, 0.25, 0); gf.add(foot); }
    const bf = textTex(1024, 192, '#ff6a1a', [['MÅL', 110, 78, '#ffffff', 900], ['BERGEN CITY MARATHON 2027', 40, 156, '#1e3a8a', 800]]);
    const banf = new THREE.Mesh(new THREE.BoxGeometry(Rf * 1.5, 1.5, 0.3), [0, 0, 0, 0, 0, 0].map((_, k) => k >= 4 ? new THREE.MeshStandardMaterial({ map: bf }) : new THREE.MeshStandardMaterial({ color: 0xff6a1a })));
    banf.position.set(0, Rf * 1.05 - 1.2, 0); gf.add(banf); addClock(gf, 0, Rf * 1.05 + 1.25, 0);
    const mf = new THREE.Mesh(new THREE.PlaneGeometry(Rf * 2 - 2.4, 1.4).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: matT })); mf.position.set(0, 0.47, 0); gf.add(mf);
    gf.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
  }
  // finish carpet: a ribbon that follows the course (road-snapped line) for the last 80 m, on the road surface
  {
    const SP = route.spts, total = route.total; const pos = [], uv = [], idx = []; let n = 0;
    for (let dd = Math.max(0, total - 80); dd <= total + 0.01; dd += 1) {
      const k = idxAt(Math.min(dd, total)); const q = pointAt(Math.min(dd, total), SP); const a2 = SP[Math.max(0, k - 2)], b2 = SP[Math.min(SP.length - 1, k + 2)];
      const L2 = Math.hypot(b2.x - a2.x, b2.z - a2.z) || 1; const ex = (b2.x - a2.x) / L2, ez = (b2.z - a2.z) / L2;
      const rr = roadAt(q.x, -q.z); const half = THREE.MathUtils.clamp((rr && rr[2] < 8 ? rr[0] : 3) - 0.35, 2.2, 5.5);
      const y = routeSurface(q.x, -q.z) - 0.355;
      pos.push(q.x - ez * half, y, q.z + ex * half, q.x + ez * half, y, q.z - ex * half); uv.push(0, dd / 40, 1, dd / 40);
      if (n) { const a0 = (n - 1) * 2; idx.push(a0, a0 + 1, a0 + 2, a0 + 1, a0 + 3, a0 + 2); } n++;
    }
    const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); cg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); cg.setIndex(idx); cg.computeVertexNormals();
    carpetT.wrapT = THREE.RepeatWrapping;
    const carpet = new THREE.Mesh(cg, new THREE.MeshStandardMaterial({ map: carpetT, roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 })); carpet.receiveShadow = true; scene.add(carpet);
  }
  // stage with speakers + truss, at the side
  const stage = new THREE.Group(); g.add(stage);
  let sx = 0; for (const cand of [-(hw + 7), hw + 7]) { const v = new THREE.Vector3(cand, 0, 18).applyAxisAngle(_up, g.rotation.y).add(g.position); let ok = true; for (const [ox, oz] of [[0, 0], [3, 3], [-3, -3], [3, -3], [-3, 3]]) { if (inBuilding(v.x + ox, -(v.z + oz), 0.3) || hMesh(v.x + ox, -(v.z + oz)) < 0.6) ok = false; } if (ok) { sx = cand; break; } }
  stage.visible = sx !== 0; stage.position.set(sx, 0, 18); stage.rotation.y = sx < 0 ? Math.PI / 2 : -Math.PI / 2;
  const dark = new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.6 }), truss = new THREE.MeshStandardMaterial({ color: 0xd1d5db, metalness: 0.7, roughness: 0.3 });
  const deck = new THREE.Mesh(new THREE.BoxGeometry(8, 1.1, 5), dark); deck.position.y = 0.95; stage.add(deck);
  for (const [x, z] of [[-3.9, -2.4], [3.9, -2.4], [-3.9, 2.4], [3.9, 2.4]]) { const t = new THREE.Mesh(new THREE.BoxGeometry(0.3, 5.5, 0.3), truss); t.position.set(x, 3.25, z); stage.add(t); }
  const top = new THREE.Mesh(new THREE.BoxGeometry(8.1, 0.3, 5.1), truss); top.position.y = 6.0; stage.add(top);
  const back = new THREE.Mesh(new THREE.PlaneGeometry(7.6, 4.2), new THREE.MeshStandardMaterial({ map: textTex(512, 280, '#ff6a1a', [['HEIA!', 150, 120, '#fff', 900], ['BERGEN CITY MARATHON', 34, 236, '#ffe3cc', 800]]), side: THREE.DoubleSide })); back.position.set(0, 3.6, -2.45); stage.add(back);
  for (const x of [-4.8, 4.8]) for (let k = 0; k < 3; k++) { const sp = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.9, 0.9), dark); sp.position.set(x, 0.45 + k * 0.92, 1.5); stage.add(sp); }
  // balloons
  const bal = new THREE.Group(); g.add(bal); balloonGroup = bal;
  const bcol = [0xff6a1a, 0xffffff, 0x1e40af, 0xffd23f];
  for (let k = 0; k < 46; k++) { const side = k % 2 ? 1 : -1; const b = new THREE.Mesh(new THREE.SphereGeometry(0.45, 14, 10).scale(1, 1.15, 1), new THREE.MeshStandardMaterial({ color: bcol[k % 4], roughness: 0.25, metalness: 0.1 })); b.position.set(side * (R + 0.3) + (hash(k) - 0.5) * 1.2, 1.5 + hash(k + 9) * 4.5, (hash(k + 3) - 0.5) * 1.2); bal.add(b); }
  g.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
  // crowd + volunteers in the finish area
  for (let k = 0; k < 14; k++) { const x = (hash(k) - 0.5) * (hw * 2 - 1), z = 6 + hash(k + 7) * 8; const v = new THREE.Vector3(x, 0, z).applyAxisAngle(_up, g.rotation.y).add(g.position); vols.add(v.x, v.y + 0.38, v.z, g.rotation.y + Math.PI + (hash(k) - 0.5), 1, '#facc15'); }
}
let balloonGroup = null;

// ---------------------------------------------------------------- street furniture + parked cars near the course
function carGeo(detail) {
  const s = detail ? Math.round(12 * DETAIL) : 6;
  const parts = [[BOX(1.8, 0.62, 4.3, 0, 0.62, 0), '#ffffff', 1, 0], [BOX(1.6, 0.55, 2.2, 0, 1.2, -0.2), '#1f2937', 0, 0], [BOX(1.62, 0.08, 2.0, 0, 1.5, -0.2), '#ffffff', 1, 0]];
  for (const [x, z] of [[-0.85, 1.35], [0.85, 1.35], [-0.85, -1.35], [0.85, -1.35]]) parts.push([new THREE.CylinderGeometry(0.33, 0.33, 0.24, s).rotateZ(Math.PI / 2).translate(x, 0.33, z), '#111111', 0, 0]);
  if (detail) { parts.push([BOX(0.35, 0.12, 0.04, -0.6, 0.72, 2.16), '#f8fafc', 0, 0], [BOX(0.35, 0.12, 0.04, 0.6, 0.72, 2.16), '#f8fafc', 0, 0], [BOX(0.35, 0.12, 0.04, -0.6, 0.72, -2.16), '#b91c1c', 0, 0], [BOX(0.35, 0.12, 0.04, 0.6, 0.72, -2.16), '#b91c1c', 0, 0]); }
  return partGeo(parts);
}
const CAR_COLS = ['#f8fafc', '#e5e7eb', '#9ca3af', '#4b5563', '#111827', '#1f2937', '#1e3a8a', '#7f1d1d', '#b91c1c', '#0f766e', '#a3a3a3', '#d6d3d1', '#334155', '#1d4ed8'];
function buildStreetFurniture() {
  const bench = new Inst(partGeo([[BOX(1.8, 0.06, 0.45, 0, 0.45, 0), '#8b5e3c'], [BOX(1.8, 0.4, 0.05, 0, 0.72, -0.2), '#8b5e3c'], [BOX(0.06, 0.45, 0.45, -0.8, 0.22, 0), '#222'], [BOX(0.06, 0.45, 0.45, 0.8, 0.22, 0), '#222']]), tintMaterial({ roughness: 0.8 }), { near: 900, farD: 900 });
  const bin = new Inst(partGeo([[CYL(0.22, 0.2, 0.9, 0, 0.45, 0, 10), '#2f3b2f'], [CYL(0.24, 0.24, 0.06, 0, 0.92, 0, 10), '#1a1a1a']]), tintMaterial({ roughness: 0.6, metalness: 0.3 }), { near: 800, farD: 800 });
  const bollard = new Inst(partGeo([[CYL(0.09, 0.1, 0.9, 0, 0.45, 0, 8), '#3a3a3a'], [CYL(0.1, 0.1, 0.06, 0, 0.75, 0, 8), '#e5e7eb']]), tintMaterial({ metalness: 0.4, roughness: 0.4 }), { near: 700, farD: 700 });
  const planter = new Inst(partGeo([[BOX(1.2, 0.6, 1.2, 0, 0.3, 0), '#9ca3af'], [new THREE.IcosahedronGeometry(0.55, 1).scale(1, 0.6, 1).translate(0, 0.75, 0), '#ffffff', 1, 0]]), tintMaterial({ roughness: 0.9 }), { near: 900, farD: 900 });
  const sign = new Inst(partGeo([[CYL(0.035, 0.035, 2.6, 0, 1.3, 0, 6), '#9ca3af'], [new THREE.CylinderGeometry(0.32, 0.32, 0.03, 16).rotateX(Math.PI / 2).translate(0, 2.4, 0.03), '#ffffff', 1, 0], [new THREE.CylinderGeometry(0.26, 0.26, 0.035, 16).rotateX(Math.PI / 2).translate(0, 2.4, 0.04), '#b91c1c', 0, 0]]), tintMaterial({ roughness: 0.5 }), { near: 800, farD: 800 });
  const rack = new Inst(partGeo([...[-0.9, -0.3, 0.3, 0.9].map((x) => [new THREE.TorusGeometry(0.38, 0.03, 6, 12, Math.PI).translate(x, 0.45, 0), '#9ca3af'])]), tintMaterial({ metalness: 0.6, roughness: 0.3 }), { near: 600, farD: 600 });
  const busStop = new Inst(partGeo([[BOX(3.2, 0.08, 1.4, 0, 2.45, 0), '#374151'], [BOX(3.2, 2.2, 0.05, 0, 1.3, -0.65), '#a5c8e4', 1, 0], [BOX(0.08, 2.45, 0.08, -1.55, 1.22, -0.6), '#374151'], [BOX(0.08, 2.45, 0.08, 1.55, 1.22, -0.6), '#374151'], [BOX(2.6, 0.06, 0.35, 0, 0.5, -0.4), '#6b7280']]), tintMaterial({ roughness: 0.3, metalness: 0.2 }), { near: 1200, farD: 1200 });
  const cars = new Inst(carGeo(true), tintMaterial({ roughness: 0.35, metalness: 0.4 }), { far: carGeo(false), near: 800, farD: 2400 });
  const FL = ['#e11d48', '#f59e0b', '#a855f7', '#ec4899', '#facc15', '#f97316', '#ffffff'];
  let nItems = 0, nCars = 0;
  ROADS.forEach((r, id) => {
    if (r.code < 1 || r.code > 6) return; const P = r.pts; const w = RW[r.code] / 2;
    let acc = hash(id) * 10, accC = hash(id + 1) * 6;
    for (let k = 1; k < P.length; k++) {
      const [x, y] = P[k]; const seg = Math.hypot(x - P[k - 1][0], y - P[k - 1][1]); acc += seg; accC += seg;
      const [dr, along] = distRoute(x, y, 160); if (dr > 160) continue;
      const dx = (x - P[k - 1][0]) / (seg || 1), dy = (y - P[k - 1][1]) / (seg || 1); const nx = -dy, ny = dx;
      const onCourse = dr < w + 1.5;
      // furniture on sidewalk outer edge
      if (acc > 11 / DETAIL && dr < 110) {
        acc = 0; const sg = hash(k + id) < 0.5 ? 1 : -1; const o = w + 2.1; const px = x + nx * sg * o, py = y + ny * sg * o;
        if (!onOtherRoad(px, py, id, 0.2) && !inBuilding(px, py, 0.4) && hMesh(px, py) > 0.6) {
          const yaw = Math.atan2(-dy, dx) + (sg > 0 ? Math.PI : 0); const h = hMesh(px, py) + RY[r.code] + 0.16; const wz = -py; const t = hash(id * 7 + k);
          if (r.code >= 4 && t < 0.12) busStop.add(px, h, wz, yaw + Math.PI);
          else if (t < 0.3) bench.add(px, h, wz, yaw + Math.PI);
          else if (t < 0.5) bin.add(px, h, wz, 0);
          else if (t < 0.62) planter.add(px, h, wz, 0, 1, FL[(hash(k) * FL.length) | 0]);
          else if (t < 0.75) sign.add(px, h, wz, yaw + Math.PI / 2, 1, '#ffffff');
          else if (t < 0.85 && r.code === 6) bollard.add(px, h, wz);
          else if (t < 0.92) rack.add(px, h, wz, yaw);
          else { for (let b = 0; b < 4; b++) bollard.add(px + dx * b * 1.4, h, wz - dy * b * 1.4); }
          nItems++;
        }
      }
      // parked cars on minor/service streets near (but not on) the course
      if (!onCourse && (r.code === 2 || r.code === 1) && accC > 5.6) {
        accC = 0;
        for (const sg of [1, -1]) {
          if (hash(k * 3 + id + sg) > Math.min(0.85, 0.55 * DETAIL)) continue; const o = w - 1.15; const px = x + nx * sg * o, py = y + ny * sg * o;
          if (onOtherRoad(px, py, id, 1.5) || inBuilding(px, py, 1.0) || hMesh(px, py) < 0.6) continue;
          cars.add(px, hMesh(px, py) + RY[r.code], -py, Math.atan2(dx, -dy) + (hash(k + sg) < 0.5 ? Math.PI : 0), 1, CAR_COLS[(hash(k * 5 + id + sg) * CAR_COLS.length) | 0]); nCars++;
        }
      }
    }
  });
  for (const it of [bench, bin, bollard, planter, sign, rack, busStop, cars]) it.build();
  courseStats.furniture = nItems; courseStats.cars = nCars;
}

// ---------------------------------------------------------------- balconies + awnings on buildings near the course
function buildFacadeDetail() {
  const balc = new Inst(partGeo([[BOX(2.9, 0.14, 1.25, 0, 0, 0.62), '#d1d5db'], [BOX(2.9, 0.95, 0.05, 0, 0.5, 1.22), '#ffffff', 1, 0], [BOX(0.05, 0.95, 1.2, -1.43, 0.5, 0.62), '#ffffff', 1, 0], [BOX(0.05, 0.95, 1.2, 1.43, 0.5, 0.62), '#ffffff', 1, 0]]), tintMaterial({ roughness: 0.5, metalness: 0.1, transparent: false }), { near: 1500, farD: 2600, shadow: true });
  const awnTex = canvasTex(64, 64, (g) => { for (let x = 0; x < 64; x += 16) { g.fillStyle = '#ffffff'; g.fillRect(x, 0, 8, 64); g.fillStyle = '#c8c8c8'; g.fillRect(x + 8, 0, 8, 64); } }, true);
  const awnGeo = (() => { const g = new THREE.PlaneGeometry(2.8, 1.5); g.rotateX(-Math.PI / 2 + 0.35); g.translate(0, 0, 0.7); return partGeo([[g, '#ffffff', 1, 0], [BOX(2.8, 0.25, 0.03, 0, -0.38, 1.42), '#ffffff', 1, 0]]); })();
  const awn = new Inst(awnGeo, tintMaterial({ map: awnTex, side: THREE.DoubleSide, roughness: 0.8 }), { near: 1200, farD: 1800 });
  const AWN = ['#b91c1c', '#1e3a8a', '#065f46', '#7c2d12', '#111827', '#a16207', '#9d174d'];
  let nb = 0, na = 0;
  for (const b of bldList) {
    if (b.special || Math.hypot((b.x0 + b.x1) / 2 - ROSEN_C[0], (b.y0 + b.y1) / 2 - ROSEN_C[1]) < 60 || Math.hypot((b.x0 + b.x1) / 2 - HAKON_C[0], (b.y0 + b.y1) / 2 - HAKON_C[1]) < 60) continue;
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2; const [dr] = distRoute(cx, cy, 90);
    const ring = b.ring; const floors = Math.floor((b.h - 0.5) / 3.2);
    const hasBalc = !b.small && b.h >= 9 && hash(b.id * 3.3) < Math.min(0.98, 0.7 * DETAIL); const shops = dr < 45 && b.h >= 7 && hash(b.id * 5.1) < Math.min(0.98, 0.75 * DETAIL);
    if (!hasBalc && !shops) continue;
    const balCol = ['#ffffff', '#e5e7eb', '#cbd5e1', '#d4d4d8', '#9ca3af'][(hash(b.id) * 5) | 0];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], c = ring[(k + 1) % ring.length]; const L = Math.hypot(c.x - a.x, c.y - a.y); if (L < 6) continue;
      const ux = (c.x - a.x) / L, uy = (c.y - a.y) / L; const nx = uy, ny = -ux; // outward for CCW ring
      const yaw = Math.atan2(nx, -ny); // local +z -> outward (world z = -y)
      const facadeBalc = hasBalc && hash(b.id * 7 + k) < 0.6;
      const nTiles = Math.floor(L / 7);
      for (let tIdx = 0; tIdx < nTiles; tIdx++) {
        const u = (tIdx + 0.5) * (L / nTiles); const px = a.x + ux * u, py = a.y + uy * u;
        if (facadeBalc) for (let f = 1; f < floors; f++) { balc.add(px, b.base + f * 3.2, -py, yaw, 1, balCol); nb++; }
        if (shops && hash(b.id * 11 + k * 3 + tIdx) < 0.55) { awn.add(px + nx * 0.05, b.base + 3.0, -(py + ny * 0.05), yaw, 1, AWN[(hash(b.id + k) * AWN.length) | 0]); na++; }
      }
    }
  }
  balc.build(); awn.build(); courseStats.balconies = nb; courseStats.awnings = na;
}

// ================================================================ BOATS & SHIPS
const WG = new Map(); const WGC = 100; let waterPolys = [];
function buildWaterIndex() {
  for (const rings of LAY.water || []) {
    const r0 = rings[0]; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, minH = 1e9;
    for (let k = 0; k < r0.length; k += 2) { x0 = Math.min(x0, r0[k]); x1 = Math.max(x1, r0[k]); y0 = Math.min(y0, r0[k + 1]); y1 = Math.max(y1, r0[k + 1]); minH = Math.min(minH, hAt(r0[k], r0[k + 1])); }
    if (minH > 2.5) continue; // lakes are not for boats
    const rec = { rings, x0, x1, y0, y1 }; waterPolys.push(rec);
    for (let i = Math.floor(x0 / WGC); i <= Math.floor(x1 / WGC); i++) for (let j = Math.floor(y0 / WGC); j <= Math.floor(y1 / WGC); j++) { const k = i + ',' + j; if (!WG.has(k)) WG.set(k, []); WG.get(k).push(rec); }
  }
}
function pipF(x, y, r) { let ins = false; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; } return ins; }
function inWater(x, y) {
  const L = WG.get(Math.floor(x / WGC) + ',' + Math.floor(y / WGC)); if (!L) return x < FX0 || x > FX1 || y < FY0 || y > FY1;
  for (const w of L) { if (x < w.x0 || x > w.x1 || y < w.y0 || y > w.y1) continue; if (pipF(x, y, w.rings[0])) { let hole = false; for (let k = 1; k < w.rings.length; k++) if (pipF(x, y, w.rings[k])) hole = true; if (!hole) return true; } }
  return false;
}
function hullFits(cx, cy, ang, len, beam, margin = 1.5) {
  const ux = Math.cos(ang), uy = Math.sin(ang);
  for (let a = -0.5; a <= 0.5; a += 0.125) for (const b of [-0.5, 0, 0.5]) { const u = a * (len + margin * 2), v = b * (beam + margin * 2); if (!inWater(cx + ux * u - uy * v, cy + uy * u + ux * v)) return false; }
  return true;
}
function hullShape(len, beam, bowLen, sternRound = 0.25) {
  const s = new THREE.Shape(); const h = beam / 2, L2 = len / 2;
  s.moveTo(-L2, -h * 0.85); s.quadraticCurveTo(-L2 - beam * sternRound * 0.3, 0, -L2, h * 0.85);
  s.lineTo(L2 - bowLen, h); s.quadraticCurveTo(L2 - bowLen * 0.35, h * 0.9, L2, 0); s.quadraticCurveTo(L2 - bowLen * 0.35, -h * 0.9, L2 - bowLen, -h); s.lineTo(-L2, -h * 0.85);
  return s;
}
function hullGeo(len, beam, bowLen, y0, y1) { // extruded hull from y0 to y1, length along local +x
  const g = new THREE.ExtrudeGeometry(hullShape(len, beam, bowLen), { depth: y1 - y0, bevelEnabled: false, curveSegments: Math.round(6 * DETAIL) });
  g.rotateX(-Math.PI / 2); g.translate(0, y0, 0); return g;
}
function deckTex(bg, win, rows = 1, balcony = false) { // u: 1 unit = 8 m, v: 1 unit = one deck
  return canvasTex(256, 64, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, 256, 64);
    for (let x = 6; x < 256; x += 21) { g.fillStyle = win; g.fillRect(x, 20, 15, 24); if (balcony) { g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x - 3, 44, 21, 3); } }
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, 60, 256, 4);
  });
}
function boxUV(w, h, d, x, y, z, uScale, vScale) { // box whose side UVs are in metres/scale
  const g = new THREE.BoxGeometry(w, h, d); const uv = g.getAttribute('uv'); const n = g.getAttribute('normal');
  for (let i = 0; i < uv.count; i++) { const nx = Math.abs(n.getX(i)), nz = Math.abs(n.getZ(i)); const sx = nx > 0.5 ? d : w; uv.setXY(i, uv.getX(i) * sx / uScale, uv.getY(i) * (n.getY(i) !== 0 ? 1 : h / vScale)); }
  g.translate(x, y, z); return g;
}
function shipGroup(kind) {
  const g = new THREE.Group(); const M = (o) => new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05, ...o });
  const add = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.receiveShadow = true; g.add(m); return m; };
  if (kind === 'cruise') {
    const L = 290, B = 32;
    add(hullGeo(L, B, 45, -6, 2), M({ color: 0x1e2a44 })); add(hullGeo(L, B, 45, 2, 14), M({ color: 0xf4f4f2 }));
    add(hullGeo(L * 0.985, B * 0.97, 44, 14, 14.3), M({ color: 0x8a8f96 }));
    const decks = M({ map: deckTex('#f7f7f5', '#2b4a66', 1, true) }); const dl = M({ map: deckTex('#f2f2f0', '#22384f') });
    for (let k = 0; k < 9; k++) { const len = L * (0.7 - k * 0.025), w = B * (0.94 - k * 0.012); add(boxUV(len, 2.9, w, -L * 0.06 - k * 1.5, 15.7 + k * 2.9, 0, 8, 2.9), k < 6 ? decks : dl); }
    add(new THREE.CylinderGeometry(4.2, 5, 12, 20).scale(1.6, 1, 1).translate(-L * 0.28, 48, 0), M({ color: 0xf4f4f2 })); add(new THREE.CylinderGeometry(4.25, 4.25, 3, 20).scale(1.6, 1, 1).translate(-L * 0.28, 53, 0), M({ color: 0x1e3a8a }));
    for (let k = 0; k < 18; k++) for (const s of [-1, 1]) add(new THREE.CapsuleGeometry(1.4, 6, 4, 8).rotateZ(Math.PI / 2).translate(-L * 0.3 + k * 9.5, 13, s * (B / 2 + 0.6)), M({ color: 0xff8a1a }));
    add(new THREE.BoxGeometry(30, 1.2, B * 0.8).translate(L * 0.22, 41.5, 0), M({ color: 0x5fa8d3, roughness: 0.1 })); // pool deck
    return { g, L, B };
  }
  if (kind === 'coastal') {
    const L = 135, B = 21;
    add(hullGeo(L, B, 22, -5, 3), M({ color: 0x111827 })); add(hullGeo(L, B, 22, 3, 9), M({ color: 0x1f2937 })); add(hullGeo(L * 0.99, B * 0.98, 22, 8.9, 9.1), M({ color: 0xb91c1c }));
    const decks = M({ map: deckTex('#f5f5f3', '#2b4a66') });
    for (let k = 0; k < 6; k++) add(boxUV(L * (0.62 - k * 0.04), 2.8, B * 0.92, -L * 0.04 - k * 1.2, 10.5 + k * 2.8, 0, 8, 2.8), decks);
    add(new THREE.BoxGeometry(10, 3, B * 0.95).translate(L * 0.19, 25.5, 0), M({ color: 0x1f2937, roughness: 0.2 })); // bridge windows
    add(new THREE.CylinderGeometry(2.6, 3, 9, 16).scale(1.4, 1, 1).translate(-L * 0.2, 31, 0), M({ color: 0x111827 }));
    for (let k = 0; k < 8; k++) for (const s of [-1, 1]) add(new THREE.CapsuleGeometry(1.1, 4.5, 4, 8).rotateZ(Math.PI / 2).translate(-L * 0.25 + k * 8, 10.4, s * (B / 2 + 0.4)), M({ color: 0xff7a1a }));
    return { g, L, B };
  }
  if (kind === 'tallship') {
    const L = 84, B = 12.6;
    add(hullGeo(L, B, 16, -4, 2.2), M({ color: 0x0f0f10 })); add(hullGeo(L, B, 16, 2.2, 3.0), M({ color: 0xf2f2f2 })); add(hullGeo(L, B, 16, 3.0, 5.0), M({ color: 0x0f0f10 }));
    add(hullGeo(L * 0.98, B * 0.96, 15.5, 4.9, 5.05), M({ color: 0xc9a46a, roughness: 0.8 })); // teak deck
    const wood = M({ color: 0x6b4423, roughness: 0.7 }), white = M({ color: 0xf5f1e6, roughness: 0.9 }), rope = new THREE.LineBasicMaterial({ color: 0x2b2b2b });
    add(new THREE.CylinderGeometry(0.25, 0.4, 22, 8).rotateZ(Math.PI / 2 - 0.22).translate(L / 2 + 8, 8, 0), wood); // bowsprit
    const masts = [[L * 0.22, 46], [0, 49], [-L * 0.22, 44]]; const pts = [];
    masts.forEach(([mx, mh]) => {
      add(new THREE.CylinderGeometry(0.28, 0.5, mh, 10).translate(mx, 5 + mh / 2, 0), wood);
      for (let k = 0; k < 5; k++) { const y = 14 + k * (mh - 14) / 5, w = 22 - k * 3.2; add(new THREE.CylinderGeometry(0.16, 0.16, w, 6).rotateX(Math.PI / 2).translate(mx, y, 0), wood); add(new THREE.CylinderGeometry(0.42, 0.42, w * 0.94, 8).rotateX(Math.PI / 2).translate(mx + 0.25, y - 0.35, 0), white); }
      for (const s of [-1, 1]) for (let k = 0; k < 5; k++) pts.push(new THREE.Vector3(mx - 4 + k * 2, 5, s * B / 2), new THREE.Vector3(mx, 5 + mh * 0.9, 0));
    });
    pts.push(new THREE.Vector3(L / 2 + 17, 11, 0), new THREE.Vector3(L * 0.22, 5 + 46, 0), new THREE.Vector3(L * 0.22, 50, 0), new THREE.Vector3(0, 53, 0), new THREE.Vector3(0, 53, 0), new THREE.Vector3(-L * 0.22, 48, 0), new THREE.Vector3(-L * 0.22, 48, 0), new THREE.Vector3(-L / 2, 6, 0));
    g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), rope));
    add(new THREE.BoxGeometry(12, 2.4, 8).translate(-L * 0.36, 6.2, 0), wood);
    return { g, L, B };
  }
}
// ================================================================ BOATS v2 (about twice the parts per boat)
function railRun(parts, pts, h, col, posts = true) { // stanchions + top rail along a polyline of [x,z] at deck height h0
  for (let k = 0; k < pts.length - 1; k++) {
    const [ax, ay, az] = pts[k], [bx, by, bz] = pts[k + 1]; const L = Math.hypot(bx - ax, bz - az); const ang = Math.atan2(bz - az, bx - ax);
    parts.push([new THREE.BoxGeometry(L, 0.035, 0.035).rotateY(-ang).translate((ax + bx) / 2, (ay + by) / 2 + h, (az + bz) / 2), col, 0, 0]);
    if (posts) parts.push([new THREE.CylinderGeometry(0.018, 0.018, h, 5).translate(ax, ay + h / 2, az), col, 0, 0]);
  }
}
function fenders(parts, xs, y, side) { for (const x of xs) parts.push([new THREE.CylinderGeometry(0.1, 0.1, 0.45, 8).translate(x, y, side), '#f8fafc', 0, 0]); }
function smallBoatGeo(type, detail) {
  const P = [];
  if (type === 0) { // motor cruiser 7.5 m
    P.push([hullGeo(7.5, 2.6, 2.4, -0.4, -0.12), '#1f2937', 0, 0], [hullGeo(7.5, 2.6, 2.4, -0.12, 0.55), '#ffffff', 1, 0], [hullGeo(7.52, 2.62, 2.42, 0.55, 0.72), '#ffffff', 0, 0],
      [hullGeo(7.3, 2.5, 2.3, 0.72, 0.78), '#c69c6d', 0, 0], [BOX(2.6, 0.95, 2.05, -0.5, 1.25, 0), '#f3f4f6', 0, 0], [BOX(2.62, 0.28, 2.07, -0.5, 1.28, 0), '#1f2937', 0, 0],
      [BOX(0.1, 0.62, 1.95, 0.85, 1.42, 0).rotateZ ? new THREE.BoxGeometry(0.08, 0.7, 1.95).rotateZ(-0.5).translate(0.95, 1.42, 0) : null, '#334155', 0, 0], [BOX(2.8, 0.08, 2.2, -0.55, 1.76, 0), '#e5e7eb', 0, 0]);
    if (detail) {
      railRun(P, [[1.2, 0.78, 1.15], [2.6, 0.78, 0.6], [3.55, 0.78, 0]], 0.55, '#d1d5db'); railRun(P, [[1.2, 0.78, -1.15], [2.6, 0.78, -0.6], [3.55, 0.78, 0]], 0.55, '#d1d5db');
      fenders(P, [-2.2, -0.4, 1.4], 0.45, 1.33); fenders(P, [-2.2, -0.4, 1.4], 0.45, -1.33);
      P.push([BOX(0.8, 0.12, 2.3, -4.05, 0.05, 0), '#c69c6d', 0, 0], [BOX(0.55, 0.7, 0.4, -3.6, 0.75, 0), '#111827', 0, 0], // swim platform, engine
        [new THREE.CylinderGeometry(0.02, 0.02, 2.4, 5).translate(-1.2, 2.95, 0.4), '#e5e7eb', 0, 0], [new THREE.CylinderGeometry(0.2, 0.2, 0.12, 12).translate(-0.5, 1.86, 0), '#f8fafc', 0, 0], // antenna, radar dome
        [BOX(0.3, 0.08, 0.12, 3.2, 0.82, 0.4), '#9ca3af', 0, 0], [BOX(0.3, 0.08, 0.12, 3.2, 0.82, -0.4), '#9ca3af', 0, 0], [BOX(0.25, 0.18, 0.2, 3.65, 0.62, 0), '#6b7280', 0, 0], // cleats, anchor
        [BOX(0.06, 0.06, 0.06, 0.95, 1.8, 0.9), '#22c55e', 0, 0], [BOX(0.06, 0.06, 0.06, 0.95, 1.8, -0.9), '#ef4444', 0, 0], // nav lights
        [BOX(0.9, 0.4, 0.04, -3.73, 0.45, 0), '#1f2937', 0, 0]);                                                                   // transom name board
    }
  } else if (type === 1) { // sailboat 10 m
    P.push([hullGeo(10, 3.2, 3.2, -0.6, -0.25), '#1f2937', 0, 0], [hullGeo(10, 3.2, 3.2, -0.25, 0.82), '#ffffff', 1, 0], [hullGeo(10.02, 3.22, 3.22, 0.62, 0.72), '#1e3a8a', 0, 0],
      [hullGeo(9.8, 3.1, 3.1, 0.82, 0.88), '#c8a26b', 0, 0], [BOX(3.4, 0.55, 2.2, -0.4, 1.15, 0), '#f3f4f6', 0, 0], [BOX(2.4, 0.12, 2.22, -0.4, 1.12, 0), '#1f2937', 0, 0],
      [CYL(0.07, 0.09, 13.5, 1.0, 7.6, 0, 8), '#d1d5db', 0, 0], [new THREE.CylinderGeometry(0.05, 0.05, 4.6, 6).rotateZ(Math.PI / 2).translate(-1.3, 2.6, 0), '#d1d5db', 0, 0],
      [new THREE.CylinderGeometry(0.22, 0.2, 4.2, 10).rotateZ(Math.PI / 2).translate(-1.25, 2.78, 0), '#1e3a8a', 0, 0]);
    if (detail) {
      P.push([BOX(0.05, 0.05, 2.4, 1.0, 9.0, 0), '#d1d5db', 0, 0]); // spreaders
      const stay = (x0, y0, z0, x1, y1, z1, r = 0.012, c = '#9ca3af') => { const L = Math.hypot(x1 - x0, y1 - y0, z1 - z0); const g = new THREE.CylinderGeometry(r, r, L, 4); const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(x1 - x0, y1 - y0, z1 - z0).normalize()); g.applyQuaternion(q).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); P.push([g, c, 0, 0]); };
      stay(1.0, 14.2, 0, 4.9, 0.9, 0); stay(1.0, 14.2, 0, -4.9, 0.9, 0); stay(1.0, 9.0, 1.2, 1.0, 0.9, 1.5); stay(1.0, 9.0, -1.2, 1.0, 0.9, -1.5); stay(1.0, 14.2, 0, 1.0, 9.0, 1.2); stay(1.0, 14.2, 0, 1.0, 9.0, -1.2);
      stay(1.0, 13.4, 0, 4.85, 1.0, 0, 0.09, '#f1f5f9'); // furled genoa on the forestay
      P.push([BOX(1.3, 0.7, 2.0, -1.6, 1.25, 0), '#1e3a8a', 0, 0]); // sprayhood
      railRun(P, [[-4.6, 0.88, 1.3], [-1.5, 0.88, 1.55], [2.5, 0.88, 1.2], [4.7, 0.88, 0]], 0.6, '#d1d5db'); railRun(P, [[-4.6, 0.88, -1.3], [-1.5, 0.88, -1.55], [2.5, 0.88, -1.2], [4.7, 0.88, 0]], 0.6, '#d1d5db');
      fenders(P, [-2.8, -0.6, 1.6], 0.55, 1.62); fenders(P, [-2.8, -0.6, 1.6], 0.55, -1.62);
      P.push([new THREE.CylinderGeometry(0.32, 0.32, 0.06, 16).rotateZ(Math.PI / 2).translate(-3.3, 1.35, 0), '#9ca3af', 0, 0], [BOX(0.3, 0.6, 0.12, -4.75, 0.35, 0), '#111827', 0, 0]); // wheel, rudder
    }
  } else { // RIB 4.6 m
    P.push([hullGeo(4.4, 1.6, 1.2, -0.3, 0.12), '#334155', 0, 0], [new THREE.CylinderGeometry(0.26, 0.26, 3.6, 12).rotateZ(Math.PI / 2).translate(-0.3, 0.32, 0.78), '#ffffff', 1, 0], [new THREE.CylinderGeometry(0.26, 0.26, 3.6, 12).rotateZ(Math.PI / 2).translate(-0.3, 0.32, -0.78), '#ffffff', 1, 0],
      [new THREE.SphereGeometry(0.4, 12, 8).scale(1.4, 0.65, 1.95).translate(1.6, 0.32, 0), '#ffffff', 1, 0], [BOX(0.6, 0.85, 0.55, 0.2, 0.7, 0), '#e5e7eb', 0, 0], [BOX(0.5, 0.5, 0.45, -1.95, 0.6, 0), '#111827', 0, 0]);
    if (detail) P.push([new THREE.BoxGeometry(0.04, 0.35, 0.55).rotateZ(-0.4).translate(0.55, 1.25, 0), '#94a3b8', 0, 0], [BOX(0.7, 0.35, 0.6, -0.6, 0.45, 0), '#1f2937', 0, 0], [CYL(0.05, 0.05, 0.6, -2.05, 0.15, 0, 6), '#111827', 0, 0], [BOX(3.2, 0.03, 0.03, -0.3, 0.6, 0.95), '#0f172a', 0, 0], [BOX(3.2, 0.03, 0.03, -0.3, 0.6, -0.95), '#0f172a', 0, 0]);
  }
  return partGeo(P.filter((p) => p[0]));
}
function shipDetails(s, kind) { // railings, radar masts, portholes, flags on the big ships (~2x parts)
  const g = s.g; const L = s.L, B = s.B; const M = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, ...o });
  const add = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.castShadow = true; g.add(m); return m; };
  const rail = M(0xe5e7eb, { metalness: 0.6, roughness: 0.3 });
  const deckYs = kind === 'cruise' ? [14.3, 18.6, 24.4, 30.2, 36.0, 41.8] : kind === 'coastal' ? [9.1, 12, 17.6, 23.2] : [5.1];
  for (const y of deckYs) for (const s2 of [-1, 1]) add(new THREE.BoxGeometry(L * (kind === 'tallship' ? 0.92 : 0.62), 0.05, 0.05).translate(-L * 0.04, y + 1.05, s2 * B * (kind === 'tallship' ? 0.47 : 0.45)), rail);
  if (kind !== 'tallship') {
    const mx = kind === 'cruise' ? L * 0.15 : L * 0.12, my = kind === 'cruise' ? 46 : 30;
    add(new THREE.CylinderGeometry(0.35, 0.5, 10, 8).translate(mx, my + 5, 0), M(0xf4f4f2)); add(new THREE.BoxGeometry(5, 0.25, 0.3).translate(mx, my + 8, 0), M(0xf4f4f2));
    add(new THREE.SphereGeometry(1.1, 14, 10).translate(mx - 2, my + 3, 0), M(0xffffff)); add(new THREE.BoxGeometry(4.2, 0.2, 0.5).translate(mx + 1.5, my + 9.5, 0), M(0x1f2937));
    // portholes along the hull
    const ph = canvasTex(256, 32, (c) => { c.clearRect(0, 0, 256, 32); c.fillStyle = '#0b1220'; for (let x = 8; x < 256; x += 21) { c.beginPath(); c.arc(x, 16, 6, 0, 6.283); c.fill(); } }, true, false);
    ph.repeat.set(L / 12, 1);
    for (const s2 of [-1, 1]) { const m = add(new THREE.PlaneGeometry(L * 0.7, 1.4), new THREE.MeshBasicMaterial({ map: ph, transparent: true, depthWrite: false })); m.position.set(-L * 0.05, kind === 'cruise' ? 5.5 : 5, s2 * (B / 2 + 0.05)); if (s2 < 0) m.rotation.y = Math.PI; }
    // anchors + hawse pipes
    for (const s2 of [-1, 1]) add(new THREE.BoxGeometry(1.4, 1.8, 0.3).translate(L / 2 - 14, 4, s2 * (B / 2 - 1.5)), M(0x1f2937));
    // Norwegian flag at the stern
    const flag = canvasTex(96, 64, (c) => { c.fillStyle = '#ba0c2f'; c.fillRect(0, 0, 96, 64); c.fillStyle = '#fff'; c.fillRect(26, 0, 16, 64); c.fillRect(0, 24, 96, 16); c.fillStyle = '#00205b'; c.fillRect(30, 0, 8, 64); c.fillRect(0, 28, 96, 8); }, false, false);
    add(new THREE.CylinderGeometry(0.06, 0.06, 6, 6).translate(-L / 2 + 1, 17, 0), rail); const fm = add(new THREE.PlaneGeometry(3, 2), new THREE.MeshStandardMaterial({ map: flag, side: THREE.DoubleSide })); fm.position.set(-L / 2 - 0.6, 19, 0);
  } else {
    // ratlines + more rigging, figurehead, Norwegian flag
    const pts = []; for (const mx of [L * 0.22, 0, -L * 0.22]) for (const s2 of [-1, 1]) for (let y = 7; y < 32; y += 1.2) { const w = 1.6 * (1 - (y - 7) / 30); pts.push(new THREE.Vector3(mx - w, y, s2 * (B / 2 - (y - 7) * 0.17)), new THREE.Vector3(mx + w, y, s2 * (B / 2 - (y - 7) * 0.17))); }
    g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x3a3a3a })));
    add(new THREE.SphereGeometry(0.7, 10, 8).scale(1.6, 1, 0.8).translate(L / 2 + 1.2, 4.6, 0), M(0xf5f1e6));
    for (let k = 0; k < 4; k++) for (const s2 of [-1, 1]) add(new THREE.CapsuleGeometry(0.6, 3.5, 4, 8).rotateZ(Math.PI / 2).translate(-L * 0.25 + k * 9, 6.2, s2 * (B / 2 - 0.8)), M(0xf5f1e6));
  }
}

const BOAT_COLS = ['#ffffff', '#ffffff', '#f8fafc', '#1e3a8a', '#b91c1c', '#0f172a', '#e5e7eb', '#065f46', '#ffffff', '#7f1d1d', '#f1f5f9', '#1d4ed8'];
const movers = [];
function buildBoats() {
  if (!waterPolys.length) buildWaterIndex();
  const bobMat = () => tintMaterial({ roughness: 0.45, metalness: 0.05 }, `
      float ph = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233)))*43758.5453)*6.2831;
      transformed.y += sin(uTime*1.3 + ph) * 0.09 + position.x * sin(uTime*0.9 + ph) * 0.012 + position.z * sin(uTime*1.1 + ph*2.0) * 0.02;`);
  const types = [0, 1, 2].map((t) => new Inst(smallBoatGeoV3(t, true), bobMat(), { far: smallBoatGeoV3(t, false), near: 900, farD: 4500 }));
  const LEN = [7.5, 10, 4.6], BEAM = [2.6, 3.2, 1.8];
  const occ = new Set(); const occKey = (x, y) => Math.floor(x / 6) + ',' + Math.floor(y / 6);
  const KX = 111320 * Math.cos(D.origin[1] * Math.PI / 180), KY = 110574; const L2 = (lo, la) => [(lo - D.origin[0]) * KX, (la - D.origin[1]) * KY];
  const [vx0, vy0] = L2(5.3150, 60.3935), [vx1, vy1] = L2(5.3270, 60.4005); // Vågen
  let n = 0;
  for (const w of waterPolys) for (const r of w.rings) for (let k = 0; k < r.length - 2; k += 2) {
    const ax = r[k], ay = r[k + 1], bx = r[k + 2], by = r[k + 3]; const L = Math.hypot(bx - ax, by - ay); if (L < 4) continue;
    const ux = (bx - ax) / L, uy = (by - ay) / L;
    for (let s = 3; s < L - 3; s += 7.5 / DETAIL) {
      const qx = ax + ux * s, qy = ay + uy * s;
      if (qx < CX0 || qx > CX1 || qy < CY0 || qy > CY1) continue;
      if (inLungegard(qx, qy)) continue;
      const inV = qx > vx0 && qx < vx1 && qy > vy0 && qy < vy1;
      const [dr] = distRoute(qx, qy, 400); if (!inV && dr > 1600) continue;
      const hsh = hash(qx * 0.37 + qy * 0.71); if (hsh > (inV ? 0.88 : 0.5) * 0.6) continue; // 40 % færre småbåter til kai
      let t = hsh < 0.25 ? 1 : hsh < 0.7 ? 0 : 2;
      const perp = hash(qx + qy * 3) < (inV ? 0.25 : 0.55); // marina style (bow to quay)
      for (const side of [1, -1]) {
        const nx = -uy * side, ny = ux * side; const off = perp ? LEN[t] / 2 + 1.2 : BEAM[t] / 2 + 1.0;
        const cx = qx + nx * off, cy = qy + ny * off; const ang = perp ? Math.atan2(ny, nx) : Math.atan2(uy, ux);
        if (!hullFits(cx, cy, ang, LEN[t], BEAM[t], 0.4)) continue;
        if (occ.has(occKey(cx, cy))) break;
        const ca = Math.cos(ang), sa = Math.sin(ang); for (let a = -0.5; a <= 0.5; a += 0.25) occ.add(occKey(cx + ca * a * LEN[t], cy + sa * a * LEN[t]));
        types[t].add(cx, 0.05, -cy, ang, 0.9 + hash(cx) * 0.25, BOAT_COLS[(hash(cy) * BOAT_COLS.length) | 0]); n++;
        { const half = LEN[t] * 0.42; const ends = perp ? [[cx - Math.cos(ang) * half, cy - Math.sin(ang) * half]] : [[cx + ux * half, cy + uy * half], [cx - ux * half, cy - uy * half]];
          for (const [ex, ey] of ends) { const qx2 = ex - nx * (off - 0.2) * (perp ? 0 : 1), qy2 = ey - ny * (off - 0.2) * (perp ? 0 : 1); const kx = perp ? qx - ux * 0.8 : qx2, ky = perp ? qy - uy * 0.8 : qy2; mooringPts.push(ex, 0.85, -ey, kx, 1.15, -ky); } }
        break;
      }
    }
  }
  types.forEach((t) => t.build()); courseStats.lines = buildMooringLines();
  // ---- big ships at their typical berths (snapped into open water near the given spot)
  const place = (kind, lo, la, headingDeg) => {
    const s = shipGroup(kind); const [x0, y0] = L2(lo, la); const ang0 = (90 - headingDeg) * Math.PI / 180; let best = null;
    for (const da of [0, 0.08, -0.08, 0.16, -0.16]) for (let r = 0; r <= 160; r += 4) for (let a = 0; a < 6.283; a += r ? 4 / r : 7) {
      const cx = x0 + Math.cos(a) * r, cy = y0 + Math.sin(a) * r; if (hullFits(cx, cy, ang0 + da, s.L, s.B, 2)) { best = [cx, cy, ang0 + da]; break; }
      if (best) break;
    }
    if (!best) return false;
    shipDetails(s, kind); s.g.position.set(best[0], 0, -best[1]); s.g.rotation.y = best[2]; scene.add(s.g); bigShips.push(s.g); return true;
  };
  const shipsOk = [place('tallship', 5.3175, 60.3992, 300), place('cruise', 5.3105, 60.4016, 290), place('coastal', 5.3112, 60.3922, 330)];
  // ---- moving: ferries on their real routes + motorboats with wakes
  const wakeTex = canvasTex(64, 256, (g) => { const gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, 'rgba(255,255,255,0.85)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.beginPath(); g.moveTo(32, 0); g.lineTo(64, 256); g.lineTo(0, 256); g.fill(); g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.moveTo(32, 30); g.lineTo(52, 256); g.lineTo(12, 256); g.fill(); }, false);
  const wakeMat = new THREE.MeshBasicMaterial({ map: wakeTex, transparent: true, depthWrite: false, opacity: 0.8 });
  const mkMover = (geoFn, len, path, speed, color) => {
    const grp = new THREE.Group(); const hull = new THREE.Mesh(geoFn, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 })); hull.castShadow = true; grp.add(hull);
    const wk = new THREE.Mesh(new THREE.PlaneGeometry(len * 1.6, len * 5).rotateX(-Math.PI / 2).rotateY(Math.PI / 2).translate(-len * 2.5, 0.08, 0), wakeMat); grp.add(wk);
    scene.add(grp); const cum = [0]; for (let k = 1; k < path.length; k++) cum.push(cum[k - 1] + Math.hypot(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]));
    movers.push({ grp, path, cum, speed, t: hash(len + path.length) * cum[cum.length - 1] * 2 });
  };
  const ferryParts = [[hullGeo(16, 5.5, 4, -0.8, 0.2), '#1f2937', 0, 0], [hullGeo(16, 5.5, 4, 0.2, 1.4), '#f97316', 0, 0], [hullGeo(16.05, 5.55, 4.05, 1.25, 1.45), '#ffffff', 0, 0],
    [BOX(9, 2.2, 4.6, -1, 2.5, 0), '#ffffff', 0, 0], [BOX(9.1, 0.6, 4.7, -1, 2.9, 0), '#1e293b', 0, 0], [BOX(9.2, 0.12, 4.8, -1, 3.65, 0), '#e5e7eb', 0, 0], [BOX(3, 1.2, 3.2, 0, 4.25, 0), '#ffffff', 0, 0], [BOX(3.05, 0.45, 3.25, 0, 4.45, 0), '#0f172a', 0, 0],
    [CYL(0.05, 0.05, 2.2, 0.5, 5.9, 0, 6), '#e5e7eb', 0, 0], [BOX(1.2, 0.08, 0.1, 0.5, 6.6, 0), '#e5e7eb', 0, 0]];
  railRun(ferryParts, [[-6.5, 1.45, 2.6], [5.5, 1.45, 2.6], [7.6, 1.45, 0], [5.5, 1.45, -2.6], [-6.5, 1.45, -2.6], [-7.6, 1.45, 0], [-6.5, 1.45, 2.6]], 0.9, '#e5e7eb');
  for (const z of [2.75, -2.75]) for (const x of [-4, 2]) ferryParts.push([new THREE.TorusGeometry(0.3, 0.07, 6, 14).translate(x, 2.2, z), '#ef4444', 0, 0]);
  const ferryGeo = partGeo(ferryParts);
  for (const f of (D.spec && D.spec.ferry) || []) if (f.length > 1) mkMover(ferryGeo, 16, f, 5.5);
  const mbGeo = smallBoatGeoV3(0, true);
  for (let k = 0; k < Math.round(Math.round(8 * DETAIL) * 0.6); k++) { // 40 % færre småbåter i fart, samme sløyfer
    const [cx, cy] = k < 5 ? L2(5.300 + k * 0.004, 60.404 + (k % 2) * 0.003) : L2(5.312 + (k - 5) * 0.006, 60.3875);
    const R = 120 + hash(k) * 160; const path = []; for (let a = 0; a <= 64; a++) { const t = a / 64 * 6.283; path.push([cx + Math.cos(t) * R * 1.6, cy + Math.sin(t) * R]); }
    if (path.every(([x, y]) => inWater(x, y))) mkMover(mbGeo, 8, path, 9 + hash(k * 3) * 6);
  }
  courseStats.boats = n; courseStats.ships = shipsOk.filter(Boolean).length; courseStats.movers = movers.length;
}
const bigShips = [];
function updateBoats(dt, t) {
  for (const m of movers) {
    const total = m.cum[m.cum.length - 1]; m.t = (m.t + m.speed * dt) % (total * 2); let d = m.t, dir = 1; if (d > total) { d = total * 2 - d; dir = -1; }
    let i = 1; while (i < m.cum.length - 1 && m.cum[i] < d) i++; const a = m.path[i - 1], b = m.path[i]; const f = (d - m.cum[i - 1]) / ((m.cum[i] - m.cum[i - 1]) || 1);
    const x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f; m.grp.position.set(x, Math.sin(t * 1.4 + m.speed) * 0.08, -y);
    m.grp.rotation.y = Math.atan2(-(b[1] - a[1]) * dir, (b[0] - a[0]) * dir) ; m.grp.rotation.z = Math.sin(t * 0.9 + m.speed) * 0.02;
  }
  for (const s of bigShips) s.position.y = Math.sin(t * 0.35 + s.position.x) * 0.06;
}

// ================================================================ LANDMARKS: Bryggen, Bergenhus (Håkonshallen, Rosenkrantztårnet, ringmur), Fisketorget/Mathallen
const LM = { done: new Set(), stats: { bryggenRows: 0, bryggenHouses: 0, gables: 0, galleries: 0 } };
const LMB = {}; // buckets created lazily
function lmB(name) { if (!LMB[name]) LMB[name] = new GeoBucket(); return LMB[name]; }
const llx = (lon) => (lon - D.origin[0]) * 111320 * Math.cos(D.origin[1] * Math.PI / 180), lly = (lat) => (lat - D.origin[1]) * 110574;
const SHORE_POLY_LL = [[5.352789,60.380669],[5.352733,60.380748],[5.352659,60.380823],[5.352603,60.380917],[5.352554,60.381016],[5.352508,60.381115],[5.352457,60.381213],[5.352404,60.381307],[5.352355,60.3814],[5.352312,60.381494],[5.352274,60.381588],[5.352244,60.381686],[5.352218,60.381784],[5.352173,60.381881],[5.352112,60.381973],[5.352032,60.382066],[5.351913,60.382148],[5.351767,60.382215],[5.351612,60.382274],[5.35147,60.382339],[5.351353,60.382414],[5.351254,60.382498],[5.351169,60.382589],[5.351096,60.38268],[5.351017,60.382772],[5.350925,60.382857],[5.350821,60.382942],[5.350709,60.383028],[5.350583,60.383105],[5.350453,60.383182],[5.350336,60.383264],[5.350241,60.383354],[5.350136,60.383441],[5.349992,60.38351],[5.349845,60.383572],[5.349699,60.383632],[5.349543,60.383688],[5.349381,60.383744],[5.349216,60.3838],[5.349044,60.383855],[5.348873,60.383912],[5.348709,60.383967],[5.348551,60.384021],[5.348382,60.384073],[5.348211,60.384124],[5.348039,60.384173],[5.347864,60.384221],[5.347681,60.384267],[5.347494,60.384312],[5.347306,60.384357],[5.347114,60.384399],[5.346928,60.384437],[5.346739,60.384471],[5.346542,60.384504],[5.346352,60.384537],[5.346152,60.384565],[5.345952,60.384582],[5.345758,60.3846],[5.345562,60.384622],[5.345369,60.38464],[5.345172,60.384653],[5.344979,60.384662],[5.344792,60.384668],[5.344609,60.384674],[5.344424,60.384682],[5.344224,60.384695],[5.344044,60.384702],[5.343896,60.384706],[5.343706,60.384715],[5.343535,60.384727],[5.343383,60.38474],[5.343171,60.384762],[5.342965,60.384786],[5.342769,60.384815],[5.342584,60.384853],[5.342402,60.384893],[5.342223,60.384935],[5.342048,60.384984],[5.341878,60.385038],[5.34171,60.385092],[5.341541,60.385146],[5.341372,60.3852],[5.341207,60.385258],[5.341049,60.385325],[5.340885,60.385387],[5.340714,60.385447],[5.340539,60.385505],[5.340352,60.385554],[5.340155,60.385599],[5.339981,60.385637],[5.339844,60.385664],[5.339788,60.385708],[5.339637,60.385746],[5.339506,60.385779],[5.339363,60.385784],[5.339213,60.385777],[5.339033,60.385816],[5.338857,60.385861],[5.338744,60.385888],[5.3395,60.3846],[5.34,60.3825],[5.3495,60.3805],[5.3512,60.3806]]; // gravel/stone between the course and Store Lungegårdsvann (13.6-14.65 km)
const SHORE_POLY = () => SHORE_POLY_LL.map(([a, b]) => [llx(a), lly(b)]);
let _shoreF = null; const inShoreGravel = (x, y) => { if (!_shoreF) _shoreF = SHORE_POLY().flat(); return pipF(x, y, _shoreF); };
const LUNGEGARD_BOX = [llx(5.3335), lly(60.3790), llx(5.3530), lly(60.3885)]; // Store Lungegårdsvann: gravel/stone shore, no boats
const inLungegard = (x, y) => x > LUNGEGARD_BOX[0] && x < LUNGEGARD_BOX[2] && y > LUNGEGARD_BOX[1] && y < LUNGEGARD_BOX[3];
const BRYGGEN_BOX = [llx(5.3222), lly(60.3964), llx(5.3250), lly(60.3985)];
const HAKON_C = [-333, 252], ROSEN_C = [-284, 179], RING_C = [-305, 214], MATH_C = [11, -304];
// Bryggen colours: the classic oxblood red, ochre/yellow and white gables, plus OSM building:colour where tagged
const BRY_COLS = ['#9b2d20', '#efe9dc', '#d9a441', '#b8402c', '#f3ede0', '#e3b23c', '#8b2c22', '#d8c29a', '#a33224', '#c98a2e', '#7d2a22', '#e8dcc0', '#f1e6c8', '#c4522e'];
const OSM2BRY = { red: '#9b2d20', white: '#efe9dc', orange: '#d9822b', brown: '#7a4a2a', beige: '#d8c49a', mahogany: '#6e2a1e' };
const BRY_ROOF = ['#ffffff', '#eef0f3', '#e3e6ea', '#f6f6f6', '#dde1e6', '#e8eaed'];

function bryggenAtlas() { // 4x4 tiles, tile = 4 m x 2.8 m: vertical boards + small white 4-pane windows / loft doors
  return atlasTex((g, v) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 128);
    for (let x = 0; x < 256; x += 9) { g.fillStyle = 'rgba(0,0,0,0.16)'; g.fillRect(x, 0, 1.2, 128); g.fillStyle = 'rgba(255,255,255,0.45)'; g.fillRect(x + 1.2, 0, 1, 128); g.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`; g.fillRect(x + 2, 0, 7, 128); }
    for (let k = 0; k < 120; k++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.07})`; g.fillRect(Math.random() * 256, Math.random() * 128, 1, 3 + Math.random() * 8); }
    const kind = v % 8; // 0-3 window, 4 two windows, 5 loft door, 6 blank, 7 window + sign
    const win = (cx) => { g.fillStyle = '#f7f4ec'; g.fillRect(cx - 32, 30, 64, 62); const gr = g.createLinearGradient(0, 34, 0, 88); gr.addColorStop(0, '#25313c'); gr.addColorStop(1, '#5d7182'); g.fillStyle = gr; g.fillRect(cx - 27, 35, 54, 52); g.fillStyle = '#f7f4ec'; g.fillRect(cx - 2, 35, 4, 52); g.fillRect(cx - 27, 58, 54, 4); g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(cx - 34, 92, 68, 4); if ((v + cx) % 3 === 0) { g.fillStyle = '#e9e1d0'; g.fillRect(cx - 27, 35, 10, 52); g.fillRect(cx + 17, 35, 10, 52); } };
    if (kind <= 3 || kind === 7) win(128);
    if (kind === 4) { win(70); win(186); }
    if (kind === 5) { g.fillStyle = '#3b2a1e'; g.fillRect(96, 14, 64, 106); g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(127, 14, 2, 106); g.fillStyle = '#1f1610'; g.fillRect(100, 18, 24, 98); g.fillRect(132, 18, 24, 98); }
    if (kind === 7) { g.fillStyle = '#1f2937'; g.fillRect(40, 104, 176, 20); g.fillStyle = '#f5d76e'; g.font = '700 14px Georgia, serif'; g.textAlign = 'center'; g.fillText(['BRYGGEN', 'HANDEL', 'KAFÉ', 'SUVENIR', 'GALLERI', 'STRIKK'][v % 6], 128, 119); }
  });
}
function stoneTex(base = '#8d877d', w = 256, h = 256) { // 4 m x 4 m of coursed rubble stone
  return canvasTex(w, h, (g) => {
    g.fillStyle = '#b7b1a6'; g.fillRect(0, 0, w, h);
    let y = 0; while (y < h) { const rh = 12 + Math.random() * 16; let x = -Math.random() * 30; while (x < w) { const bw = 20 + Math.random() * 40; const c = new THREE.Color(base); c.offsetHSL(0, (Math.random() - 0.5) * 0.05, (Math.random() - 0.5) * 0.12); g.fillStyle = '#' + c.getHexString(); g.fillRect(x + 1.5, y + 1.5, bw - 3, rh - 3); g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x + 1.5, y + 1.5, bw - 3, 2); g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(x + 1.5, y + rh - 4, bw - 3, 2.5); x += bw; } y += rh; }
    speckle(g, w, h, 1500, ['#000', '#fff', '#5a564f'], 0.04, 0.15, 0.4, 1.2);
  });
}
function hakonFacadeTex() { // one bay = 6 m wide x 16 m high (cellar slits, middle floor windows, tall gothic hall windows)
  const t = canvasTex(192, 512, (g) => {
    const st = stoneTex('#8f8a80', 192, 512).image; g.drawImage(st, 0, 0, 192, 512);
    const gothic = (cx, top, w, hgt) => { g.fillStyle = '#d9d2c4'; g.beginPath(); g.moveTo(cx - w / 2 - 6, top + hgt + 6); g.lineTo(cx - w / 2 - 6, top + w * 0.6); g.quadraticCurveTo(cx - w / 2 - 6, top - 10, cx, top - 16); g.quadraticCurveTo(cx + w / 2 + 6, top - 10, cx + w / 2 + 6, top + w * 0.6); g.lineTo(cx + w / 2 + 6, top + hgt + 6); g.fill();
      const gr = g.createLinearGradient(0, top, 0, top + hgt); gr.addColorStop(0, '#1d2a3a'); gr.addColorStop(0.5, '#3c5b74'); gr.addColorStop(1, '#2b3d4f'); g.fillStyle = gr; g.beginPath(); g.moveTo(cx - w / 2, top + hgt); g.lineTo(cx - w / 2, top + w * 0.6); g.quadraticCurveTo(cx - w / 2, top - 2, cx, top - 8); g.quadraticCurveTo(cx + w / 2, top - 2, cx + w / 2, top + w * 0.6); g.lineTo(cx + w / 2, top + hgt); g.fill();
      g.fillStyle = '#d9d2c4'; g.fillRect(cx - 2, top + 4, 4, hgt - 4); for (let yy = top + 20; yy < top + hgt; yy += 22) g.fillRect(cx - w / 2, yy, w, 2); g.beginPath(); g.arc(cx, top + 12, 7, 0, 6.283); g.strokeStyle = '#d9d2c4'; g.lineWidth = 3; g.stroke(); };
    gothic(96, 110, 46, 120);                                                    // great hall window (upper level)
    g.fillStyle = '#d9d2c4'; g.fillRect(70, 300, 52, 60); g.fillStyle = '#2b3d4f'; g.fillRect(76, 306, 40, 48); g.fillStyle = '#d9d2c4'; g.fillRect(94, 306, 4, 48); // middle floor
    g.fillStyle = '#2a2a28'; g.fillRect(92, 430, 8, 34);                         // cellar slit
    g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(0, 262, 192, 6);                // string course
  }, true, false);
  t.wrapT = THREE.ClampToEdgeWrapping; return t;
}
function plasterTex() { // Rosenkrantztårnet: whitewashed upper body with renaissance windows; tile = 4 m x 3.3 m
  return canvasTex(256, 212, (g) => {
    g.fillStyle = '#e9e5dc'; g.fillRect(0, 0, 256, 212); speckle(g, 256, 212, 1500, ['#000', '#8a8174'], 0.02, 0.08, 0.4, 1.6);
    g.fillStyle = '#9b958a'; g.fillRect(92, 56, 72, 100); g.fillStyle = '#23303b'; g.fillRect(100, 64, 56, 84); g.fillStyle = '#e9e5dc'; g.fillRect(126, 64, 4, 84); g.fillRect(100, 100, 56, 4);
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(88, 156, 80, 5);
  });
}
function glassCurtainTex() { // Mathallen: glass + dark mullions; tile = 3 m x 8.5 m
  const t = canvasTex(128, 360, (g) => {
    const gr = g.createLinearGradient(0, 0, 0, 360); gr.addColorStop(0, '#7f9bb0'); gr.addColorStop(0.45, '#3e5568'); gr.addColorStop(0.62, '#c9a46a'); gr.addColorStop(1, '#6d5a43'); g.fillStyle = gr; g.fillRect(0, 0, 128, 360);
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.beginPath(); g.moveTo(10, 0); g.lineTo(60, 0); g.lineTo(0, 140); g.lineTo(0, 60); g.fill();
    g.fillStyle = '#2a2f33'; g.fillRect(0, 0, 6, 360); g.fillRect(122, 0, 6, 360); g.fillRect(0, 214, 128, 8); g.fillRect(0, 0, 128, 10); g.fillRect(0, 350, 128, 10);
    g.fillStyle = 'rgba(255,220,160,0.35)'; for (let k = 0; k < 6; k++) g.fillRect(14 + k * 18, 240 + (k % 2) * 30, 10, 60); // warm interior
  }, true, false);
  t.wrapT = THREE.ClampToEdgeWrapping; return t;
}

// ---- generic rectangle gable house (u = ridge axis). frontAt: 'u0' | 'u1' | null. Returns geometry into given buckets
function gableHouse(R, base, yE, yR, Wb, Rb, wallC, roofC, opt = {}) {
  const { ux, uy, u0, u1, v0, v1 } = R; const vm = (v0 + v1) / 2, Wd = v1 - v0, L = u1 - u0; const o = opt.over ?? 0.35;
  const P = (u, v, y) => [u * ux - v * uy, y, -(u * uy + v * ux)]; const US = opt.uS ?? 4, VS = opt.vS ?? 2.8; const y0 = base - 1.5;
  const tv = (y) => (y - base) / VS;
  // long walls
  for (const vv of [v0, v1]) Wb.quad(P(u0, vv, y0), P(u1, vv, y0), P(u1, vv, yE), P(u0, vv, yE), [u0 / US, tv(y0)], [u1 / US, tv(y0)], [u1 / US, tv(yE)], [u0 / US, tv(yE)], wallC);
  // end walls + gable triangles
  for (const uu of [u0, u1]) {
    Wb.quad(P(uu, v0, y0), P(uu, v1, y0), P(uu, v1, yE), P(uu, v0, yE), [v0 / US, tv(y0)], [v1 / US, tv(y0)], [v1 / US, tv(yE)], [v0 / US, tv(yE)], wallC);
    if (!opt.stepped) Wb.tri(P(uu, v0, yE), P(uu, v1, yE), P(uu, vm, yR), [v0 / US, tv(yE)], [v1 / US, tv(yE)], [vm / US, tv(yR)], wallC);
  }
  // roof
  const slope = (yR - yE) / (Wd / 2); const yO = yE - o * slope; const ue0 = opt.stepped ? u0 : u0 - o, ue1 = opt.stepped ? u1 : u1 + o;
  const sl = Math.hypot(Wd / 2 + o, yR - yO) / 2;
  Rb.quad(P(ue0, v0 - o, yO), P(ue1, v0 - o, yO), P(ue1, vm, yR), P(ue0, vm, yR), [ue0 / 2, 0], [ue1 / 2, 0], [ue1 / 2, sl], [ue0 / 2, sl], roofC);
  Rb.quad(P(ue1, v1 + o, yO), P(ue0, v1 + o, yO), P(ue0, vm, yR), P(ue1, vm, yR), [ue1 / 2, 0], [ue0 / 2, 0], [ue0 / 2, sl], [ue1 / 2, sl], roofC);
  Rb.quad(P(ue0, vm - 0.12, yR + 0.03), P(ue1, vm - 0.12, yR + 0.03), P(ue1, vm + 0.12, yR + 0.1), P(ue0, vm + 0.12, yR + 0.1), [0, 0], [1, 0], [1, 0.02], [0, 0.02], roofC.map((c) => c * 0.7));
  if (opt.gutters !== false) for (const vv of [v0 - o, v1 + o]) { const gx = ((ue0 + ue1) / 2) * ux - vv * uy, gy = ((ue0 + ue1) / 2) * uy + vv * ux; boxInto(Rb, gx, -gy, ue1 - ue0, 0.16, yO - 0.16, yO + 0.02, -Math.atan2(uy, ux), LIN('#3f4246')); }
  return { P, vm, Wd, L, slope };
}
function steppedGable(B, R, uu, inward, yE, yR, col, steps = 7) { // crow-stepped gable wall at u = uu (thickness inward)
  const { ux, uy, v0, v1 } = R; const vm = (v0 + v1) / 2, Wd = v1 - v0; const ang = -Math.atan2(uy, ux);
  const cu = uu + inward * 0.45; const cx = cu * ux - vm * uy, cy = cu * uy + vm * ux;
  for (let k = 0; k < steps; k++) {
    const t0 = k / steps, t1 = (k + 1) / steps; const w = Wd * (1 - t0) + 0.6; const ya = yE + (yR - yE) * t0, yb = yE + (yR - yE) * t1 + 0.9;
    boxInto(B, cx, -cy, 0.9, w, ya, yb, ang, col);
    boxInto(B, cx, -cy, 1.05, w + 0.15, yb, yb + 0.18, ang, col.map((c) => c * 0.8)); // coping stones
  }
}

// ---- Bryggen rows: split each long row into houses with steep gables facing Vågen
function buildBryggenRow(b, outer, base, h, c565isDefault, osmCol) {
  const R = minRect(outer); if (!R) return false;
  const L = R.u1 - R.u0, Wd = R.v1 - R.v0; if (Wd < 3) return false;
  const Wb = lmB('bryW'), Rb = lmB('bryR'), Db = lmB('bryD');
  // which end faces the harbour (Vågen lies to the west/south-west of Bryggen)
  const endX = (u) => u * R.ux - ((R.v0 + R.v1) / 2) * R.uy; const frontU0 = endX(R.u0) < endX(R.u1);
  const segs = []; let u = 0; let k = 0;
  while (u < L - 0.5) { const len = Math.min(L - u, L < 14 ? L : 8 + hash(b * 3 + k) * 8); segs.push([u, u + len]); u += len; k++; }
  LM.stats.bryggenRows++;
  segs.forEach(([a, bb], si) => {
    const isFront = si === 0; const ua = frontU0 ? R.u0 + a : R.u1 - bb, ub = frontU0 ? R.u0 + bb : R.u1 - a;
    const RS = { ...R, u0: ua, u1: ub };
    const ridge = base + Math.max(7, h * (isFront ? 1 : 0.82 + hash(b + si) * 0.22)); const roofH = Math.min(ridge - base - 3, Wd * 0.62); const yE = ridge - roofH;
    let colHex = (isFront && osmCol && OSM2BRY[osmCol]) ? OSM2BRY[osmCol] : BRY_COLS[(hash(b * 7.3 + si * 1.7) * BRY_COLS.length) | 0];
    const wc = LIN(colHex, 0.92 + hash(b + si * 9) * 0.14); const rc = LIN(BRY_ROOF[(hash(b * 5 + si) * BRY_ROOF.length) | 0], 0.9 + hash(si + b) * 0.2);
    const gh = gableHouse(RS, base, yE, ridge, Wb, Rb, wc, rc, { over: 0.4, uS: 4, vS: 2.8 });
    LM.stats.bryggenHouses++;
    if (isFront) {
      LM.stats.gables++;
      const fu = frontU0 ? ua : ub; const out = frontU0 ? -1 : 1; const vm = gh.vm; const ang = -Math.atan2(R.uy, R.ux);
      const at = (du, dv) => [(fu + du) * R.ux - (vm + dv) * R.uy, (fu + du) * R.uy + (vm + dv) * R.ux];
      // loft door column with dark doors on each floor + hoist beam at the apex
      const floors = Math.floor((yE - base) / 2.8);
      for (let f = 1; f <= floors + 1; f++) { const y = base + f * 2.8 - 2.0; if (y + 1.6 > ridge - 1.2) break; const [x, yy] = at(out * 0.06, 0); boxInto(Db, x, -yy, 0.08, 1.1, y, y + 1.6, ang, LIN('#3b2a1e')); boxInto(Db, x, -yy, 0.1, 1.3, y + 1.6, y + 1.72, ang, LIN('#f2efe8')); }
      const [hx, hy] = at(out * 0.7, 0); boxInto(Db, hx, -hy, 1.5, 0.25, ridge - 1.6, ridge - 1.35, ang, LIN('#5a3a24')); // hoist beam (heisebom)
      const [px, py] = at(out * 1.4, 0); boxInto(Db, px, -py, 0.06, 0.06, ridge - 3.2, ridge - 1.6, ang, LIN('#222222')); // rope
      // gable barge boards (white trim along the roof edges)
      const P = gh.P; const o = 0.4, slope = gh.slope; const yO = yE - o * slope;
      for (const s of [-1, 1]) { const v1p = vm + s * (gh.Wd / 2 + o); const p0 = P(fu + out * 0.42, v1p, yO), p1 = P(fu + out * 0.42, vm, ridge + 0.05); Db.quad(p0, p1, [p1[0], p1[1] + 0.25, p1[2]], [p0[0], p0[1] + 0.25, p0[2]], [0, 0], [1, 0], [1, 1], [0, 1], LIN('#f4f1ea')); }
      // shop signboard and a lantern at street level
      const [sx, sy] = at(out * 0.12, -gh.Wd * 0.22); boxInto(Db, sx, -sy, 0.06, 1.6, base + 2.6, base + 3.05, ang, LIN(['#1f2937', '#7f1d1d', '#14532d', '#1e3a8a'][(hash(b) * 4) | 0]));
    }
    // galleries (svalganger) along one long side of inner houses
    if (!isFront && hash(b * 11 + si) < 0.55 && yE - base > 5) {
      const vv = hash(b + si * 3) < 0.5 ? R.v0 : R.v1; const sgn = vv === R.v0 ? -1 : 1; const ang = -Math.atan2(R.uy, R.ux);
      for (const fy of [base + 2.8, base + 5.6]) { if (fy + 1 > yE) continue; const um = (ua + ub) / 2, vmid = vv + sgn * 0.6; const gx = um * R.ux - vmid * R.uy, gy = um * R.uy + vmid * R.ux;
        boxInto(Db, gx, -gy, ub - ua, 1.2, fy - 0.12, fy, ang, LIN('#6b4a2e')); const vr = vv + sgn * 1.15; const rx = um * R.ux - vr * R.uy, ry = um * R.uy + vr * R.ux; boxInto(Db, rx, -ry, ub - ua, 0.08, fy, fy + 1.0, ang, LIN('#8a6a46')); LM.stats.galleries++; }
    }
  });
  return true;
}

// ---- Håkonshallen: gothic stone hall with crow-stepped gables (37 x 16 m, ridge ~25 m)
function buildHakonshallen(outer, base) {
  const R0 = minRect(outer); const cu = (R0.u0 + R0.u1) / 2, cv = (R0.v0 + R0.v1) / 2; const L = Math.min(37, R0.u1 - R0.u0), W = Math.min(16.5, R0.v1 - R0.v0);
  const R = { ...R0, u0: cu - L / 2, u1: cu + L / 2, v0: cv - W / 2, v1: cv + W / 2 };
  const S = lmB('stoneHak'), Rf = lmB('slate'); const sc = LIN('#ffffff'), rc = LIN('#f0f2f5');
  const yE = base + 15.5, yR = base + 25.5;
  gableHouse(R, base, yE, yR, S, Rf, sc, rc, { over: 0.25, uS: 6, vS: 16, stepped: true, gutters: false });
  for (const [uu, inw] of [[R.u0, 1], [R.u1, -1]]) steppedGable(lmB('stone'), R, uu, inw, yE, yR, LIN('#ffffff'), 8);
  // buttresses along the long sides
  const ang = -Math.atan2(R.uy, R.ux);
  for (let k = 0; k <= 6; k++) for (const vv of [R.v0 - 0.6, R.v1 + 0.6]) { const uu = R.u0 + L * k / 6; const x = uu * R.ux - vv * R.uy, y = uu * R.uy + vv * R.ux; boxInto(lmB('stone'), x, -y, 1.4, 1.2, base - 1.5, base + 9 - (k % 6 === 0 ? 0 : 2), ang, LIN('#ffffff')); }
  // entrance stair + portal on the long side facing the courtyard
  const um = cu, vv = R.v1 + 2.2; const ex = um * R.ux - vv * R.uy, ey = um * R.uy + vv * R.ux; boxInto(lmB('stone'), ex, -ey, 6, 4.4, base - 0.5, base + 3.2, ang, LIN('#ffffff'));
  return true;
}
// ---- Rosenkrantztårnet: stone base, whitewashed renaissance body, steep roof with stepped gable + spire + stair turret
let rosenSpire = null;
function buildRosenkrantz(outer, base) {
  const R0 = minRect(outer); const cu = (R0.u0 + R0.u1) / 2, cv = (R0.v0 + R0.v1) / 2; const L = Math.max(16, Math.min(19, R0.u1 - R0.u0)), W = Math.max(10, Math.min(11.5, R0.v1 - R0.v0));
  const R = { ...R0, u0: cu - L / 2, u1: cu + L / 2, v0: cv - W / 2, v1: cv + W / 2 };
  const yS = base + 8, yE = base + 22, yR = base + 30;
  // stone lower part
  gableHouse({ ...R }, base, yS, yS + 0.01, lmB('stone'), lmB('stone'), LIN('#ffffff'), LIN('#9a958c'), { over: 0, uS: 4, vS: 4, gutters: false });
  // whitewashed body + roof
  const Rb = { ...R }; gableHouse(Rb, yS, yE, yR, lmB('plaster'), lmB('slate'), LIN('#ffffff'), LIN('#eef0f3'), { over: 0.3, uS: 4, vS: 3.3, stepped: true, gutters: false });
  steppedGable(lmB('plasterPlain'), R, R.u0, 1, yE, yR, LIN('#ece8df'), 6); steppedGable(lmB('plasterPlain'), R, R.u1, -1, yE, yR, LIN('#ece8df'), 6);
  // parapet walkway (vektergang) with corbels
  const ang = -Math.atan2(R.uy, R.ux);
  for (const vv of [R.v0 - 0.4, R.v1 + 0.4]) { const x = cu * R.ux - vv * R.uy, y = cu * R.uy + vv * R.ux; boxInto(lmB('plasterPlain'), x, -y, L + 0.8, 0.8, yE - 1.2, yE + 0.9, ang, LIN('#e3ded4')); }
  // round stair turret with conical cap at one corner
  const tu = R.u1 - 1.2, tv = R.v1 + 1.4; const tx = tu * R.ux - tv * R.uy, ty = tu * R.uy + tv * R.ux;
  const tur = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.5, yE + 3 - base, 20).translate(tx, (yE + 3 + base) / 2, -ty), new THREE.MeshStandardMaterial({ map: plasterTex(), roughness: 0.9 })); tur.castShadow = tur.receiveShadow = true; scene.add(tur);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(2.9, 6.5, 20).translate(tx, yE + 3 + 3.25, -ty), new THREE.MeshStandardMaterial({ color: 0x2f3338, roughness: 0.6 })); cap.castShadow = true; scene.add(cap);
  // slender spire on the ridge with a mermaid weather vane (simplified)
  const sx = cu * R.ux - cv * R.uy, sy = cu * R.uy + cv * R.ux;
  const sp = new THREE.Group(); sp.position.set(sx, yR, -sy); scene.add(sp); rosenSpire = sp;
  const m1 = new THREE.MeshStandardMaterial({ color: 0x2f3338, roughness: 0.5 }), gold = new THREE.MeshStandardMaterial({ color: 0xc9a227, metalness: 0.8, roughness: 0.3 });
  sp.add(new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.2, 1.6).translate(0, 1.1, 0), m1)); sp.add(new THREE.Mesh(new THREE.ConeGeometry(1.1, 7.5, 8).translate(0, 2.2 + 3.75, 0), m1));
  sp.add(new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8).translate(0, 10, 0), gold)); const vane = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.6, 0.05).translate(0.4, 10.6, 0), gold); sp.add(vane);
  sp.traverse((m) => { if (m.isMesh) m.castShadow = true; });
  return true;
}
// ---- Bergenhus ring wall (the large low OSM polygons): stone walls with battlements instead of a solid block
function buildRingWall(outer, base, h) {
  const S = lmB('stone'); const H = Math.max(6, h + 2); let n = 0;
  for (let k = 0; k < outer.length; k++) {
    const a = outer[k], c = outer[(k + 1) % outer.length]; const L = a.distanceTo(c); if (L < 0.5) continue;
    const ux = (c.x - a.x) / L, uy = (c.y - a.y) / L; const ang = -Math.atan2(uy, ux); const mx = (a.x + c.x) / 2, my = (a.y + c.y) / 2;
    const gb = Math.min(hMesh(a.x, a.y), hMesh(c.x, c.y)) - 1;
    boxInto(S, mx, -my, L + 1.6, 1.8, gb, base + H, ang, LIN('#ffffff'));
    for (let s = 0.8; s < L; s += 2.2) { const x = a.x + ux * s, y = a.y + uy * s; boxInto(S, x, -y, 1.1, 1.9, base + H, base + H + 0.9, ang, LIN('#ffffff')); n++; }
  }
  return true;
}
// ---- Mathallen + outdoor Fisketorget stalls
let fishMarket = null;
function buildMathallen(outer, base, h) {
  const R0 = minRect(outer); const R = { ...R0 }; const yE = base + Math.max(8, h);
  const Wb = lmB('glass'); const P = (u, v, y) => [u * R.ux - v * R.uy, y, -(u * R.uy + v * R.ux)];
  for (const vv of [R.v0, R.v1]) Wb.quad(P(R.u0, vv, base - 1), P(R.u1, vv, base - 1), P(R.u1, vv, yE), P(R.u0, vv, yE), [R.u0 / 3, 0], [R.u1 / 3, 0], [R.u1 / 3, 1], [R.u0 / 3, 1], [1, 1, 1]);
  for (const uu of [R.u0, R.u1]) Wb.quad(P(uu, R.v0, base - 1), P(uu, R.v1, base - 1), P(uu, R.v1, yE), P(uu, R.v0, yE), [R.v0 / 3, 0], [R.v1 / 3, 0], [R.v1 / 3, 1], [R.v0 / 3, 1], [1, 1, 1]);
  // dark roof slab with a wide overhang + timber soffit
  const ang = -Math.atan2(R.uy, R.ux); const cu = (R.u0 + R.u1) / 2, cv = (R.v0 + R.v1) / 2; const cx = cu * R.ux - cv * R.uy, cy = cu * R.uy + cv * R.ux;
  boxInto(lmB('dark'), cx, -cy, R.u1 - R.u0 + 3, R.v1 - R.v0 + 3, yE, yE + 0.9, ang, LIN('#2b2f33')); boxInto(lmB('dark'), cx, -cy, R.u1 - R.u0 + 2.8, R.v1 - R.v0 + 2.8, yE - 0.15, yE, ang, LIN('#b9824f'));
  fishMarket = { R, base, yE };
  return true;
}
function buildFishMarketStalls() {
  if (!fishMarket) return 0; const { R, base, yE } = fishMarket; const B = lmB('stall'); const ang = -Math.atan2(R.uy, R.ux);
  // the side of Mathallen that faces Vågen
  const cu = (R.u0 + R.u1) / 2; const sideV = [R.v0, R.v1].map((vv) => { const s = vv === R.v0 ? -1 : 1; let w = 0; for (const d of [10, 16, 22, 28]) { const v2 = vv + s * d; if (inWater(cu * R.ux - v2 * R.uy, cu * R.uy + v2 * R.ux)) w++; } return [vv, s, w]; }).sort((a, b) => b[2] - a[2])[0];
  const [vv, s] = sideV; let n = 0; const shoppers = [];
  const FISH = ['#f97352', '#fb923c', '#c0c7cf', '#9ca3af', '#e2e8f0', '#dc2626', '#fda4af', '#7c2d12'];
  // a little sign on the roof edge
  const signT = textTex(1024, 128, '#0f172a', [['FISKETORGET', 84, 66, '#ffffff', 900]]);
  { const vS = vv + s * 1.6; const x = cu * R.ux - vS * R.uy, y = cu * R.uy + vS * R.ux; const sg = new THREE.Mesh(new THREE.PlaneGeometry(18, 2.2), new THREE.MeshStandardMaterial({ map: signT, side: THREE.DoubleSide })); sg.position.set(x, yE + 1.9, -y); sg.rotation.y = Math.atan2(-s * R.uy, -s * R.ux) + (s > 0 ? Math.PI : 0) - Math.PI / 2; scene.add(sg); }
  for (let u = R.u0 + 3; u < R.u1 - 2.5; u += 4.6) for (const row of [0, 1]) {
    const v = vv + s * (6 + row * 6.5); const x = u * R.ux - v * R.uy, y = u * R.uy + v * R.ux;
    if (inWater(x, y) || inBuilding(x, y, 1) || hMesh(x, y) < 0.6) continue; const g = hMesh(x, y) + 0.3; const rnd = hash(u * 3 + row);
    const canopy = row === 0 ? (rnd < 0.5 ? LIN('#b91c1c') : LIN('#7f1d1d')) : (rnd < 0.5 ? LIN('#f8fafc') : LIN('#1e3a8a'));
    for (const [du, dv] of [[-1.8, -1.4], [1.8, -1.4], [-1.8, 1.4], [1.8, 1.4]]) { const px = x + R.ux * du - R.uy * dv, py = y + R.uy * du + R.ux * dv; boxInto(B, px, -py, 0.08, 0.08, g, g + 2.6, ang, LIN('#d1d5db')); }
    boxInto(B, x, -y, 4.0, 3.2, g + 2.6, g + 2.75, ang, canopy); boxInto(B, x, -y, 3.2, 2.4, g + 2.75, g + 3.25, ang, canopy.map((c) => c * 0.85));   // stepped canopy roof
    for (const dv of [-1.6, 1.6]) { const px = x - R.uy * dv, py = y + R.ux * dv; boxInto(B, px, -py, 4.0, 0.04, g + 2.3, g + 2.62, ang, LIN('#ffffff')); }  // valance
    const cv = -s * 0.9; const qx = x - R.uy * cv, qy = y + R.ux * cv; boxInto(B, qx, -qy, 3.4, 0.95, g, g + 0.92, ang, LIN('#e5e7eb')); boxInto(B, qx, -qy, 3.3, 0.85, g + 0.92, g + 1.0, ang, LIN('#f8fafc')); // counter + ice
    for (let k = 0; k < 18; k++) { const du = -1.5 + (k % 9) * 0.37, dv = cv + (k < 9 ? -0.2 : 0.2); const fx = x + R.ux * du - R.uy * dv, fy = y + R.uy * du + R.ux * dv; const fc = LIN(FISH[(hash(k + u) * FISH.length) | 0]); boxInto(B, fx, -fy, 0.32, 0.12, g + 1.0, g + 1.07, ang + 0.3, fc); }
    if (rnd < 0.35) { const dv = -s * 0.2; const tx = x + R.ux * 1.3 - R.uy * dv, ty = y + R.uy * 1.3 + R.ux * dv; boxInto(B, tx, -ty, 1.0, 0.7, g, g + 1.1, ang, LIN('#38bdf8', 0.8)); } // lobster / king crab tank
    // fishmonger + shoppers
    shoppers.push([x - R.uy * (cv * 0.1), g, y + R.ux * (cv * 0.1), Math.atan2(-s * R.uy, -s * R.ux), '#f97316']);
    for (let k = 0; k < 4; k++) { const dv = -s * (2.4 + hash(k + u * 7) * 2.5), du = (hash(k * 3 + u) - 0.5) * 3.5; shoppers.push([x + R.ux * du - R.uy * dv, g, y + R.uy * du + R.ux * dv, Math.atan2(s * R.uy, s * R.ux) + (hash(k) - 0.5), JACKETS[(hash(k + u * 5) * JACKETS.length) | 0]]); }
    n++;
  }
  // parasols with tables along the quay edge
  const shop = new PeopleCrowd('spect', 8, 260, 2000);
  for (const [x, g, y, yaw, c] of shoppers) if (!inWater(x, y)) shop.add(x, g, -y, yaw, 0.95 + hash(x) * 0.1, c);
  shop.build(); LM.stats.stalls = n; LM.stats.shoppers = shoppers.length;
  if (LMB.stall && LMB.stall.p.length) LMB.stall.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
  return n;
}

// ---- dispatcher, called from buildBuildings for every footprint
function nearestOsmColour(r, g, b) { const ref = { red: [255, 0, 0], white: [255, 255, 255], orange: [255, 165, 0], brown: [165, 42, 42], beige: [245, 245, 220], mahogany: [192, 64, 0] }; let best = null, bd = 1e9; for (const k in ref) { const d = (ref[k][0] - r) ** 2 + (ref[k][1] - g) ** 2 + (ref[k][2] - b) ** 2; if (d < bd) { bd = d; best = k; } } return bd < 2500 ? best : null; }
function buildSpecial(b, outer, holes, base, h, mh, area, osmCol, isDefault) {
  let cx = 0, cy = 0; for (const v of outer) { cx += v.x; cy += v.y; } cx /= outer.length; cy /= outer.length;
  const near = (c, r) => Math.hypot(cx - c[0], cy - c[1]) < r;
  if (near(HAKON_C, 16) && area > 400) { if (LM.done.has('hakon')) return true; LM.done.add('hakon'); return buildHakonshallen(outer, base); }
  if (near(ROSEN_C, 13)) { if (LM.done.has('rosen')) return true; if (area < 150) return true; LM.done.add('rosen'); return buildRosenkrantz(outer, base); }
  if (near(RING_C, 45) && area > 1500 && h <= 5) { if (LM.done.has('ring' + Math.round(area / 300))) return true; LM.done.add('ring' + Math.round(area / 300)); return buildRingWall(outer, base, h); }
  if (near(ADO_C, 25) && area > 3000) { if (LM.done.has('ado')) return true; LM.done.add('ado'); return buildAdO(outer, base); }
  if (near(MATH_C, 14) && area > 700) { if (LM.done.has('math')) return true; LM.done.add('math'); return buildMathallen(outer, base, h); }
  if (cx > BRYGGEN_BOX[0] && cx < BRYGGEN_BOX[2] && cy > BRYGGEN_BOX[1] && cy < BRYGGEN_BOX[3] && h <= 16.5 && mh === 0 && !holes.length) return buildBryggenRow(b, outer, base, h, isDefault, osmCol);
  return false;
}
function texPlanks() { // 2 m x 2 m: ten 20 cm boards, brown weathered wood
  return canvasTex(256, 256, (g) => {
    g.fillStyle = '#2a1c12'; g.fillRect(0, 0, 256, 256);
    for (let r = 0; r < 10; r++) {
      const y = r * 25.6; let x = -Math.random() * 120;
      while (x < 256) { const len = 90 + Math.random() * 160; const l = 24 + Math.random() * 12, hue = 24 + Math.random() * 8;
        g.fillStyle = `hsl(${hue},${32 + Math.random() * 14}%,${l}%)`; g.fillRect(x + 1, y + 1.4, len - 2, 22.8);
        for (let k = 0; k < 7; k++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? '0,0,0' : '255,230,200'},${0.05 + Math.random() * 0.07})`; g.fillRect(x + 2, y + 3 + Math.random() * 18, len - 4, 0.8 + Math.random()); } // grain
        g.fillStyle = 'rgba(0,0,0,0.5)'; for (const nx of [x + 4, x + len - 6]) { g.fillRect(nx, y + 5, 1.6, 1.6); g.fillRect(nx, y + 18, 1.6, 1.6); } // nails
        g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(x + len - 1, y, 1.5, 25.6); x += len; }
    }
    speckle(g, 256, 256, 900, ['#000', '#6b5a45', '#4a5a3a'], 0.04, 0.14, 0.5, 1.8); // wear, dirt, a little moss
  }, true, false);
}
function buildLungegardShore() {
  const rock = partGeo([[jitter(new THREE.IcosahedronGeometry(0.6, 1).scale(1.3, 0.7, 1), 0.25, 5), '#ffffff', 1, 0]]);
  const R = new Inst(rock, tintMaterial({ roughness: 0.95 }), { near: 1500, farD: 1500, chunk: 200 }); const C = ['#7d7668', '#8d877b', '#6b665c', '#a39d90', '#5a564e']; let n = 0;
  for (const w of waterPolys) for (const r of w.rings) for (let k = 0; k < r.length - 2; k += 2) {
    const ax = r[k], ay = r[k + 1], bx = r[k + 2], by = r[k + 3]; const L = Math.hypot(bx - ax, by - ay); if (L < 0.5) continue;
    for (let s2 = 0; s2 < L; s2 += 1.1) { const x0 = ax + (bx - ax) * s2 / L, y0 = ay + (by - ay) * s2 / L; if (!inLungegard(x0, y0)) continue;
      for (const o of [-1.5, 0.3, 1.8]) { const nx = -(by - ay) / L, ny = (bx - ax) / L; const x = x0 + nx * o + (hash(x0 + o) - 0.5), y = y0 + ny * o + (hash(y0 - o) - 0.5);
        if (hash(x * 3.1 + y) > 0.55 || inBuilding(x, y, 0.5) || onCarriageway(x, y, 0.5)) continue; const sc = 0.4 + hash(x + y * 2) * 1.1;
        R.add(x, Math.max(0.05, hMesh(x, y)) - 0.15 * sc, -y, hash(x) * 6.28, sc, C[(hash(y * 7) * C.length) | 0], sc * (0.6 + hash(x * 5) * 0.5)); n++; } }
  }
  { const P = SHORE_POLY(); let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const [x, y] of P) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    for (let x = x0; x < x1; x += 1.6) for (let y = y0; y < y1; y += 1.6) { const px = x + (hash(x * 1.7 + y) - 0.5) * 1.5, py = y + (hash(y * 2.3 - x) - 0.5) * 1.5;
      if (hash(px * 4.1 + py * 0.7) > 0.3 || !inShoreGravel(px, py) || inWater(px, py) || onCarriageway(px, py, 1.5) || distRoute(px, py, 5)[0] < 2.5) continue;
      const sc = 0.2 + Math.pow(hash(px + py * 3), 2.5) * 1.1; R.add(px, Math.max(0.05, hMesh(px, py)) - 0.2 * sc, -py, hash(px) * 6.28, sc, C[(hash(py * 7) * C.length) | 0], sc * (0.5 + hash(px * 5) * 0.5)); n++; } }
  R.build(); return n;
}
function buildBryggenDeck() {
  const [x0, y0, x1, y1] = BRYGGEN_BOX; const ang = 50 * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang); const C = 1.5;
  const pos = [], uv = []; let cells = 0;
  const v = (x, y) => { const h = hMesh(x, y) + 0.2; pos.push(x, h, -y); uv.push((x * ca + y * sa) / 2, (-x * sa + y * ca) / 2); };
  for (let x = x0 - 25; x < x1 + 10; x += C) for (let y = y0 - 10; y < y1 + 10; y += C) {
    const pts = [[x, y], [x + C, y], [x + C, y + C], [x, y + C]];
    if (pts.some(([a, b]) => hMesh(a, b) < 0.6 || inWater(a, b))) continue;
    // keep inside the Bryggen strip: between the quay and Øvregaten (the box rotated with the house rows)
    const cx = x + C / 2 - (x0 + x1) / 2, cy = y + C / 2 - (y0 + y1) / 2; if (Math.abs(-cx * sa + cy * ca) > 130 || Math.abs(cx * ca + cy * sa) > 75) continue;
    for (const [a, b] of [pts[0], pts[1], pts[2], pts[0], pts[2], pts[3]]) v(a, b); cells++;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: texPlanks(), roughness: 0.88, side: THREE.DoubleSide })); m.receiveShadow = true; scene.add(m);
  LM.stats.deckM2 = Math.round(cells * C * C);
}
function finishLandmarks() {
  const mats = {
    bryW: new THREE.MeshStandardMaterial({ vertexColors: true, map: bryggenAtlas(), roughness: 0.85, side: THREE.DoubleSide }),
    bryR: new THREE.MeshStandardMaterial({ vertexColors: true, map: texSlate(), roughness: 0.5, side: THREE.DoubleSide }),
    bryD: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }),
    stone: new THREE.MeshStandardMaterial({ vertexColors: true, map: stoneTex(), roughness: 0.95, side: THREE.DoubleSide }),
    stoneHak: new THREE.MeshStandardMaterial({ vertexColors: true, map: hakonFacadeTex(), roughness: 0.9, side: THREE.DoubleSide }),
    slate: new THREE.MeshStandardMaterial({ vertexColors: true, map: texSlate(), roughness: 0.48, side: THREE.DoubleSide }),
    plaster: new THREE.MeshStandardMaterial({ vertexColors: true, map: plasterTex(), roughness: 0.9, side: THREE.DoubleSide }),
    plasterPlain: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide }),
    glass: new THREE.MeshStandardMaterial({ vertexColors: true, map: glassCurtainTex(), emissive: 0xffffff, emissiveMap: glassCurtainTex(), emissiveIntensity: 0.35, roughness: 0.15, metalness: 0.1, side: THREE.DoubleSide, envMapIntensity: 0.6 }),
    dark: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }),
    stall: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }),
  };
  { const at = adoTextures(); mats.adoGlass = new THREE.MeshStandardMaterial({ vertexColors: true, map: at.glass, emissive: 0xffffff, emissiveMap: at.glass, emissiveIntensity: 0.25, roughness: 0.1, metalness: 0.2, side: THREE.DoubleSide }); mats.adoClad = new THREE.MeshStandardMaterial({ vertexColors: true, map: at.clad, roughness: 0.6, metalness: 0.3, side: THREE.DoubleSide }); glassMats.push(mats.adoGlass); }
  glassMats.push(mats.glass); if (envRT) mats.glass.envMap = envRT.texture;
  for (const k in LMB) if (k !== 'stall' && LMB[k].p.length && mats[k]) LMB[k].mesh(mats[k]);
}

// ================================================================ V3: lofted hulls, better sea, better forest
// ---- lofted hull: stations along x (stern -L/2 -> bow +L/2), V-bottom, chine, flared topsides, sheer rising to the bow
function hullLoft(L, B, depth, free, opt = {}) {
  const n = 18, bowRise = opt.bowRise ?? free * 0.45, flat = opt.flat ?? 0;
  const st = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n; const x = -L / 2 + t * L;
    let w = t < 0.55 ? 0.88 + 0.12 * Math.sin((t / 0.55) * Math.PI / 2) : Math.pow(Math.cos(((t - 0.55) / 0.45) * Math.PI / 2), 0.75);
    w = Math.max(0.015, w) * B / 2; if (t < 0.02) w *= 0.97;
    const s = free + bowRise * Math.pow(t, 2.6); const d = depth * (1 - 0.75 * Math.pow(t, 3.5)) * (t < 0.04 ? 0.8 : 1);
    st.push({ x, w, s, d });
  }
  const bottom = [], top = [], deck = [], trans = [];
  const sec = (S) => [[0, -S.d], [S.w * (0.78 + flat * 0.2), -S.d * (0.32 - flat * 0.2)], [S.w * 0.97, (S.s - S.d * 0.3) * 0.45], [S.w, S.s]];
  for (let i = 0; i < n; i++) {
    const a = st[i], b = st[i + 1]; const A = sec(a), Bs = sec(b);
    for (const sg of [1, -1]) {
      for (let k = 0; k < 3; k++) {
        const p = [[a.x, A[k][1], sg * A[k][0]], [b.x, Bs[k][1], sg * Bs[k][0]], [b.x, Bs[k + 1][1], sg * Bs[k + 1][0]], [a.x, A[k + 1][1], sg * A[k + 1][0]]];
        const arr = k === 0 ? bottom : top;
        if (sg > 0) arr.push(p[0], p[1], p[2], p[0], p[2], p[3]); else arr.push(p[0], p[2], p[1], p[0], p[3], p[2]);
      }
    }
    deck.push([a.x, a.s, a.w], [b.x, b.s, b.w], [b.x, b.s, -b.w], [a.x, a.s, a.w], [b.x, b.s, -b.w], [a.x, a.s, -a.w]);
  }
  const S0 = sec(st[0]); for (const sg of [1, -1]) for (let k = 0; k < 3; k++) trans.push([st[0].x, 0, 0], [st[0].x, S0[k][1], sg * S0[k][0]], [st[0].x, S0[k + 1][1], sg * S0[k + 1][0]]);
  const mk = (arr) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr.flat(), 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(arr.length * 2).fill(0), 2)); g.computeVertexNormals(); return g; };
  // boot stripe: thin ribbon just above the waterline, slightly proud of the hull
  const boot = []; for (let i = 0; i < n; i++) { const a = st[i], b = st[i + 1]; const wa = a.w * 0.96 + 0.01, wb = b.w * 0.96 + 0.01; for (const sg of [1, -1]) { const q = [[a.x, 0.02, sg * wa], [b.x, 0.02, sg * wb], [b.x, 0.14, sg * wb], [a.x, 0.14, sg * wa]]; if (sg > 0) boot.push(q[0], q[1], q[2], q[0], q[2], q[3]); else boot.push(q[0], q[2], q[1], q[0], q[3], q[2]); } }
  return { bottom: mk(bottom), top: mk(top), deck: mk(deck), transom: mk(trans), boot: mk(boot), st };
}
const ANTIFOUL = ['#7f1d1d', '#1e293b', '#111827', '#1e3a8a'];
function loftParts(P, L, B, depth, free, opt = {}) {
  const h = hullLoft(L, B, depth, free, opt);
  P.push([h.bottom, opt.anti || '#7f1d1d', 0, 0], [h.top, '#ffffff', 1, 0], [h.transom, '#ffffff', 1, 0], [h.deck, opt.deck || '#e5e7eb', 0, 0], [h.boot, opt.boot || '#1f2937', 0, 0]);
  return h;
}
function smallBoatGeoV3(type, detail) {
  const P = [];
  if (type === 0) { // motor cruiser 7.5 m
    loftParts(P, 7.5, 2.6, 0.55, 0.75, { anti: '#1e293b', deck: '#c69c6d' });
    P.push([BOX(2.5, 0.92, 2.0, -0.6, 1.22, 0), '#f3f4f6', 0, 0], [BOX(2.52, 0.3, 2.02, -0.6, 1.3, 0), '#111827', 0, 0], [new THREE.BoxGeometry(0.06, 0.75, 1.9).rotateZ(-0.55).translate(0.85, 1.5, 0), '#334155', 0, 0], [BOX(2.7, 0.08, 2.15, -0.65, 1.72, 0), '#e5e7eb', 0, 0]);
    if (detail) {
      railRun(P, [[1.1, 0.8, 1.12], [2.5, 0.85, 0.75], [3.55, 0.9, 0]], 0.5, '#d1d5db'); railRun(P, [[1.1, 0.8, -1.12], [2.5, 0.85, -0.75], [3.55, 0.9, 0]], 0.5, '#d1d5db');
      fenders(P, [-2.2, -0.6, 1.2], 0.42, 1.34); fenders(P, [-2.2, -0.6, 1.2], 0.42, -1.34);
      P.push([BOX(0.7, 0.1, 2.3, -4.05, 0.08, 0), '#c69c6d', 0, 0], [BOX(0.5, 0.65, 0.42, -3.55, 0.85, 0), '#111827', 0, 0], [new THREE.CylinderGeometry(0.018, 0.018, 2.4, 5).translate(-1.3, 2.9, 0.45), '#e5e7eb', 0, 0],
        [new THREE.CylinderGeometry(0.2, 0.2, 0.12, 14).translate(-0.6, 1.82, 0), '#f8fafc', 0, 0], [BOX(0.06, 0.06, 0.06, 0.9, 1.78, 0.92), '#22c55e', 0, 0], [BOX(0.06, 0.06, 0.06, 0.9, 1.78, -0.92), '#ef4444', 0, 0], [BOX(0.25, 0.16, 0.2, 3.72, 0.72, 0), '#6b7280', 0, 0]);
    }
  } else if (type === 1) { // sailboat 10 m
    loftParts(P, 10, 3.2, 0.75, 0.95, { anti: ANTIFOUL[1], deck: '#c8a26b', boot: '#1e3a8a', bowRise: 0.35 });
    P.push([new THREE.BoxGeometry(1.6, 1.9, 0.12).translate(0.1, -1.6, 0), '#1f2937', 0, 0], [new THREE.BoxGeometry(0.9, 1.3, 0.1).translate(-4.2, -0.75, 0), '#1f2937', 0, 0]); // keel + rudder
    P.push([BOX(3.4, 0.52, 2.1, -0.4, 1.2, 0), '#f3f4f6', 0, 0], [BOX(2.4, 0.11, 2.12, -0.4, 1.18, 0), '#1f2937', 0, 0], [CYL(0.07, 0.09, 13.5, 1.0, 7.7, 0, 8), '#d1d5db', 0, 0],
      [new THREE.CylinderGeometry(0.05, 0.05, 4.6, 6).rotateZ(Math.PI / 2).translate(-1.3, 2.7, 0), '#d1d5db', 0, 0], [new THREE.CylinderGeometry(0.22, 0.2, 4.2, 12).rotateZ(Math.PI / 2).translate(-1.25, 2.88, 0), '#1e3a8a', 0, 0]);
    if (detail) {
      P.push([BOX(0.05, 0.05, 2.4, 1.0, 9.1, 0), '#d1d5db', 0, 0], [BOX(1.3, 0.7, 2.0, -1.6, 1.3, 0), '#1e3a8a', 0, 0], [new THREE.CylinderGeometry(0.32, 0.32, 0.06, 16).rotateZ(Math.PI / 2).translate(-3.3, 1.45, 0), '#9ca3af', 0, 0]);
      const stay = (x0, y0, z0, x1, y1, z1, r = 0.012, c = '#9ca3af') => { const Lg = Math.hypot(x1 - x0, y1 - y0, z1 - z0); const g = new THREE.CylinderGeometry(r, r, Lg, 4); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(x1 - x0, y1 - y0, z1 - z0).normalize())).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); P.push([g, c, 0, 0]); };
      stay(1.0, 14.3, 0, 4.95, 1.3, 0); stay(1.0, 14.3, 0, -4.95, 1.0, 0); stay(1.0, 9.1, 1.2, 1.0, 1.0, 1.5); stay(1.0, 9.1, -1.2, 1.0, 1.0, -1.5); stay(1.0, 14.3, 0, 1.0, 9.1, 1.2); stay(1.0, 14.3, 0, 1.0, 9.1, -1.2); stay(1.0, 13.5, 0, 4.9, 1.35, 0, 0.09, '#f1f5f9');
      railRun(P, [[-4.6, 0.95, 1.28], [-1.5, 0.95, 1.58], [2.5, 1.0, 1.2], [4.8, 1.25, 0]], 0.6, '#d1d5db'); railRun(P, [[-4.6, 0.95, -1.28], [-1.5, 0.95, -1.58], [2.5, 1.0, -1.2], [4.8, 1.25, 0]], 0.6, '#d1d5db');
      fenders(P, [-2.8, -0.6, 1.6], 0.55, 1.63); fenders(P, [-2.8, -0.6, 1.6], 0.55, -1.63);
    }
  } else { // RIB / small open boat 4.6 m
    loftParts(P, 4.4, 1.6, 0.35, 0.3, { anti: '#334155', deck: '#475569', flat: 0.5 });
    for (const z of [0.78, -0.78]) P.push([new THREE.CylinderGeometry(0.26, 0.26, 3.6, 14).rotateZ(Math.PI / 2).translate(-0.3, 0.38, z), '#ffffff', 1, 0]);
    P.push([new THREE.SphereGeometry(0.4, 14, 10).scale(1.4, 0.65, 1.95).translate(1.6, 0.38, 0), '#ffffff', 1, 0], [BOX(0.6, 0.85, 0.55, 0.2, 0.75, 0), '#e5e7eb', 0, 0], [BOX(0.5, 0.55, 0.45, -1.95, 0.65, 0), '#111827', 0, 0]);
    if (detail) P.push([new THREE.BoxGeometry(0.04, 0.35, 0.55).rotateZ(-0.4).translate(0.55, 1.3, 0), '#94a3b8', 0, 0], [BOX(0.7, 0.35, 0.6, -0.6, 0.5, 0), '#1f2937', 0, 0], [CYL(0.05, 0.05, 0.6, -2.05, 0.15, 0, 6), '#111827', 0, 0]);
  }
  return partGeo(P.filter((p) => p[0]));
}
const mooringPts = [];
function buildMooringLines() {
  if (!mooringPts.length) return 0;
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(mooringPts, 3));
  const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xd8cfb8 })); scene.add(l); return mooringPts.length / 6;
}

// ---- sea: shallow turquoise near land, animated surf foam along every shore, second crossing wave set
function shoreMaskTexture() {
  const S = 2048; const cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d');
  const sx = S / (FX1 - FX0), sy = S / (FY1 - FY0);
  g.fillStyle = '#000'; g.fillRect(0, 0, S, S); g.fillStyle = '#fff';
  for (const rings of LAY.water || []) { g.beginPath(); for (const r of rings) { for (let k = 0; k < r.length; k += 2) { const X = (r[k] - FX0) * sx, Y = (FY1 - r[k + 1]) * sy; if (k === 0) g.moveTo(X, Y); else g.lineTo(X, Y); } g.closePath(); } g.fill('evenodd'); }
  const c2 = document.createElement('canvas'); c2.width = c2.height = S; const g2 = c2.getContext('2d');
  g2.filter = 'blur(10px)'; g2.drawImage(cv, 0, 0); g2.filter = 'none'; g2.globalCompositeOperation = 'lighter'; g2.globalAlpha = 0.5; g2.filter = 'blur(3px)'; g2.drawImage(cv, 0, 0);
  const t = new THREE.CanvasTexture(c2); t.colorSpace = THREE.NoColorSpace; t.flipY = true; return t;
}
function upgradeWater(mat, normalTex) {
  const shore = shoreMaskTexture();
  const U = { uTime: { value: 0 }, tShore: { value: shore }, uExt: { value: new THREE.Vector4(FX0, FY0, FX1, FY1) }, tN2: { value: normalTex } };
  waterUniforms = U;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = 'varying vec3 vWP;\n' + sh.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = 'uniform float uTime; uniform sampler2D tShore; uniform vec4 uExt; uniform sampler2D tN2; varying vec3 vWP;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 suv = vec2((vWP.x - uExt.x) / (uExt.z - uExt.x), (-vWP.z - uExt.y) / (uExt.w - uExt.y));
        float wet = texture2D(tShore, suv).r;              // 1 = open water, falls towards 0 at the shore
        float shallow = 1.0 - smoothstep(0.35, 0.95, wet);
        vec3 deep = vec3(0.035, 0.13, 0.20), turq = vec3(0.09, 0.36, 0.36);
        diffuseColor.rgb = mix(deep, turq, shallow * 0.8);
        float n1 = texture2D(tN2, vWP.xz / 23.0 + vec2(uTime * 0.021, uTime * 0.013)).r, n2 = texture2D(tN2, vWP.xz / 9.0 - vec2(uTime * 0.03, -uTime * 0.017)).g;
        float band = smoothstep(0.62, 0.92, 1.0 - wet) * (1.0 - smoothstep(0.92, 1.0, 1.0 - wet));
        float surge = 0.5 + 0.5 * sin(uTime * 0.9 - wet * 26.0 + n1 * 4.0);
        float foam = clamp(band * smoothstep(0.45, 0.8, n1 * 0.6 + n2 * 0.6) * (0.55 + 0.45 * surge), 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.95, 0.96), foam * 0.85);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 nB = texture2D(tN2, vWP.xz / 61.0 + vec2(-uTime * 0.009, uTime * 0.006)).xyz * 2.0 - 1.0; normal = normalize(normal + vec3(nB.x, nB.y, 0.0) * 0.18); }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = mix(roughnessFactor, 0.6, clamp(diffuseColor.r * 1.2 - 0.2, 0.0, 1.0));');
  };
  mat.needsUpdate = true;
}
let waterUniforms = null;

// ---- forest v3: hi-detail tree models (used up close) + undergrowth (bushes, saplings, stones)
function treeModelsHi(C, W, bark, pineBark, birchBark) {
  const ico = (r, d, x, y, z, sy = 1, seed = 1) => jitter(new THREE.IcosahedronGeometry(r, d).scale(1, sy, 1).translate(x, y, z), r * 0.32, seed);
  const spruce = [[new THREE.CylinderGeometry(0.12, 0.34, 3.2, 7).translate(0, 1.6, 0), C(bark), false, false]];
  for (let k = 0; k < 8; k++) { const r = 2.9 * (1 - k / 9.2) + 0.25, y = 2.0 + k * 1.28; const g = new THREE.ConeGeometry(r, 2.5, 11, 2).translate(0, y + 1.25, 0); jitter(g, 0.32, 50 + k); spruce.push([g, W, true, true]); }
  spruce.push([new THREE.ConeGeometry(0.35, 1.8, 6).translate(0, 13.2, 0), W, true, true]);
  const pine = [[new THREE.CylinderGeometry(0.2, 0.32, 5, 8).translate(0, 2.5, 0), C(bark), false, false], [new THREE.CylinderGeometry(0.14, 0.2, 5.5, 8).translate(0, 7.75, 0), C(pineBark), false, false]];
  for (let k = 0; k < 6; k++) { const a = k * 1.05, r = k ? 1.3 : 0; pine.push([ico(1.7 - k * 0.08, 1, Math.cos(a) * r, 10 + (k % 3) * 0.6, Math.sin(a) * r, 0.5, 60 + k), W, true, true]); }
  pine.push([new THREE.CylinderGeometry(0.06, 0.08, 1.8, 5).rotateZ(1.1).translate(0.8, 8.8, 0.2), C(pineBark), false, false]);
  const dark = C([0.03, 0.03, 0.03]);
  const birch = [[new THREE.CylinderGeometry(0.1, 0.2, 7.6, 8).translate(0, 3.8, 0), C(birchBark), false, false]];
  for (let k = 0; k < 7; k++) birch.push([new THREE.CylinderGeometry(0.155 - k * 0.008, 0.16 - k * 0.008, 0.12, 8).translate(0, 0.8 + k * 0.95, 0), dark, false, false]);
  for (let k = 0; k < 6; k++) { const a = k * 1.2; birch.push([ico(1.25 - k * 0.04, 1, Math.cos(a) * 0.8, 5.6 + k * 0.55, Math.sin(a) * 0.8, 1.35, 70 + k), W, true, true]); }
  const broad = [[new THREE.CylinderGeometry(0.22, 0.42, 4.4, 8).translate(0, 2.2, 0), C(bark), false, false], [new THREE.CylinderGeometry(0.08, 0.14, 2.2, 6).rotateZ(0.6).translate(0.7, 4.6, 0), C(bark), false, false]];
  for (let k = 0; k < 7; k++) { const a = k * 0.9, r = k ? 1.6 : 0; broad.push([ico(2.2 - k * 0.1, 1, Math.cos(a) * r, 6.3 + (k % 3) * 0.8, Math.sin(a) * r, 0.88, 80 + k), W, true, true]); }
  return [treeGeo(broad), treeGeo(spruce), treeGeo(pine), treeGeo(birch)];
}

// ================================================================ REALISTIC PEOPLE (variants)
function lathe(profile, seg = 10) { return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(0.001, r), y)), seg); }
function limb(x, yTop, yBot, rTop, rMid, rBot, yMid) { return lathe([[0.001, yBot - 0.02], [rBot, yBot], [rMid * 0.97, yMid - 0.02], [rMid, yMid], [rMid * 1.02, yMid + 0.03], [rTop, yTop - 0.03], [0.001, yTop]], 8).translate(x, 0, 0); }
const SKINS = ['#f3cfb3', '#e8b98f', '#d19a6b', '#a8704a', '#7a4e33'];
const HAIRS = ['#1f1611', '#3b2618', '#6b4428', '#a87a45', '#d8b87a', '#8c8c8c', '#a8432a'];
const PANTS = ['#2b3a55', '#1f2a3d', '#16181d', '#2d2d30', '#7a6a4f', '#5b5f66', '#3c4a6b'];
function personVariant(k, kind = 'spect') {
  const R = (n) => hash(k * 17.31 + n * 3.7); const P = [];
  const female = R(1) < 0.5, runner = kind === 'runner';
  const skin = SKINS[(R(2) * SKINS.length) | 0], hair = HAIRS[(R(3) * HAIRS.length) | 0];
  const pants = runner ? '#111318' : PANTS[(R(4) * PANTS.length) | 0], shoe = runner ? ['#f4f4f4', '#ff4d2e', '#1e40af', '#22c55e'][(R(5) * 4) | 0] : ['#2b2b2b', '#5a3a22', '#f1f1f1', '#1f2937'][(R(5) * 4) | 0];
  const sh = female ? 0.175 : 0.2, hp = female ? 0.17 : 0.155, ch = female ? 0.165 : 0.18, wa = female ? 0.125 : 0.15;
  // legs (part 3 / 4) — shorts for runners show skin below the knee
  for (const [sx, part] of [[-0.092, 3], [0.092, 4]]) {
    if (runner) { P.push([limb(sx, 0.92, 0.58, 0.085, 0.078, 0.072, 0.75), pants, 0, part], [limb(sx, 0.6, 0.08, 0.066, 0.058, 0.042, 0.35), skin, 0, part]); }
    else P.push([limb(sx, 0.93, 0.08, 0.085, 0.064, 0.05, 0.5), pants, 0, part]);
    P.push([new THREE.SphereGeometry(0.06, 8, 6).scale(0.85, 0.6, 1.9).translate(sx, 0.045, 0.05), shoe, 0, part]);
  }
  // torso: hips, waist, chest, shoulders (jacket = tinted)
  const coat = !runner && R(6) < 0.3;
  P.push([lathe([[0.001, 0.86], [hp, 0.88], [hp * 1.02, 0.95], [wa, 1.06], [ch, 1.22], [sh, 1.36], [sh * 0.8, 1.42], [0.07, 1.46], [0.001, 1.47]], 14).scale(1, 1, female ? 0.66 : 0.62), '#ffffff', 1, 0]);
  if (coat) P.push([lathe([[0.001, 0.55], [hp * 1.25, 0.55], [hp * 1.12, 0.75], [hp * 1.02, 0.9], [0.001, 0.9]], 14).scale(1, 1, 0.7), '#ffffff', 1, 0]);
  if (female && !coat && !runner && R(7) < 0.3) P.push([lathe([[0.001, 0.5], [0.2, 0.52], [0.16, 0.92], [0.001, 0.93]], 14).scale(1, 1, 0.72), PANTS[(R(8) * 3) | 0], 0, 0]); // skirt
  if (runner) P.push([BOX(0.22, 0.16, 0.01, 0, 1.2, 0.118), '#ffffff', 0, 0], [BOX(0.12, 0.03, 0.011, 0, 1.2, 0.124), '#111827', 0, 0]); // bib
  // arms (part 1 left / 2 right): upper arm, forearm, hand
  const pr = runner ? 0 : (R(9) * 20) | 0; const pose = pr <= 10 ? 0 : pr <= 13 ? 5 : pr <= 15 ? 6 : pr === 16 ? 7 : pr <= 18 ? 8 : 9; // phone 15 %, flag 10 %, umbrella 5 %, pockets 10 %, handbag 5 %
  const sleeve = runner ? skin : '#ffffff', tint = runner ? 0 : 1;
  for (const [sx, part] of [[-1, 1], [1, 2]]) {
    const x = sx * (sh + 0.035);
    if (pose === 5 && sx > 0) { // right arm raised forward holding a phone (static)
      P.push([limb(0, 0.3, 0, 0.05, 0.045, 0.04, 0.15).rotateX(-1.25).translate(x, 1.38, 0), sleeve, tint, 0], [limb(0, 0.28, 0, 0.042, 0.038, 0.032, 0.14).rotateX(-1.9).translate(x, 1.47, 0.28), sleeve, tint, 0],
        [new THREE.SphereGeometry(0.042, 8, 6).translate(x, 1.57, 0.5), skin, 0, 0], [BOX(0.075, 0.15, 0.012, x, 1.62, 0.52), '#0f172a', 0, 0]); continue; }
    if ((pose === 6 || pose === 7) && sx < 0) { // left arm raised holding a flag / umbrella (static)
      P.push([limb(0, 0.3, 0, 0.05, 0.045, 0.04, 0.15).rotateZ(-0.35).translate(x, 1.38 - 0.28, 0.02), sleeve, tint, 0], [limb(0, 0.27, 0, 0.042, 0.038, 0.032, 0.14).rotateX(-0.6).translate(x - 0.02, 1.16, 0.05), sleeve, tint, 0],
        [new THREE.SphereGeometry(0.042, 8, 6).translate(x - 0.02, 1.38, 0.2), skin, 0, 0]);
      if (pose === 6) { P.push([CYL(0.008, 0.008, 0.75, x - 0.02, 1.68, 0.2, 5), '#d6d3d1', 0, 0]); const f = new THREE.PlaneGeometry(0.34, 0.24).translate(x + 0.15, 1.92, 0.2); P.push([f, '#ba0c2f', 0, 0], [BOX(0.34, 0.05, 0.003, x + 0.15, 1.92, 0.201), '#ffffff', 0, 0], [BOX(0.05, 0.24, 0.003, x + 0.08, 1.92, 0.201), '#ffffff', 0, 0], [BOX(0.34, 0.025, 0.004, x + 0.15, 1.92, 0.203), '#00205b', 0, 0], [BOX(0.025, 0.24, 0.004, x + 0.08, 1.92, 0.203), '#00205b', 0, 0]); }
      else { P.push([CYL(0.01, 0.01, 0.85, x - 0.02, 1.72, 0.2, 5), '#333', 0, 0], [new THREE.ConeGeometry(0.55, 0.28, 12, 1, true).translate(x - 0.02, 2.06, 0.2), ['#b91c1c', '#1e3a8a', '#f59e0b', '#16a34a', '#111827'][(R(10) * 5) | 0], 0, 0]); }
      continue; }
    const pocket = pose === 8;
    P.push([limb(x, 1.42, 1.13, 0.052, 0.047, 0.042, 1.28).rotateZ(pocket ? sx * 0.08 : 0), sleeve, tint, part], [limb(x + sx * 0.01, 1.14, 0.88, 0.043, 0.038, 0.032, 1.0), sleeve, tint, part]);
    if (!pocket) P.push([new THREE.SphereGeometry(0.042, 8, 6).scale(0.8, 1.2, 0.6).translate(x + sx * 0.012, 0.84, 0.01), skin, 0, part]);
    if (pose === 9 && sx > 0) P.push([BOX(0.24, 0.18, 0.09, x + 0.04, 0.82, 0.02), ['#7c2d12', '#111827', '#9f1239'][(R(11) * 3) | 0], 0, part], [new THREE.TorusGeometry(0.07, 0.008, 4, 10, Math.PI).translate(x + 0.04, 0.91, 0.02), '#3a2a1a', 0, part]);
  }
  // neck, head, nose, ears, hair / hat
  P.push([CYL(0.045, 0.05, 0.09, 0, 1.49, 0, 8), skin, 0, 0], [new THREE.SphereGeometry(0.103, 14, 11).scale(0.88, 1.08, 0.98).translate(0, 1.61, 0.005), skin, 0, 0],
    [new THREE.ConeGeometry(0.016, 0.04, 5).rotateX(Math.PI / 2).translate(0, 1.6, 0.105), skin, 0, 0], [new THREE.SphereGeometry(0.02, 5, 4).scale(0.5, 1, 1).translate(-0.091, 1.61, 0), skin, 0, 0], [new THREE.SphereGeometry(0.02, 5, 4).scale(0.5, 1, 1).translate(0.091, 1.61, 0), skin, 0, 0]);
  const hat = R(12); const hcol = ['#111827', '#b91c1c', '#1e3a8a', '#f5f5f4', '#ca8a04', '#065f46'][(R(13) * 6) | 0];
  if (hat < 0.18 && !runner) P.push([new THREE.SphereGeometry(0.112, 12, 8, 0, 6.283, 0, 1.45).scale(0.95, 1.12, 1.02).translate(0, 1.625, -0.003), hcol, 0, 0], [CYL(0.11, 0.112, 0.03, 0, 1.63, 0, 12), hcol, 0, 0]); // beanie
  else if (hat < 0.3) { P.push([new THREE.SphereGeometry(0.11, 12, 8, 0, 6.283, 0, 1.3).scale(0.95, 0.95, 1.02).translate(0, 1.64, -0.004), hcol, 0, 0], [new THREE.CylinderGeometry(0.075, 0.075, 0.01, 10, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 1.4).translate(0, 1.645, 0.09), hcol, 0, 0]); } // cap
  else {
    P.push([new THREE.SphereGeometry(0.11, 12, 8, 0, 6.283, 0, female ? 1.75 : 1.32).scale(0.94, 1.08, 1.03).translate(0, 1.625, -0.012), hair, 0, 0]);
    if (female) { if (R(14) < 0.5) P.push([new THREE.CapsuleGeometry(0.06, 0.2, 3, 8).translate(0, 1.5, -0.1), hair, 0, 0]); else P.push([new THREE.SphereGeometry(0.05, 8, 6).translate(0, 1.63, -0.13), hair, 0, 0], [new THREE.CapsuleGeometry(0.035, 0.16, 2, 6).translate(0, 1.52, -0.15), hair, 0, 0]); }
  }
  if (kind === 'vol') P.push([lathe([[0.001, 0.98], [wa * 1.12, 1.0], [ch * 1.08, 1.22], [sh * 0.98, 1.36], [0.001, 1.37]], 14).scale(1, 1, 0.7), '#d9ff3a', 0, 0], [BOX(0.3, 0.025, 0.005, 0, 1.12, 0.12), '#e5e7eb', 0, 0]);
  // accessories
  if (!runner && R(15) < 0.25) P.push([BOX(0.26, 0.32, 0.13, 0, 1.17, -0.14), ['#111827', '#1e3a8a', '#7f1d1d', '#365314', '#525252'][(R(16) * 5) | 0], 0, 0]); // backpack
  if (!runner && R(17) < 0.25) P.push([new THREE.TorusGeometry(0.075, 0.03, 6, 14).rotateX(Math.PI / 2).translate(0, 1.45, 0), ['#b91c1c', '#f5f5f4', '#1e3a8a', '#ca8a04', '#0f766e'][(R(18) * 5) | 0], 0, 0], [BOX(0.07, 0.22, 0.025, 0.04, 1.3, 0.11), '#b91c1c', 0, 0]); // scarf
  return partGeo(P);
}
class PeopleCrowd { // N near-detail variants + one shared cheap far LOD
  constructor(kind, nVar, nearD, farD) { this.v = Array.from({ length: nVar }, (_, k) => new Inst(personVariant(k + (kind === 'vol' ? 100 : 0), kind), peopleMaterial(false), { near: nearD, farD: nearD, chunk: 500 }));
    this.far = new Inst(personGeo(true, kind), peopleMaterial(false), { near: farD, farD, minD: nearD, chunk: 500 }); this.items = 0;
    if (kind === 'vol') for (const inst of this.v) inst.vest = true; }
  add(x, y, z, yaw, s, color, sy) { if (onCarriageway(x, -z, 0.35)) { this.rejected = (this.rejected || 0) + 1; return; } const k = Math.floor(hash(x * 12.93 + z * 7.31) * this.v.length); this.v[k].add(x, y, z, yaw, s, color, sy); this.far.add(x, y, z, yaw, s, color, sy); this.items++; }
  build() { for (const i of this.v) i.build(); this.far.build(); return this.items; }
}


// ================================================================ FLØIBANEN (track from OSM, two counter-running cars, stations, clear marker)
const floi = { pts: [], cum: [], cars: [] };
function buildFloibanen() {
  const F = (D.spec && D.spec.funicular) || []; if (F.length < 2) return 0;
  // densify every 2 m; height = smooth line between OSM samples but never below terrain + 0.5 (tunnel/cut at the bottom kept just above ground)
  const P = [];
  for (let k = 1; k < F.length; k++) { const a = F[k - 1], b = F[k]; const L = Math.hypot(b[0] - a[0], b[1] - a[1]); const n = Math.max(1, Math.ceil(L / 2));
    for (let q = (k === 1 ? 0 : 1); q <= n; q++) { const t = q / n; const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t; P.push([x, y, hMesh(x, y)]); } }
  // order bottom -> top
  if (P[0][2] > P[P.length - 1][2]) P.reverse();
  // monotone, smoothed gradient (a funicular climbs steadily)
  const hs = P.map((p) => p[2]); for (let i = 1; i < hs.length; i++) hs[i] = Math.max(hs[i], hs[i - 1]);
  const sm = hs.map((_, i) => { let s = 0, c = 0; for (let j = Math.max(0, i - 6); j <= Math.min(hs.length - 1, i + 6); j++) { s += hs[j]; c++; } return s / c; });
  P.forEach((p, i) => { p[2] = Math.max(sm[i], hMesh(p[0], p[1])) + 0.5; });
  floi.pts = P.map(([x, y, h]) => new THREE.Vector3(x, h, -y)); floi.cum = [0]; for (let i = 1; i < floi.pts.length; i++) floi.cum.push(floi.cum[i - 1] + floi.pts[i].distanceTo(floi.pts[i - 1]));
  const T = floi.cum[floi.cum.length - 1];
  // track bed, sleepers and rails
  const bed = new GeoBucket(), rail = new GeoBucket();
  for (let i = 1; i < floi.pts.length; i++) {
    const a = floi.pts[i - 1], b = floi.pts[i]; const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1; const nx = -dz / L, nz = dx / L;
    const q = (p, o, y) => [p.x + nx * o, p.y + y, p.z + nz * o];
    bed.quad(q(a, -1.6, 0), q(b, -1.6, 0), q(b, 1.6, 0), q(a, 1.6, 0), [0, 0], [1, 0], [1, 1], [0, 1], LIN('#6b6258'));
    for (const s2 of [-1.6, 1.6]) bed.quad(q(a, s2, 0), q(b, s2, 0), q(b, s2, -1.2), q(a, s2, -1.2), [0, 0], [1, 0], [1, 1], [0, 1], LIN('#7a7268'));
    if (i % 1 === 0) { const m = a.clone().lerp(b, 0.5); boxInto(bed, m.x, m.z, 2.4, 0.25, m.y + 0.02, m.y + 0.14, Math.atan2(-dz, dx) + Math.PI / 2, LIN('#4a3828')); }
    const mid = Math.abs(floi.cum[i] - floi.cum[floi.cum.length - 1] / 2) < 70; const offs = mid ? [-2.7, -1.7, 1.7, 2.7] : [-0.5, 0.5];
    if (mid) for (const s2 of [-3.8, 3.8]) bed.quad(q(a, s2 * 0.2, 0.01), q(b, s2 * 0.2, 0.01), q(b, s2, 0.01), q(a, s2, 0.01), [0, 0], [1, 0], [1, 1], [0, 1], LIN('#6b6258'));
    for (const o of offs) { rail.quad(q(a, o - 0.04, 0.2), q(b, o - 0.04, 0.2), q(b, o + 0.04, 0.2), q(a, o + 0.04, 0.2), [0, 0], [1, 0], [1, 1], [0, 1], LIN('#cfd4d8')); rail.quad(q(a, o, 0.08), q(b, o, 0.08), q(b, o, 0.2), q(a, o, 0.2), [0, 0], [1, 0], [1, 1], [0, 1], LIN('#6b7075')); }
  }
  bed.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide }));
  rail.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.8, side: THREE.DoubleSide }));
  // two cars on the track (stepped car body, big windows)
  const carMats = [new THREE.MeshStandardMaterial({ color: 0xc8102e, roughness: 0.3, metalness: 0.25, emissive: 0x300008 }), new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.3, metalness: 0.25, emissive: 0x060c30 })];
  const glass = new THREE.MeshStandardMaterial({ color: 0x1c2a36, roughness: 0.05, metalness: 0.6 });
  const white = new THREE.MeshStandardMaterial({ color: 0xf5f5f4, roughness: 0.5 });
  for (let c = 0; c < 2; c++) {
    const g = new THREE.Group(); const carMat = carMats[c]; const TL = 50, NC = 8, CL = TL / NC;
    for (let k = 0; k < NC; k++) { // eight compartments ≈ 50 m train
      const x = -TL / 2 + CL * (k + 0.5);
      const seg = new THREE.Mesh(new THREE.BoxGeometry(CL - 0.15, 2.9, 2.7), carMat); seg.position.set(x, 1.85, 0); g.add(seg);
      const win = new THREE.Mesh(new THREE.BoxGeometry(CL - 1.0, 1.3, 2.76), glass); win.position.set(x, 2.35, 0); g.add(win);
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.9, 2.0, 2.78), white); door.position.set(x - CL / 2 + 0.7, 1.5, 0); g.add(door);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(TL, 0.25, 2.9), white); roof.position.y = 3.42; g.add(roof);
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(TL - 0.4, 0.4, 2.4), new THREE.MeshStandardMaterial({ color: 0x222222 })); skirt.position.y = 0.4; g.add(skirt);
    for (const zx of [-TL / 2, TL / 2]) { const cab = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.2, 2.6), glass); cab.position.set(zx, 2.1, 0); g.add(cab); }
    const t = textTex(1024, 96, '#ffffff', [['FLØIBANEN', 64, 50, c ? '#1d4ed8' : '#c8102e', 900]]);
    for (const z of [1.47, -1.47]) { const sign = new THREE.Mesh(new THREE.PlaneGeometry(14, 1.1), new THREE.MeshStandardMaterial({ map: t, side: THREE.DoubleSide })); sign.position.set(0, 3.0, z); g.add(sign); }
    g.userData.lift = 0.3;
    g.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } }); scene.add(g); floi.cars.push(g);
  }
  // stations: lower (Vetrlidsallmenningen) and upper (Fløyen)
  const station = (p, dirP, name, top) => {
    const g = new THREE.Group(); g.position.copy(p); g.position.y -= 0.6; g.rotation.y = Math.atan2(-(dirP.z - p.z), dirP.x - p.x); scene.add(g);
    const wall = new THREE.MeshStandardMaterial({ color: top ? 0xe7e2d8 : 0xd9d2c4, roughness: 0.8 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(18, 7, 11), wall); body.position.set(top ? 6 : -6, 3.5, 0); g.add(body);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(19, 0.5, 12), new THREE.MeshStandardMaterial({ color: 0x3b3f45 })); roof.position.set(top ? 6 : -6, 7.2, 0); g.add(roof);
    const t = textTex(1024, 160, '#c8102e', [[name, 80, 80, '#ffffff', 900]]);
    for (const z of [5.56, -5.56]) { const pl = new THREE.Mesh(new THREE.PlaneGeometry(14, 2.2), new THREE.MeshStandardMaterial({ map: t, side: THREE.DoubleSide })); pl.position.set(top ? 6 : -6, 5.6, z); g.add(pl); }
    g.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
  };
  const n = floi.pts.length; station(floi.pts[0], floi.pts[Math.min(n - 1, 6)], 'FLØIBANEN', false); station(floi.pts[n - 1], floi.pts[Math.max(0, n - 7)], 'FLØYEN 320 MOH', true);
  // clear marker: red glowing outline along the whole line (visible from far away) + tall pins at both stations
  const outline = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(floi.pts.map((p) => p.clone().add(new THREE.Vector3(0, 0.25, 0)))), Math.min(400, n), 0.7, 8, false), new THREE.MeshBasicMaterial({ color: 0xff2d55, transparent: true, opacity: 0.6, toneMapped: false, depthWrite: false }));
  outline.renderOrder = 6; scene.add(outline); floiOutline = outline;
  for (const p of [floi.pts[0], floi.pts[n - 1]]) { const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 120, 16, 1, true), new THREE.MeshBasicMaterial({ color: 0xff2d55, transparent: true, opacity: 0.3, depthWrite: false, toneMapped: false, side: THREE.DoubleSide })); pin.position.set(p.x, p.y + 60, p.z); scene.add(pin); }
  const mid = floi.pts[(n / 2) | 0];
  addLabel('🚡 FLØIBANEN<br><span style="font-weight:600;font-size:12px">' + Math.round(T) + ' m bane · Torget → Fløyen</span>', mid.x, mid.y + 40, mid.z, 'floi');
  addLabel('Fløibanen nedre stasjon', floi.pts[0].x, floi.pts[0].y + 22, floi.pts[0].z, 'floi2');
  addLabel('Fløyen stasjon · 320 moh', floi.pts[n - 1].x, floi.pts[n - 1].y + 22, floi.pts[n - 1].z, 'floi2');
  return T;
}
let floiOutline = null;
function nearFunicular(x, y, r) { const F = (D.spec && D.spec.funicular) || []; for (let k = 1; k < F.length; k++) { const ax = F[k - 1][0], ay = F[k - 1][1], bx = F[k][0], by = F[k][1]; const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)); if (Math.hypot(ax + dx * t - x, ay + dy * t - y) < r) return true; } return false; }
function updateFloibanen(t) {
  if (floi.pts.length < 2) return; const T = floi.cum[floi.cum.length - 1];
  const cycle = 2 * T / 6 + 30; const ph = ((t % cycle) / cycle); const s = ph < 0.5 ? ph * 2 : 2 - ph * 2; // up then down, 6 m/s
  [s, 1 - s].forEach((u, k) => {
    const d = 25 + u * (T - 50); let i = 1; while (i < floi.cum.length - 1 && floi.cum[i] < d) i++; const a = floi.pts[i - 1], b = floi.pts[i]; const f = (d - floi.cum[i - 1]) / ((floi.cum[i] - floi.cum[i - 1]) || 1);
    const car = floi.cars[k]; car.position.copy(a).lerp(b, f);
    const Lh = Math.hypot(b.x - a.x, b.z - a.z) || 1; const lat = (k ? -2.2 : 2.2) * Math.max(0, 1 - Math.max(0, Math.abs(d - T / 2) - 40) / 30); // passing loop at the middle
    car.position.x += -(b.z - a.z) / Lh * lat; car.position.z += (b.x - a.x) / Lh * lat; car.position.y += 0.3;
    car.rotation.set(0, Math.atan2(-(b.z - a.z), b.x - a.x), 0); car.rotateZ(Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z)));
  });
}


// ================================================================ CEMETERIES: grave rows, stones, paths, hedges, trees
function buildCemeteries() {
  const polys = LAY.cemetery || []; if (!polys.length) return 0;
  const stoneGeos = [
    partGeo([[BOX(0.55, 0.75, 0.12, 0, 0.375, 0), '#ffffff', 1, 0]]),                                                              // upright slab
    partGeo([[BOX(0.6, 0.6, 0.14, 0, 0.3, 0), '#ffffff', 1, 0], [new THREE.CylinderGeometry(0.3, 0.3, 0.14, 14, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(Math.PI / 2).translate(0, 0.6, 0), '#ffffff', 1, 0]]), // rounded top
    partGeo([[BOX(0.1, 0.95, 0.1, 0, 0.475, 0), '#ffffff', 1, 0], [BOX(0.45, 0.1, 0.1, 0, 0.7, 0), '#ffffff', 1, 0], [BOX(0.4, 0.12, 0.3, 0, 0.06, 0), '#ffffff', 1, 0]]), // cross
    partGeo([[BOX(0.7, 0.18, 0.5, 0, 0.09, 0).rotateX(-0.25), '#ffffff', 1, 0]]),                                                  // low tilted plate
    partGeo([[BOX(0.45, 1.15, 0.45, 0, 0.575, 0), '#ffffff', 1, 0], [new THREE.ConeGeometry(0.34, 0.4, 4).rotateY(Math.PI / 4).translate(0, 1.35, 0), '#ffffff', 1, 0]]), // obelisk/old monument
  ];
  const flowers = partGeo([[new THREE.IcosahedronGeometry(0.16, 0).scale(1.6, 0.5, 1).translate(0, 0.08, 0.35), '#ffffff', 1, 0]]);
  const hedge = partGeo([[BOX(1, 1.1, 0.7, 0, 0.55, 0), '#ffffff', 1, 0]]);
  const tree = partGeo([[CYL(0.15, 0.25, 3.5, 0, 1.75, 0, 7), '#4a3626', 0, 0], [jitter(new THREE.IcosahedronGeometry(2.4, 1).scale(1, 1.15, 1).translate(0, 5.2, 0), 0.6, 7), '#ffffff', 1, 0]]);
  const yew = partGeo([[new THREE.ConeGeometry(0.7, 3.2, 10).translate(0, 1.6, 0), '#ffffff', 1, 0]]);
  const mat = tintMaterial({ roughness: 0.85 });
  const S = stoneGeos.map((g) => new Inst(g, mat, { near: 1100, farD: 1100, chunk: 200 })), FL = new Inst(flowers, mat, { near: 700, farD: 700, chunk: 200 });
  const HD = new Inst(hedge, mat, { near: 1600, farD: 1600, chunk: 200 }), TR = new Inst(tree, mat, { near: 2600, farD: 2600, chunk: 300, shadow: true }), YW = new Inst(yew, mat, { near: 1600, farD: 1600, chunk: 200 });
  const STONE = ['#8a8a86', '#5e5d5a', '#2b2b2c', '#a8a49a', '#6f665c', '#c9c4b8', '#3f4246', '#7b6f63'], FLC = ['#e11d48', '#f59e0b', '#a855f7', '#f8fafc', '#16a34a', '#ef4444'];
  const PATHC = new GeoBucket(); let nStones = 0;
  for (const rings of polys) {
    const ring = []; for (let k = 0; k < rings[0].length; k += 2) ring.push(new THREE.Vector2(rings[0][k], rings[0][k + 1]));
    if (ring.length < 3) continue; let area = Math.abs(THREE.ShapeUtils.area(ring)); if (area < 300) continue;
    let cx = 0, cy = 0; for (const v of ring) { cx += v.x; cy += v.y; } cx /= ring.length; cy /= ring.length; if (!inGrid(cx, cy)) continue;
    const R = minRect(ring); if (!R) continue; const { ux, uy } = R; const ang = Math.atan2(uy, ux);
    const inside = (x, y, pad) => pip(x, y, ring) && pip(x + pad, y, ring) && pip(x - pad, y, ring) && pip(x, y + pad, ring) && pip(x, y - pad, ring);
    const W = (u, v) => [u * ux - v * uy, u * uy + v * ux];
    // block layout: blocks of 10 rows separated by 3 m gravel paths, main cross path through the middle
    const um = (R.u0 + R.u1) / 2, vm = (R.v0 + R.v1) / 2;
    for (let v = R.v0 + 2; v < R.v1 - 1.5; v += 2.4) {
      const rowInBlock = Math.round((v - R.v0) / 2.4) % 11; const pathRow = rowInBlock === 10;
      for (let u = R.u0 + 2; u < R.u1 - 1.5; u += pathRow ? 1.0 : 1.35) {
        const [x, y] = W(u, v); if (!inside(x, y, 1.2) || inBuilding(x, y, 0.5) || onCarriageway(x, y, 1)) continue;
        const h = hMesh(x, y); if (h < 0.6) continue;
        if (pathRow || Math.abs(u - um) < 1.6) { // gravel path tile
          const a = W(u - 0.7, v - 1.5), b = W(u + 0.7, v - 1.5), c = W(u + 0.7, v + 1.5), d = W(u - 0.7, v + 1.5);
          if (pathRow) PATHC.quad([a[0], h + 0.06, -a[1]], [b[0], h + 0.06, -b[1]], [c[0], h + 0.06, -c[1]], [d[0], h + 0.06, -d[1]], [0, 0], [1, 0], [1, 1], [0, 1], LIN('#b5a88c'));
          else { const e = W(u - 1.6, v - 1.2), f = W(u + 1.6, v - 1.2), g2 = W(u + 1.6, v + 1.2), k2 = W(u - 1.6, v + 1.2); PATHC.quad([e[0], h + 0.06, -e[1]], [f[0], h + 0.06, -f[1]], [g2[0], h + 0.06, -g2[1]], [k2[0], h + 0.06, -k2[1]], [0, 0], [1, 0], [1, 1], [0, 1], LIN('#b5a88c')); }
          if (pathRow && hash(x * 3 + y) < 0.06) TR.add(x, h, -y, hash(x) * 6.28, 0.8 + hash(y) * 0.4, ['#4f7a33', '#5f8a3a', '#3f6b2f'][(hash(x + y) * 3) | 0]);
          continue;
        }
        if (Math.abs(u - um) < 2.6 && hash(x + y * 7) < 0.25) { YW.add(x, h, -y, 0, 0.8 + hash(x) * 0.4, '#2f4f2a'); continue; } // yews along the main path
        if (rowInBlock === 0 && hash(u * 1.7 + v) < 0.9) { HD.add(x, h, -y, -ang, 1.35, '#3d5a2c'); continue; }        // hedge line at the block edge
        const t = hash(x * 12.9 + y * 4.1); const kind = t < 0.38 ? 0 : t < 0.62 ? 1 : t < 0.72 ? 2 : t < 0.93 ? 3 : 4;
        const yaw = -ang + Math.PI / 2 + (hash(x + 9) - 0.5) * 0.06;
        S[kind].add(x, h - 0.02, -y, yaw, 0.85 + hash(y * 3) * 0.35, STONE[(hash(x * 5 + y) * STONE.length) | 0]); nStones++;
        if (hash(x + y * 3) < 0.45) FL.add(x, h, -y, yaw, 1, FLC[(hash(y + x) * FLC.length) | 0]);
      }
    }
    // a few big trees inside, birches/linden along the perimeter
    for (let k = 0; k < ring.length; k++) { const a = ring[k], c = ring[(k + 1) % ring.length]; const L = a.distanceTo(c); for (let s2 = 4; s2 < L; s2 += 14) { const x = a.x + (c.x - a.x) * s2 / L, y = a.y + (c.y - a.y) * s2 / L; const ix = x + (cx - x) * 0.04, iy = y + (cy - y) * 0.04; if (inside(ix, iy, 0.5) && !inBuilding(ix, iy, 1) && !onCarriageway(ix, iy, 1.5)) TR.add(ix, hMesh(ix, iy), -iy, hash(x) * 6.28, 0.9 + hash(y) * 0.5, ['#4f7a33', '#5f8a3a', '#6b8f3e'][(hash(x * y) * 3) | 0]); } }
  }
  for (const i of [...S, FL, HD, TR, YW]) i.build();
  if (PATHC.p.length) { const m = PATHC.mesh(new THREE.MeshStandardMaterial({ vertexColors: true, map: texGravel(), roughness: 0.95 })); m.castShadow = false; }
  return nStones;
}


// ================================================================ TRAINS on the railway into Bergen station
const railTrains = [];
function buildRailTrains() {
  const lines = (LAY.rail || []).map((it) => { const r = it[0]; const P = []; for (let k = 0; k < r.length; k += 2) P.push([r[k], r[k + 1]]); return P; })
    .filter((P) => P.length > 1).map((P) => { const cum = [0]; for (let k = 1; k < P.length; k++) cum.push(cum[k - 1] + Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1])); return { P, cum, L: cum[cum.length - 1] }; })
    .filter((l) => l.L > 350 && l.P.every(([x, y]) => inGrid(x, y))).sort((a, b) => b.L - a.L).slice(0, 7);
  const carGeo = (col, stripe, loco) => partGeo([[BOX(loco ? 18 : 24, 3.2, 3.1, 0, 2.3, 0), col, 0, 0], [BOX(loco ? 18 : 24, 0.5, 3.12, 0, 2.6, 0), stripe, 0, 0],
    [BOX(loco ? 12 : 22, 0.9, 3.14, 0, 3.0, 0), '#1c2a36', 0, 0], [BOX(loco ? 18 : 24, 0.25, 2.9, 0, 4.0, 0), '#9ca3af', 0, 0], [BOX(loco ? 17 : 23, 0.6, 2.6, 0, 0.55, 0), '#1f2937', 0, 0],
    ...(loco ? [[new THREE.BoxGeometry(1.2, 2.6, 3.0).rotateZ(0.35).translate(9.2, 2.3, 0), '#1c2a36', 0, 0]] : [])]);
  const kinds = [ // Vy red local/regional trains, a grey long-distance train, a freight train
    { cars: 4, col: '#c8102e', stripe: '#f5f5f4', speed: 14 }, { cars: 3, col: '#c8102e', stripe: '#f5f5f4', speed: 12 }, { cars: 6, col: '#6b7280', stripe: '#c8102e', speed: 16 }, { cars: 8, col: '#3f6b2f', stripe: '#a16207', speed: 9, freight: true },
  ];
  lines.forEach((ln, i) => {
    const kd = kinds[i % kinds.length]; const g = new THREE.Group(); const cars = [];
    for (let c = 0; c < kd.cars; c++) { const loco = c === 0 || (!kd.freight && c === kd.cars - 1); const geo = kd.freight && !loco ? partGeo([[BOX(16, 2.8, 2.9, 0, 2.1, 0), ['#7c2d12', '#1e3a8a', '#374151', '#a16207'][c % 4], 0, 0], [BOX(15, 0.6, 2.5, 0, 0.5, 0), '#1f2937', 0, 0]]) : carGeo(kd.col, kd.stripe, loco);
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.3 })); m.castShadow = true; m.receiveShadow = true; g.add(m); cars.push({ m, len: kd.freight && !loco ? 16.5 : loco ? 18.5 : 24.5 }); }
    scene.add(g); railTrains.push({ ln, cars, speed: kd.speed, t: hash(i + 3) * ln.L * 2, wait: 0 });
  });
  return railTrains.length;
}
function railPos(ln, d) { d = Math.max(0, Math.min(ln.L, d)); let k = 1; while (k < ln.cum.length - 1 && ln.cum[k] < d) k++; const a = ln.P[k - 1], b = ln.P[k]; const f = (d - ln.cum[k - 1]) / ((ln.cum[k] - ln.cum[k - 1]) || 1); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, Math.atan2(b[1] - a[1], b[0] - a[0])]; }
function updateRailTrains(dt) {
  for (const tr of railTrains) {
    const { ln } = tr; const total = tr.cars.reduce((s, c) => s + c.len, 0); const run = ln.L - total;
    tr.t = (tr.t + tr.speed * dt) % (run * 2 + 80); let d = tr.t, dir = 1; if (d > run + 40) { d = run * 2 + 80 - d; dir = -1; } d = Math.max(0, Math.min(run, d - 20)); // pause ~3 s at each end
    let off = d + total; for (const c of tr.cars) { const mid = off - c.len / 2; const [x, y, a] = railPos(ln, mid); c.m.position.set(x, hMesh(x, y) + 0.25, -y); c.m.rotation.y = a; off -= c.len; }
  }
}


// ---- AdO arena: modern swimming hall (110 x 41 m) — glass ground floor, dark cladding with vertical fins, big sign
const ADO_C = [816, -1348];
function buildAdO(outer, base) {
  const R = minRect(outer); if (!R) return false; const H = 18; const ang = -Math.atan2(R.uy, R.ux);
  const P = (u, v, y) => [u * R.ux - v * R.uy, y, -(u * R.uy + v * R.ux)];
  const G = lmB('adoGlass'), C = lmB('adoClad');
  for (const vv of [R.v0, R.v1]) { G.quad(P(R.u0, vv, base - 1), P(R.u1, vv, base - 1), P(R.u1, vv, base + 6), P(R.u0, vv, base + 6), [R.u0 / 3, 0], [R.u1 / 3, 0], [R.u1 / 3, 1], [R.u0 / 3, 1], [1, 1, 1]);
    C.quad(P(R.u0, vv, base + 6), P(R.u1, vv, base + 6), P(R.u1, vv, base + H), P(R.u0, vv, base + H), [R.u0 / 1.2, 0], [R.u1 / 1.2, 0], [R.u1 / 1.2, 1], [R.u0 / 1.2, 1], [1, 1, 1]); }
  for (const uu of [R.u0, R.u1]) { G.quad(P(uu, R.v0, base - 1), P(uu, R.v1, base - 1), P(uu, R.v1, base + 6), P(uu, R.v0, base + 6), [R.v0 / 3, 0], [R.v1 / 3, 0], [R.v1 / 3, 1], [R.v0 / 3, 1], [1, 1, 1]);
    C.quad(P(uu, R.v0, base + 6), P(uu, R.v1, base + 6), P(uu, R.v1, base + H), P(uu, R.v0, base + H), [R.v0 / 1.2, 0], [R.v1 / 1.2, 0], [R.v1 / 1.2, 1], [R.v0 / 1.2, 1], [1, 1, 1]); }
  const cu = (R.u0 + R.u1) / 2, cv = (R.v0 + R.v1) / 2; const cx = cu * R.ux - cv * R.uy, cy = cu * R.uy + cv * R.ux;
  boxInto(lmB('dark'), cx, -cy, R.u1 - R.u0 + 1.5, R.v1 - R.v0 + 1.5, base + H, base + H + 0.8, ang, LIN('#2a2d31'));                       // roof edge
  boxInto(lmB('dark'), cx, -cy, R.u1 - R.u0 - 6, R.v1 - R.v0 - 6, base + H + 0.8, base + H + 2.2, ang, LIN('#9aa0a6'));                   // roof plant
  boxInto(lmB('dark'), cx, -cy, R.u1 - R.u0 + 3, R.v1 - R.v0 + 3, base + 6, base + 6.5, ang, LIN('#d6d3d1'));                             // canopy band over the glass
  // sign on both long sides
  const t = textTex(1024, 192, '#0b1220', [['AdO arena', 120, 100, '#ffffff', 800]]);
  for (const [vv, s2] of [[R.v0, -1], [R.v1, 1]]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(26, 4.8), new THREE.MeshStandardMaterial({ map: t, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.5, side: THREE.DoubleSide }));
    const [x, y, z] = P(cu, vv + s2 * 0.15, base + 12); m.position.set(x, y, z); m.rotation.y = Math.atan2(-s2 * R.uy, -s2 * R.ux) + Math.PI / 2 * 0 + (s2 > 0 ? Math.PI : 0) - Math.PI / 2; scene.add(m); }
  return true;
}
function adoTextures() {
  const glass = canvasTex(128, 256, (g) => { const gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, '#8fb3c9'); gr.addColorStop(0.5, '#3f6178'); gr.addColorStop(1, '#2b4152'); g.fillStyle = gr; g.fillRect(0, 0, 128, 256);
    g.fillStyle = 'rgba(120,200,230,0.35)'; g.fillRect(0, 150, 128, 106); g.fillStyle = '#1f2328'; g.fillRect(0, 0, 5, 256); g.fillRect(123, 0, 5, 256); g.fillRect(0, 0, 128, 8); g.fillStyle = 'rgba(255,255,255,0.15)'; g.beginPath(); g.moveTo(10, 0); g.lineTo(60, 0); g.lineTo(0, 120); g.fill(); }, true, false);
  const clad = canvasTex(64, 256, (g) => { g.fillStyle = '#3b3f45'; g.fillRect(0, 0, 64, 256); g.fillStyle = '#c9c4b8'; g.fillRect(26, 0, 12, 256); g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(38, 0, 3, 256); speckle(g, 64, 256, 300, ['#000', '#fff'], 0.03, 0.08); }, true, false);
  return { glass, clad };
}


// ---- football: goals on every pitch, players + ball + referee on pitches near the course
function buildFootball() {
  const goal = partGeo([[CYL(0.06, 0.06, 2.44, -3.66, 1.22, 0, 6), '#ffffff'], [CYL(0.06, 0.06, 2.44, 3.66, 1.22, 0, 6), '#ffffff'], [new THREE.CylinderGeometry(0.06, 0.06, 7.32, 6).rotateZ(Math.PI / 2).translate(0, 2.44, 0), '#ffffff'],
    [new THREE.PlaneGeometry(7.32, 2.44).translate(0, 1.22, -1.6), '#e5e7eb'], [new THREE.PlaneGeometry(7.32, 1.7).rotateX(Math.PI / 2 - 0.35).translate(0, 2.1, -0.8), '#e5e7eb']]);
  const GI = new Inst(goal, tintMaterial({ roughness: 0.5, side: THREE.DoubleSide, transparent: true, opacity: 0.92 }), { near: 2500, farD: 2500, chunk: 300 });
  const teams = [['#c8102e', '#f5f5f4'], ['#1d4ed8', '#111827'], ['#f59e0b', '#111827'], ['#16a34a', '#f5f5f4']];
  const players = Array.from({ length: 6 }, (_, k) => new Inst(personVariant(200 + k, 'runner'), peopleMaterial(true), { near: 900, farD: 900, chunk: 300 }));
  const ball = new Inst(partGeo([[new THREE.IcosahedronGeometry(0.11, 1).translate(0, 0.11, 0), '#ffffff']]), tintMaterial({ roughness: 0.4 }), { near: 600, farD: 600 });
  let nP = 0, nG = 0;
  // 4-4-2 formation in pitch-fraction coordinates (u from own goal 0..0.5, v -0.5..0.5)
  const F = [[0.02, 0], [0.18, -0.32], [0.16, -0.11], [0.16, 0.11], [0.18, 0.32], [0.33, -0.3], [0.31, -0.1], [0.31, 0.1], [0.33, 0.3], [0.44, -0.12], [0.45, 0.13]];
  (LAY.pitch || []).forEach((it, idx) => {
    const r = it[0]; const ring = []; for (let k = 0; k < r.length; k += 2) ring.push(new THREE.Vector2(r[k], r[k + 1])); const R = minRect(ring); if (!R) return;
    const L = R.u1 - R.u0, W = R.v1 - R.v0; if (L < 30 || W < 18 || L / W > 2.4) return;
    const um = (R.u0 + R.u1) / 2, vm = (R.v0 + R.v1) / 2; const P = (u, v) => [u * R.ux - v * R.uy, u * R.uy + v * R.ux]; const yaw = -Math.atan2(R.uy, R.ux);
    for (const [e, d] of [[R.u0 + 2.2, 1], [R.u1 - 2.2, -1]]) { const [x, y] = P(e, vm); GI.add(x, hMesh(x, y), -y, yaw + (d > 0 ? -Math.PI / 2 : Math.PI / 2), Math.min(1, W / 68)); nG++; }
    const [cx, cy] = P(um, vm); if (distRoute(cx, cy, 500)[0] > 450 || L < 60) return;   // players only on full-size pitches near the course
    const [tA, tB] = [teams[idx % 4], teams[(idx + 1) % 4]]; const l = L - 4.4, w = W - 4.4;
    const ballU = um + (hash(idx) - 0.5) * l * 0.3, ballV = vm + (hash(idx + 1) - 0.5) * w * 0.4;
    [[tA, 1, R.u0 + 2.2], [tB, -1, R.u1 - 2.2]].forEach(([tm, d, e], side) => F.forEach(([fu, fv], k) => {
      let u = e + d * fu * l, v = vm + fv * w; u += (ballU - u) * 0.15 + (hash(idx * 31 + k + side * 11) - 0.5) * 6; v += (ballV - v) * 0.12 + (hash(idx * 17 + k + side * 5) - 0.5) * 6;
      const [x, y] = P(u, v); const face = Math.atan2(-(ballV - v) * R.ux - (ballU - u) * R.uy, (ballU - u) * R.ux - (ballV - v) * R.uy);
      players[(k + side * 3) % 6].add(x, hMesh(x, y), -y, Math.atan2(ballU - u, ballV - v) * 0 + face + Math.PI / 2, 1, k === 0 ? '#22c55e' : tm[0]); nP++;
    }));
    { const [x, y] = P(ballU, ballV); ball.add(x, hMesh(x, y), -y, 0, 1, '#ffffff'); const [rx, ry] = P(ballU - 8, ballV + 6); players[0].add(rx, hMesh(rx, ry), -ry, yaw, 1, '#111111'); nP++; }
  });
  GI.build(); ball.build(); players.forEach((p) => p.build());
  return { players: nP, goals: nG };
}


// ================================================================ CONTAINER PORT (Dokkeskjærskaien / Jekteviken): stacks, cranes, straddle carriers, trucks
const portMovers = [];
function buildContainerPort() {
  const polys = (LAY.indust || []).map((it) => { const r = it[0]; const ring = []; for (let k = 0; k < r.length; k += 2) ring.push(new THREE.Vector2(r[k], r[k + 1])); return ring; })
    .filter((ring) => { let cx = 0, cy = 0; for (const v of ring) { cx += v.x; cy += v.y; } cx /= ring.length; cy /= ring.length; return cx > -900 && cx < -450 && cy > -1100 && cy < -200 && Math.abs(THREE.ShapeUtils.area(ring)) > 5000; });
  const box = new THREE.BoxGeometry(12.2, 2.6, 2.44); { const uv = box.getAttribute('uv'); for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 8, uv.getY(i)); }
  const ribs = canvasTex(64, 64, (g) => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, 64, 64); for (let x = 0; x < 64; x += 8) { g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(x, 0, 3, 64); g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(x + 3, 0, 1, 64); } g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, 0, 64, 3); g.fillRect(0, 61, 64, 3); }, true, false);
  const cont = new Inst(partGeo([[box.translate(0, 1.3, 0), '#ffffff', 1, 0]]), tintMaterial({ map: ribs, roughness: 0.6, metalness: 0.3 }), { near: 3000, farD: 3000, chunk: 250 });
  const COL = ['#1d4ed8', '#0ea5e9', '#b91c1c', '#16a34a', '#f97316', '#6b7280', '#7c2d12', '#facc15', '#f5f5f4', '#0f766e', '#9f1239', '#334155'];
  let n = 0; const aisles = [];
  for (const ring of polys) {
    const R = minRect(ring); if (!R) continue; const ang = -Math.atan2(R.uy, R.ux); const W = (u, v) => [u * R.ux - v * R.uy, u * R.uy + v * R.ux];
    const ok = (x, y) => pip(x, y, ring) && !inBuilding(x, y, 3) && !onCarriageway(x, y, 3) && hMesh(x, y) > 0.6 && !(waterPolys.length && inWater(x, y)) && distRoute(x, y, 30)[0] > 18;
    // blocks of 2 rows x N bays, separated by 9 m driving aisles
    for (let v = R.v0 + 6; v < R.v1 - 6; v += 2.6 * 6 + 9) {
      for (let row = 0; row < 6; row++) { const vv = v + row * 2.6;
        for (let u = R.u0 + 8; u < R.u1 - 8; u += 12.6) { const [x, y] = W(u, vv); if (!ok(x, y) || !ok(...W(u + 6, vv)) || !ok(...W(u - 6, vv))) continue;
          const hgt = 1 + Math.floor(hash(x * 1.3 + y) * 4); for (let k = 0; k < hgt; k++) { cont.add(x, hMesh(x, y) + 0.05 + k * 2.6, -y, ang, 1, COL[(hash(x + y * 3 + k * 7) * COL.length) | 0]); n++; } } }
      { const va = v + 6 * 2.6 + 4.5; let best = null; // longest stretch of the aisle that stays inside the yard and clear of buildings
        let st = null; for (let u = R.u0 + 6; u <= R.u1 - 6; u += 4) { const p = W(u, va); const good = pip(p[0], p[1], ring) && !inBuilding(p[0], p[1], 1.5) && !(waterPolys.length && inWater(p[0], p[1]));
          if (good && st === null) st = u; if ((!good || u + 4 > R.u1 - 6) && st !== null) { const e = good ? u : u - 4; if (e - st > 40 && (!best || e - st > best[1] - best[0])) best = [st, e]; st = null; } }
        if (best) aisles.push([W(best[0], va), W(best[1], va)]); }
    }
    // ship-to-shore cranes on the quay edge facing the water
    let craneDone = 0; for (let k = 0; k < ring.length && craneDone < 2; k++) { const p = ring[k], q = ring[(k + 1) % ring.length]; const L = p.distanceTo(q); if (L < 60) continue;
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2; const nx = (q.y - p.y) / L, ny = -(q.x - p.x) / L; const wx = mx + nx * 20, wy = my + ny * 20; if (!(waterPolys.length && inWater(wx, wy))) continue;
      for (const f of [0.35, 0.65]) { const cx = p.x + (q.x - p.x) * f - nx * 10, cy = p.y + (q.y - p.y) * f - ny * 10; buildCrane(cx, cy, Math.atan2(ny, nx)); craneDone++; } }
  }
  cont.build();
  // movers: straddle carriers and trucks with container trailers driving along the aisles
  const strad = partGeo([...[[-2, -1.6], [2, -1.6], [-2, 1.6], [2, 1.6]].map(([a, b]) => [BOX(0.4, 9, 0.4, a, 4.5, b), '#f59e0b']), [BOX(5, 0.6, 3.8, 0, 9.2, 0), '#f59e0b'], [BOX(1.6, 1.6, 1.6, 2.2, 8.6, 0), '#1f2937'], ...[[-2, -1.6], [2, -1.6], [-2, 1.6], [2, 1.6]].map(([a, b]) => [new THREE.CylinderGeometry(0.5, 0.5, 0.4, 10).rotateX(Math.PI / 2).translate(a, 0.5, b), '#111111']), [BOX(12.2, 2.6, 2.44, 0, 4.6, 0), '#1d4ed8']]);
  const truck = partGeo([[BOX(2.4, 2.6, 2.5, 6.6, 1.8, 0), '#e5e7eb'], [BOX(0.1, 1.0, 2.2, 7.82, 2.4, 0), '#1c2a36'], [BOX(14, 0.4, 2.4, -1.4, 1.0, 0), '#374151'], [BOX(12.2, 2.6, 2.44, -1.4, 2.5, 0), '#b91c1c'],
    ...[6.2, 0, -5, -6.4].map((x) => [new THREE.CylinderGeometry(0.5, 0.5, 2.5, 12).rotateX(Math.PI / 2).translate(x, 0.5, 0), '#111111'])]);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3 });
  aisles.forEach(([a, b], i) => { for (const [geo, sp] of i % 2 ? [[strad, 4]] : [[truck, 7], [strad, 3.5]]) { const m = new THREE.Mesh(geo, mat); m.castShadow = true; scene.add(m); portMovers.push({ m, a, b, sp, t: hash(i * 7 + sp) * 400 }); } });
  return { containers: n, movers: portMovers.length };
}
function buildCrane(x, y, ang) { // ship-to-shore gantry crane, boom over the water
  const g = new THREE.Group(); g.position.set(x, hMesh(x, y), -y); g.rotation.y = ang; scene.add(g); const m = new THREE.MeshStandardMaterial({ color: 0xc2410c, roughness: 0.5, metalness: 0.4 });
  for (const [a, b] of [[-8, -6], [8, -6], [-8, 6], [8, 6]]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(1, 32, 1), m); leg.position.set(a, 16, b); g.add(leg); }
  for (const b of [-6, 6]) { const t = new THREE.Mesh(new THREE.BoxGeometry(18, 1.2, 1), m); t.position.set(0, 32, b); g.add(t); const t2 = new THREE.Mesh(new THREE.BoxGeometry(18, 0.8, 0.8), m); t2.position.set(0, 12, b); g.add(t2); }
  const boom = new THREE.Mesh(new THREE.BoxGeometry(62, 1.6, 2.2), m); boom.position.set(14, 34, 0); g.add(boom);
  const cab = new THREE.Mesh(new THREE.BoxGeometry(3, 2.5, 2.5), new THREE.MeshStandardMaterial({ color: 0xf5f5f4 })); cab.position.set(18, 31.5, 0); g.add(cab);
  const top = new THREE.Mesh(new THREE.BoxGeometry(6, 8, 1.2), m); top.position.set(-6, 39, 0); g.add(top);
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
}
function updatePort(t) {
  for (const p of portMovers) { const L = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]); const cyc = 2 * L / p.sp + 10; let f = ((t + p.t) % cyc) / cyc; const back = f > 0.5; f = back ? 2 - f * 2 : f * 2; f = Math.min(1, f * 1.05);
    const x = p.a[0] + (p.b[0] - p.a[0]) * f, y = p.a[1] + (p.b[1] - p.a[1]) * f; p.m.position.set(x, hMesh(x, y), -y); p.m.rotation.y = Math.atan2(-(p.b[1] - p.a[1]), p.b[0] - p.a[0]) + (back ? Math.PI : 0); }
}

// ---------------------------------------------------------------- water
function buildWater() {
  // tileable random wave field: sum of many random-direction waves with integer wave numbers
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'); const img = g.createImageData(S, S);
  const waves = []; for (let k = 0; k < 40; k++) { const kx = Math.round((Math.random() * 2 - 1) * (4 + k)), ky = Math.round((Math.random() * 2 - 1) * (4 + k)); waves.push([kx, ky, Math.random() * 6.283, 1 / (1 + Math.hypot(kx, ky) * 0.15)]); }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let dx = 0, dy = 0;
    for (const [kx, ky, ph, a] of waves) { const t = 6.2832 * (kx * x + ky * y) / S + ph; const cs = Math.cos(t) * a; dx += kx * cs; dy += ky * cs; }
    const n = new THREE.Vector3(-dx * 0.012, -dy * 0.012, 1).normalize(); const i = (y * S + x) * 4;
    img.data[i] = (n.x * 0.5 + 0.5) * 255; img.data[i + 1] = (n.y * 0.5 + 0.5) * 255; img.data[i + 2] = (n.z * 0.5 + 0.5) * 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const nt = new THREE.CanvasTexture(c); nt.wrapS = nt.wrapT = THREE.RepeatWrapping; nt.repeat.set((FX1 - FX0) / 270, (FY1 - FY0) / 270);
  const mat = new THREE.MeshPhysicalMaterial({ color: 0x0f3550, roughness: 0.12, metalness: 0.0, normalMap: nt, normalScale: new THREE.Vector2(0.22, 0.22), clearcoat: 0.5, clearcoatRoughness: 0.15, envMap: envRT ? envRT.texture : null, envMapIntensity: 0.12 });
  waterMat = mat; upgradeWater(mat, nt);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(FX1 - FX0, FY1 - FY0), mat); m.rotation.x = -Math.PI / 2; m.position.set((FX0 + FX1) / 2, 0.0, -(FY0 + FY1) / 2); m.receiveShadow = true; scene.add(m);
  // lakes above sea level: flat surfaces at shoreline height
  const lpos = []; let nl = 0;
  for (const rings of LAY.water || []) {
    const r0 = rings[0]; let minH = 1e9; const outer = [];
    for (let k = 0; k < r0.length; k += 2) { minH = Math.min(minH, hAt(r0[k], r0[k + 1])); outer.push(new THREE.Vector2(r0[k], r0[k + 1])); }
    if (minH < 2.5 || outer.length < 3) continue;
    const holes = rings.slice(1).map((r) => { const h = []; for (let k = 0; k < r.length; k += 2) h.push(new THREE.Vector2(r[k], r[k + 1])); return h; });
    let tris; try { tris = THREE.ShapeUtils.triangulateShape(outer, holes); } catch (e) { continue; }
    const all = outer.concat(...holes);
    for (const t of tris) { for (const ix of [t[0], t[2], t[1]]) { const v = all[ix]; lpos.push(v.x, minH + 0.25, -v.y); } }
    nl++;
  }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(lpos, 3)); lg.computeVertexNormals();
  const uv = new Float32Array(lpos.length / 3 * 2); for (let i = 0; i < uv.length / 2; i++) { uv[i * 2] = lpos[i * 3] / 136; uv[i * 2 + 1] = -lpos[i * 3 + 2] / 136; }
  lg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const lm = new THREE.Mesh(lg, mat); lm.receiveShadow = true; scene.add(lm);
  return nt;
}

// ---------------------------------------------------------------- route
const route = { pts: [], dist: [], names: [], total: 0 };
function routeSurface(x, y, dx = 0, dy = 0) {
  const k = Math.floor(x / 20) + ',' + Math.floor(y / 20); const L = bridgeHash.get(k);
  if (L) { let best = null, bd = 1e9; for (const b of L) { const d = Math.hypot(b[0] - x, b[1] - y); if (d < b[3] + 1 && d < bd && Math.abs(b[4] * dx + b[5] * dy) > 0.85) { bd = d; best = b; } } if (best) return best[2] + 0.12; }
  { const gx = Math.floor(x / 10), gy = Math.floor(y / 10); let best = 1e9, bh = null;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const Lr = roadHash.get((gx + i) + ',' + (gy + j)); if (!Lr) continue; for (let q = 0; q < Lr.length; q += 4) { const d = Math.hypot(Lr[q] - x, Lr[q + 1] - y); if (d < Lr[q + 3] + 7 && d < best) { best = d; bh = Lr[q + 2]; } } }
    const ground = Math.max(hMesh(x, y), hMesh(x + 2.5, y), hMesh(x - 2.5, y), hMesh(x, y + 2.5), hMesh(x, y - 2.5)) + 0.5;
    if (bh !== null) return Math.max(bh + 0.38 + 0.18, ground); }  // never below the levelled road nearby (incl. sidewalk height)  // same convention as before: road surface = routeSurface - 0.38
  return Math.max(hMesh(x, y), hMesh(x + 2.5, y), hMesh(x - 2.5, y), hMesh(x, y + 2.5), hMesh(x, y - 2.5)) + 0.5;
}
function prepRoute() {
  const R = D.route; const raw = R.map((p) => new THREE.Vector3(p[0], Math.max(p[2], hAt(p[0], p[1])), -p[1]));
  // resample every 2 m
  const SN = (D.rsnap || D.route).map((p) => new THREE.Vector3(p[0], 0, -p[1]));
  const pts = [raw[0].clone()], spts = [SN[0].clone()], names = [D.rnames[0]], dist = [0];
  let acc = 0;
  for (let i = 1; i < raw.length; i++) {   // the GPX polyline itself: every recorded point is kept exactly
    const a = raw[i - 1], b = raw[i]; const L = Math.hypot(b.x - a.x, b.z - a.z); if (L < 1e-4) continue;
    const n = Math.max(1, Math.ceil(L / 2));
    for (let k = 1; k <= n; k++) { const t = k / n; const p = a.clone().lerp(b, t); pts.push(p); spts.push(SN[i - 1].clone().lerp(SN[i], t)); acc += L / n; dist.push(acc); names.push(D.rnames[i] || names[names.length - 1]); }
  }
  for (const q of spts) q.y = routeSurface(q.x, -q.z);
  route.spts = spts;
  // sit exactly on the rendered road surface (or bridge deck)
  for (let i = 0; i < pts.length; i++) { const a = pts[Math.max(0, i - 3)], b = pts[Math.min(pts.length - 1, i + 3)]; const L = Math.hypot(b.x - a.x, b.z - a.z) || 1; pts[i].y = routeSurface(pts[i].x, -pts[i].z, (b.x - a.x) / L, -(b.z - a.z) / L); }
  route.pts = pts; route.dist = dist; route.names = names; route.total = acc;
  // camera path: heavy smoothing in xz
  const sm = []; const W = 45;
  for (let i = 0; i < pts.length; i++) { let sx = 0, sz = 0, c = 0; for (let k = -W; k <= W; k += 3) { const j = Math.min(pts.length - 1, Math.max(0, i + k)); sx += pts[j].x; sz += pts[j].z; c++; } sm.push(new THREE.Vector3(sx / c, pts[i].y, sz / c)); }
  route.smooth = sm;
}
function idxAt(d) { // binary search
  const D2 = route.dist; let lo = 0, hi = D2.length - 1; d = Math.max(0, Math.min(route.total, d));
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (D2[m] < d) lo = m; else hi = m; }
  return lo;
}
function pointAt(d, arr = route.pts) { const i = idxAt(d); const j = Math.min(i + 1, arr.length - 1); const span = route.dist[j] - route.dist[i] || 1; return arr[i].clone().lerp(arr[j], (Math.max(0, Math.min(route.total, d)) - route.dist[i]) / span); }

let routeMat;
function buildRouteMesh() {
  const pts = route.pts; const n = pts.length;
  const pos = new Float32Array(n * 2 * 3), dd = new Float32Array(n * 2), side = new Float32Array(n * 2), nrm = new Float32Array(n * 2 * 2); const idx = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 2)], b = pts[Math.min(n - 1, i + 2)]; const tx = b.x - a.x, tz = b.z - a.z; const L = Math.hypot(tx, tz) || 1; const nx = -tz / L, nz = tx / L;
    const p = pts[i];
    for (let s = 0; s < 2; s++) { const sg = s ? 1 : -1; const k = i * 2 + s; pos[k * 3] = p.x; pos[k * 3 + 1] = p.y - 0.34; pos[k * 3 + 2] = p.z; dd[k] = route.dist[i]; side[k] = sg; nrm[k * 2] = nx; nrm[k * 2 + 1] = nz; }
    if (i < n - 1) { const a0 = i * 2; idx.push(a0, a0 + 2, a0 + 1, a0 + 1, a0 + 2, a0 + 3); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('dist', new THREE.BufferAttribute(dd, 1)); g.setAttribute('side', new THREE.BufferAttribute(side, 1)); g.setAttribute('nrm', new THREE.BufferAttribute(nrm, 2)); g.setIndex(idx);
  routeMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uProg: { value: 0 }, uWidth: { value: 4.2 }, uGlow: { value: 1 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    vertexShader: `attribute float dist; attribute float side; attribute vec2 nrm; uniform float uWidth; varying float vD; varying float vS;
      #include <common>
      #include <logdepthbuf_pars_vertex>
      void main(){ vD=dist; vS=side; vec3 p = position + vec3(nrm.x, 0.0, nrm.y) * side * uWidth; p.y += max(0.0, uWidth - 1.4) * 0.12;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0);
      #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `uniform float uTime; uniform float uProg; uniform float uWidth; uniform float uGlow; varying float vD; varying float vS;
      #include <logdepthbuf_pars_fragment>
      void main(){
        #include <logdepthbuf_fragment>
        float edge = smoothstep(1.0,0.55,abs(vS));
        float core = smoothstep(0.45,0.1,abs(vS));
        float rep = 14.0 * max(1.0, uWidth/2.0);
        float chev = fract((vD - uTime*18.0*max(1.0,uWidth/8.0))/rep + abs(vS)*0.18);
        float arrow = smoothstep(0.0,0.08,chev)*smoothstep(0.32,0.2,chev);
        bool done = vD < uProg;
        vec3 base = done ? vec3(1.0,0.82,0.25) : vec3(1.0,0.36,0.06);
        vec3 col = base*(1.25+0.9*core) + vec3(1.0,0.95,0.8)*arrow*0.9;
        gl_FragColor = vec4(col * uGlow, edge*0.95);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(g, routeMat); m.renderOrder = 5; m.frustumCulled = false; scene.add(m);
}

// runner marker
const runner = new THREE.Group();
{
  const s = new THREE.Mesh(new THREE.SphereGeometry(1.4, 24, 16), new THREE.MeshBasicMaterial({ color: 0xffe08a, toneMapped: false })); s.position.y = 4.5; runner.add(s);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 160, 12, 1, true), new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.28, depthWrite: false, toneMapped: false })); beam.position.y = 80; runner.add(beam);
  const ring = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.4, 40), new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false, toneMapped: false })); ring.rotation.x = -Math.PI / 2; ring.position.y = 2; runner.add(ring); runner.userData.ring = ring;
  scene.add(runner);
}

// ---------------------------------------------------------------- labels
const labelEls = [];
function addLabel(text, x, y, z, cls, extra) {
  const el = document.createElement('div'); el.className = 'lbl ' + cls; el.innerHTML = text; $('labels').appendChild(el);
  labelEls.push({ el, p: new THREE.Vector3(x, y, z), cls, ...extra }); return el;
}
function buildLabels() {
  for (const [n, x, y, kind] of D.labels) {
    const h = hAt(x, y); addLabel(n, x, h + (kind === 'peak' ? 25 : 40), -y, kind);
  }
  // km markers
  for (let km = 1; km <= Math.floor(route.total / 1000); km++) { const p = pointAt(km * 1000); addLabel(km + ' km', p.x, p.y + 18, p.z, 'km', { km }); }
  const st = [[0, 'START / MÅL · Bryggen', 'start'], [3500, '💧 3,5 km · Sandviken sykehus', 'drink'], [7200, '💧 7,2 km · Fjellveien', 'drink'], [10000, '💧 10 km · Haraldsplass', 'drink'], [14000, '💧 14 km · AdO arena', 'drink'], [19000, '💧 19 km · Nordnes skole', 'drink']];
  // place drink stations at nearest route point to known location rather than at nominal km
  const known = { 3500: [5.3108, 60.4176], 7200: [5.3335, 60.4005], 10000: [5.3622, 60.3790], 14000: [5.3383, 60.3852], 19000: [5.3080, 60.3975] };
  for (const [d, t, cls] of st) {
    let p = pointAt(d);
    let txt = t;
    if (known[d]) { p = route.pts[stationIndices()[OFFICIAL_KM.indexOf(d / 1000)]]; txt = `💧 DRIKKESTASJON · ${(d / 1000).toFixed(1).replace('.', ',')} km<br><span style="font-weight:600;font-size:12px">${t.split(' · ')[1]}</span>`; }
    addLabel(txt, p.x, p.y + (cls === 'drink' ? 52 : 30), p.z, cls);
  }
}
function nearestRoutePoint(x, z) { let best = 0, bd = 1e18; route.pts.forEach((p, i) => { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = i; } }); return { i: best, p: route.pts[best], d: route.dist[best] }; }
const _v = new THREE.Vector3();
function updateLabels() {
  const w = window.innerWidth, h = window.innerHeight; const cp = camera.position;
  for (const L of labelEls) {
    _v.copy(L.p).project(camera); const dist = cp.distanceTo(L.p);
    const maxD = L.cls === 'peak' ? 14000 : L.cls === 'place' ? 6000 : L.cls === 'km' ? 2600 : L.cls === 'poi' ? 3200 : 9000;
    const vis = _v.z < 1 && _v.z > -1 && dist < maxD && Math.abs(_v.x) < 1.1 && Math.abs(_v.y) < 1.1;
    if (!vis) { if (L.el.style.display !== 'none') L.el.style.display = 'none'; continue; }
    L.el.style.display = 'block';
    L.el.style.transform = `translate(-50%,-100%) translate(${(_v.x * 0.5 + 0.5) * w}px,${(-_v.y * 0.5 + 0.5) * h}px)`;
    L.el.style.opacity = String(Math.min(1, (maxD - dist) / (maxD * 0.3)));
  }
}

// ---------------------------------------------------------------- elevation profile
let profileCv, profileCtx, profMin = 0, profMax = 1;
function drawProfileBase() {
  profileCv = $('profile'); const dpr = Math.min(2, window.devicePixelRatio); const W = profileCv.clientWidth, H = profileCv.clientHeight;
  profileCv.width = W * dpr; profileCv.height = H * dpr; profileCtx = profileCv.getContext('2d'); profileCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  profMin = 0; profMax = Math.max(...route.pts.map((p) => p.y)) * 1.15;
}
function drawProfile(d) {
  if (!profileCtx) return; const g = profileCtx; const W = profileCv.clientWidth, H = profileCv.clientHeight;
  g.clearRect(0, 0, W, H);
  const step = Math.max(1, Math.floor(route.pts.length / W));
  const X = (dd) => (dd / route.total) * W, Y = (e) => H - 4 - ((e - profMin) / (profMax - profMin)) * (H - 10);
  g.beginPath(); g.moveTo(0, H);
  for (let i = 0; i < route.pts.length; i += step) g.lineTo(X(route.dist[i]), Y(route.pts[i].y));
  g.lineTo(W, H); g.closePath(); const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, 'rgba(255,140,60,0.55)'); gr.addColorStop(1, 'rgba(255,140,60,0.05)'); g.fillStyle = gr; g.fill();
  g.save(); g.beginPath(); g.rect(0, 0, X(d), H); g.clip(); g.fillStyle = 'rgba(255,214,120,0.55)'; g.beginPath(); g.moveTo(0, H);
  for (let i = 0; i < route.pts.length; i += step) g.lineTo(X(route.dist[i]), Y(route.pts[i].y)); g.lineTo(W, H); g.fill(); g.restore();
  g.fillStyle = 'rgba(255,255,255,0.55)'; g.font = '10px system-ui';
  for (let km = 0; km <= route.total / 1000; km += 5) { g.fillRect(X(km * 1000), H - 6, 1, 6); g.fillText(km + '', X(km * 1000) + 2, H - 8); }
  for (const st of stationInfo) { const x = X(st.d); g.fillStyle = 'rgba(56,189,248,0.35)'; g.fillRect(x - 1, 0, 2, H); g.fillStyle = '#38bdf8'; g.beginPath(); g.moveTo(x, 2); g.quadraticCurveTo(x + 6, 11, x, 15); g.quadraticCurveTo(x - 6, 11, x, 2); g.fill(); }
  const p = pointAt(d); g.fillStyle = '#fff'; g.beginPath(); g.arc(X(d), Y(p.y), 4, 0, 6.283); g.fill();
}

// ---------------------------------------------------------------- flight
const state = { playing: false, d: 0, speed: 60, alt: 160, mode: 'overview', last: performance.now(), t: 0 };
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camInit = false;
function followCamera(dt) {
  const d = state.d; const alt = Math.max(state.alt, isMobile ? 120 : 60);
  const back = alt * 1.35 + 60, ahead = 120 + alt * 0.4;
  const pc = pointAt(d, route.smooth); const pb = pointAt(Math.max(0, d - back), route.smooth), pa = pointAt(d + ahead, route.smooth);
  const dir = new THREE.Vector3(pa.x - pb.x, 0, pa.z - pb.z);
  if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
  else dir.normalize();
  const target = pointAt(d); const look = target.clone().lerp(pointAt(d + ahead * 0.8), 0.5); look.y = target.y + 5;
  const pos = new THREE.Vector3(pc.x - dir.x * back, 0, pc.z - dir.z * back);
  let ground = 0; for (let k = 0; k <= 4; k++) { const q = pos.clone().lerp(pc, k / 4); ground = Math.max(ground, hAt(q.x, -q.z)); }
  pos.y = Math.max(target.y, ground) + alt;
  for (let k = 0; k <= 4; k++) { const q = pos.clone().lerp(pc, k / 5); pos.y = Math.max(pos.y, buildingTop(q.x, -q.z) + 6); }
  const k = 1 - Math.exp(-dt * 2.2);
  if (!camInit) { camPos.copy(pos); camLook.copy(look); camInit = true; }
  camPos.lerp(pos, k); camLook.lerp(look, k * 1.3);
  camPos.y = Math.max(camPos.y, hAt(camPos.x, -camPos.z) + 25, buildingTop(camPos.x, -camPos.z) + 5);
  if (!Number.isFinite(camPos.x) || !Number.isFinite(camPos.y) || !Number.isFinite(camPos.z)) {
    camPos.set(target.x, target.y + alt, target.z + back);
    camLook.copy(look);
  }
  camera.position.copy(camPos); camera.lookAt(camLook);
}
function setMode(m) {
  state.mode = m; document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  controls.enabled = m !== 'follow';
  if (m === 'follow') camInit = false;
  if (m === 'overview') { controls.target.set((FX0 + FX1) / 2, 0, -(FY0 + FY1) / 2 + 400); camera.position.set(FX0 - 2600, 4300, -FY0 + 3200); controls.autoRotate = false; }
  if (m === 'free') { const p = pointAt(state.d); controls.target.copy(p); camera.position.set(p.x - 350, p.y + 300, p.z + 400); }
}

// ---------------------------------------------------------------- UI
function fmtKm(d) { return (d / 1000).toFixed(2).replace('.', ',') + ' km'; }
function mergeOK() {}
let syncCanvasSize = () => {};
let lastCanvasW = 0;
let lastCanvasH = 0;
function bindUI() {
  syncCanvasSize = () => {
    const host = $('app');
    const vv = window.visualViewport;
    const vw = Math.floor(vv?.width || window.innerWidth);
    const vh = Math.floor(vv?.height || window.innerHeight);
    const w = Math.max(1, Math.floor(host?.clientWidth || vw));
    const h = Math.max(1, Math.floor(host?.clientHeight || vh));
    if (w === lastCanvasW && h === lastCanvasH) return;
    lastCanvasW = w;
    lastCanvasH = h;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1 : 1.75));
    // Mobil: la Three.js oppdatere stil (Chromium/WebKit ellers ofte svart canvas i iframe)
    renderer.setSize(w, h, isMobile);
    if (composer) composer.setSize(w, h);
    drawProfileBase();
  };
  $('play').onclick = () => {
    if (state.mode !== 'follow') setMode('follow');
    state.playing = !state.playing;
    if (state.d >= route.total - 1) state.d = 0;
    $('play').textContent = state.playing ? '❚❚ Pause' : '▶ Fly løypa';
    if (state.playing) $('bar').classList.add('bar-min');
    syncCanvasSize();
    if (state.playing) {
      camInit = false;
      const kick = () => {
        syncCanvasSize();
        frame(1 / 60);
        renderFrame();
      };
      if (isMobile) requestAnimationFrame(() => requestAnimationFrame(kick));
      else kick();
    }
  };
  $('speed').oninput = (e) => { state.speed = +e.target.value; $('speedv').textContent = state.speed + ' m/s'; };
  $('alt').oninput = (e) => { state.alt = +e.target.value; $('altv').textContent = state.alt + ' m'; };
  $('scrub').oninput = (e) => { state.d = (+e.target.value / 1000) * route.total; if (state.mode === 'overview') setMode('follow'); };
  document.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  $('hide').onclick = () => {
    const bar = $('bar');
    const min = bar.classList.toggle('bar-min');
    if (!min) document.body.classList.remove('clean');
  };
  window.addEventListener('keydown', (e) => { if (e.code === 'Space') { e.preventDefault(); $('play').click(); } if (e.key === 'h' || e.key === 'H') $('hide').click(); });
  window.addEventListener('resize', syncCanvasSize);
  window.visualViewport?.addEventListener('resize', syncCanvasSize);
}

let waterNormal;
function tick() {
  const now = performance.now(); const dt = Math.min(0.1, (now - state.last) / 1000); state.last = now;
  const visible = document.visibilityState === 'visible';
  if (!window.__pause && visible) frame(dt);
  requestAnimationFrame(tick);
}
function frame(dt) {
  state.t += dt;
  if (state.playing) { state.d += state.speed * dt; if (state.d >= route.total) { state.d = route.total; state.playing = false; $('play').textContent = '↺ Fly igjen'; } }
  if (state.mode === 'follow') followCamera(dt); else controls.update();
  const rp = pointAt(state.d); runner.position.copy(rp); const ring = runner.userData.ring; const s = 1 + ((state.t * 1.2) % 1) * 1.6; ring.scale.set(s, s, s); ring.material.opacity = 0.8 * (1 - ((state.t * 1.2) % 1));
  routeMat.uniforms.uTime.value = state.t; routeMat.uniforms.uProg.value = state.d;
  { const ref = state.mode === 'follow' ? rp : controls.target; const cd = camera.position.distanceTo(ref); routeMat.uniforms.uWidth.value = THREE.MathUtils.clamp(cd * 0.0045, 1.4, 30); }
  if (waterUniforms) waterUniforms.uTime.value = state.t;
  if (waterNormal) { waterNormal.offset.x = state.t * 0.004; waterNormal.offset.y = state.t * 0.0025; }
  const focus = state.mode === 'follow' ? rp : controls.target; const sd = 2500;
  if (sunLight.castShadow) {
    const alt = Math.max(20, camera.position.y - hMesh(camera.position.x, -camera.position.z));
    const ext = THREE.MathUtils.clamp(alt * 2.6, 140, SH_EXT);
    if (Math.abs(SC.right - ext) > 5) { SC.left = -ext; SC.right = ext; SC.top = ext; SC.bottom = -ext; SC.updateProjectionMatrix(); }
  }
  sunLight.position.set(focus.x + sun.x * sd, focus.y + sun.y * sd, focus.z + sun.z * sd); sunLight.target.position.copy(focus); sunLight.target.updateMatrixWorld();
  const cp = camera.position;
  updateTrees(cp, state.t); updateFloibanen(state.t);
  if (!isMobile) {
    updateRailTrains(dt); updatePort(state.t);
    if (cloudGroup) for (const c of cloudGroup.children) { c.position.x += c.userData.v * dt; if (c.position.x > FX1) c.position.x = FX0; c.material.color.setScalar(1); }
    updateBoats(dt, state.t);
  }
  courseUniforms.uTime.value = state.t; updateRunners(state.t); updateCourseChunks(cp); drawClocks(state.d / 5.6);
  for (const m of stationMarkers) {
    const spin = m.children[0] || m;
    spin.rotation.y = state.t * 0.8;
    if (m.children[0]) spin.position.y = Math.sin(state.t * 1.6) * 0.6;
  }
  if (balloonGroup) { balloonGroup.children.forEach((b, k) => { b.position.y += Math.sin(state.t * 1.3 + k) * 0.004; }); }
  // HUD
  const i = idxAt(state.d); $('kmv').textContent = fmtKm(state.d); $('elev').textContent = Math.round(rp.y) + ' moh'; $('street').textContent = route.names[i] || '';
  if (document.activeElement !== $('scrub')) $('scrub').value = String(Math.round((state.d / route.total) * 1000));
  { const nx = stationInfo.find((s) => s.d > state.d); const el = $('nextst'); if (el) el.textContent = nx ? `💧 Neste drikkestasjon: ${nx.name} om ${nx.d - state.d > 950 ? ((nx.d - state.d) / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(nx.d - state.d) + ' m'}` : '🏁 Ingen flere drikkestasjoner – mål!'; }
  const remain = (route.total - state.d) / state.speed; $('eta').textContent = state.playing ? `${Math.floor(remain / 60)}:${String(Math.floor(remain % 60)).padStart(2, '0')} igjen` : '';
  drawProfile(state.d);
  if (!isMobile || (Math.floor(state.t * 8) % 4) === 0) updateLabels();
  renderFrame();
}

// ---------------------------------------------------------------- boot
async function boot() {
  buildRouteHash(); markNearCourse();
  setStatus('Bygger terreng …', 52); await nextFrame();
  const terr = buildTerrain();
  applyLight();
  setStatus('Tegner kartteksturer (veier, parker, vann) …', 60); await nextFrame();
  const longSide = isMobile ? 512 : Math.min(maxTex, 8192);
  const cw = CX1 - CX0, chh = CY1 - CY0; const sCore = longSide / Math.max(cw, chh);
  const coreCv = drawMap(Math.round(cw * sCore), Math.round(chh * sCore), CX0, CY0, CX1, CY1, !isMobile);
  await nextFrame();
  const farSide = isMobile ? 256 : 1024;
  const farCv = drawMap(farSide, farSide, FX0, FY0, FX1, FY1, false);
  const mkTex = (cv) => {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = isMobile ? 1 : renderer.capabilities.getMaxAnisotropy();
    t.generateMipmaps = !isMobile;
    t.minFilter = isMobile ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
    return t;
  };
  const detailTex = isMobile
    ? null
    : canvasTex(256, 256, (g) => { const img = g.createImageData(256, 256); for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { let v = 0, a = 1, f = 1; for (let o = 0; o < 4; o++) { v += a * (Math.sin((x * f) * 6.283 / 256 * 3 + o * 1.7 + Math.sin(y * f * 6.283 / 256 * 2 + o)) * Math.cos((y * f) * 6.283 / 256 * 4 + o * 2.3)); a *= 0.55; f *= 2; } const n = Math.random() * 0.35; const c = 128 + (v * 0.45 + n - 0.17) * 160; const i = (y * 256 + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = c; img.data[i + 3] = 255; } g.putImageData(img, 0, 0); }, true, false);
  if (detailTex) detailTex.colorSpace = THREE.NoColorSpace;
  const tm = (tex) => {
    if (isMobile) return new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5 });
    const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0, alphaTest: 0.5 });
    m.onBeforeCompile = (sh) => { sh.uniforms.tDetail = { value: detailTex };
      sh.vertexShader = 'varying vec3 vWPos;\n' + sh.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = 'uniform sampler2D tDetail; varying vec3 vWPos;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        float dfade = clamp(1.0 - length(vWPos - cameraPosition) / 2500.0, 0.0, 1.0);
        float d1 = texture2D(tDetail, vWPos.xz / 7.0).r, d2 = texture2D(tDetail, vWPos.xz / 61.0).g, d3 = texture2D(tDetail, vWPos.xz / 420.0).b;
        diffuseColor.rgb *= mix(1.0, (0.72 + 0.56 * d1) * (0.85 + 0.3 * d2), dfade) * (0.88 + 0.24 * d3);`); };
    return m;
  };
  window.__coreCv = coreCv; const coreMesh = new THREE.Mesh(terr.core, tm(mkTex(coreCv))); const farMesh = new THREE.Mesh(terr.far, tm(mkTex(farCv)));
  for (const m of [coreMesh, farMesh]) { m.receiveShadow = true; scene.add(m); }
  setStatus('Reiser bygninger …', 70); await nextFrame();
  const tris = buildBuildings();
  setStatus('Asfalterer veier, legger fortau og setter opp gatelys …', 78); await nextFrame();
  const roadInfo = buildRoads(); window.__roads = roadInfo;
  setStatus('Planter trær …', 84); await nextFrame();
  const nt = buildTrees(); window.__ntrees = nt; mergeOK();
  waterNormal = buildWater();
  setStatus('Legger løypa …', 90); await nextFrame();
  prepRoute(); buildRouteMesh(); buildLabels(); window.__floiLen = buildFloibanen();
  if (!isMobile) {
    setStatus('Pynter fasader langs løypa (balkonger, markiser) …', 93); await nextFrame();
    buildFacadeDetail();
  }
  setStatus('Setter opp gjerder, flagg, drikkestasjoner, publikum og løpere …', 96); await nextFrame();
  if (!waterPolys.length) buildWaterIndex();
  if (!isMobile) {
    buildFishMarketStalls();
    buildBryggenDeck();
    window.__shoreRocks = buildLungegardShore();
    window.__graves = buildCemeteries();
    window.__trains = buildRailTrains();
    window.__football = buildFootball();
    window.__port = buildContainerPort();
  }
  const cs = buildCourseDetail();
  window.__course = cs;
  if (!isMobile) {
    setStatus('Legger båter til kai, ankrer opp skip og setter ferjene i rute …', 98); await nextFrame();
    buildBoats();
  }
  $('total').textContent = fmtKm(route.total);
  if (!isMobile) buildMapBase();
  setupComposer(); drawProfileBase(); bindUI(); syncCanvasSize(); setMode('overview'); applyLight();
  const statsEl = $('stats');
  if (statsEl) {
    if (isMobile) statsEl.style.display = 'none';
    else {
      statsEl.style.display = '';
      statsEl.textContent = `${D.nb.toLocaleString('no')} bygg (${buildingStats.pitched.toLocaleString('no')} med saltak/valmtak, ${buildingStats.chimneys.toLocaleString('no')} piper, ${(buildingStats.dormers||0).toLocaleString('no')} takarker, ${(buildingStats.doors||0).toLocaleString('no')} inngangsdører, ${(buildingStats.cornices||0).toLocaleString('no')} gesimser, ${(buildingStats.solar||0).toLocaleString('no')} solcellepaneler) · ${nt.toLocaleString('no')} trær i 4 arter · ${roadInfo.roads.toLocaleString('no')} veier/stier i 3D · ${roadInfo.lamps.toLocaleString('no')} gatelys · langs løypa: ${cs.spectators.toLocaleString('no')} tilskuere (${cs.standSeats} på tribuner), ${Math.round(700 * DETAIL)} løpere, ${cs.fences.toLocaleString('no')} gjerder, ${cs.flags} flagg, ${cs.balconies.toLocaleString('no')} balkonger, ${cs.cars.toLocaleString('no')} parkerte biler, ${cs.furniture.toLocaleString('no')} gatemøbler · ${cs.boats} båter, ${cs.ships} skip, ${cs.movers} i fart`;
    }
  }
  setStatus('Klar', 100);
  $('loading').classList.add('done');
  window.__ready = true;
  // ---- dashboard embedding: the host page can pause/resume via postMessage; we announce when ready
  window.addEventListener('message', (e) => { const t = e.data && e.data.type; if (t === 'bcm:pause') window.__pause = true; else if (t === 'bcm:resume') { window.__pause = false; window.dispatchEvent(new Event('resize')); } else if (t === 'bcm:mode' && ['follow', 'free', 'overview'].includes(e.data.mode)) setMode(e.data.mode); });
  if (window.parent !== window) try { window.parent.postMessage({ type: 'bcm:ready' }, '*'); } catch (err) {}
  window.__api = { lmStats: () => LM.stats, stationInfo: () => stationInfo, buildingStats: () => buildingStats, scene, routeMat, THREE, state, setMode, applyLight, camera, controls, route, hAt, pointAt, render: () => renderer.render(scene, camera), frame, settle: (n = 40) => { camInit = false; for (let i = 0; i < n; i++) frame(0.05); } };
  requestAnimationFrame(tick);
}
boot().catch((e) => {
  console.error(e);
  showLoadRetry('Feil: ' + (e && e.message ? e.message : 'ukjent'));
  if (window.parent !== window) {
    try {
      window.parent.postMessage({ type: 'bcm:error', message: e.message }, '*');
    } catch (_) {}
  }
});
