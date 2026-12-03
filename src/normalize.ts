import { MAX_ANALYSIS_UNITS } from './types';
import { RESERVED_ID_PREFIXES } from './elements';
import { categoricalColor } from './colors';
import type {
  CompartmentDef,
  NetworkData,
  NormalizedEdge,
  NormalizedNetwork,
  NormalizedNode,
  NormalizedOrthogroup,
  AnalysisUnit,
  SpeciesDef,
} from './types';

export const UNASSIGNED_ID = '__unassigned__';
/** Layer of edges that do not name one. */
export const DEFAULT_LAYER = 'default';

/**
 * The same network with only the edges of the given layers (re-indexed). Nodes, orthogroups and expression are
 * shared with the input; `null` returns the input unchanged.
 */
export function withLayers(net: NormalizedNetwork, layers: readonly string[] | null): NormalizedNetwork {
  if (!layers) return net;
  const keep = new Set(layers);
  const edges = net.edges.filter((e) => keep.has(e.layer)).map((e, index) => ({ ...e, index }));
  return { ...net, edges };
}

export { DEFAULT_PALETTE } from './colors';

export class NetworkDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkDataError';
  }
}

/**
 * Validate input data and convert it to the internal representation.
 * Throws `NetworkDataError` on structural problems, collects soft problems in `warnings`.
 */
