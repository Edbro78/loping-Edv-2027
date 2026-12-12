import { latLonToUtm, utmToLatLon, type Utm } from './utm';

/** Modelled area: Vågen, Bryggen, Torget, Torgallmenningen, Festplassen, Lille Lungegårdsvann, Nordnes, lower Fløyen. */
export const BBOX = { s: 60.385, n: 60.402, w: 5.305, e: 5.345 } as const;

export const UTM_ZONE = 32;

/** Torget (Fisketorget). Local frame origin; 1 unit = 1 m. */
export const ORIGIN_LATLON = { lat: 60.3946, lon: 5.3248 } as const;
export const ORIGIN: Utm = latLonToUtm(ORIGIN_LATLON.lat, ORIGIN_LATLON.lon, UTM_ZONE);

/** Terrain and coast raster spacing in metres. */
export const GRID_STEP = 2;

/**
 * Three.js frame: +x = east, +y = up (metres above NN2000), +z = south.
 * UTM north therefore maps to -z.
 */
export const utmToLocal = (e: number, n: number) => ({ x: e - ORIGIN.e, z: ORIGIN.n - n });
export const localToUtm = (x: number, z: number): Utm => ({ e: x + ORIGIN.e, n: ORIGIN.n - z });
export const latLonToLocal = (lat: number, lon: number) => {
  const u = latLonToUtm(lat, lon, UTM_ZONE);
  return utmToLocal(u.e, u.n);
};
export const localToLatLon = (x: number, z: number) => {
  const u = localToUtm(x, z);
  return utmToLatLon(u.e, u.n, UTM_ZONE);
};

/** Raster grid in UTM 32N, row 0 = north edge, node-aligned samples. */
export type GridSpec = { minE: number; maxN: number; width: number; height: number; step: number };

/** UTM-aligned grid that covers the whole lat/lon BBOX. */
export function areaGrid(step = GRID_STEP): GridSpec {
  const corners = [
    latLonToUtm(BBOX.s, BBOX.w, UTM_ZONE),
    latLonToUtm(BBOX.s, BBOX.e, UTM_ZONE),
    latLonToUtm(BBOX.n, BBOX.w, UTM_ZONE),
    latLonToUtm(BBOX.n, BBOX.e, UTM_ZONE),
  ];
  const minE = Math.floor(Math.min(...corners.map((c) => c.e)) / step) * step;
  const maxE = Math.ceil(Math.max(...corners.map((c) => c.e)) / step) * step;
  const minN = Math.floor(Math.min(...corners.map((c) => c.n)) / step) * step;
  const maxN = Math.ceil(Math.max(...corners.map((c) => c.n)) / step) * step;
  return {
    minE,
    maxN,
    width: Math.round((maxE - minE) / step) + 1,
    height: Math.round((maxN - minN) / step) + 1,
    step,
  };
}
