import { publicUrl } from '../../config';
import { ORIGIN, type GridSpec } from '../geo/area';
import { DATA_DIR } from './formats';

/** Node-aligned scalar raster on the area grid, sampled in local (x, z) metres. */
export class GridField {
  /** Local-frame bounds of the first and last nodes. */
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;

  constructor(
    readonly spec: GridSpec,
    readonly values: Float32Array,
  ) {
    this.minX = spec.minE - ORIGIN.e;
    this.minZ = ORIGIN.n - spec.maxN;
    this.maxX = this.minX + (spec.width - 1) * spec.step;
    this.maxZ = this.minZ + (spec.height - 1) * spec.step;
  }

  at(i: number, j: number): number {
    const { width, height } = this.spec;
    i = Math.max(0, Math.min(width - 1, i));
    j = Math.max(0, Math.min(height - 1, j));
    return this.values[j * width + i];
  }

  sample(x: number, z: number): number {
    const fx = (x - this.minX) / this.spec.step;
    const fz = (z - this.minZ) / this.spec.step;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const a = this.at(i, j);
    const b = this.at(i + 1, j);
    const c = this.at(i, j + 1);
    const d = this.at(i + 1, j + 1);
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }
}

export class MissingDataError extends Error {}

export async function loadGrid<M extends GridSpec>(
  name: string,
  decode: (buf: ArrayBuffer, meta: M) => Float32Array,
  signal: AbortSignal,
): Promise<{ meta: M; field: GridField }> {
  const base = publicUrl(`${DATA_DIR}/${name}`);
  const [metaRes, binRes] = await Promise.all([fetch(`${base}.json`, { signal }), fetch(`${base}.bin`, { signal })]);
  const isHtml = (r: Response) => (r.headers.get('content-type') ?? '').includes('text/html');
  if (!metaRes.ok || !binRes.ok || isHtml(metaRes) || isHtml(binRes)) {
    throw new MissingDataError(`${DATA_DIR}/${name}`);
  }
  const meta = (await metaRes.json()) as M;
  const values = decode(await binRes.arrayBuffer(), meta);
  if (values.length !== meta.width * meta.height) throw new Error(`${name}.bin har feil størrelse`);
  return { meta, field: new GridField(meta, values) };
}
