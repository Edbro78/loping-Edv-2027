/**
 * Builds public/bergen3d/coast.{json,bin}: signed distance to the shoreline on the area grid.
 * Input: data/bergen3d/osm/coast.json (fetch-osm.ts coast).
 *
 * Sea: OSM natural=coastline (land on the left of the way, water on the right). The side of the
 * nearest coastline segment gives the sign, so open coastline chains need no closing against the box.
 * Lakes/rivers: natural=water and waterway=riverbank polygons (even-odd, holes respected).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { areaGrid, UTM_ZONE } from '../../src/bergen3d/geo/area';
import { latLonToUtm } from '../../src/bergen3d/geo/utm';
import type { CoastMeta } from '../../src/bergen3d/data/formats';
import { joinWays, type Osm, type OsmRel, type OsmWay } from './osm';

const ROOT = resolve(import.meta.dirname, '../..');
const IN_FILE = join(ROOT, 'data/bergen3d/osm/coast.json');
const OUT_DIR = join(ROOT, 'public/bergen3d');

const CLAMP = 300;
const SCALE = 0.1;
const COARSE = 20;
const BUCKET = 25;

/** Flat [e0, n0, e1, n1, ...] in UTM 32N. */
type Line = number[];

const isWater = (t?: Record<string, string>) => t?.natural === 'water' || t?.waterway === 'riverbank';

