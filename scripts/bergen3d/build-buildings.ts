/**
 * Converts data/bergen3d/osm/buildings.json (Overpass) into public/bergen3d/buildings.geojson.
 *
 * Height: OSM height → building:levels × 3.2 m → estimate (marked 'estimate'): 1 storey for
 * garages, sheds and carports, otherwise 3–5 storeys picked from the OSM id.
 * Buildings that contain building:part features are replaced by their parts (Simple 3D Buildings).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { areaGrid, UTM_ZONE } from '../../src/bergen3d/geo/area';
import { latLonToUtm } from '../../src/bergen3d/geo/utm';
import {
  LEVEL_HEIGHT,
  type BuildingProps,
  type BuildingsMeta,
  type RoofShape,
} from '../../src/bergen3d/data/formats';
import { indexOsm, isClosed, joinWays, type Osm, type OsmTags } from './osm';

const ROOT = resolve(import.meta.dirname, '../..');
const IN_FILE = join(ROOT, 'data/bergen3d/osm/buildings.json');
const OUT_DIR = join(ROOT, 'public/bergen3d');

const ROOF_MAP: Record<string, RoofShape> = {
  flat: 'flat',
  gabled: 'gabled',
  'half-hipped': 'gabled',
  gambrel: 'gabled',
  saltbox: 'gabled',
  double_saltbox: 'gabled',
  quadruple_saltbox: 'gabled',
  hipped: 'hipped',
  mansard: 'hipped',
  pyramidal: 'pyramidal',
  skillion: 'skillion',
};

const COMPASS: Record<string, number> = {
  N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
  S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5,
};

/** Metres from an OSM length value; null for missing, feet or unparseable values. */
function metres(v: string | undefined): number | null {
  if (!v || /['"]|ft/.test(v)) return null;
  const n = parseFloat(v.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function count(v: string | undefined): number | null {
  const n = metres(v);
  return n == null ? null : Math.round(n);
}

const SINGLE_STOREY = new Set(['garage', 'garages', 'shed', 'carport']);

/** Storeys when OSM has neither height nor building:levels: 1 for small outbuildings, else 3–5. */
const estimateLevels = (building: string | undefined, id: number) =>
  building && SINGLE_STOREY.has(building) ? 1 : 3 + (id % 3);

type Ring = [number, number][];

function pointInRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const centroid = (ring: Ring): [number, number] => {
  let x = 0, y = 0;
  const n = ring.length - 1;
  for (let i = 0; i < n; i++) { x += ring[i][0]; y += ring[i][1]; }
  return [x / n, y / n];
};

function props(id: string, numericId: number, tags: OsmTags, part: boolean): BuildingProps {
  const height = metres(tags.height);
  const levelsTag = count(tags['building:levels']);
  const roofLevels = count(tags['roof:levels']) ?? 0;
  const shapeTag = tags['roof:shape'] ?? null;
  const roofShape: RoofShape = (shapeTag && ROOF_MAP[shapeTag]) || 'flat';
  const minLevel = count(tags['building:min_level']);
  const dirTag = tags['roof:direction'];
  const dir = dirTag == null ? null : COMPASS[dirTag.toUpperCase()] ?? metres(dirTag);

  const heightSource: BuildingProps['heightSource'] =
    height != null ? 'height' : levelsTag != null && levelsTag > 0 ? 'levels' : 'estimate';
  return {
    id,
    building: tags.building ?? tags['building:part'] ?? 'yes',
    part,
    name: tags.name ?? null,
    heightSource,
    height,
    levels: heightSource === 'estimate' ? estimateLevels(tags.building, numericId) : (levelsTag ?? 0),
    roofLevels,
    minHeight: metres(tags.min_height) ?? (minLevel != null ? minLevel * LEVEL_HEIGHT : 0),
    roofShape,
    roofShapeOsm: shapeTag && shapeTag === roofShape ? null : shapeTag,
    roofHeight: metres(tags['roof:height']),
    roofDirection: dir ?? null,
    roofAcross: tags['roof:orientation'] === 'across',
    colour: tags['building:colour'] ?? null,
    roofColour: tags['roof:colour'] ?? null,
    material: tags['building:material'] ?? null,
    heritage: !!tags.heritage,
    bryggen: false,
    roofAssumed: false,
  };
}

type Metric = { pts: [number, number][]; x0: number; y0: number; x1: number; y1: number; area: number };

function toMetric(ring: Ring): Metric {
  const pts = ring.slice(0, -1).map(([lon, lat]) => {
    const u = latLonToUtm(lat, lon, UTM_ZONE);
    return [u.e, u.n] as [number, number];
  });
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    area += ax * by - bx * ay;
  }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { pts, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), area: Math.abs(area) / 2 };
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + t * dx - px, ay + t * dy - py);
}

function polyGap(a: Metric, b: Metric, limit: number): boolean {
  if (a.x0 > b.x1 + limit || b.x0 > a.x1 + limit || a.y0 > b.y1 + limit || b.y0 > a.y1 + limit) return false;
  const near = (p: Metric, q: Metric) =>
    p.pts.some(([x, y]) =>
      q.pts.some((s, i) => {
        const e = q.pts[(i + 1) % q.pts.length];
        return segDist(x, y, s[0], s[1], e[0], e[1]) <= limit;
      }),
    );
  return near(a, b) || near(b, a);
}

function convexHull(points: [number, number][]): [number, number][] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Buildings closer than this count as attached (Bryggen houses share walls). */
const ATTACHED_GAP = 1.5;
/** Untagged buildings larger than this inside the hull are modern blocks, not Bryggen gårder. */
const BRYGGEN_MAX_AREA = 600;
const BRYGGEN_LEVELS = 3;

/**
 * OSM has no polygon for the Bryggen heritage site. Bryggen is taken as the largest cluster of attached
 * heritage-tagged buildings, plus small untagged buildings inside that cluster's convex hull.
 */
function markBryggen(cands: { props: BuildingProps; rings: Ring[]; roofTagged: boolean }[]) {
  const her = cands.filter((c) => c.props.heritage && c.props.material !== 'stone');
  const m = her.map((c) => toMetric(c.rings[0]));
  const parent = her.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < her.length; i++) {
    for (let j = i + 1; j < her.length; j++) {
      if (polyGap(m[i], m[j], ATTACHED_GAP)) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, number[]>();
  her.forEach((_, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  });
  const largest = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  if (largest.length < 20) {
    console.warn(`  Fant ingen tydelig Bryggen-klynge (største heritage-klynge: ${largest.length}).`);
    return;
  }
  const hull = convexHull(largest.flatMap((i) => m[i].pts));
  const members = new Set(largest.map((i) => her[i]));
  for (const c of cands) {
    if (members.has(c)) continue;
    const g = toMetric(c.rings[0]);
    if (g.area > BRYGGEN_MAX_AREA) continue;
    const cx = g.pts.reduce((s, p) => s + p[0], 0) / g.pts.length;
    const cy = g.pts.reduce((s, p) => s + p[1], 0) / g.pts.length;
    if (pointInRing(cx, cy, [...hull, hull[0]])) members.add(c);
  }
  // The front row continues with attached, small gable houses that lack a heritage tag.
  const memberGeo = new Map([...members].map((c) => [c, toMetric(c.rings[0])]));
  for (let grown = true; grown; ) {
    grown = false;
    for (const c of cands) {
      if (members.has(c) || !c.roofTagged || c.props.roofShape !== 'gabled') continue;
      const g = toMetric(c.rings[0]);
      if (g.area > BRYGGEN_MAX_AREA) continue;
      if ([...memberGeo.values()].some((h) => polyGap(g, h, ATTACHED_GAP))) {
        members.add(c);
        memberGeo.set(c, g);
        grown = true;
      }
    }
  }
  for (const c of members) {
    const p = c.props;
    p.bryggen = true;
    if (p.heightSource === 'estimate') p.levels = BRYGGEN_LEVELS;
    if (!c.roofTagged && c.rings.length === 1) {
      p.roofShape = 'gabled';
      p.roofAssumed = true;
    }
  }
}

function main() {
  if (!existsSync(IN_FILE)) throw new Error(`Mangler ${IN_FILE}. Kjør: npm run b3d:osm`);
  const osm = JSON.parse(readFileSync(IN_FILE, 'utf8')) as Osm;
  const { nodes, ways, rels } = indexOsm(osm);
  const grid = areaGrid();
  const maxE = grid.minE + (grid.width - 1) * grid.step;
  const minN = grid.maxN - (grid.height - 1) * grid.step;

  const ring = (ids: number[]): Ring | null => {
    const out: Ring = [];
    for (const id of ids) {
      const n = nodes.get(id);
      if (!n) return null;
      out.push([Number(n.lon.toFixed(7)), Number(n.lat.toFixed(7))]);
    }
    return out.length >= 4 ? out : null;
  };

  type Candidate = { props: BuildingProps; rings: Ring[]; roofTagged: boolean };
  const candidates: Candidate[] = [];
  const relOuterWays = new Set<number>();

  for (const r of rels) {
    const t = r.tags ?? {};
    const part = !t.building && !!t['building:part'];
    if (!t.building && !part) continue;
    const members = r.members.filter((m) => m.type === 'way' && ways.has(m.ref));
    const outerIds = members.filter((m) => m.role !== 'inner');
    outerIds.forEach((m) => relOuterWays.add(m.ref));
    const outers = joinWays(outerIds.map((m) => ways.get(m.ref)!.nodes), true).filter(isClosed).map(ring);
    const inners = joinWays(members.filter((m) => m.role === 'inner').map((m) => ways.get(m.ref)!.nodes), true)
      .filter(isClosed)
      .map(ring);
    outers.forEach((outer, k) => {
      if (!outer) return;
      const holes = inners.filter((h): h is Ring => !!h && pointInRing(h[0][0], h[0][1], outer));
      candidates.push({
        props: props(`r${r.id}${outers.length > 1 ? `-${k}` : ''}`, r.id, t, part),
        rings: [outer, ...holes],
        roofTagged: !!t['roof:shape'],
      });
    });
  }
  for (const w of ways.values()) {
    const t = w.tags;
    if (!t || (!t.building && !t['building:part'])) continue;
    if (relOuterWays.has(w.id) || !isClosed(w.nodes)) continue;
    const r = ring(w.nodes);
    if (!r) continue;
    candidates.push({ props: props(`w${w.id}`, w.id, t, !t.building), rings: [r], roofTagged: !!t['roof:shape'] });
  }

  // Simple 3D Buildings: an outline that contains parts is drawn by its parts only.
  const parts = candidates.filter((c) => c.props.part);
  const partCentres = parts.map((p) => centroid(p.rings[0]));
  const kept = candidates.filter((c) => c.props.part || !partCentres.some(([x, y]) => pointInRing(x, y, c.rings[0])));
  markBryggen(kept);

  const features = [];
  const bySource = { height: 0, levels: 0, estimate: 0 };
  const byRoof = { flat: 0, gabled: 0, hipped: 0, pyramidal: 0, skillion: 0 };
  const roofMapped: Record<string, number> = {};
  for (const c of kept) {
    const [lon, lat] = centroid(c.rings[0]);
    const u = latLonToUtm(lat, lon, UTM_ZONE);
    if (u.e < grid.minE || u.e > maxE || u.n < minN || u.n > grid.maxN) continue;
    bySource[c.props.heightSource]++;
    byRoof[c.props.roofShape]++;
    if (c.props.roofShapeOsm) roofMapped[c.props.roofShapeOsm] = (roofMapped[c.props.roofShapeOsm] ?? 0) + 1;
    features.push({ type: 'Feature', properties: c.props, geometry: { type: 'Polygon', coordinates: c.rings } });
  }

  const meta: BuildingsMeta = {
    count: features.length,
    parts: features.filter((f) => f.properties.part).length,
    bySource,
    byRoof,
    roofMapped,
    bryggen: {
      buildings: features.filter((f) => f.properties.bryggen).length,
      heritageTagged: features.filter((f) => f.properties.bryggen && f.properties.heritage).length,
      roofAssumed: features.filter((f) => f.properties.roofAssumed).length,
      heightEstimated: features.filter((f) => f.properties.bryggen && f.properties.heightSource === 'estimate').length,
    },
    osmTimestamp: osm.osm3s?.timestamp_osm_base ?? null,
    generated: new Date().toISOString(),
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'buildings.geojson'), JSON.stringify({ type: 'FeatureCollection', bergen3d: meta, features }));
  console.log(
    `buildings: ${meta.count} (${meta.parts} deler), høyde fra height ${bySource.height}, levels ${bySource.levels}, anslått ${bySource.estimate}`,
  );
  console.log(`  tak: ${JSON.stringify(byRoof)}, forenklet: ${JSON.stringify(roofMapped)}`);
  console.log(`  Bryggen: ${JSON.stringify(meta.bryggen)}`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
