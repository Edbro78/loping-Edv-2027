/**
 * Laster scene.bin før main.js (WebGL) starter.
 * fflate-gunzip som fallback når DecompressionStream mangler (eldre iOS Safari).
 */
import { gunzipSync } from 'fflate';

const SCENE_VER = '__SCENE_VER__';

async function gunzipText(buf) {
  if (buf[0] === 0x7b) return new TextDecoder().decode(buf);
  if (typeof DecompressionStream !== 'undefined') {
    return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  return new TextDecoder().decode(gunzipSync(buf));
}

async function loadScene() {
  const loadtxt = document.getElementById('loadtxt');
  if (loadtxt) loadtxt.textContent = 'Laster kartdata …';
  const res = await fetch(new URL(`scene.bin?v=${SCENE_VER}`, import.meta.url));
  if (!res.ok) throw new Error(`scene ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  window.SCENE_DATA = JSON.parse(await gunzipText(buf));
}

try {
  await loadScene();
} catch (err) {
  const loadtxt = document.getElementById('loadtxt');
  if (loadtxt) loadtxt.textContent = 'Kunne ikke laste kartdata';
  console.error(err);
  if (window.parent !== window) {
    try {
      window.parent.postMessage({ type: 'bcm:error', message: String(err?.message || err) }, '*');
    } catch (_) {}
  }
  throw err;
}

await import('./main.js');