export function normalizeNetwork(data: NetworkData): NormalizedNetwork {
  if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
    throw new NetworkDataError('NetworkData requires "nodes" and "edges" arrays.');
  }
  const warnings: string[] = [];

  /* compartments */
  const compartments = new Map<string, Required<CompartmentDef>>();
  let paletteIdx = 0;
  const nextColor = () => categoricalColor(paletteIdx++);
  const define = (id: string, label?: string, color?: string) => {
    if (!compartments.has(id)) {
      compartments.set(id, { id, label: label ?? id, color: color ?? nextColor() });
    }
  };
  for (const c of data.compartments ?? []) {
    if (!c || typeof c.id !== 'string' || c.id === '') {
      throw new NetworkDataError('Every compartment needs a non-empty string id.');
    }
    if (compartments.has(c.id)) {
      throw new NetworkDataError(`Duplicate compartment id "${c.id}".`);
    }
    define(c.id, c.label, c.color);
  }

  /* species */
  const species = new Map<string, Required<SpeciesDef>>();
  let speciesIdx = 0;
  const defineSpecies = (id: string, label?: string, color?: string) => {
    if (!species.has(id)) {
      species.set(id, {
        id,
        label: label ?? id,
        color: color ?? categoricalColor(speciesIdx++),
      });
    }
  };
  for (const sp of data.species ?? []) {
    if (!sp || typeof sp.id !== 'string' || sp.id === '') {
      throw new NetworkDataError('Every species needs a non-empty string id.');
    }
    if (species.has(sp.id)) throw new NetworkDataError(`Duplicate species id "${sp.id}".`);
    defineSpecies(sp.id, sp.label, sp.color);
  }
  const annotationKeys = new Set<string>();

  /* nodes */
  const nodes: NormalizedNode[] = [];
  const nodeIndex = new Map<string, NormalizedNode>();
  for (const n of data.nodes) {
    if (!n || typeof n.id !== 'string' || n.id === '') {
      throw new NetworkDataError('Every node needs a non-empty string id.');
    }
    if (nodeIndex.has(n.id)) {
      throw new NetworkDataError(`Duplicate node id "${n.id}".`);
    }
    const reserved = RESERVED_ID_PREFIXES.find((p) => n.id.startsWith(p));
    if (reserved) {
      throw new NetworkDataError(`Node id "${n.id}" starts with the reserved prefix "${reserved}"; rename the protein.`);
    }
    const scores = new Map<string, number>();
    for (const a of n.compartments ?? []) {
      const id = typeof a === 'string' ? a : a?.id;
      const raw = typeof a === 'string' ? 1 : (a?.score ?? 1);
      if (typeof id !== 'string' || id === '') {
        warnings.push(`Node "${n.id}": ignoring compartment assignment without id.`);
        continue;
      }
      if (!Number.isFinite(raw) || raw <= 0) {
        warnings.push(`Node "${n.id}": ignoring compartment "${id}" with non-positive score.`);
        continue;
      }
      scores.set(id, (scores.get(id) ?? 0) + raw);
    }
    if (scores.size === 0) {
      scores.set(UNASSIGNED_ID, 1);
      define(UNASSIGNED_ID, 'Unassigned', '#bab0ac');
    }
    let total = 0;
    for (const v of scores.values()) total += v;
    const shares = [...scores.entries()]
      .map(([id, v]) => {
        define(id); // auto-define unknown ids
        return { id, fraction: v / total };
      })
      // stable: higher fraction first, ties keep input order
      .sort((a, b) => b.fraction - a.fraction);

    let nodeSpecies: string | undefined;
    if (typeof n.species === 'string' && n.species !== '') {
      nodeSpecies = n.species;
      defineSpecies(nodeSpecies);
    }
    const annotations: Record<string, string[]> = {};
    for (const [key, raw] of Object.entries(n.annotations ?? {})) {
      const values = [...new Set((Array.isArray(raw) ? raw : [raw]).filter((v) => typeof v === 'string' && v !== ''))];
      if (values.length === 0) {
        warnings.push(`Node "${n.id}": annotation "${key}" has no usable string values.`);
        continue;
      }
      annotations[key] = values;
      annotationKeys.add(key);
    }

    const node: NormalizedNode = {
      id: n.id,
      label: n.label ?? n.id,
      compartments: shares,
      primary: shares[0].id,
      species: nodeSpecies,
      annotations,
    };
    nodes.push(node);
    nodeIndex.set(node.id, node);
  }

  /* edges */
  const edges: NormalizedEdge[] = [];
  const edgeByPair = new Map<string, NormalizedEdge>(); // undirected: A-B and B-A are one interaction
  let duplicates = 0;
  const layers: string[] = [];
  const layerSet = new Set<string>();
  data.edges.forEach((e, i) => {
    if (!e || !nodeIndex.has(e.source) || !nodeIndex.has(e.target)) {
      warnings.push(`Edge #${i} references an unknown node ("${e?.source}" -> "${e?.target}"); ignored.`);
      return;
    }
    if (e.source === e.target) {
      warnings.push(`Edge #${i}: self-loop on "${e.source}" ignored.`);
      return;
    }
    let w = e.weight ?? 1;
    if (!Number.isFinite(w)) {
      warnings.push(`Edge #${i}: non-finite weight, using 1.`);
      w = 1;
    }
    const layer = typeof e.layer === 'string' && e.layer !== '' ? e.layer : DEFAULT_LAYER;
    const key = (e.source < e.target ? `${e.source}\u0000${e.target}` : `${e.target}\u0000${e.source}`) + `\u0000${layer}`;
    const ev = e.evidence === undefined ? [] : (Array.isArray(e.evidence) ? e.evidence : [e.evidence]).map(String).filter(Boolean);
    const scores: Record<string, number> = {};
    for (const [k, v] of Object.entries(e.scores ?? {})) if (typeof v === 'number' && Number.isFinite(v)) scores[k] = v;
    const seen = edgeByPair.get(key);
    if (seen) {
      seen.weight = Math.max(seen.weight, w); // keep the strongest evidence
      for (const x of ev) if (!seen.evidence.includes(x)) seen.evidence.push(x);
      for (const [k, v] of Object.entries(scores)) seen.scores[k] = Math.max(seen.scores[k] ?? -Infinity, v);
      duplicates++;
      return;
    }
    const edge: NormalizedEdge = {
      index: edges.length,
      source: e.source,
      target: e.target,
      weight: w,
      evidence: [...new Set(ev)],
      layer,
      scores: { ...scores },
    };
    if (!layerSet.has(layer)) {
      layerSet.add(layer);
      layers.push(layer);
    }
    edgeByPair.set(key, edge);
    edges.push(edge);
  });
  if (duplicates) {
    warnings.push(`${duplicates} duplicate interaction(s) (same pair and layer, either direction) merged; the highest weight is kept.`);
  }

  /* analysis units */
  const units: AnalysisUnit[] = [];
  const unitOf = new Map<string, string>();
  {
    const onNodes = new Set(nodes.map((n) => n.species).filter((x): x is string => !!x));
    const unitIds = new Set<string>();
    let gi = 0;
    for (const g of data.speciesGroups ?? []) {
      if (!g || typeof g.id !== 'string' || g.id === '' || !Array.isArray(g.species)) {
        throw new NetworkDataError('Every species group needs a non-empty string id and a "species" array.');
      }
      if (unitIds.has(g.id)) throw new NetworkDataError(`Duplicate species group id "${g.id}".`);
      const members: string[] = [];
      for (const sp of new Set(g.species)) {
        if (unitOf.has(sp)) throw new NetworkDataError(`Species "${sp}" is in several species groups.`);
        if (!species.has(sp)) {
          warnings.push(`Species group "${g.id}": unknown species "${sp}" ignored.`);
          continue;
        }
        if (!onNodes.has(sp)) continue;
        members.push(sp);
        unitOf.set(sp, g.id);
      }
      if (members.length === 0) {
        warnings.push(`Species group "${g.id}" has no species on any node; ignored.`);
        continue;
      }
      unitIds.add(g.id);
      units.push({
        id: g.id,
        label: g.label ?? g.id,
        color: g.color ?? categoricalColor(species.size + gi++),
        species: members,
      });
    }
    for (const [id, sp] of species) {
      if (!onNodes.has(id) || unitOf.has(id)) continue;
      if (unitIds.has(id)) throw new NetworkDataError(`Species group id "${id}" clashes with a species id.`);
      unitOf.set(id, id);
      units.push({ id, label: sp.label, color: sp.color, species: [id] });
    }
    if (units.length > MAX_ANALYSIS_UNITS) {
      warnings.push(
        `${units.length} species/groups found: per-species edge analysis supports at most ${MAX_ANALYSIS_UNITS}. ` +
          'Define "speciesGroups" to merge species into <= 3 groups.',
      );
    }
  }

  /* orthogroups */
  const orthogroups: NormalizedOrthogroup[] = [];
  const orthogroupOf = new Map<string, string>();
  const ogIds = new Set<string>();
  for (const og of data.orthogroups ?? []) {
    if (!og || typeof og.id !== 'string' || og.id === '' || !Array.isArray(og.members)) {
      throw new NetworkDataError('Every orthogroup needs a non-empty string id and a "members" array.');
    }
    if (ogIds.has(og.id)) throw new NetworkDataError(`Duplicate orthogroup id "${og.id}".`);
    ogIds.add(og.id);
    const members: string[] = [];
    for (const m of new Set(og.members)) {
      if (!nodeIndex.has(m)) {
        warnings.push(`Orthogroup "${og.id}": unknown member "${m}" ignored.`);
      } else if (orthogroupOf.has(m)) {
        warnings.push(`Protein "${m}" is in several orthogroups; keeping "${orthogroupOf.get(m)}".`);
      } else {
        members.push(m);
      }
    }
    if (members.length < 2) continue; // a box around a single protein carries no information
    for (const m of members) orthogroupOf.set(m, og.id);
    const sp = [...new Set(members.map((m) => nodeIndex.get(m)!.species).filter((x): x is string => !!x))];
    orthogroups.push({ id: og.id, label: og.label ?? og.id, members, species: sp });
  }

  /* expression */
  let expression: NormalizedNetwork['expression'];
  if (data.expression) {
    const { metric, values } = data.expression;
    if (metric !== 'abundance' && metric !== 'log2fc') {
      throw new NetworkDataError('expression.metric must be "abundance" or "log2fc".');
    }
    const conds = new Set<string>(data.expression.conditions ?? []);
    const clean: Required<NonNullable<NetworkData['expression']>>['values'] = {};
    for (const [pid, perCond] of Object.entries(values ?? {})) {
      if (!nodeIndex.has(pid)) {
        warnings.push(`Expression for unknown protein "${pid}" ignored.`);
        continue;
      }
      const row: Record<string, number> = {};
      for (const [cond, v] of Object.entries(perCond ?? {})) {
        if (!data.expression.conditions) conds.add(cond);
        if (typeof v === 'number' && Number.isFinite(v)) row[cond] = v;
      }
      clean[pid] = row;
    }
    const pClean: Record<string, Record<string, number>> = {};
    for (const [pid, perCond] of Object.entries(data.expression.pValues ?? {})) {
      if (!nodeIndex.has(pid)) continue; // already reported for values, or harmless
      const row: Record<string, number> = {};
      for (const [cond, v] of Object.entries(perCond ?? {})) {
        if (typeof v === 'number' && v >= 0 && v <= 1) row[cond] = v;
      }
      pClean[pid] = row;
    }
    expression = { metric, conditions: [...conds], values: clean, pValues: pClean };
  }

  return {
    compartments,
    species,
    units,
    unitOf,
    orthogroups,
    orthogroupOf,
    annotationKeys: [...annotationKeys].sort(),
    nodes,
    nodeIndex,
    edges,
    layers,
    expression,
    warnings,
  };
}
