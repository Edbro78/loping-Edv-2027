import type { RoofShape } from '../data/formats';

export type V2 = { x: number; z: number };

/** Linear function L(x, z) = ax·x + az·z + c. */
export type Lin = { ax: number; az: number; c: number };
export const evalLin = (l: Lin, x: number, z: number) => l.ax * x + l.az * z + l.c;

/** Oriented box of a footprint: u = ridge axis, v = across the ridge (slope direction). */
export type Frame = { cx: number; cz: number; ux: number; uz: number; vx: number; vz: number; hl: number; hw: number };

function frameFor(pts: V2[], ux: number, uz: number): Frame {
  const vx = -uz;
  const vz = ux;
  let a0 = Infinity, a1 = -Infinity, d0 = Infinity, d1 = -Infinity;
  for (const p of pts) {
    const a = p.x * ux + p.z * uz;
    const d = p.x * vx + p.z * vz;
    a0 = Math.min(a0, a); a1 = Math.max(a1, a);
    d0 = Math.min(d0, d); d1 = Math.max(d1, d);
  }
  const am = (a0 + a1) / 2;
  const dm = (d0 + d1) / 2;
  return { cx: am * ux + dm * vx, cz: am * uz + dm * vz, ux, uz, vx, vz, hl: (a1 - a0) / 2, hw: (d1 - d0) / 2 };
}

/**
 * Ridge frame. With roof:direction the slope faces that compass bearing; otherwise the ridge runs
 * along the long side of the minimum-area rectangle (short side with roof:orientation=across).
 */
export function roofFrame(pts: V2[], directionDeg: number | null, across: boolean): Frame {
  if (directionDeg != null) {
    const t = (directionDeg * Math.PI) / 180;
    // Compass bearing → local (x east, z south): north = -z.
    const vx = Math.sin(t);
    const vz = -Math.cos(t);
    return frameFor(pts, vz, -vx);
  }
  let best: Frame | null = null;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const len = Math.hypot(q.x - p.x, q.z - p.z);
    if (len < 0.3) continue;
    const f = frameFor(pts, (q.x - p.x) / len, (q.z - p.z) / len);
    if (!best || f.hl * f.hw < best.hl * best.hw) best = f;
  }
  if (!best) best = frameFor(pts, 1, 0);
  const longAlongU = best.hl >= best.hw;
  return longAlongU !== across ? best : frameFor(pts, best.vx, best.vz);
}

const PITCH = (40 * Math.PI) / 180;
const SKILLION_PITCH = (15 * Math.PI) / 180;

/** Roof height used when OSM gives neither roof:height nor roof:levels. */
export function defaultRoofHeight(shape: RoofShape, f: Frame, pitchDeg?: number): number {
  const pitch = pitchDeg != null ? (pitchDeg * Math.PI) / 180 : PITCH;
  if (shape === 'skillion') return 2 * f.hw * Math.tan(SKILLION_PITCH);
  if (shape === 'pyramidal') return Math.min(f.hw, f.hl) * Math.tan(pitch);
  return f.hw * Math.tan(pitch);
}

/**
 * Roof surface as min over planes: height = roofH · max(0, minₖ Lₖ). Each Lₖ is 1 at the ridge or apex
 * and 0 at the eaves, so the walls and the roof meet exactly.
 */
export function roofPlanes(shape: RoofShape, f: Frame): Lin[] {
  const hw = Math.max(f.hw, 0.5);
  const hl = Math.max(f.hl, 0.5);
  const lin = (ka: number, kd: number, k0: number): Lin => {
    const ax = ka * f.ux + kd * f.vx;
    const az = ka * f.uz + kd * f.vz;
    return { ax, az, c: k0 - ax * f.cx - az * f.cz };
  };
  switch (shape) {
    case 'gabled':
      return [lin(0, -1 / hw, 1), lin(0, 1 / hw, 1)];
    case 'hipped':
      return [lin(0, -1 / hw, 1), lin(0, 1 / hw, 1), lin(-1 / hw, 0, hl / hw), lin(1 / hw, 0, hl / hw)];
    case 'pyramidal':
      return [lin(0, -1 / hw, 1), lin(0, 1 / hw, 1), lin(-1 / hl, 0, 1), lin(1 / hl, 0, 1)];
    case 'skillion':
      return [lin(0, -0.5 / hw, 0.5)];
    default:
      return [];
  }
}

/** Sutherland–Hodgman against f ≤ 0. */
export function clipHalfplane(poly: V2[], f: (x: number, z: number) => number): V2[] {
  const out: V2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const fc = f(cur.x, cur.z);
    const fp = f(prev.x, prev.z);
    if ((fc <= 0) !== (fp <= 0)) {
      const t = fp / (fp - fc);
      out.push({ x: prev.x + (cur.x - prev.x) * t, z: prev.z + (cur.z - prev.z) * t });
    }
    if (fc <= 0) out.push(cur);
  }
  return out.filter((p, i) => {
    const q = out[(i + out.length - 1) % out.length];
    return out.length < 2 || Math.abs(p.x - q.x) + Math.abs(p.z - q.z) > 1e-4;
  });
}
