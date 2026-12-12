/**
 * public/bergen3d/boats.json from data/bergen3d/osm/boats.json and the coast grid.
 *
 * Ferry: the Beffen route relation (across Vågen).
 * Cruise ship: alongside the Skoltegrunnskaien quay polygon, shifted into the water.
 * Moored boats: the wet end of OSM piers and marinas that touch Vågen.
 * Sail loop: the Beffen track shifted 16 m toward open water. Not a mapped sailing route.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ORIGIN } from '../../src/bergen3d/geo/area';
import { latLonToUtm } from '../../src/bergen3d/geo/utm';
import { indexOsm, type Osm, type OsmRel, type OsmWay } from './osm';

const ROOT = resolve(import.meta.dirname, '../..');
const OSM_FILE = join(ROOT, 'data/bergen3d/osm/boats.json');
const COAST_JSON = join(ROOT, 'public/bergen3d/coast.json');
const COAST_BIN = join(ROOT, 'public/bergen3d/coast.bin');
const OUT = join(ROOT, 'public/bergen3d/boats.json');

const BEFFEN = 5843637;
const SKOLTEN = 5899038;
type XZ = [number, number];
type Coast = { minE: number; maxN: number; width: number; height: number; step: number; scale: number; values: Int16Array };

function loadCoast(): Coast {
  const meta = JSON.parse(readFileSync(COAST_JSON, 'utf8')) as Coast;
  const buf = readFileSync(COAST_BIN);
  meta.values = new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
  return meta;
}

function shoreAt(c: Coast, x: number, z: number): number {
  const fx = (x + ORIGIN.e - c.minE) / c.step;
  const fz = (c.maxN - (ORIGIN.n - z)) / c.step;
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  if (i < 0 || j < 0 || i >= c.width - 1 || j >= c.height - 1) return -999;
  const tx = fx - i;
  const tz = fz - j;
  const at = (ii: number, jj: number) => c.values[jj * c.width + ii] * c.scale;
  return (at(i, j) * (1 - tx) + at(i + 1, j) * tx) * (1 - tz) + (at(i, j + 1) * (1 - tx) + at(i + 1, j + 1) * tx) * tz;
}

function localOf(nodes: Map<number, { lat: number; lon: number }>, id: number): XZ | null {
  const n = nodes.get(id);
  if (!n) return null;
  const u = latLonToUtm(n.lat, n.lon, 32);
  return [u.e - ORIGIN.e, ORIGIN.n - u.n];
}

function wayLine(nodes: Map<number, { lat: number; lon: number }>, way: OsmWay): XZ[] {
  const out: XZ[] = [];
  for (const id of way.nodes) {
    const p = localOf(nodes, id);
    if (!p) continue;
    const prev = out[out.length - 1];
    if (prev && Math.hypot(prev[0] - p[0], prev[1] - p[1]) < 0.4) continue;
    out.push(p);
  }
  return out;
}

function lengthOf(pts: XZ[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

function near(pts: XZ[], x: number, z: number, r: number): boolean {
  const r2 = r * r;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], az = pts[i - 1][1], bx = pts[i][0], bz = pts[i][1];
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const qx = ax + t * dx - x, qz = az + t * dz - z;
    if (qx * qx + qz * qz <= r2) return true;
  }
  return false;
}

/** OSM duration: hh:mm:ss, mm:ss, or a bare number taken as minutes. */
function durationSeconds(v: string | undefined): { sec: number; note: string } | null {
  if (!v) return null;
  if (v.includes(':')) {
    const p = v.split(':').map(Number);
    if (p.some((n) => !Number.isFinite(n))) return null;
    const sec = p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : NaN;
    return Number.isFinite(sec) && sec > 0 ? { sec, note: `OSM duration ${v}` } : null;
  }
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? { sec: n * 60, note: `OSM duration=${v} tolket som minutter` } : null;
}

