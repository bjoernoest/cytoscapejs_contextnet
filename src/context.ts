import type { ContextOptions, ContextResult, NormalizedNetwork } from './types';

export class ContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextError';
  }
}

/** Fill in defaults and validate. */
export function resolveContextOptions(net: NormalizedNetwork, opts: ContextOptions): Required<ContextOptions> {
  if (!net.expression) {
    throw new ContextError('No expression data was provided in NetworkData.expression.');
  }
  if (!net.expression.conditions.includes(opts.condition)) {
    throw new ContextError(`Unknown condition "${opts.condition}". Available: ${net.expression.conditions.join(', ')}`);
  }
  if (!Number.isFinite(opts.threshold)) {
    throw new ContextError('threshold must be a finite number.');
  }
  if (opts.maxP !== undefined && !(opts.maxP >= 0 && opts.maxP <= 1)) {
    throw new ContextError('maxP must be a number between 0 and 1.');
  }
  if (opts.maxP !== undefined && !Object.keys(net.expression.pValues).length) {
    throw new ContextError('maxP needs p-values in NetworkData.expression.pValues.');
  }
  if (net.expression.metric === 'abundance' && opts.direction !== undefined && opts.direction !== 'both') {
    throw new ContextError(
      `direction "${opts.direction}" only applies to log2fc data; abundance is always filtered as value >= threshold.`,
    );
  }
  return {
    condition: opts.condition,
    threshold: opts.threshold,
    direction: opts.direction ?? 'both',
    maxP: opts.maxP ?? Infinity, // Infinity = no p-value filter
    unmeasured: opts.unmeasured ?? 'inactive',
    keepLinkers: opts.keepLinkers ?? false,
    minActiveNeighbors: Math.max(1, opts.minActiveNeighbors ?? 2),
    minEdgeWeight: opts.minEdgeWeight ?? 0,
    hideIsolated: opts.hideIsolated ?? false,
    display: opts.display ?? 'hide',
  };
}

/**
 * Pure computation of the active sub-network for a condition.
 *
 * - active: passes the expression threshold
 * - linker: inactive, but adjacent to >= minActiveNeighbors active proteins (optional)
 * - unmeasured (option 'keep'): no value for the condition; shown, never active or linker
 * - visible edge: weight >= minEdgeWeight, both ends visible, and at least one end active or both ends unmeasured
 */
export function computeContext(net: NormalizedNetwork, options: ContextOptions): ContextResult {
  const o = resolveContextOptions(net, options);
  const expr = net.expression!;

  const values = new Map<string, number>();
  let scaleMax = 0;
  for (const node of net.nodes) {
    const v = expr.values[node.id]?.[o.condition];
    if (typeof v === 'number' && Number.isFinite(v)) {
      values.set(node.id, v);
      scaleMax = Math.max(scaleMax, expr.metric === 'log2fc' ? Math.abs(v) : v);
    }
  }

  const passes = (v: number): boolean => {
    if (expr.metric === 'abundance') return v >= o.threshold;
    if (o.direction === 'up') return v >= o.threshold;
    if (o.direction === 'down') return v <= -o.threshold;
    return Math.abs(v) >= o.threshold;
  };

  const active = new Set<string>();
  const significant = (id: string): boolean => {
    if (o.maxP === Infinity) return true;
    const p = expr.pValues[id]?.[o.condition];
    return typeof p === 'number' && p <= o.maxP;
  };
  for (const [id, v] of values) if (passes(v) && significant(id)) active.add(id);

  const edges = net.edges.filter((e) => e.weight >= o.minEdgeWeight);

  const linkers = new Set<string>();
  if (o.keepLinkers) {
    const activeNeighbors = new Map<string, Set<string>>();
    const note = (node: string, other: string) => {
      if (active.has(node) || !active.has(other)) return;
      if (o.unmeasured === 'keep' && !values.has(node)) return; // unmeasured proteins are never linkers
      let s = activeNeighbors.get(node);
      if (!s) activeNeighbors.set(node, (s = new Set()));
      s.add(other);
    };
    for (const e of edges) {
      note(e.source, e.target);
      note(e.target, e.source);
    }
    for (const [id, s] of activeNeighbors) {
      if (s.size >= o.minActiveNeighbors) linkers.add(id);
    }
  }

  const unmeasured = new Set<string>();
  if (o.unmeasured === 'keep') for (const n of net.nodes) if (!values.has(n.id)) unmeasured.add(n.id);

  let visibleNodes = new Set<string>([...active, ...linkers, ...unmeasured]);
  const visibleEdges = new Set<number>();
  for (const e of edges) {
    if (!visibleNodes.has(e.source) || !visibleNodes.has(e.target)) continue;
    const informative = active.has(e.source) || active.has(e.target) || (unmeasured.has(e.source) && unmeasured.has(e.target));
    if (informative) visibleEdges.add(e.index);
  }

  if (o.hideIsolated) {
    const connected = new Set<string>();
    for (const e of net.edges) {
      if (visibleEdges.has(e.index)) {
        connected.add(e.source);
        connected.add(e.target);
      }
    }
    visibleNodes = new Set([...visibleNodes].filter((id) => connected.has(id)));
    for (const id of [...active]) if (!visibleNodes.has(id)) active.delete(id);
    for (const id of [...linkers]) if (!visibleNodes.has(id)) linkers.delete(id);
    for (const id of [...unmeasured]) if (!visibleNodes.has(id)) unmeasured.delete(id);
  }

  return {
    options: o,
    metric: expr.metric,
    values,
    scaleMax,
    active,
    linkers,
    unmeasured,
    visibleNodes,
    visibleEdges,
    stats: {
      totalNodes: net.nodes.length,
      totalEdges: net.edges.length,
      activeNodes: active.size,
      linkerNodes: linkers.size,
      unmeasuredNodes: unmeasured.size,
      visibleNodes: visibleNodes.size,
      visibleEdges: visibleEdges.size,
    },
  };
}

/** Stable key describing everything that influences which elements are visible. */
export function contextKey(o: Required<ContextOptions> | null): string {
  if (!o) return 'none';
  return [
    o.condition,
    o.threshold,
    o.direction,
    o.keepLinkers,
    o.minActiveNeighbors,
    o.unmeasured,
    o.minEdgeWeight,
    o.hideIsolated,
    o.display,
    o.maxP,
  ].join('|');
}
