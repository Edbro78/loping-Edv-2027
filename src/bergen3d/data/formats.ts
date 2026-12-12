import type { GridSpec } from '../geo/area';

/** Files written by scripts/bergen3d/* into public/bergen3d/. */
export const DATA_DIR = 'bergen3d';

export type TerrainSource = 'kartverket-dtm' | 'fallback-terrarium';

/** terrain.bin: Uint16 per node, height = offset + value * scale (metres, NN2000). */
export type TerrainMeta = GridSpec & {
  source: TerrainSource;
  sourceDetail: string;
  offset: number;
  scale: number;
  minH: number;
  maxH: number;
  /** Nodes without source data (sea in the DTM), stored as `noDataHeight`. */
  noDataCount: number;
  noDataHeight: number;
  generated: string;
};

/** Roof shapes the geometry builder knows. Other OSM values are mapped in build-buildings.ts. */
export type RoofShape = 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'skillion';

/** Metres per storey when only building:levels is known. */
export const LEVEL_HEIGHT = 3.2;

/**
 * Properties of a feature in buildings.geojson. Heights in metres above the lowest ground point
 * of the footprint. Only `heightSource: 'estimate'` contains values not taken from OSM tags.
 */
export type BuildingProps = {
  id: string;
  building: string;
  part: boolean;
  name: string | null;
  /**
   * 'height' = OSM height tag, 'levels' = building:levels × 3.2, 'estimate' = no OSM data:
   * 1 storey for garage/shed/carport, otherwise 3–5 storeys.
   */
  heightSource: 'height' | 'levels' | 'estimate';
  /** OSM height (top including roof); only for heightSource 'height'. */
  height: number | null;
  levels: number;
  roofLevels: number;
  minHeight: number;
  roofShape: RoofShape;
  /** Original roof:shape when it was mapped to a simpler shape or missing (null). */
  roofShapeOsm: string | null;
  roofHeight: number | null;
  /** Compass degrees the roof faces (roof:direction). */
  roofDirection: number | null;
  roofAcross: boolean;
  colour: string | null;
  roofColour: string | null;
  /** building:material */
  material: string | null;
  heritage: boolean;
  /** Part of the Bryggen cluster (see build-buildings.ts). */
  bryggen: boolean;
  /** Roof shape not tagged in OSM; Bryggen houses without roof:shape are drawn gabled. */
  roofAssumed: boolean;
};

export type BuildingsMeta = {
  count: number;
  parts: number;
  bySource: Record<BuildingProps['heightSource'], number>;
  byRoof: Record<RoofShape, number>;
  /** OSM roof:shape values drawn as a simpler shape, with counts. */
  roofMapped: Record<string, number>;
  bryggen: { buildings: number; heritageTagged: number; roofAssumed: number; heightEstimated: number };
  osmTimestamp: string | null;
  generated: string;
};

/** coast.bin: Int16 per node, signed distance to the shoreline in decimetres. Positive = water. */
export type CoastMeta = GridSpec & {
  scale: number;
  clamp: number;
  coastlineWays: number;
  waterPolygons: number;
  osmTimestamp: string | null;
  generated: string;
};
