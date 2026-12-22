import { mulberry32 } from './random';
import type { AnchoredOptions, FeatureSpec, NormalizedNetwork } from './types';

/**
 * Anchored layout: a cose-like force simulation (springs along edges, repulsion between nodes)
 * with one extra per-node force that pulls each node toward its *anchor* – the weighted average
 * of the positions of the annotation terms it carries. No edges are added; cost is O(nodes · terms).
 *
 *  - 'fixed'    term positions come from a co-occurrence map computed once from the whole dataset
 *               (stable across contexts, deterministic).
 *  - 'emergent' term positions start from the same map but follow the nodes: each term sits at the
 *               weighted mean of the nodes carrying it, kept from collapsing by an RMS-radius constraint
 *               and a minimum separation.
 */

export type Vec2 = [number, number];
/** term id -> normalised weight (sums to 1) */
export type TermVector = Map<string, number>;

export interface FeatureSpace {
  /** protein id -> term weights (frequency/IDF weighted, sum 1). Proteins without terms are absent. */
  vectors: Map<string, TermVector>;
  /** Vocabulary after frequency filtering, ordered by document frequency. */
  terms: string[];
  /** Unit-RMS 2D map of the terms (co-occurrence MDS refined by stress majorisation). */
  coords: Map<string, Vec2>;
  /**
   * Kruskal stress-1 of the 2D map against the term distances (0 = exact; above about 0.3 the map distorts
   * the term relations noticeably). 0 when there are fewer than three terms.
   */
  mapStress: number;
}

const DEFAULT_FEATURES: FeatureSpec[] = [{ key: 'compartments' }];
const termId = (key: string, value: string) => `${key}:${value}`;

/* ------------------------------------------------------------------ features */

export function buildFeatureSpace(net: NormalizedNetwork, opts: AnchoredOptions = {}): FeatureSpace {
  const features = opts.features?.length ? opts.features : DEFAULT_FEATURES;
  const maxFraction = opts.maxFraction ?? 0.8;
  const maxTerms = opts.maxTerms ?? 400;
  const N = net.nodes.length;

  /* 1. raw strengths */
  const raw = new Map<string, Map<string, number>>();
  for (const n of net.nodes) {
    const m = new Map<string, number>();
    for (const f of features) {
      const w = f.weight ?? 1;
      if (f.key === 'compartments') {
        for (const c of n.compartments) addTo(m, termId('compartments', c.id), w * c.fraction);
      } else {
        const vals = n.annotations[f.key] ?? [];
        for (const v of vals) addTo(m, termId(f.key, v), w / vals.length);
      }
    }
    if (m.size) raw.set(n.id, m);
  }

  /* 2. drop terms that nearly everything has (a node whose terms are all that common keeps them) */
  const df0 = docFreq(raw.values());
  const filtered = new Map<string, Map<string, number>>();
  for (const [pid, m] of raw) {
    const keep = [...m].filter(([t]) => (df0.get(t) ?? 0) / N <= maxFraction);
    filtered.set(pid, new Map(keep.length ? keep : m));
  }

  /* 3. vocabulary: most frequent terms first, capped */
  const df1 = docFreq(filtered.values());
  const terms = [...df1.keys()].sort((a, b) => df1.get(b)! - df1.get(a)! || a.localeCompare(b)).slice(0, maxTerms);
  const inVocab = new Set(terms);
  const strengths = new Map<string, Map<string, number>>();
  for (const [pid, m] of filtered) {
    const kept = new Map([...m].filter(([t]) => inVocab.has(t)));
    if (kept.size) strengths.set(pid, kept);
  }

  /* 4. frequency weighting: rare terms pull harder */
  const df2 = docFreq(strengths.values());
  const vectors = new Map<string, TermVector>();
  for (const [pid, m] of strengths) {
    const v: TermVector = new Map();
    let sum = 0;
    for (const [t, s] of m) {
      const w = s * Math.log(1 + N / df2.get(t)!);
      v.set(t, w);
      sum += w;
    }
    if (sum <= 0) continue;
    for (const [t, w] of v) v.set(t, w / sum);
    vectors.set(pid, v);
  }

  const map = termMap(terms, strengths);
  return { vectors, terms, coords: map.coords, mapStress: map.stress };
}

