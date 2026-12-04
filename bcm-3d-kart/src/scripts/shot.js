const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const HTML = path.join(ROOT, '..', 'dist', 'bergen-city-marathon-3d.html');

(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await b.newContext({ viewport: { width: 1000, height: 600 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const ext = [];
  await p.route('**/*', (r) => { const u = r.request().url(); if (/^(file|data|blob):/.test(u)) return r.continue(); ext.push(u); return r.abort(); });
  p.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/GPU stall/.test(m.text())) console.log('CON', m.type(), m.text().slice(0, 300)); });
  p.on('pageerror', (e) => console.log('PAGEERR', e.message));
  const t0 = Date.now();
  await p.goto(pathToFileURL(HTML).href);
  await p.waitForFunction(() => window.__ready === true, null, { timeout: 600000 });
  await p.evaluate(() => { window.__pause = true; });
  console.log('ready in', (Date.now() - t0) / 1000, 's; external requests:', ext.length);
  const shots = JSON.parse(process.argv[2] || '[]');
  for (const s of shots) {
    const t1 = Date.now();
    await p.evaluate(s.js);
    const url = await p.evaluate((n) => { __api.settle(n); return document.querySelector('canvas').toDataURL('image/jpeg', 0.9); }, s.n || 12);
    fs.writeFileSync(s.path, Buffer.from(url.split(',')[1], 'base64'));
    console.log('shot', s.path, (Date.now() - t1) / 1000, 's');
  }
  if (process.argv[3]) { await p.screenshot({ path: process.argv[3], timeout: 300000 }).catch((e) => console.log('ui shot failed', e.message)); }
  await b.close();
})();
