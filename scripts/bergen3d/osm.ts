/** Overpass JSON types and helpers shared by the Bergen 3D build scripts. */

export type OsmTags = Record<string, string>;
export type OsmNode = { type: 'node'; id: number; lat: number; lon: number };
export type OsmWay = { type: 'way'; id: number; nodes: number[]; tags?: OsmTags };
export type OsmRel = {
  type: 'relation';
  id: number;
  members: { type: string; ref: number; role: string }[];
  tags?: OsmTags;
};
export type Osm = { elements: (OsmNode | OsmWay | OsmRel)[]; osm3s?: { timestamp_osm_base?: string } };

export function indexOsm(osm: Osm) {
  const nodes = new Map<number, OsmNode>();
  const ways = new Map<number, OsmWay>();
  const rels: OsmRel[] = [];
  for (const el of osm.elements) {
    if (el.type === 'node') nodes.set(el.id, el);
    else if (el.type === 'way') ways.set(el.id, el);
    else rels.push(el);
  }
  return { nodes, ways, rels };
}

/** Joins node-id lists end to end. With `allowReverse`, ways may be flipped (multipolygon members). */
export function joinWays(ways: number[][], allowReverse: boolean): number[][] {
  const pool = ways.map((w) => [...w]);
  const out: number[][] = [];
  while (pool.length) {
    let chain = pool.shift()!;
    let grown = true;
    while (grown && chain[0] !== chain[chain.length - 1]) {
      grown = false;
      for (let i = 0; i < pool.length; i++) {
        const w = pool[i];
        const head = chain[0];
        const tail = chain[chain.length - 1];
        if (w[0] === tail) chain = chain.concat(w.slice(1));
        else if (w[w.length - 1] === head) chain = w.slice(0, -1).concat(chain);
        else if (allowReverse && w[w.length - 1] === tail) chain = chain.concat([...w].reverse().slice(1));
        else if (allowReverse && w[0] === head) chain = [...w].reverse().slice(0, -1).concat(chain);
        else continue;
        pool.splice(i, 1);
        grown = true;
        break;
      }
    }
    out.push(chain);
  }
  return out;
}

export const isClosed = (ids: number[]) => ids.length > 3 && ids[0] === ids[ids.length - 1];