function addTo(m: Map<string, number>, k: string, v: number): void {
  m.set(k, (m.get(k) ?? 0) + v);
}

function docFreq(maps: Iterable<Map<string, number>>): Map<string, number> {
  const df = new Map<string, number>();
  for (const m of maps) for (const t of m.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  return df;
}

/** Pool several protein vectors (orthogroup nodes) into one normalised vector. */
export function pooledVector(space: FeatureSpace, pids: string[], speciesOf?: (pid: string) => string | undefined): TermVector | undefined {
  const mean = (ids: string[]): TermVector | undefined => {
    const out: TermVector = new Map();
    let total = 0;
    for (const pid of ids) {
      const v = space.vectors.get(pid);
      if (!v) continue;
      for (const [t, w] of v) addTo(out, t, w);
      total += 1;
    }
    if (!total) return undefined;
    for (const [t, w] of out) out.set(t, w / total);
    return out;
  };
  if (!speciesOf) return mean(pids);
  // Species-balanced: average within each species, then across species (each species counts once).
  const bySpecies = new Map<string, string[]>();
  for (const pid of pids) {
    const sp = speciesOf(pid) ?? '';
    const list = bySpecies.get(sp);
    if (list) list.push(pid);
    else bySpecies.set(sp, [pid]);
  }
  const out: TermVector = new Map();
  let n = 0;
  for (const ids of bySpecies.values()) {
    const v = mean(ids);
    if (!v) continue;
    for (const [t, w] of v) addTo(out, t, w);
    n += 1;
  }
  if (!n) return undefined;
  for (const [t, w] of out) out.set(t, w / n);
  return out;
}

/* ------------------------------------------------------------------ term map (classical MDS) */

/** Stress-majorisation (SMACOF) iterations run after classical MDS. */
const SMACOF_ITERATIONS = 100;

function termMap(terms: string[], strengths: Map<string, Map<string, number>>): { coords: Map<string, Vec2>; stress: number } {
  const K = terms.length;
  const out = new Map<string, Vec2>();
  if (K === 0) return { coords: out, stress: 0 };
  if (K === 1) return { coords: out.set(terms[0], [0, 0]), stress: 0 };

  const idx = new Map(terms.map((t, i) => [t, i]));
  const sum = new Float64Array(K);
  const mn = Array.from({ length: K }, () => new Float64Array(K));
  for (const m of strengths.values()) {
    const e = [...m].filter(([t]) => idx.has(t)).map(([t, s]) => [idx.get(t)!, s] as const);
    for (const [i, s] of e) sum[i] += s;
    for (let a = 0; a < e.length; a++) {
      for (let b = a + 1; b < e.length; b++) {
        const v = Math.min(e[a][1], e[b][1]);
        mn[e[a][0]][e[b][0]] += v;
        mn[e[b][0]][e[a][0]] += v;
      }
    }
  }

  /* distance = 1 − weighted Jaccard */
  const D = Array.from({ length: K }, () => new Float64Array(K));
  const D2 = Array.from({ length: K }, () => new Float64Array(K));
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < K; j++) {
      if (i === j) continue;
      const union = sum[i] + sum[j] - mn[i][j];
      const d = 1 - (union > 0 ? mn[i][j] / union : 0);
      D[i][j] = d;
      D2[i][j] = d * d;
    }
  }
  /* double centering */
  const rowMean = D2.map((r) => r.reduce((a, b) => a + b, 0) / K);
  const grand = rowMean.reduce((a, b) => a + b, 0) / K;
  const B = D2.map((r, i) => Float64Array.from(r, (v, j) => -0.5 * (v - rowMean[i] - rowMean[j] + grand)));

  const axes: number[][] = [];
  for (let c = 0; c < 2; c++) {
    const start = Array.from({ length: K }, (_, i) => Math.sin(i * 12.9898 + c * 4.1414) + 1.1);
    const { vector, value } = leadingEigenpair(B, axes, start);
    axes.push(vector.map((x) => x * Math.sqrt(Math.max(value, 0))));
  }

  /*
   * Classical MDS only keeps the two largest eigen-directions. When terms share few proteins the distances
   * are nearly all equal and far from two-dimensional, so some terms land close together although they
   * share nothing. A short stress majorisation on the same distances, started from the MDS solution,
   * spreads them out and otherwise keeps the MDS arrangement.
   */
  let X: Vec2[] = terms.map((_, i) => [axes[0][i], axes[1][i]]);
  if (rms2(X) < 1e-9) X = terms.map((_, i) => [Math.cos((2 * Math.PI * i) / K), Math.sin((2 * Math.PI * i) / K)]);
  const stress = K >= 3 ? smacof(D, X, SMACOF_ITERATIONS) : 0;

  const rms = rms2(X);
  terms.forEach((t, i) => out.set(t, rms < 1e-9 ? [0, 0] : [X[i][0] / rms, X[i][1] / rms]));
  return { coords: out, stress };
}

