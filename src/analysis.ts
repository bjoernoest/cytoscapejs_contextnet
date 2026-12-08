import type { EdgeSingular } from 'cytoscape';
import { computePairStats, pairKey, summarise, type PairStat } from './edges';
import { orthogroupNodeId, orthogroupSoloId } from './elements';
import { countCrossings, type HairballMetrics, type Segment } from './metrics';
import { annotationGroups, territoryPoints } from './overlays';
import { EXPANDED_OFF, MIN_SHARE, OFF_SELECTOR, type Scene } from './scene';
import { conservationTest as runConservationTest, enrichmentRows, type PairList } from './stats';
import { computeTerritoryField, territoryQuality } from './territories';
import type { ConservationTestOptions, ConservationTestResult, EdgeAnalysis, EnrichmentOptions, EnrichmentRow } from './types';
import { COMPARTMENT_KEY } from './types';

/* Numbers about what is shown: hairball metrics, edge categories, the conservation test and enrichment. */

/** Counts per category of the orthogroup pairs shown ('orthogroup-nodes' mode). */
export function edgeAnalysis(s: Scene): EdgeAnalysis {
  const { ctx } = s;
  const seen = new Set<string>();
  const shown: PairStat[] = [];
  const stats = computePairStats(
    s.net,
    s.groupOf,
    (i) => !ctx || ctx.visibleEdges.has(i),
    (pid) => !ctx || ctx.visibleNodes.has(pid),
  );
  s.cy
    .edges('.ogedge')
    .not('.mEdge')
    .not(OFF_SELECTOR)
    .forEach((e) => {
      const k = pairKey(e.data('source') as string, e.data('target') as string);
      const st = stats.get(k);
      if (st && !seen.has(k)) {
        seen.add(k);
        shown.push(st);
      }
    });
  return summarise(
    shown,
    s.net.units.map((u) => u.id),
  );
}

/** How well the compartment territories of the shown nodes separate the compartments (see `territoryQuality`). */
function territoryMetrics(s: Scene): { territoryPurity: number | null; territoryStrayArea: number | null } {
  const points = territoryPoints(s, COMPARTMENT_KEY, MIN_SHARE);
  const field = computeTerritoryField(points, [...s.overlayDefs(COMPARTMENT_KEY).keys()]);
  if (!field) return { territoryPurity: null, territoryStrayArea: null };
  const q = territoryQuality(field, points, MIN_SHARE);
  return { territoryPurity: q.purity, territoryStrayArea: q.strayArea };
}

/** Hairball metrics of what is shown, with the same definitions in every mode. */
export function metrics(s: Scene): HairballMetrics {
  const { net, ctx } = s;
  const shown = s.cy.elements().not(OFF_SELECTOR).not(EXPANDED_OFF);
  const grouped = s.mode === 'orthogroup-nodes';

  // Visible proteins, independent of how they are drawn (for orthogroup nodes: their visible members).
  const proteinIds = new Set<string>();
  if (grouped) {
    shown.nodes('.ogroup').forEach((n) => {
      for (const pid of n.data('members') as string[]) if (!ctx || ctx.visibleNodes.has(pid)) proteinIds.add(pid);
    });
  } else {
    shown.nodes('.protein').forEach((n) => {
      proteinIds.add(n.data('protein') as string);
    });
  }

  const all = new Map<string, number>();
  const primary = new Map<string, number>();
  const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const pid of proteinIds) {
    const p = net.nodeIndex.get(pid);
    if (!p) continue;
    for (const c of p.compartments) inc(all, c.id);
    inc(primary, p.primary);
  }
  const record = (m: Map<string, number>) => Object.fromEntries([...m].sort((x, y) => (x[0] < y[0] ? -1 : 1)));
  const maxOf = (m: Map<string, number>) => Math.max(0, ...m.values());

  const segments: Segment[] = [];
  const seg = (e: EdgeSingular, key?: number): void => {
    segments.push({
      key,
      a: { ...e.source().position() },
      b: { ...e.target().position() },
      u: e.source().id(),
      v: e.target().id(),
    });
  };
  let visibleNodes: number;
  let visibleEdges: number;
  if (grouped) {
    const ogEdges = shown.edges('.ogedge');
    ogEdges.forEach(seg);
    visibleNodes = shown.nodes('.ogroup').length;
    visibleEdges = ogEdges.length;
  } else {
    const edgeIds = new Set<number>();
    shown.edges('.interaction').forEach((e) => {
      edgeIds.add(e.data('index') as number);
      seg(e, e.data('index') as number);
    });
    visibleNodes = proteinIds.size;
    visibleEdges = edgeIds.size;
  }

  return {
    visibleNodes,
    visibleEdges,
    edgeCrossings: countCrossings(segments),
    nodesPerCompartment: record(all),
    maxNodesPerCompartment: maxOf(all),
    nodesPerPrimaryCompartment: record(primary),
    maxNodesPerPrimaryCompartment: maxOf(primary),
    ...territoryMetrics(s),
  };
}

