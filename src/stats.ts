import type { ConservationTestOptions, ConservationTestResult, EnrichmentRow } from './types';

/** Small seeded generator (mulberry32), so the tests are repeatable. */
export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ enrichment */

/** log(n!) for n = 0..max. */
function logFactorials(max: number): Float64Array {
  const lf = new Float64Array(max + 1);
  for (let i = 2; i <= max; i++) lf[i] = lf[i - 1] + Math.log(i);
  return lf;
}

/**
 * P(X >= k) for X ~ Hypergeometric: `n` draws from `N` items of which `K` are marked.
 * Summed from the exact probability mass function in log space.
 */
export function hypergeometricUpper(k: number, n: number, K: number, N: number, lf?: Float64Array): number {
  if (k <= 0) return 1;
  const hi = Math.min(n, K);
  if (k > hi || N <= 0) return 0;
  const f = lf ?? logFactorials(N);
  const logChoose = (a: number, b: number) => f[a] - f[b] - f[a - b];
  const denom = logChoose(N, n);
  let p = 0;
  for (let x = k; x <= hi; x++) {
    if (n - x > N - K) continue;
    p += Math.exp(logChoose(K, x) + logChoose(N - K, n - x) - denom);
  }
  return Math.min(1, p);
}

/** Benjamini-Hochberg adjusted p-values, in the order of the input. */
export function benjaminiHochberg(p: readonly number[]): number[] {
  const order = p.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const q = new Array<number>(p.length);
  let running = 1;
  for (let r = order.length - 1; r >= 0; r--) {
    running = Math.min(running, (order[r][0] * order.length) / (r + 1));
    q[order[r][1]] = Math.min(1, running);
  }
  return q;
}

/**
 * Over-representation of annotation values in a set of proteins.
 * `values(pid)` lists the values of the tested key for one protein (empty = not annotated).
 * Proteins without a value are left out of both the set and the universe, so a poorly annotated
 * species or compartment cannot masquerade as depletion or enrichment.
 */
export function enrichmentRows(
  universe: readonly string[],
  set: readonly string[],
  values: (pid: string) => readonly string[],
  minCount = 2,
): EnrichmentRow[] {
  const annotated = universe.filter((p) => values(p).length > 0);
  const inUniverse = new Set(annotated);
  const drawn = [...new Set(set)].filter((p) => inUniverse.has(p));
  const N = annotated.length;
  const n = drawn.length;
  if (!N || !n) return [];
  const total = new Map<string, number>();
  for (const p of annotated) for (const v of new Set(values(p))) total.set(v, (total.get(v) ?? 0) + 1);
  const hit = new Map<string, number>();
  for (const p of drawn) for (const v of new Set(values(p))) hit.set(v, (hit.get(v) ?? 0) + 1);
  const lf = logFactorials(N);
  const rows: EnrichmentRow[] = [];
  for (const [value, k] of hit) {
    if (k < minCount) continue;
    const K = total.get(value)!;
    rows.push({
      value,
      inSet: k,
      setSize: n,
      inUniverse: K,
      universeSize: N,
      fold: k / n / (K / N),
      pValue: hypergeometricUpper(k, n, K, N, lf),
      qValue: 1,
    });
  }
  const q = benjaminiHochberg(rows.map((r) => r.pValue));
  rows.forEach((r, i) => (r.qValue = q[i]));
  return rows.sort((a, b) => a.pValue - b.pValue || b.fold - a.fold || a.value.localeCompare(b.value));
}

/* ------------------------------------------------------------------ conservation */

/** One unit's network: orthogroup pairs as sorted index pairs. */
export type PairList = Array<[number, number]>;

const keyOf = (a: number, b: number, n: number) => (a < b ? a * n + b : b * n + a);

/** Number of pairs present in at least `min` of the networks. */
function sharedPairs(sets: Array<Set<number>>, min = 2): number {
  const count = new Map<number, number>();
  for (const s of sets) for (const k of s) count.set(k, (count.get(k) ?? 0) + 1);
  let shared = 0;
  for (const c of count.values()) if (c >= min) shared++;
  return shared;
}

/** Degree-preserving randomisation by edge swaps (a-b, c-d -> a-d, c-b). Returns the new edge keys (a * n + b, a < b). */
export function randomise(edges: PairList, n: number, swaps: number, rand: () => number): Set<number> {
  const cur = edges.map(([a, b]) => [a, b] as [number, number]);
  const present = new Set(cur.map(([a, b]) => keyOf(a, b, n)));
  for (let s = 0; s < swaps; s++) {
    const i = Math.floor(rand() * cur.length);
    const j = Math.floor(rand() * cur.length);
    if (i === j) continue;
    const [a, b] = cur[i];
    let [c, d] = cur[j];
    if (rand() < 0.5) [c, d] = [d, c];
    if (a === d || c === b || a === b || c === d) continue;
    const k1 = keyOf(a, d, n);
    const k2 = keyOf(c, b, n);
    if (k1 === k2 || present.has(k1) || present.has(k2)) continue;
    present.delete(keyOf(a, b, n));
    present.delete(keyOf(c, d, n));
    present.add(k1);
    present.add(k2);
    cur[i] = [a, d];
    cur[j] = [c, b];
  }
  return present;
}

/**
 * Permutation test for the overlap of interaction networks across analysis units.
 * `perUnit` maps unit id -> within-species orthogroup pairs (no self-loops, no duplicates); `nodes` is the
 * number of orthogroup nodes the indices refer to.
 */
export function conservationTest(
  perUnit: Record<string, PairList>,
  nodes: number,
  options: ConservationTestOptions = {},
): ConservationTestResult {
  const units = Object.keys(perUnit).filter((u) => perUnit[u].length >= 2);
  const permutations = Math.max(1, Math.floor(options.permutations ?? 1000));
  const swapsPerEdge = Math.max(1, options.swapsPerEdge ?? 5);
  const rand = rng(options.seed ?? 1);
  const note = 'Paralog self-loops and cross-species interactions are not part of the test; degrees are preserved within each unit.';
  const edgesPerUnit = Object.fromEntries(Object.keys(perUnit).map((u) => [u, perUnit[u].length]));
  if (units.length < 2) {
    return { units, edgesPerUnit, observed: 0, expected: 0, sd: 0, z: 0, pValue: 1, permutations: 0, note };
  }
  const minUnits = Math.max(2, Math.min(units.length, options.minUnits ?? 2));
  const observed = sharedPairs(
    units.map((u) => new Set(perUnit[u].map(([a, b]) => keyOf(a, b, nodes)))),
    minUnits,
  );
  let sum = 0;
  let sumSq = 0;
  let atLeast = 0;
  for (let r = 0; r < permutations; r++) {
    const stat = sharedPairs(
      units.map((u) => randomise(perUnit[u], nodes, swapsPerEdge * perUnit[u].length, rand)),
      minUnits,
    );
    sum += stat;
    sumSq += stat * stat;
    if (stat >= observed) atLeast++;
  }
  const expected = sum / permutations;
  const sd = Math.sqrt(Math.max(0, sumSq / permutations - expected * expected));
  return {
    units,
    edgesPerUnit,
    observed,
    expected,
    sd,
    z: sd > 0 ? (observed - expected) / sd : 0,
    pValue: (1 + atLeast) / (1 + permutations),
    permutations,
    note,
  };
}