function rms2(X: Vec2[]): number {
  let ss = 0;
  for (const [x, y] of X) ss += x * x + y * y;
  return Math.sqrt(ss / Math.max(1, X.length));
}

/** Kruskal stress-1 of positions `X` against target distances `D`. */
export function stress1(D: ArrayLike<number>[], X: Vec2[]): number {
  let num = 0;
  let den = 0;
  for (let i = 0; i < X.length; i++) {
    for (let j = i + 1; j < X.length; j++) {
      const d = Math.hypot(X[i][0] - X[j][0], X[i][1] - X[j][1]);
      num += (D[i][j] - d) ** 2;
      den += D[i][j] ** 2;
    }
  }
  return den > 0 ? Math.sqrt(num / den) : 0;
}

/**
 * SMACOF with unit weights (Guttman transform), in place. The start is first scaled to the distances.
 * Returns the final stress-1.
 */
export function smacof(D: ArrayLike<number>[], X: Vec2[], iterations: number): number {
  const K = X.length;
  // optimal scale of the start: argmin_s sum (d_ij − s·dist_ij)²
  let sd = 0;
  let ss = 0;
  for (let i = 0; i < K; i++) {
    for (let j = i + 1; j < K; j++) {
      const d = Math.hypot(X[i][0] - X[j][0], X[i][1] - X[j][1]);
      sd += D[i][j] * d;
      ss += d * d;
    }
  }
  const s = ss > 0 ? sd / ss : 1;
  for (const p of X) {
    p[0] *= s;
    p[1] *= s;
  }
  let prev = stress1(D, X);
  for (let it = 0; it < iterations; it++) {
    const next: Vec2[] = X.map(() => [0, 0]);
    for (let i = 0; i < K; i++) {
      let bx = 0;
      let by = 0;
      let bii = 0;
      for (let j = 0; j < K; j++) {
        if (i === j) continue;
        const d = Math.hypot(X[i][0] - X[j][0], X[i][1] - X[j][1]);
        const b = d > 1e-12 ? -D[i][j] / d : 0;
        bx += b * X[j][0];
        by += b * X[j][1];
        bii -= b;
      }
      next[i] = [(bii * X[i][0] + bx) / K, (bii * X[i][1] + by) / K];
    }
    for (let i = 0; i < K; i++) X[i] = next[i];
    const cur = stress1(D, X);
    if (prev - cur < 1e-7) {
      prev = cur;
      break;
    }
    prev = cur;
  }
  return prev;
}

/**
 * Share of proteins (with at least one term) whose anchor – the weighted mean of their term positions –
 * lies nearer to one of their own terms than to any other term of the map. 1 when there are no terms.
 */