/** Permutation test of the overlap of the units' interaction networks on orthogroup pairs (see `ConservationTestResult`). */
export function conservationTest(s: Scene, options: ConservationTestOptions): ConservationTestResult {
  const { net, ctx } = s;
  const index = new Map<string, number>();
  const idx = (g: string) => {
    let i = index.get(g);
    if (i === undefined) index.set(g, (i = index.size));
    return i;
  };
  const groupOf = (pid: string) => {
    const og = net.orthogroupOf.get(pid);
    return og ? orthogroupNodeId(og) : orthogroupSoloId(pid);
  };
  const perUnit: Record<string, PairList> = Object.fromEntries(net.units.map((u) => [u.id, [] as PairList]));
  const seen = new Set<string>();
  for (const e of net.edges) {
    if (ctx && !ctx.visibleEdges.has(e.index)) continue;
    const a = net.nodeIndex.get(e.source)!;
    const b = net.nodeIndex.get(e.target)!;
    if (!a.species || a.species !== b.species) continue;
    const unit = net.unitOf.get(a.species);
    const ga = groupOf(a.id);
    const gb = groupOf(b.id);
    if (!unit || ga === gb) continue;
    const k = `${unit}|${pairKey(ga, gb)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    perUnit[unit].push([idx(ga), idx(gb)]);
  }
  return runConservationTest(perUnit, index.size, options);
}

/** Over-representation of the values of an annotation key (or 'compartment') in a set of proteins. */
export function enrichment(s: Scene, options: EnrichmentOptions): EnrichmentRow[] {
  s.assertOverlayKey(options.key);
  const { net, ctx } = s;
  const where = options.set ?? (ctx ? 'active' : undefined);
  let set: string[];
  if (where === undefined) throw new Error("enrichment() needs a set: pass `set`, or activate an expression context for 'active'.");
  else if (where === 'active' || where === 'visible') {
    if (!ctx) {
      if (where === 'active') throw new Error("enrichment(): the 'active' set needs an expression context.");
      set = net.nodes.map((n) => n.id);
    } else set = [...(where === 'active' ? ctx.active : ctx.visibleNodes)];
  } else if (Array.isArray(where)) set = where;
  else {
    s.assertOverlayKey(where.key);
    const g = annotationGroups(s, where.key).find((x) => x.value === where.value);
    if (!g) throw new Error(`No visible group "${where.value}" for key "${where.key}".`);
    set = g.proteins;
  }
  const labelOf = (cid: string) => net.compartments.get(cid)?.label ?? cid;
  const values = (pid: string): string[] => {
    const p = net.nodeIndex.get(pid);
    if (!p) return [];
    return options.key === COMPARTMENT_KEY
      ? p.compartments.filter((c) => c.fraction >= MIN_SHARE || c.id === p.primary).map((c) => labelOf(c.id))
      : (p.annotations[options.key] ?? []);
  };
  return enrichmentRows(
    net.nodes.map((n) => n.id),
    set,
    values,
    options.minCount ?? 2,
  );
}
