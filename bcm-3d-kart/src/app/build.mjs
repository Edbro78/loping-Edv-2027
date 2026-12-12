/**
 * Assemble the BCM 3D map HTML.
 * Bundles main.js with esbuild. The city model is gzipped to scene.bin
 * (same bytes as scene.json) and fetched at startup, so the HTML is not
 * a second copy of the model.
 *
 * Usage (from dashboard root): npm run build:kart
 * Or: node bcm-3d-kart/src/app/build.mjs
 */
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** bcm-3d-kart/src */
const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'app');
const KART_ROOT = path.resolve(ROOT, '..');
const DASHBOARD = path.resolve(KART_ROOT, '..');

const HTML_OUTS = [
  path.join(DASHBOARD, 'public', 'bcm', 'bergen-city-marathon-3d.html'),
  path.join(KART_ROOT, 'dist', 'bergen-city-marathon-3d.html'),
  path.join(KART_ROOT, 'react', 'public', 'bcm', 'bergen-city-marathon-3d.html'),
];
const BUNDLE = path.join(APP, 'bundle.js');

async function main() {
  await esbuild.build({
    entryPoints: [path.join(APP, 'main.js')],
    bundle: true,
    format: 'iife',
    minify: true,
    outfile: BUNDLE,
    logLevel: 'warning',
  });

  const template = fs.readFileSync(path.join(APP, 'template.html'), 'utf8');
  const data = fs.readFileSync(path.join(ROOT, 'data', 'scene.json'));
  const bin = zlib.gzipSync(data, { level: 9 });
  const back = zlib.gunzipSync(bin);
  if (!back.equals(data)) throw new Error('scene.bin roundtrip failed');
  const ver = crypto.createHash('sha256').update(bin).digest('hex').slice(0, 8);
  const js = fs.readFileSync(BUNDLE, 'utf8').replace(/<\/script>/gi, '<\\/script>');
  const boot = `
try {
  const loadtxt = document.getElementById('loadtxt');
  if (loadtxt) loadtxt.textContent = 'Laster kartdata …';
  const res = await fetch(new URL('scene.bin?v=${ver}', import.meta.url));
  if (!res.ok) throw new Error('scene ' + res.status);
  const buf = new Uint8Array(await res.arrayBuffer());
  const text = buf[0] === 0x7b
    ? new TextDecoder().decode(buf)
    : await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  window.SCENE_DATA = JSON.parse(text);
} catch (err) {
  const loadtxt = document.getElementById('loadtxt');
  if (loadtxt) loadtxt.textContent = 'Kunne ikke laste kartdata';
  throw err;
}
`;
  // Function replacers: String.replace with a string treats $&, $`, $', $$ as special
  // and would corrupt the minified three.js bundle (e.g. $& → literal __JS__).
  const html = template.replace('__BOOT__', () => boot).replace('__JS__', () => js);

  for (const htmlPath of HTML_OUTS) {
    const dir = path.dirname(htmlPath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(htmlPath, html);
    fs.writeFileSync(path.join(dir, 'scene.bin'), bin);
    const htmlMb = (Buffer.byteLength(html) / 1e6).toFixed(2);
    const binMb = (bin.length / 1e6).toFixed(2);
    console.log(`${htmlMb} MB html + ${binMb} MB scene.bin → ${dir}`);
  }
  fs.unlinkSync(BUNDLE);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
