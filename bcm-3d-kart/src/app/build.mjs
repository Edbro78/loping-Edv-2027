/**
 * Assemble the BCM 3D map HTML.
 * Bundles main.js with esbuild, inlines scene.json + JS into template.html,
 * writes public/bcm/bergen-city-marathon-3d.html (and bcm-3d-kart/dist/ copy).
 *
 * Usage (from dashboard root): npm run build:kart
 * Or: node bcm-3d-kart/src/app/build.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** bcm-3d-kart/src */
const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'app');
const KART_ROOT = path.resolve(ROOT, '..');
const DASHBOARD = path.resolve(KART_ROOT, '..');

const OUT_PUBLIC = path.join(DASHBOARD, 'public', 'bcm', 'bergen-city-marathon-3d.html');
const OUT_DIST = path.join(KART_ROOT, 'dist', 'bergen-city-marathon-3d.html');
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
  const data = fs.readFileSync(path.join(ROOT, 'data', 'scene.json'), 'utf8');
  const js = fs.readFileSync(BUNDLE, 'utf8').replace(/<\/script>/gi, '<\\/script>');
  // Function replacers: String.replace with a string treats $&, $`, $', $$ as special
  // and would corrupt the minified three.js bundle (e.g. $& → literal __JS__).
  const html = template.replace('__DATA__', () => data).replace('__JS__', () => js);

  fs.mkdirSync(path.dirname(OUT_PUBLIC), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_DIST), { recursive: true });
  fs.writeFileSync(OUT_PUBLIC, html);
  fs.writeFileSync(OUT_DIST, html);
  fs.unlinkSync(BUNDLE);

  const mb = (Buffer.byteLength(html) / 1e6).toFixed(2);
  console.log(`${mb} MB → ${OUT_PUBLIC}`);
  console.log(`${mb} MB → ${OUT_DIST}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
