import * as THREE from 'three';

const mat = (color: string, roughness = 0.72) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.02 });

/** Bow points +x. Sections run from stern to bow. */
function hull(length: number, beam: number, depth: number, color: string): THREE.Mesh {
  const n = 5;
  const xs = [0, 0.16, 0.5, 0.82, 1].map((t) => (t - 0.08) * length - length * 0.42);
  const half = [0.22, 0.78, 1, 0.72, 0.12].map((t) => t * beam * 0.5);
  const keel = [0.35, 0.05, 0, 0.08, 0.3].map((t) => t * depth);
  const gunw = [0.7, 1, 1, 0.9, 0.55].map((t) => t * depth);
  const pos: number[] = [];
  const push = (a: number[], b: number[], c: number[]) => pos.push(...a, ...b, ...c);
  for (let i = 0; i < n - 1; i++) {
    const k0 = [xs[i], keel[i], 0];
    const k1 = [xs[i + 1], keel[i + 1], 0];
    for (const s of [1, -1]) {
      const g0 = [xs[i], gunw[i], half[i] * s];
      const g1 = [xs[i + 1], gunw[i + 1], half[i + 1] * s];
      push(s > 0 ? k0 : k1, s > 0 ? k1 : k0, s > 0 ? g1 : g0);
      push(s > 0 ? k0 : g1, s > 0 ? g1 : k0, s > 0 ? g0 : g1);
    }
    // Deck.
    push(
      [xs[i], gunw[i], half[i]],
      [xs[i], gunw[i], -half[i]],
      [xs[i + 1], gunw[i + 1], -half[i + 1]],
    );
    push(
      [xs[i], gunw[i], half[i]],
      [xs[i + 1], gunw[i + 1], -half[i + 1]],
      [xs[i + 1], gunw[i + 1], half[i + 1]],
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, mat(color));
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
  mesh.position.set(x, y, z);
  return mesh;
};

/** Open boat, about 4.5 m. */
export function skiff(): THREE.Group {
  const g = new THREE.Group();
  g.add(hull(4.4, 1.6, 0.7, '#f4f1ea'));
  g.add(box(1.4, 0.08, 1.1, -0.4, 0.62, 0, '#8a5a32'));
  return g;
}

/** Sailboat, about 7 m. Sail is a plain triangle, not a drawn sail number. */
export function sailboat(): THREE.Group {
  const g = new THREE.Group();
  g.add(hull(7, 2.1, 1.05, '#f7f7f5'));
  g.add(box(0.08, 6.2, 0.08, 0.4, 3.4, 0, '#4a4038'));
  const sail = new THREE.BufferGeometry();
  sail.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0.45, 0.9, 0, 0.45, 5.8, 0, 0.45, 1.1, 1.5, 0.45, 0.9, 0, -1.6, 1.4, 0, 0.45, 5.6, 0], 3),
  );
  sail.computeVertexNormals();
  const cloth = new THREE.Mesh(sail, mat('#f3efe4', 0.9));
  cloth.material.side = THREE.DoubleSide;
  g.add(cloth);
  return g;
}

/** Generic small double-ended harbour ferry, 16 m. Not a measured hull. */
export function ferry(): THREE.Group {
  const g = new THREE.Group();
  g.add(hull(16, 5.2, 1.8, '#f2f4f3'));
  g.add(box(8.5, 2.2, 4.2, 0, 2.5, 0, '#f7f7f4'));
  g.add(box(2.4, 1.1, 3.2, 2.2, 4.1, 0, '#e7e4dc'));
  g.add(box(14, 0.25, 0.35, 0, 1.15, 2.15, '#8f2c1f'));
  g.add(box(14, 0.25, 0.35, 0, 1.15, -2.15, '#8f2c1f'));
  return g;
}

/** Cruise ship built at the given length. Beam and decks are proportions, not a named ship. */
export function cruiseShip(length: number): THREE.Group {
  const beam = length * 0.15;
  const g = new THREE.Group();
  g.add(hull(length, beam, beam * 0.22, '#f5f6f7'));
  const decks = [
    [0.62, 0.16, 0.28],
    [0.5, 0.14, 0.42],
    [0.36, 0.12, 0.54],
    [0.22, 0.1, 0.64],
  ];
  for (const [w, h, y] of decks) {
    g.add(box(length * w, beam * h, beam * 0.72, length * 0.04, beam * y, 0, '#fbfbfb'));
  }
  g.add(box(length * 0.04, beam * 0.2, beam * 0.1, -length * 0.12, beam * 0.78, 0, '#c4552a'));
  g.add(box(length * 0.7, beam * 0.03, beam * 0.04, 0, beam * 0.2, beam * 0.42, '#1d4e89'));
  return g;
}

export const modelLength = { skiff: 4.4, sail: 7, ferry: 16 };
