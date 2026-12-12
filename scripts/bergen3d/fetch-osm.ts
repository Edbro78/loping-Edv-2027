/**
 * Downloads raw OSM data for the Bergen 3D area via Overpass and stores it under data/bergen3d/osm/.
 *   tsx scripts/bergen3d/fetch-osm.ts coast buildings
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BBOX } from '../../src/bergen3d/geo/area';

const ROOT = resolve(import.meta.dirname, '../..');
const OUT_DIR = join(ROOT, 'data/bergen3d/osm');

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

/** Coastline ways reach far outside the area; Overpass returns them whole, so a small pad is enough. */
const PAD = 0.005;
const bbox = `${BBOX.s - PAD},${BBOX.w - PAD},${BBOX.n + PAD},${BBOX.e + PAD}`;

const QUERIES: Record<string, string> = {
  coast: `[out:json][timeout:180];
(
  way["natural"="coastline"](${bbox});
  way["natural"="water"](${bbox});
  relation["natural"="water"](${bbox});
  way["waterway"="riverbank"](${bbox});
);
out body;
>;
out skel qt;`,
  buildings: `[out:json][timeout:180];
(
  way["building"](${bbox});
  relation["building"]["type"="multipolygon"](${bbox});
  way["building:part"](${bbox});
  relation["building:part"]["type"="multipolygon"](${bbox});
);
out body;
>;
out skel qt;`,
  boats: `[out:json][timeout:90];
(
  relation["route"="ferry"](${bbox});
  way["route"="ferry"](${bbox});
  node["amenity"="ferry_terminal"](${bbox});
  way["amenity"="ferry_terminal"](${bbox});
  way["leisure"="marina"](${bbox});
  way["man_made"="pier"](${bbox});
  way["man_made"="quay"](${bbox});
  node["mooring"="yes"](${bbox});
  nwr["name"~"Skoltegrunn",i](${bbox});
);
out body;
>;
out skel qt;`,
};

async function fetchOverpass(query: string): Promise<unknown> {
  const errors: string[] = [];
  for (const url of ENDPOINTS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'bcm-bergen3d/1.0' },
          body: `data=${encodeURIComponent(query)}`,
          signal: AbortSignal.timeout(200_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { elements?: unknown[]; remark?: string };
        if (!json.elements?.length) throw new Error(`tomt svar${json.remark ? `: ${json.remark}` : ''}`);
        console.log(`  ${url}: ${json.elements.length} elementer`);
        return json;
      } catch (err) {
        const msg = `${url} (forsøk ${attempt}): ${err instanceof Error ? err.message : err}`;
        console.warn(`  ${msg}`);
        errors.push(msg);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
    }
  }
  throw new Error(`Overpass svarte ikke:\n${errors.join('\n')}`);
}

async function main() {
  const layers = process.argv.slice(2);
  if (!layers.length || layers.some((l) => !QUERIES[l])) {
    throw new Error(`Bruk: fetch-osm.ts <${Object.keys(QUERIES).join('|')}>`);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  for (const layer of layers) {
    console.log(`OSM ${layer} (${bbox})`);
    const json = await fetchOverpass(QUERIES[layer]);
    writeFileSync(join(OUT_DIR, `${layer}.json`), JSON.stringify(json));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
