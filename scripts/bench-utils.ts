/** Shared helpers for the benchmark scripts (case-study.ts, figures-data.ts). */
import type cytoscape from 'cytoscape';

/**
 * Replace Math.random with a seeded PRNG (mulberry32). fCoSE draws its random start from Math.random,
 * so seeding makes every benchmark number reproducible: the same seed gives the same table.
 */
export function seedMathRandom(seed: number): void {
  let a = seed >>> 0;
  Math.random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Stat {
  mean: number;
  sd: number;
  n: number;
}

/** Mean and sample standard deviation (sd = 0 for a single value). */
export function meanSd(xs: number[]): Stat {
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  return { mean, sd, n };
}

export const fmt = (s: Stat, digits = 1) => (s.n > 1 ? `${s.mean.toFixed(digits)} ± ${s.sd.toFixed(digits)}` : s.mean.toFixed(digits));

/**
 * Cohesion: mean distance between proteins sharing a primary compartment divided by the mean
 * distance between all other pairs (lower = tighter groups).
 */
export function cohesion(cy: cytoscape.Core): number {
  const ns = cy.nodes('.protein').toArray();
  let s = 0,
    sn = 0,
    d = 0,
    dn = 0;
  for (let i = 0; i < ns.length; i++)
    for (let j = i + 1; j < ns.length; j++) {
      const a = ns[i].position(),
        b = ns[j].position();
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (ns[i].data('primary') === ns[j].data('primary')) {
        s += dist;
        sn++;
      } else {
        d += dist;
        dn++;
      }
    }
  return s / sn / (d / dn);
}

/**
 * A deterministic synthetic network of `n` proteins for scaling benchmarks: two species with matching
 * orthogroups, six compartments (about 15% dual-localised), an annotation with 8 values, one log2FC
 * condition and about 3 edges per protein (preferential attachment, so there are hubs).
 */
export function syntheticNetwork(n: number, seed = 7): import('../src/types').NetworkData {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const comps = ['nucleus', 'cytosol', 'chloroplast', 'mitochondrion', 'peroxisome', 'membrane'];
  const nodes: import('../src/types').NodeInput[] = [];
  const values: Record<string, Record<string, number>> = {};
  for (let i = 0; i < n; i++) {
    const c1 = comps[Math.floor(rnd() * comps.length)];
    const dual = rnd() < 0.15;
    const c2 = comps[Math.floor(rnd() * comps.length)];
    const id = `P${i}`;
    nodes.push({
      id,
      species: i % 2 ? 'B' : 'A',
      compartments: dual && c2 !== c1 ? [c1, c2] : [c1],
      annotations: { term: `T${Math.floor(rnd() * 8)}` },
    });
    values[id] = { cond: (rnd() - 0.5) * 6 };
  }
  const edges: import('../src/types').EdgeInput[] = [];
  const ends: number[] = [0, 1];
  for (let i = 2; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const j = ends[Math.floor(rnd() * ends.length)];
      if (j !== i) {
        edges.push({ source: `P${i}`, target: `P${j}`, weight: rnd() });
        ends.push(i, j);
      }
    }
  }
  const orthogroups = [];
  for (let i = 0; i + 1 < n; i += 2) orthogroups.push({ id: `OG${i / 2}`, members: [`P${i}`, `P${i + 1}`] });
  return {
    compartments: comps.map((id) => ({ id, label: id })),
    species: [
      { id: 'A', label: 'A' },
      { id: 'B', label: 'B' },
    ],
    orthogroups,
    nodes,
    edges,
    expression: { metric: 'log2fc', conditions: ['cond'], values },
  };
}