function routeLine(rel: OsmRel, ways: Map<number, OsmWay>, nodes: Map<number, { lat: number; lon: number }>): XZ[] {
  const out: XZ[] = [];
  for (const m of rel.members) {
    if (m.type !== 'way') continue;
    const w = ways.get(m.ref);
    if (!w) continue;
    let line = wayLine(nodes, w);
    if (line.length < 2) continue;
    const prev = out[out.length - 1];
    if (prev) {
      const d0 = Math.hypot(line[0][0] - prev[0], line[0][1] - prev[1]);
      const d1 = Math.hypot(line[line.length - 1][0] - prev[0], line[line.length - 1][1] - prev[1]);
      if (d1 < d0) line = [...line].reverse();
    }
    for (const p of line) {
      const last = out[out.length - 1];
      if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.5) continue;
      out.push(p);
    }
  }
  return out;
}

function longestEdge(pts: XZ[]): { a: XZ; b: XZ } | null {
  let best: { a: XZ; b: XZ } | null = null;
  let bestL = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (l > bestL) {
      bestL = l;
      best = { a: pts[i - 1], b: pts[i] };
    }
  }
  return best;
}

/** Ferry track shifted 16 m toward the wetter side. Not a mapped sailing route. */
function offsetTrack(c: Coast, ferry: XZ[]): XZ[] {
  const out: XZ[] = [];
  for (let i = 0; i < ferry.length; i += 2) {
    const p = ferry[i];
    const q = ferry[Math.min(ferry.length - 1, i + 1)];
    const dx = q[0] - p[0];
    const dz = q[1] - p[1];
    const l = Math.hypot(dx, dz) || 1;
    let nx = -dz / l;
    let nz = dx / l;
    if (shoreAt(c, p[0] + nx * 16, p[1] + nz * 16) < shoreAt(c, p[0] - nx * 16, p[1] - nz * 16)) {
      nx = -nx;
      nz = -nz;
    }
    const x = p[0] + nx * 16;
    const z = p[1] + nz * 16;
    if (shoreAt(c, x, z) < 6) continue;
    const last = out[out.length - 1];
    if (last && Math.hypot(last[0] - x, last[1] - z) < 18) continue;
    out.push([Math.round(x), Math.round(z)]);
  }
  return out.length >= 4 ? out : [];
}

