import * as THREE from 'three';
import type { BuildingProps } from '../data/formats';

/** Facade style codes shared with the facade shader (aInfo.x). */
export const STYLE = { roof: 0, plaster: 1, brick: 2, wood: 3, bryggen: 4 } as const;
export type FacadeStyle = (typeof STYLE)[keyof typeof STYLE];

/** Window modes (aInfo.w). */
export const WINDOWS = { none: 0, normal: 1, shop: 2 } as const;

const NO_WINDOWS = new Set([
  'garage', 'garages', 'shed', 'carport', 'roof', 'parking', 'service', 'transformer_tower',
  'hut', 'storage_tank', 'toilets', 'bunker', 'kiosk', 'old_telephone_booth', 'construction',
]);
const WOOD_TYPES = new Set([
  'house', 'detached', 'semidetached_house', 'terrace', 'residential', 'apartments', 'farm',
  'cabin', 'bungalow', 'shed', 'hut', 'boathouse',
]);
const SHOP_TYPES = new Set(['retail', 'commercial', 'supermarket']);

/** Footprint area and wall height below which a residential building is drawn as a Bergen timber house. */
const WOOD_MAX_AREA = 260;
const WOOD_MAX_WALL = 13;

export function hash01(id: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/**
 * Facade style from OSM: Bryggen cluster, then building:material, then type and size
 * (small residential = timber, else brick or plaster).
 */
export function facadeStyle(p: BuildingProps, area: number, wallTop: number): { style: FacadeStyle; windows: number } {
  const windows = NO_WINDOWS.has(p.building)
    ? WINDOWS.none
    : SHOP_TYPES.has(p.building) && wallTop > 5
      ? WINDOWS.shop
      : WINDOWS.normal;
  if (p.bryggen) return { style: STYLE.bryggen, windows };
  switch (p.material) {
    case 'wood':
      return { style: STYLE.wood, windows };
    case 'brick':
      return { style: STYLE.brick, windows };
    case 'stone':
    case 'concrete':
    case 'plaster':
    case 'glass':
    case 'metal':
    case 'steel':
      return { style: STYLE.plaster, windows };
  }
  if (WOOD_TYPES.has(p.building) && area < WOOD_MAX_AREA && wallTop <= WOOD_MAX_WALL) return { style: STYLE.wood, windows };
  return { style: hash01(p.id, 7) < 0.35 ? STYLE.brick : STYLE.plaster, windows };
}

const pal = (...c: string[]) => c.map((s) => new THREE.Color(s));

const WALLS: Record<Exclude<FacadeStyle, 0>, THREE.Color[]> = {
  [STYLE.plaster]: pal('#d4cdbf', '#c6bfb2', '#ddd5c4', '#b8b2a7', '#cfc4ad', '#a9a69f', '#e2dccd', '#c2b59c'),
  [STYLE.brick]: pal('#8d4b37', '#9a5841', '#7b4232', '#a56a4e', '#83503f'),
  // White dominates the old timber districts; the rest are the soft pastels of Nordnes and Fjellsiden.
  [STYLE.wood]: pal(
    '#eeebe3', '#f1efe8', '#e8e4da', '#ebe7dc', '#eeebe3',
    '#e5d6a4', '#d9c48a', '#c7d2d3', '#cfd6c1', '#e2cdc2', '#d8d4cb',
  ),
  [STYLE.bryggen]: pal('#8f2c1f', '#a3361f', '#7c2a1c', '#c88a32', '#d8ad4a', '#e8e0cc', '#6f3b22'),
};

const ROOFS = {
  flat: pal('#6f6e69', '#7a7873', '#5f5f5b'),
  pitched: pal('#3f3d3c', '#4a4744', '#6a3527', '#5b2f24', '#434140'),
  bryggen: pal('#6a3324', '#5a2a1f', '#3b3633'),
};

/** Plain OSM colour words read as building paint, not as pure screen colours. */
const NAMED: Record<string, string> = {
  red: '#9a2f22', darkred: '#7c2a1c', orange: '#c9822f', yellow: '#d9b24a', white: '#ece8de',
  brown: '#6f3b22', beige: '#d8c8a8', black: '#2b2a29', gray: '#8c8c88', grey: '#8c8c88',
  lightgray: '#bdbab3', lightgrey: '#bdbab3', 'light gray': '#bdbab3', darkgrey: '#555451', darkgray: '#555451',
  green: '#5e7350', darkgreen: '#3f5038', blue: '#4f6a80', aqua: '#7fb2b0', cream: '#efe6cc',
};

export function tagColour(v: string | null): THREE.Color | null {
  if (!v) return null;
  const key = v.trim().toLowerCase();
  const css = NAMED[key] ?? key;
  if (typeof CSS === 'undefined' || !CSS.supports('color', css)) return null;
  const c = new THREE.Color(css);
  const floor = 0.03;
  return c.setRGB(Math.max(c.r, floor), Math.max(c.g, floor), Math.max(c.b, floor));
}

export function wallColour(p: BuildingProps, style: FacadeStyle): THREE.Color {
  const tagged = tagColour(p.colour);
  if (tagged) return tagged;
  const list = WALLS[style === STYLE.roof ? STYLE.plaster : style];
  return list[Math.floor(hash01(p.id, 1) * list.length)].clone();
}

export function roofColour(p: BuildingProps, style: FacadeStyle, pitched: boolean): THREE.Color {
  const tagged = tagColour(p.roofColour);
  if (tagged) return tagged;
  const list = style === STYLE.bryggen ? ROOFS.bryggen : pitched ? ROOFS.pitched : ROOFS.flat;
  return list[Math.floor(hash01(p.id, 2) * list.length)].clone();
}
