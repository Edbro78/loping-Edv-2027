/**
 * The same four Gerstner trains the water shader uses. Not a measured sea state.
 * dir is east/south, matching the local frame (+x east, +z south).
 */
export const WAVE_TRAINS: { dir: [number, number]; length: number; amp: number; steep: number; open: boolean }[] = [
  { dir: [0.82, 0.57], length: 52, amp: 0.32, steep: 0.55, open: true },
  { dir: [-0.48, 0.88], length: 33, amp: 0.16, steep: 0.5, open: true },
  { dir: [0.25, -0.97], length: 18, amp: 0.07, steep: 0.65, open: false },
  { dir: [-0.93, -0.36], length: 14, amp: 0.04, steep: 0.6, open: false },
];

const G = 9.81;

type Train = { dx: number; dz: number; k: number; amp: number; steep: number; omega: number; open: boolean };

const TRAINS: Train[] = WAVE_TRAINS.map((t) => {
  const len = Math.hypot(t.dir[0], t.dir[1]);
  const k = (Math.PI * 2) / t.length;
  return {
    dx: t.dir[0] / len,
    dz: t.dir[1] / len,
    k,
    amp: t.amp,
    steep: t.steep,
    omega: Math.sqrt(G * k),
    open: t.open,
  };
});

const shelterOf = (shore: number) => {
  const t = Math.min(1, Math.max(0, (shore - 20) / 160));
  return t * t * (3 - 2 * t);
};

/** Displacement and horizontal normal tilt at a point. Matches b3dWave in the water shader. */
export function sampleWave(x: number, z: number, shore: number, time: number) {
  const shelter = shelterOf(Math.max(shore, 0));
  let y = 0;
  let nx = 0;
  let nz = 0;
  for (const t of TRAINS) {
    const amp = t.amp * (t.open ? shelter : 0.6 + 0.4 * shelter);
    const f = t.k * (t.dx * x + t.dz * z) - t.omega * time;
    const s = Math.sin(f);
    const c = Math.cos(f);
    y += amp * s;
    nx -= t.dx * t.k * amp * c;
    nz -= t.dz * t.k * amp * c;
  }
  return { y, nx, nz };
}