function main() {
  if (!existsSync(OSM_FILE)) throw new Error(`Mangler ${OSM_FILE}. Kjør: npx tsx scripts/bergen3d/fetch-osm.ts boats`);
  const osm = JSON.parse(readFileSync(OSM_FILE, 'utf8')) as Osm;
  const { nodes, ways, rels } = indexOsm(osm);
  const coast = loadCoast();
  const nodeMap = nodes as Map<number, { lat: number; lon: number }>;

  const beffen = rels.find((r) => r.id === BEFFEN);
  if (!beffen) throw new Error('Fant ikke Beffen-relasjonen (5843637) i OSM-uttrekket.');
  const ferryPts = routeLine(beffen, ways, nodeMap);
  const ferryLen = lengthOf(ferryPts);
  const dur = durationSeconds(beffen.tags?.duration);
  let speed: number | null = null;
  let speedNote = 'ingen brukbar fart fra OSM';
  if (dur && ferryLen > 20) {
    const v = ferryLen / dur.sec;
    if (v >= 0.4 && v <= 8) {
      speed = Math.round(v * 100) / 100;
      speedNote = `${dur.note}, ${Math.round(ferryLen)} m på ${Math.round(dur.sec)} s`;
    } else speedNote = `${dur.note} gir ${v.toFixed(1)} m/s over ${Math.round(ferryLen)} m, utenfor 0,4–8 m/s`;
  }

  const skolten = rels.find((r) => r.id === SKOLTEN);
  if (!skolten) throw new Error('Fant ikke Skoltegrunnskaien (5899038) i OSM-uttrekket.');
  let cruise: { osm: string; name: string; x: number; z: number; heading: number; quayLength: number; length: number } | null = null;
  let bestEdge = 0;
  for (const m of skolten.members) {
    if (m.type !== 'way' || m.role === 'inner') continue;
    const w = ways.get(m.ref);
    if (!w) continue;
    const edge = longestEdge(wayLine(nodeMap, w));
    if (!edge) continue;
    const l = Math.hypot(edge.b[0] - edge.a[0], edge.b[1] - edge.a[1]);
    if (l < bestEdge) continue;
    const mx = (edge.a[0] + edge.b[0]) / 2;
    const mz = (edge.a[1] + edge.b[1]) / 2;
    const dx = (edge.b[0] - edge.a[0]) / l;
    const dz = (edge.b[1] - edge.a[1]) / l;
    // Normal pointing to the wetter side.
    let nx = -dz, nz = dx;
    if (shoreAt(coast, mx + nx * 8, mz + nz * 8) < shoreAt(coast, mx - nx * 8, mz - nz * 8)) { nx = -nx; nz = -nz; }
    const length = Math.min(l * 0.85, 250);
    const beam = length * 0.15;
    const x = mx + nx * (beam / 2 + 6);
    const z = mz + nz * (beam / 2 + 6);
    if (shoreAt(coast, x, z) < 2) continue;
    bestEdge = l;
    cruise = {
      osm: `r${skolten.id}`, name: skolten.tags?.name ?? 'Skoltegrunnskaien',
      x: Math.round(x), z: Math.round(z), heading: Math.atan2(dz, dx),
      quayLength: Math.round(l), length: Math.round(length),
    };
  }

  const loop = offsetTrack(coast, ferryPts);

  // Vågen: within reach of the Beffen track, but not past its west end (Nordnes/Byfjorden) or south of Torget.
  const inVagen = (x: number, z: number) => z < 50 && z > -750 && x > -540 && x < 60 && near(ferryPts, x, z, 430);

  const moored: { kind: 'skiff' | 'sail'; x: number; z: number; heading: number; osm: string; name: string | null }[] = [];
  const skip = { shore: 0, vagen: 0 };
  for (const w of ways.values()) {
    const t = w.tags;
    if (!t || (t.man_made !== 'pier' && t.leisure !== 'marina' && t.man_made !== 'quay')) continue;
    const line = wayLine(nodeMap, w);
    if (line.length < 2) continue;
    let wet = line[0];
    let wetS = -Infinity;
    for (const p of line) {
      const s = shoreAt(coast, p[0], p[1]);
      if (s > wetS) { wetS = s; wet = p; }
    }
    const e = 6;
    const gx = shoreAt(coast, wet[0] + e, wet[1]) - shoreAt(coast, wet[0] - e, wet[1]);
    const gz = shoreAt(coast, wet[0], wet[1] + e) - shoreAt(coast, wet[0], wet[1] - e);
    const gl = Math.hypot(gx, gz) || 1;
    let x = wet[0], z = wet[1];
    for (let s = 0; s <= 30 && shoreAt(coast, x, z) < 4; s += 2) {
      x = wet[0] + (gx / gl) * s;
      z = wet[1] + (gz / gl) * s;
    }
    if (shoreAt(coast, x, z) < 3) { skip.shore++; continue; }
    if (!inVagen(x, z)) { skip.vagen++; continue; }
    moored.push({
      kind: w.id % 3 === 0 ? 'sail' : 'skiff',
      x: Math.round(x), z: Math.round(z),
      heading: Math.atan2(line[line.length - 1][1] - line[0][1], line[line.length - 1][0] - line[0][0]),
      osm: `w${w.id}`,
      name: t.name ?? null,
    });
  }

  const file = {
    moored,
    ferry: {
      osm: `r${beffen.id}`,
      name: beffen.tags?.name ?? 'Beffen',
      from: beffen.tags?.from ?? null,
      to: beffen.tags?.to ?? null,
      points: ferryPts.map((p) => [Math.round(p[0]), Math.round(p[1])] as XZ),
      length: Math.round(ferryLen),
      speedMps: speed,
      speedNote,
    },
    cruise,
    sailLoop: loop,
    sailLoopNote: loop.length
      ? 'Beffen-ruten forskjøvet 16 m mot åpent vann. Ikke en kartlagt seilrute.'
      : 'Beffen-ruten lot seg ikke forskyve ut i vannet.',
    osmTimestamp: osm.osm3s?.timestamp_osm_base ?? null,
    generated: new Date().toISOString(),
  };
  mkdirSync(join(ROOT, 'public/bergen3d'), { recursive: true });
  writeFileSync(OUT, JSON.stringify(file));
  console.log(`moored ${moored.length} (forkastet land ${skip.shore}, utenfor Vågen ${skip.vagen}), ferry ${file.ferry.length} m, ${speedNote}`);
  console.log(`cruise ${cruise ? `${cruise.length} m på kai ${cruise.quayLength} m` : 'ingen'}`);
  console.log(`sail loop ${loop.length} punkter, ${Math.round(lengthOf(loop))} m`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
