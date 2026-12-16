/**
 * Laster scene.bin før main.js (WebGL) starter.
 * fflate-gunzip som fallback når DecompressionStream mangler (eldre iOS Safari).
 */
import { gunzipSync } from 'fflate';

const SCENE_VER = '__SCENE_VER__';

function setLoad(pct, text) {
  if (typeof window.setKartLoad === 'function') window.setKartLoad(pct, text);
}

async function gunzipText(buf) {
  if (buf[0] === 0x7b) return new TextDecoder().decode(buf);
  if (typeof DecompressionStream !== 'undefined') {
    return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  return new TextDecoder().decode(gunzipSync(buf));
}

async function readBody(res) {
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !res.body.getReader) {
    setLoad(20, 'Laster kartdata …');
    return new Uint8Array(await res.arrayBuffer());
  }
  const reader = res.body.getReader();
  const chunks = [];
  let rec = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    rec += value.length;
    if (total > 0) setLoad(3 + (rec / total) * 42, 'Laster kartdata …');
    else setLoad(Math.min(44, 4 + rec / 180000), 'Laster kartdata …');
  }
  const buf = new Uint8Array(rec);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.length;
  }
  return buf;
}

async function loadScene() {
  setLoad(0, 'Kobler til …');
  const res = await fetch(new URL(`scene.bin?v=${SCENE_VER}`, import.meta.url));
  if (!res.ok) throw new Error(`scene ${res.status}`);
  setLoad(3, 'Laster kartdata …');
  const buf = await readBody(res);
  setLoad(46, 'Pakker kartdata …');
  window.SCENE_DATA = JSON.parse(await gunzipText(buf));
  setLoad(50, 'Starter 3D-motor …');
}

try {
  await loadScene();
} catch (err) {
  setLoad(0, 'Kunne ikke laste kartdata');
  console.error(err);
  const meter = document.getElementById('loadmeter');
  if (meter && !document.getElementById('loadretry')) {
    const btn = document.createElement('button');
    btn.id = 'loadretry';
    btn.type = 'button';
    btn.textContent = 'Prøv igjen';
    btn.style.cssText =
      'margin-top:14px;background:#ff6a1a;border:none;color:#fff;font-weight:700;padding:10px 18px;border-radius:10px;cursor:pointer';
    btn.onclick = () => location.reload();
    meter.appendChild(btn);
  }
  if (window.parent !== window) {
    try {
      window.parent.postMessage({ type: 'bcm:error', message: String(err?.message || err) }, '*');
    } catch (_) {}
  }
  throw err;
}

await import('./main.js');
