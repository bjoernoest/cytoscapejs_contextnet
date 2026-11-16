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