export function anchorPurity(space: FeatureSpace, ids?: Iterable<string>): { purity: number; proteins: number; offTerm: string[] } {
  const terms = [...space.coords];
  let ok = 0;
  let n = 0;
  const offTerm: string[] = [];
  for (const pid of ids ?? space.vectors.keys()) {
    const v = space.vectors.get(pid);
    if (!v || !terms.length) continue;
    let ax = 0;
    let ay = 0;
    for (const [t, w] of v) {
      const c = space.coords.get(t);
      if (!c) continue;
      ax += w * c[0];
      ay += w * c[1];
    }
    let best = '';
    let bestD = Infinity;
    for (const [t, [x, y]] of terms) {
      const d = Math.hypot(x - ax, y - ay);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    n++;
    if (v.has(best)) ok++;
    else offTerm.push(pid);
  }
  return { purity: n ? ok / n : 1, proteins: n, offTerm };
}

/**
 * Largest *algebraic* eigenpair of the symmetric matrix `B`, restricted to the subspace orthogonal to `prev`.
 *
 * Classical MDS needs the largest positive eigenvalues of the double-centred matrix. For a distance that is
 * not exactly Euclidean (such as 1 − weighted Jaccard) `B` also has negative eigenvalues, and plain power
 * iteration converges to the eigenvalue of largest *magnitude*, which may be a negative one: the vector then
 * flips sign every iteration and the returned "eigenvalue" (a norm) is positive and wrong. We therefore run
 * the plain iteration first (identical to the previous behaviour whenever it converges to a positive
 * eigenvalue) and, if it did not, repeat it on `B + s·I` with `s` ≥ the spectral radius, which makes every
 * eigenvalue non-negative while keeping the same eigenvectors. The returned `value` is the Rayleigh quotient
 * of `B` itself, so it is ≤ 0 when no positive eigenvalue is left (the axis is then degenerate).
 */
export function leadingEigenpair(
  B: ArrayLike<number>[],
  prev: number[][],
  start: number[],
  iterations = 300,
): { vector: number[]; value: number } {
  const K = B.length;
  const apply = (v: number[], shift: number): number[] => {
    let w = new Array<number>(K).fill(0);
    for (let i = 0; i < K; i++) {
      let s = shift * v[i];
      const row = B[i];
      for (let j = 0; j < K; j++) s += row[j] * v[j];
      w[i] = s;
    }
    for (const u of prev) w = orthogonalise(w, u);
    return w;
  };
  const run = (shift: number, maxIt: number, tol: number): { v: number[]; norm: number; zero: boolean } => {
    let v = start;
    for (const u of prev) v = orthogonalise(v, u);
    let norm = 0;
    for (let it = 0; it < maxIt; it++) {
      const w = apply(v, shift);
      norm = Math.hypot(...w);
      if (norm < 1e-12) return { v, norm: 0, zero: true };
      const next = w.map((x) => x / norm);
      let diff = 0;
      for (let i = 0; i < K; i++) diff += (next[i] - v[i]) ** 2;
      v = next;
      if (tol > 0 && diff < tol * tol) break;
    }
    return { v, norm, zero: false };
  };

  /* 1. plain power iteration (fixed iteration count, as before) */
  const first = run(0, iterations, 0);
  if (first.zero) return { vector: first.v, value: 0 };
  const Bv = apply(first.v, 0);
  const rq = Bv.reduce((s, x, i) => s + x * first.v[i], 0);
  if (rq >= 0.999 * first.norm) return { vector: first.v, value: first.norm };

  /* 2. dominant eigenvalue is negative (or the iteration oscillates): shift the spectrum and repeat */
  const shift = 1.05 * first.norm + 1e-9;
  const second = run(shift, Math.max(iterations, 2000), 1e-10);
  const w = apply(second.v, 0);
  const value = w.reduce((s, x, i) => s + x * second.v[i], 0);
  return { vector: second.v, value };
}

function orthogonalise(v: number[], u: number[]): number[] {
  let dot = 0;
  let uu = 0;
  for (let i = 0; i < v.length; i++) {
    dot += v[i] * u[i];
    uu += u[i] * u[i];
  }
  if (uu < 1e-12) return v;
  return v.map((x, i) => x - (dot / uu) * u[i]);
}

/* ------------------------------------------------------------------ simulation */

export interface SimNode {
  id: string;
  radius: number;
  vec?: TermVector;
  /** Start position (incremental layouts); otherwise the node starts at its anchor. */
  start?: { x: number; y: number };
}
export interface SimEdge {
  source: string;
  target: string;
  length: number;
  elasticity: number;
}
export interface SimResult {
  positions: Map<string, { x: number; y: number }>;
  /** Final term centres (emergent) or the fixed map (fixed). */
  termCentres: Map<string, { x: number; y: number }>;
}

/** Synchronous run (for small graphs, scripts and tests). See `runAnchoredAsync` for the browser. */
export function runAnchored(nodes: SimNode[], edges: SimEdge[], space: FeatureSpace, opts: AnchoredOptions = {}): SimResult {
  const steps = anchoredSteps(nodes, edges, space, opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

export interface AsyncRunOptions {
  /** Milliseconds of work before yielding to the browser (keeps the page responsive). Default 12. */
  budgetMs?: number;
  /** Called after each yield with the fraction of iterations done (0..1). */
  onProgress?: (fraction: number) => void;
  /** Return true to abandon the run (the promise then resolves with `null`). */
  cancelled?: () => boolean;
}

/**
 * Same result as `runAnchored`, but works in time slices and yields to the event loop between them,
 * so a large network does not freeze the page. Deterministic: identical output to the synchronous run.
 */
export async function runAnchoredAsync(
  nodes: SimNode[],
  edges: SimEdge[],
  space: FeatureSpace,
  opts: AnchoredOptions = {},
  run: AsyncRunOptions = {},
): Promise<SimResult | null> {
  const budget = run.budgetMs ?? 12;
  const total = Math.max(1, opts.iterations ?? 300);
  const steps = anchoredSteps(nodes, edges, space, opts);
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let sliceStart = now();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (now() - sliceStart >= budget) {
      run.onProgress?.((r.value + 1) / total);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (run.cancelled?.()) return null;
      sliceStart = now();
    }
  }
}

/** The simulation as a generator: yields the iteration index after each iteration, returns the result. */
export function* anchoredSteps(
  nodes: SimNode[],
  edges: SimEdge[],
  space: FeatureSpace,
  opts: AnchoredOptions = {},
): Generator<number, SimResult, void> {
  const n = nodes.length;
  const L = opts.idealEdgeLength ?? 75;
  const lambda = opts.strength ?? 0.3;
  const iterations = opts.iterations ?? 300;
  const emergent = (opts.centres ?? 'fixed') === 'emergent';
  const freezeAt = opts.freezeAfter ?? Infinity;
  const rand = mulberry32(opts.seed ?? 1);
  const R = (opts.scale ?? 1) * L * Math.sqrt(Math.max(n, 4)) * 0.55;

  const pos = nodes.map(() => [0, 0] as Vec2);
  const index = new Map(nodes.map((nd, i) => [nd.id, i]));

  /* term centres */
  const termList = space.terms.filter((t) => space.coords.has(t));
  const centre = new Map<string, Vec2>(termList.map((t) => [t, [space.coords.get(t)![0] * R, space.coords.get(t)![1] * R]]));

  const anchorOf = (i: number): Vec2 | null => {
    const v = nodes[i].vec;
    if (!v) return null;
    let x = 0;
    let y = 0;
    let wsum = 0;
    for (const [t, w] of v) {
      const c = centre.get(t);
      if (!c) continue;
      x += w * c[0];
      y += w * c[1];
      wsum += w;
    }
    return wsum > 0 ? [x / wsum, y / wsum] : null;
  };

  /* initial positions: at the anchor, else at the mean of anchored neighbours, else random */
  const adj: number[][] = nodes.map(() => []);
  for (const e of edges) {
    const a = index.get(e.source);
    const b = index.get(e.target);
    if (a === undefined || b === undefined || a === b) continue;
    adj[a].push(b);
    adj[b].push(a);
  }
  // With fixed centres the anchors never change, so they are computed once; emergent centres move every iteration.
  const startAnchors = nodes.map((_, i) => anchorOf(i));
  const anchorAt = (i: number) => (emergent ? anchorOf(i) : startAnchors[i]);
  const placed = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    const a = startAnchors[i];
    if (a) {
      pos[i] = [a[0] + (rand() - 0.5) * L, a[1] + (rand() - 0.5) * L];
      placed[i] = true;
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < n; i++) {
      if (placed[i]) continue;
      const nb = adj[i].filter((j) => placed[j]);
      if (!nb.length) continue;
      pos[i] = [
        nb.reduce((s, j) => s + pos[j][0], 0) / nb.length + (rand() - 0.5) * L,
        nb.reduce((s, j) => s + pos[j][1], 0) / nb.length + (rand() - 0.5) * L,
      ];
      placed[i] = true;
    }
  }
  for (let i = 0; i < n; i++) {
    if (!placed[i]) pos[i] = [(rand() - 0.5) * R, (rand() - 0.5) * R];
  }
  // incremental layouts: nodes with a known position start there (after the draws above, so the generator is unchanged)
  for (let i = 0; i < n; i++) {
    const s = nodes[i].start;
    if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) pos[i] = [s.x, s.y];
  }

  /* emergent: per-term node weights */
  const members = new Map<string, Array<[number, number]>>();
  if (emergent) {
    nodes.forEach((nd, i) => {
      if (!nd.vec) return;
      for (const [t, w] of nd.vec) {
        if (!centre.has(t)) continue;
        if (!members.has(t)) members.set(t, []);
        members.get(t)!.push([i, w]);
      }
    });
  }
  const initRms = rms([...centre.values()]);

  const cutoff = 3 * L;
  const edgeList = edges
    .map((e) => ({ a: index.get(e.source), b: index.get(e.target), e }))
    .filter((x): x is { a: number; b: number; e: SimEdge } => x.a !== undefined && x.b !== undefined && x.a !== x.b);

  const fx = new Float64Array(n);
  const fy = new Float64Array(n);
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  const radius = Float64Array.from(nodes, (nd) => nd.radius);
  const cellOf = new Int32Array(n);
  const sorted = new Int32Array(n);
  const cutoff2 = cutoff * cutoff;
  const repulsion = 0.5 * L * L;
  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations;
    const maxStep = Math.max(L * 0.5 * cool, 0.5);
    fx.fill(0);
    fy.fill(0);

    /* repulsion + overlap: nodes sorted into square cells of the cut-off length, so only neighbouring cells interact */
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const [x, y] = pos[i];
      px[i] = x;
      py[i] = y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    // far outliers must not blow up the grid: larger cells are still correct, only slower
    const cellSize = Math.max(cutoff, Math.sqrt(((maxX - minX) * (maxY - minY)) / (4 * n + 64)));
    const cols = Math.floor((maxX - minX) / cellSize) + 1;
    const rows = Math.floor((maxY - minY) / cellSize) + 1;
    const start = new Int32Array(cols * rows + 1);
    for (let i = 0; i < n; i++) {
      cellOf[i] = Math.floor((py[i] - minY) / cellSize) * cols + Math.floor((px[i] - minX) / cellSize);
      start[cellOf[i] + 1]++;
    }
    for (let c = 0; c < cols * rows; c++) start[c + 1] += start[c];
    const next = start.slice();
    for (let i = 0; i < n; i++) sorted[next[cellOf[i]]++] = i;
    for (let i = 0; i < n; i++) {
      const xi = px[i];
      const yi = py[i];
      const ri = radius[i] + 8;
      const cx = cellOf[i] % cols;
      const cy = (cellOf[i] - cx) / cols;
      let sx = 0;
      let sy = 0;
      for (let gy = Math.max(0, cy - 1); gy <= Math.min(rows - 1, cy + 1); gy++) {
        // the cells of one row are contiguous
        const from = start[gy * cols + Math.max(0, cx - 1)];
        const to = start[gy * cols + Math.min(cols - 1, cx + 1) + 1];
        for (let q = from; q < to; q++) {
          const j = sorted[q];
          if (j <= i) continue;
          let dx = xi - px[j];
          let dy = yi - py[j];
          let d2 = dx * dx + dy * dy;
          if (d2 > cutoff2) continue;
          if (d2 < 1e-12) {
            dx = rand() - 0.5;
            dy = rand() - 0.5;
            d2 = dx * dx + dy * dy;
          }
          let f = repulsion / d2; // force / distance
          const minD = ri + radius[j];
          if (d2 < minD * minD) f += (2 * minD) / Math.sqrt(d2) - 2;
          sx += dx * f;
          sy += dy * f;
          fx[j] -= dx * f;
          fy[j] -= dy * f;
        }
      }
      fx[i] += sx;
      fy[i] += sy;
    }

    /* springs */
    for (const { a, b, e } of edgeList) {
      const dx = pos[b][0] - pos[a][0];
      const dy = pos[b][1] - pos[a][1];
      const d = Math.hypot(dx, dy) || 1e-6;
      const mag = e.elasticity * (d - e.length);
      fx[a] += (dx / d) * mag;
      fy[a] += (dy / d) * mag;
      fx[b] -= (dx / d) * mag;
      fy[b] -= (dy / d) * mag;
    }

    /* anchor pull + weak gravity */
    for (let i = 0; i < n; i++) {
      const a = anchorAt(i);
      if (a && lambda > 0) {
        fx[i] += lambda * (a[0] - pos[i][0]);
        fy[i] += lambda * (a[1] - pos[i][1]);
      }
      fx[i] -= 0.01 * pos[i][0];
      fy[i] -= 0.01 * pos[i][1];
    }

    for (let i = 0; i < n; i++) {
      const mag = Math.hypot(fx[i], fy[i]);
      const s = mag > maxStep ? maxStep / mag : 1;
      pos[i][0] += fx[i] * s;
      pos[i][1] += fy[i] * s;
    }

    /* emergent term centres */
    if (emergent && it < freezeAt) {
      for (const [t, list] of members) {
        let x = 0;
        let y = 0;
        let w = 0;
        for (const [i, wi] of list) {
          x += wi * pos[i][0];
          y += wi * pos[i][1];
          w += wi;
        }
        const c = centre.get(t)!;
        c[0] += 0.25 * (x / w - c[0]);
        c[1] += 0.25 * (y / w - c[1]);
      }
      stabiliseCentres(centre, initRms, R * 0.15);
    }
    yield it;
  }

  const positions = new Map<string, { x: number; y: number }>();
  nodes.forEach((nd, i) => positions.set(nd.id, { x: pos[i][0], y: pos[i][1] }));
  const termCentres = new Map<string, { x: number; y: number }>();
  for (const [t, c] of centre) termCentres.set(t, { x: c[0], y: c[1] });
  return { positions, termCentres };
}

