import type { EdgeAnalysis, EdgeFilter, NormalizedNetwork } from './types';

export type EdgeCategory = 'conserved' | 'partial' | 'specific' | 'untestable' | 'cross';

/**
 * Display labels of the categories. They describe what the input records, not biology: an interaction absent from
 * a unit may be missing from the database rather than from the organism. (The enum values stay for API stability.)
 */
export const CATEGORY_LABELS: Record<EdgeCategory, string> = {
  conserved: 'recorded in all',
  partial: 'recorded in some',
  specific: 'recorded in one',
  untestable: 'not comparable',
  cross: 'cross-species only',
};

/** One-line explanation for legends. */
export const CATEGORY_NOTE =
  'recorded = present in the input at the analysis cut-off; comparable = both orthogroups have members in the unit';

export const CATEGORY_COLORS: Record<Exclude<EdgeCategory, 'specific'>, string> = {
  conserved: '#2a9d8f',
  partial: '#e9a23b',
  untestable: '#9aa0a6',
  cross: '#7a7f85',
};

/** What is known about one orthogroup pair (a === b is a paralog self-loop). */
export interface PairStat {
  a: string;
  b: string;
  /** Units with a within-species interaction between members of the two groups. */
  present: Set<string>;
  /**
   * Units with at least one species in which both groups have members (a self-loop needs two
   * members of the same species), i.e. where a within-species interaction could be observed.
   */
  testable: string[];
  /** Interactions between different species (not attributable to a unit). */
  cross: number;
  indices: number[];
}

export const pairKey = (a: string, b: string) => (a <= b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Per orthogroup-pair presence/testability over the analysis units.
 * `groupOf` maps protein id -> collapsed node id; `keepEdge` / `keepProtein` restrict to what is shown.
 */
export function computePairStats(
  net: NormalizedNetwork,
  groupOf: Map<string, string>,
  keepEdge: (index: number) => boolean = () => true,
  keepProtein: (pid: string) => boolean = () => true,
): Map<string, PairStat> {
  // Presence is only ever recorded for within-species interactions, so testability must be
  // decided per species too: a unit is testable if *some species in it* could show the edge.
  const membersBySpecies = new Map<string, Map<string, number>>(); // group -> species -> shown members
  for (const [pid, g] of groupOf) {
    const sp = net.nodeIndex.get(pid)?.species;
    if (!sp || !net.unitOf.has(sp) || !keepProtein(pid)) continue;
    const m = membersBySpecies.get(g) ?? new Map<string, number>();
    m.set(sp, (m.get(sp) ?? 0) + 1);
    membersBySpecies.set(g, m);
  }
  const testableUnits = (x: string, y: string): string[] => {
    const mx = membersBySpecies.get(x) ?? new Map<string, number>();
    const my = membersBySpecies.get(y) ?? new Map<string, number>();
    const testableIn = (sp: string) => (x === y ? (mx.get(sp) ?? 0) >= 2 : (mx.get(sp) ?? 0) >= 1 && (my.get(sp) ?? 0) >= 1);
    return net.units.filter((u) => u.species.some(testableIn)).map((u) => u.id);
  };
  const stats = new Map<string, PairStat>();
  for (const e of net.edges) {
    if (!keepEdge(e.index)) continue;
    const a = net.nodeIndex.get(e.source)!;
    const b = net.nodeIndex.get(e.target)!;
    const ga = groupOf.get(a.id)!;
    const gb = groupOf.get(b.id)!;
    const key = pairKey(ga, gb);
    let s = stats.get(key);
    if (!s) {
      const [x, y] = ga <= gb ? [ga, gb] : [gb, ga];
      s = { a: x, b: y, present: new Set(), testable: testableUnits(x, y), cross: 0, indices: [] };
      stats.set(key, s);
    }
    s.indices.push(e.index);
    if (a.species && a.species === b.species) s.present.add(net.unitOf.get(a.species)!);
    else s.cross++;
  }
  return stats;
}

/**
 * Category of an orthogroup pair. Precedence: a pair with no within-species interaction at all is
 * 'cross' (regardless of testability); otherwise 'untestable' (< 2 testable units), 'conserved',
 * 'specific' or 'partial'. Cross-species interactions of a non-'cross' pair stay available as `cross`.
 */
export function categoryOf(s: PairStat): EdgeCategory {
  if (s.present.size === 0) return 'cross';
  if (s.testable.length < 2) return 'untestable';
  if (s.present.size >= s.testable.length) return 'conserved';
  return s.present.size === 1 ? 'specific' : 'partial';
}

/** present / testable, or null when there is nothing to compare (testable in < 2 units). */
export function conservationOf(s: PairStat): number | null {
  return s.testable.length < 2 ? null : s.present.size / s.testable.length;
}

export function passesFilter(s: PairStat, f: EdgeFilter | null | undefined): boolean {
  if (!f) return true;
  if (f.selfLoops === false && s.a === s.b) return false;
  if (f.include?.some((u) => !s.present.has(u))) return false;
  if (f.absent?.some((u) => s.present.has(u) || !s.testable.includes(u))) return false;
  if (f.minUnits !== undefined && s.present.size < f.minUnits) return false;
  if (f.minConservation !== undefined) {
    const c = conservationOf(s);
    if (c === null || c < f.minConservation) return false;
  }
  return true;
}

export function summarise(stats: PairStat[], unitIds: string[]): EdgeAnalysis {
  const out: EdgeAnalysis = {
    units: unitIds,
    pairs: stats.length,
    conserved: 0,
    partial: 0,
    specific: 0,
    untestable: 0,
    crossOnly: 0,
    perUnit: Object.fromEntries(unitIds.map((u) => [u, 0])),
  };
  for (const s of stats) {
    const c = categoryOf(s);
    if (c === 'cross') out.crossOnly++;
    else out[c]++;
    for (const u of s.present) out.perUnit[u]++;
  }
  return out;
}
