/**
 * Builds public/bergen3d/terrain.{json,bin} on the area grid.
 *
 * Source 1: Kartverket DTM GeoTIFF(s) in data/bergen3d/dtm/ (hoydedata.no export, UTM 32 or 33).
 * Source 2 (temporary fallback): local Terrarium DEM tiles in public/tiles/dem/14 (AWS Terrain Tiles),
 * much coarser than the DTM. The output is tagged with its source so the viewer can say so.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fromFile } from 'geotiff';
import { PNG } from 'pngjs';
import { areaGrid, UTM_ZONE } from '../../src/bergen3d/geo/area';
import { latLonToUtm, utmToLatLon } from '../../src/bergen3d/geo/utm';
import type { TerrainMeta, TerrainSource } from '../../src/bergen3d/data/formats';

const ROOT = resolve(import.meta.dirname, '../..');
const DTM_DIR = join(ROOT, 'data/bergen3d/dtm');
const DEM_TILES = join(ROOT, 'public/tiles/dem');
const OUT_DIR = join(ROOT, 'public/bergen3d');

const OFFSET = -20;
const SCALE = 0.01;
const NO_DATA_HEIGHT = -2;

type Sampler = (e32: number, n32: number) => number | null;

const EPSG_ZONE: Record<number, number> = {
  25832: 32, 32632: 32, 5972: 32,
  25833: 33, 32633: 33, 5973: 33,
};

async function dtmSamplers(grid: ReturnType<typeof areaGrid>): Promise<{ samplers: Sampler[]; detail: string } | null> {
  if (!existsSync(DTM_DIR)) return null;
  const files = readdirSync(DTM_DIR).filter((f) => /\.tiff?$/i.test(f));
  if (!files.length) return null;

  const maxE = grid.minE + (grid.width - 1) * grid.step;
  const minN = grid.maxN - (grid.height - 1) * grid.step;
  const samplers: Sampler[] = [];
  const used: string[] = [];

  for (const file of files) {
    const tiff = await fromFile(join(DTM_DIR, file));
    const image = await tiff.getImage();
    const keys = image.getGeoKeys() ?? {};
    const epsg = Number(keys.ProjectedCSTypeGeoKey ?? 0);
    const zone = EPSG_ZONE[epsg];
    if (!zone) {
      throw new Error(`${file}: CRS EPSG:${epsg || 'ukjent'} støttes ikke. Eksporter i EUREF89 UTM 32 eller 33.`);
    }
    const [x0, y0, x1, y1] = image.getBoundingBox();
    const w = image.getWidth();
    const h = image.getHeight();
    const resX = (x1 - x0) / w;
    const resY = (y1 - y0) / h;
    const noData = image.getGDALNoData();

    const toSrc = (e32: number, n32: number) => {
      if (zone === UTM_ZONE) return { e: e32, n: n32 };
      const ll = utmToLatLon(e32, n32, UTM_ZONE);
      return latLonToUtm(ll.lat, ll.lon, zone);
    };

    // Read only the window that overlaps the area grid.
    const corners = [toSrc(grid.minE, grid.maxN), toSrc(maxE, grid.maxN), toSrc(grid.minE, minN), toSrc(maxE, minN)];
    const pad = 4;
    const wx0 = Math.max(0, Math.floor((Math.min(...corners.map((c) => c.e)) - x0) / resX) - pad);
    const wx1 = Math.min(w, Math.ceil((Math.max(...corners.map((c) => c.e)) - x0) / resX) + pad);
    const wy0 = Math.max(0, Math.floor((y1 - Math.max(...corners.map((c) => c.n))) / resY) - pad);
    const wy1 = Math.min(h, Math.ceil((y1 - Math.min(...corners.map((c) => c.n))) / resY) + pad);
    if (wx1 <= wx0 || wy1 <= wy0) continue;

    const ww = wx1 - wx0;
    const wh = wy1 - wy0;
    const raster = (await image.readRasters({ window: [wx0, wy0, wx1, wy1], samples: [0], interleave: true })) as unknown as ArrayLike<number>;
    const valid = (v: number) => Number.isFinite(v) && v !== noData && v > -1000;

    samplers.push((e32, n32) => {
      const p = toSrc(e32, n32);
      const px = (p.e - x0) / resX - 0.5 - wx0;
      const py = (y1 - p.n) / resY - 0.5 - wy0;
      if (px < 0 || py < 0 || px > ww - 1 || py > wh - 1) return null;
      const ix = Math.min(Math.floor(px), ww - 2);
      const iy = Math.min(Math.floor(py), wh - 2);
      const fx = px - ix;
      const fy = py - iy;
      const v00 = raster[iy * ww + ix];
      const v10 = raster[iy * ww + ix + 1];
      const v01 = raster[(iy + 1) * ww + ix];
      const v11 = raster[(iy + 1) * ww + ix + 1];
      if (!valid(v00) || !valid(v10) || !valid(v01) || !valid(v11)) {
        const near = [v00, v10, v01, v11][(fy < 0.5 ? 0 : 2) + (fx < 0.5 ? 0 : 1)];
        return valid(near) ? near : null;
      }
      return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
    });
    used.push(`${file} (EPSG:${epsg}, ${resX.toFixed(2)} m)`);
  }
  if (!samplers.length) {
    throw new Error(`Ingen av GeoTIFF-filene i ${DTM_DIR} dekker området.`);
  }
  return { samplers, detail: `Kartverket DTM: ${used.join(', ')}` };
}

function terrariumSampler(): Sampler {
  const z = 14;
  const size = 256 * 2 ** z;
  const cache = new Map<string, PNG | null>();
  const tile = (tx: number, ty: number) => {
    const key = `${tx}/${ty}`;
    if (!cache.has(key)) {
      const file = join(DEM_TILES, String(z), String(tx), `${ty}.png`);
      cache.set(key, existsSync(file) ? PNG.sync.read(readFileSync(file)) : null);
    }
    return cache.get(key)!;
  };
  const pixel = (wx: number, wy: number): number | null => {
    const t = tile(Math.floor(wx / 256), Math.floor(wy / 256));
    if (!t) return null;
    const i = ((wy % 256) * 256 + (wx % 256)) * 4;
    return t.data[i] * 256 + t.data[i + 1] + t.data[i + 2] / 256 - 32768;
  };
  return (e32, n32) => {
    const { lat, lon } = utmToLatLon(e32, n32, UTM_ZONE);
    const phi = (lat * Math.PI) / 180;
    const wx = ((lon + 180) / 360) * size - 0.5;
    const wy = ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * size - 0.5;
    const ix = Math.floor(wx);
    const iy = Math.floor(wy);
    const fx = wx - ix;
    const fy = wy - iy;
    const v00 = pixel(ix, iy);
    const v10 = pixel(ix + 1, iy);
    const v01 = pixel(ix, iy + 1);
    const v11 = pixel(ix + 1, iy + 1);
    if (v00 == null || v10 == null || v01 == null || v11 == null) return null;
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  };
}

async function main() {
  const grid = areaGrid();
  let source: TerrainSource;
  let detail: string;
  let samplers: Sampler[];

  const dtm = await dtmSamplers(grid);
  if (dtm) {
    source = 'kartverket-dtm';
    detail = dtm.detail;
    samplers = dtm.samplers;
  } else {
    if (!existsSync(join(DEM_TILES, '14'))) {
      throw new Error('Fant verken DTM i data/bergen3d/dtm/ eller fallback-fliser i public/tiles/dem/14 (kjør npm run tiles).');
    }
    source = 'fallback-terrarium';
    detail = 'MIDLERTIDIG: AWS Terrain Tiles (Terrarium, zoom 14, ca. 4,7 m/piksel). Ikke Kartverket DTM.';
    samplers = [terrariumSampler()];
    console.warn(`\n  ${detail}\n  Legg Kartverket DTM GeoTIFF i data/bergen3d/dtm/ og kjør på nytt.\n`);
  }

  const out = new Uint16Array(grid.width * grid.height);
  let minH = Infinity;
  let maxH = -Infinity;
  let noDataCount = 0;
  for (let j = 0; j < grid.height; j++) {
    const n = grid.maxN - j * grid.step;
    for (let i = 0; i < grid.width; i++) {
      const e = grid.minE + i * grid.step;
      let h: number | null = null;
      for (const s of samplers) {
        h = s(e, n);
        if (h != null) break;
      }
      if (h == null) {
        noDataCount++;
        h = NO_DATA_HEIGHT;
      } else {
        minH = Math.min(minH, h);
        maxH = Math.max(maxH, h);
      }
      out[j * grid.width + i] = Math.max(0, Math.min(65535, Math.round((h - OFFSET) / SCALE)));
    }
  }

  const meta: TerrainMeta = {
    ...grid,
    source,
    sourceDetail: detail,
    offset: OFFSET,
    scale: SCALE,
    minH: Number(minH.toFixed(2)),
    maxH: Number(maxH.toFixed(2)),
    noDataCount,
    noDataHeight: NO_DATA_HEIGHT,
    generated: new Date().toISOString(),
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'terrain.bin'), Buffer.from(out.buffer));
  writeFileSync(join(OUT_DIR, 'terrain.json'), JSON.stringify(meta, null, 2));
  console.log(
    `terrain: ${grid.width}×${grid.height} @ ${grid.step} m, ${source}, h ${meta.minH}–${meta.maxH} m, uten data: ${noDataCount}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