function rms(points: Vec2[]): number {
  if (!points.length) return 0;
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  return Math.sqrt(points.reduce((s, p) => s + (p[0] - cx) ** 2 + (p[1] - cy) ** 2, 0) / points.length);
}

/** Keeps the term cloud from collapsing: restore its RMS radius and enforce a minimum separation. */
function stabiliseCentres(centre: Map<string, Vec2>, targetRms: number, minSep: number): void {
  const pts = [...centre.values()];
  if (pts.length < 2 || targetRms <= 0) return;
  for (let a = 0; a < pts.length; a++) {
    for (let b = a + 1; b < pts.length; b++) {
      const dx = pts[a][0] - pts[b][0];
      const dy = pts[a][1] - pts[b][1];
      const d = Math.hypot(dx, dy) || 1e-6;
      if (d < minSep) {
        const push = (minSep - d) / 2;
        pts[a][0] += (dx / d) * push;
        pts[a][1] += (dy / d) * push;
        pts[b][0] -= (dx / d) * push;
        pts[b][1] -= (dy / d) * push;
      }
    }
  }
  const cur = rms(pts);
  if (cur < 1e-9) return;
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const k = targetRms / cur;
  for (const p of pts) {
    p[0] = cx + (p[0] - cx) * k;
    p[1] = cy + (p[1] - cy) * k;
  }
}