function main() {
  if (!existsSync(IN_FILE)) throw new Error(`Mangler ${IN_FILE}. Kjør: npm run b3d:osm`);
  const osm = JSON.parse(readFileSync(IN_FILE, 'utf8')) as Osm;
  const grid = areaGrid();

  const nodes = new Map<number, [number, number]>();
  const ways = new Map<number, OsmWay>();
  const rels: OsmRel[] = [];
  for (const el of osm.elements) {
    if (el.type === 'node') {
      const u = latLonToUtm(el.lat, el.lon, UTM_ZONE);
      nodes.set(el.id, [u.e, u.n]);
    } else if (el.type === 'way') ways.set(el.id, el);
    else rels.push(el);
  }
  const toLine = (ids: number[]): Line => {
    const out: Line = [];
    for (const id of ids) {
      const p = nodes.get(id);
      if (!p) continue;
      const n = out.length;
      if (n && out[n - 2] === p[0] && out[n - 1] === p[1]) continue;
      out.push(p[0], p[1]);
    }
    return out;
  };

  // --- sea: coastline chains -------------------------------------------------
  const coastWays = [...ways.values()].filter((w) => w.tags?.natural === 'coastline');
  const chainIds = joinWays(coastWays.map((w) => w.nodes), false);
  const chains = chainIds.map((ids) => ({ pts: toLine(ids), closed: ids[0] === ids[ids.length - 1] }));

  const segChain: number[] = [];
  const segIdx: number[] = [];
  chains.forEach((c, ci) => {
    for (let k = 0; k + 3 < c.pts.length; k += 2) {
      segChain.push(ci);
      segIdx.push(k / 2);
    }
  });
  const segCount = segChain.length;

  const segA = (s: number) => {
    const p = chains[segChain[s]].pts;
    const k = segIdx[s] * 2;
    return [p[k], p[k + 1], p[k + 2], p[k + 3]] as const;
  };

  const best = { d2: Infinity, s: -1, t: 0 };
  const visit = (s: number, px: number, py: number) => {
    const [ax, ay, bx, by] = segA(s);
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    const qx = ax + t * dx - px;
    const qy = ay + t * dy - py;
    const d2 = qx * qx + qy * qy;
    if (d2 < best.d2) {
      best.d2 = d2;
      best.s = s;
      best.t = t;
    }
  };
  const segDir = (c: (typeof chains)[number], k: number) => {
    const dx = c.pts[k * 2 + 2] - c.pts[k * 2];
    const dy = c.pts[k * 2 + 3] - c.pts[k * 2 + 1];
    const l = Math.hypot(dx, dy);
    return [dx / l, dy / l] as const;
  };
  /** True when (px,py) is on the water (right-hand) side of the nearest coastline. */
  const waterSide = (px: number, py: number) => {
    const s = best.s;
    const c = chains[segChain[s]];
    const k = segIdx[s];
    const [ax, ay, bx, by] = segA(s);
    const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    if (best.t > 0 && best.t < 1) return cross < 0;
    const segs = c.pts.length / 2 - 1;
    const v = best.t <= 0 ? k : k + 1;
    const prev = v - 1 >= 0 ? v - 1 : c.closed ? segs - 1 : -1;
    const next = v <= segs - 1 ? v : c.closed ? 0 : -1;
    if (prev < 0 || next < 0) return cross < 0;
    const [d1x, d1y] = segDir(c, prev);
    const [d2x, d2y] = segDir(c, next);
    const nx = d1y + d2y;
    const ny = -d1x - d2x;
    const vx = px - c.pts[v * 2];
    const vy = py - c.pts[v * 2 + 1];
    return vx * nx + vy * ny > 0;
  };

  const maxE = grid.minE + (grid.width - 1) * grid.step;
  const minN = grid.maxN - (grid.height - 1) * grid.step;

  // Coarse pass over all segments gives sign and distance bound everywhere.
  const cw = Math.ceil((maxE - grid.minE) / COARSE) + 2;
  const ch = Math.ceil((grid.maxN - minN) / COARSE) + 2;
  const coarse = new Float64Array(cw * ch);
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      const px = grid.minE + i * COARSE;
      const py = grid.maxN - j * COARSE;
      if (!segCount) {
        coarse[j * cw + i] = -Infinity;
        continue;
      }
      best.d2 = Infinity;
      for (let s = 0; s < segCount; s++) visit(s, px, py);
      const d = Math.sqrt(best.d2);
      coarse[j * cw + i] = waterSide(px, py) ? d : -d;
    }
  }
  const coarseAt = (px: number, py: number) => {
    const fx = (px - grid.minE) / COARSE;
    const fy = (grid.maxN - py) / COARSE;
    const i = Math.min(Math.floor(fx), cw - 2);
    const j = Math.min(Math.floor(fy), ch - 2);
    const tx = fx - i;
    const ty = fy - j;
    const a = coarse[j * cw + i];
    const b = coarse[j * cw + i + 1];
    const c = coarse[(j + 1) * cw + i];
    const d = coarse[(j + 1) * cw + i + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };

  // Bucket hash for the exact pass near the shore.
  const hPad = CLAMP + 2 * COARSE;
  const hx0 = grid.minE - hPad;
  const hy0 = minN - hPad;
  const hw = Math.ceil((maxE - grid.minE + 2 * hPad) / BUCKET);
  const hh = Math.ceil((grid.maxN - minN + 2 * hPad) / BUCKET);
  const buckets: number[][] = Array.from({ length: hw * hh }, () => []);
  for (let s = 0; s < segCount; s++) {
    const [ax, ay, bx, by] = segA(s);
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - hx0) / BUCKET));
    const i1 = Math.min(hw - 1, Math.floor((Math.max(ax, bx) - hx0) / BUCKET));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - hy0) / BUCKET));
    const j1 = Math.min(hh - 1, Math.floor((Math.max(ay, by) - hy0) / BUCKET));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) buckets[j * hw + i].push(s);
  }

  const coarseErr = COARSE * 0.75 + 1;
  const dist = new Float64Array(grid.width * grid.height);
  for (let j = 0; j < grid.height; j++) {
    const py = grid.maxN - j * grid.step;
    for (let i = 0; i < grid.width; i++) {
      const px = grid.minE + i * grid.step;
      const dc = coarseAt(px, py);
      let d: number;
      if (!Number.isFinite(dc) || Math.abs(dc) > CLAMP + coarseErr) {
        d = dc > 0 ? CLAMP : -CLAMP;
      } else {
        const r = Math.abs(dc) + coarseErr;
        best.d2 = Infinity;
        const i0 = Math.max(0, Math.floor((px - r - hx0) / BUCKET));
        const i1 = Math.min(hw - 1, Math.floor((px + r - hx0) / BUCKET));
        const j0 = Math.max(0, Math.floor((py - r - hy0) / BUCKET));
        const j1 = Math.min(hh - 1, Math.floor((py + r - hy0) / BUCKET));
        for (let bj = j0; bj <= j1; bj++) for (let bi = i0; bi <= i1; bi++) for (const s of buckets[bj * hw + bi]) visit(s, px, py);
        if (best.s < 0) d = dc;
        else {
          const e = Math.sqrt(best.d2);
          d = waterSide(px, py) ? e : -e;
        }
      }
      dist[j * grid.width + i] = d;
    }
  }

  // --- lakes and rivers ---------------------------------------------------------
  const polygons: Line[][] = [];
  const relWayIds = new Set<number>();
  for (const r of rels) {
    if (!isWater(r.tags) || r.tags?.type !== 'multipolygon') continue;
    const memberWays = r.members.filter((m) => m.type === 'way' && ways.has(m.ref));
    memberWays.forEach((m) => relWayIds.add(m.ref));
    const rings = joinWays(memberWays.map((m) => ways.get(m.ref)!.nodes), true)
      .filter((ids) => ids.length > 3 && ids[0] === ids[ids.length - 1])
      .map(toLine);
    if (rings.length) polygons.push(rings);
  }
  for (const w of ways.values()) {
    if (!isWater(w.tags) || relWayIds.has(w.id)) continue;
    if (w.nodes.length > 3 && w.nodes[0] === w.nodes[w.nodes.length - 1]) polygons.push([toLine(w.nodes)]);
  }

  for (const rings of polygons) {
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const r of rings) {
      for (let k = 0; k < r.length; k += 2) {
        bx0 = Math.min(bx0, r[k]); bx1 = Math.max(bx1, r[k]);
        by0 = Math.min(by0, r[k + 1]); by1 = Math.max(by1, r[k + 1]);
      }
    }
    const i0 = Math.max(0, Math.floor((bx0 - CLAMP - grid.minE) / grid.step));
    const i1 = Math.min(grid.width - 1, Math.ceil((bx1 + CLAMP - grid.minE) / grid.step));
    const j0 = Math.max(0, Math.floor((grid.maxN - by1 - CLAMP) / grid.step));
    const j1 = Math.min(grid.height - 1, Math.ceil((grid.maxN - by0 + CLAMP) / grid.step));
    for (let j = j0; j <= j1; j++) {
      const py = grid.maxN - j * grid.step;
      for (let i = i0; i <= i1; i++) {
        const px = grid.minE + i * grid.step;
        let d2 = Infinity;
        let inside = false;
        for (const r of rings) {
          for (let k = 0; k + 3 < r.length; k += 2) {
            const ax = r[k], ay = r[k + 1], bx = r[k + 2], by = r[k + 3];
            if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
            const dx = bx - ax, dy = by - ay;
            const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
            const qx = ax + t * dx - px, qy = ay + t * dy - py;
            d2 = Math.min(d2, qx * qx + qy * qy);
          }
        }
        const d = inside ? Math.sqrt(d2) : -Math.sqrt(d2);
        const idx = j * grid.width + i;
        if (d > dist[idx]) dist[idx] = d;
      }
    }
  }

  const out = new Int16Array(dist.length);
  let water = 0;
  for (let k = 0; k < dist.length; k++) {
    const d = Math.max(-CLAMP, Math.min(CLAMP, dist[k]));
    if (d > 0) water++;
    out[k] = Math.round(d / SCALE);
  }

  const meta: CoastMeta = {
    ...grid,
    scale: SCALE,
    clamp: CLAMP,
    coastlineWays: coastWays.length,
    waterPolygons: polygons.length,
    osmTimestamp: osm.osm3s?.timestamp_osm_base ?? null,
    generated: new Date().toISOString(),
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'coast.bin'), Buffer.from(out.buffer));
  writeFileSync(join(OUT_DIR, 'coast.json'), JSON.stringify(meta, null, 2));
  console.log(
    `coast: ${coastWays.length} kystlinje-ways i ${chains.length} kjeder (${segCount} segmenter), ${polygons.length} vannflater, ${((water / dist.length) * 100).toFixed(1)} % vann`,
  );
  if (!coastWays.length) console.warn('  Ingen natural=coastline i OSM-dataene: alt utenom innsjøer blir land.');
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
