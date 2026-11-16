import { describe, expect, it } from 'vitest';
import { computeContext, ContextError } from '../src/context';
import { normalizeNetwork } from '../src/normalize';
import type { NetworkData } from '../src/types';

/**
 *   A(5) -- L(0.1) -- B(6)      L is a low-expression linker between A and B
 *   A    -- C(0.2) (weak edge 0.2)
 *   D(9) isolated active node
 *   E(-4) -- A     (log2fc down)
 */
const data = (metric: 'abundance' | 'log2fc'): NetworkData => ({
  nodes: ['A', 'B', 'C', 'D', 'E', 'L'].map((id) => ({ id })),
  edges: [
    { source: 'A', target: 'L' },
    { source: 'L', target: 'B' },
    { source: 'A', target: 'C', weight: 0.2 },
    { source: 'E', target: 'A' },
  ],
  expression: {
    metric,
    values: {
      A: { c: 5 },
      B: { c: 6 },
      C: { c: 0.2 },
      D: { c: 9 },
      E: { c: -4 },
      L: { c: 0.1 },
    },
  },
});

const ids = (s: Set<string>) => [...s].sort();

describe('computeContext', () => {
  it('abundance: active when value >= threshold', () => {
    const r = computeContext(normalizeNetwork(data('abundance')), { condition: 'c', threshold: 5 });
    expect(ids(r.active)).toEqual(['A', 'B', 'D']);
    expect(ids(r.visibleNodes)).toEqual(['A', 'B', 'D']);
    expect(r.visibleEdges.size).toBe(0); // no edge has both ends visible
  });

  it('abundance: rejects an up/down direction instead of ignoring it', () => {
    const net = normalizeNetwork(data('abundance'));
    expect(() => computeContext(net, { condition: 'c', threshold: 5, direction: 'up' })).toThrow(ContextError);
    expect(() => computeContext(net, { condition: 'c', threshold: 5, direction: 'both' })).not.toThrow();
  });

  it('log2fc: uses |value| and respects direction', () => {
    const net = normalizeNetwork(data('log2fc'));
    expect(ids(computeContext(net, { condition: 'c', threshold: 4 }).active)).toEqual(['A', 'B', 'D', 'E']);
    expect(ids(computeContext(net, { condition: 'c', threshold: 4, direction: 'down' }).active)).toEqual(['E']);
    expect(ids(computeContext(net, { condition: 'c', threshold: 4, direction: 'up' }).active)).toEqual(['A', 'B', 'D']);
  });

  it('keeps linker nodes that bridge >= 2 active neighbours', () => {
    const net = normalizeNetwork(data('abundance'));
    const r = computeContext(net, { condition: 'c', threshold: 5, keepLinkers: true });
    expect(ids(r.linkers)).toEqual(['L']);
    expect(ids(r.visibleNodes)).toEqual(['A', 'B', 'D', 'L']);
    expect(r.visibleEdges.size).toBe(2); // A-L, L-B
    expect(ids(r.active)).toEqual(['A', 'B', 'D']); // linkers are not active
  });

  it('minActiveNeighbors = 1 turns every neighbour of an active node into a linker', () => {
    const net = normalizeNetwork(data('abundance'));
    const r = computeContext(net, {
      condition: 'c',
      threshold: 5,
      keepLinkers: true,
      minActiveNeighbors: 1,
    });
    expect(ids(r.linkers)).toEqual(['C', 'E', 'L']);
  });

  it('minEdgeWeight drops weak edges and prevents linkers through them', () => {
    const net = normalizeNetwork(data('abundance'));
    const r = computeContext(net, {
      condition: 'c',
      threshold: 5,
      keepLinkers: true,
      minActiveNeighbors: 1,
      minEdgeWeight: 0.5,
    });
    expect(r.linkers.has('C')).toBe(false);
  });

  it('hideIsolated removes visible nodes without visible edges', () => {
    const net = normalizeNetwork(data('abundance'));
    const r = computeContext(net, {
      condition: 'c',
      threshold: 5,
      keepLinkers: true,
      hideIsolated: true,
    });
    expect(r.visibleNodes.has('D')).toBe(false);
    expect(r.active.has('D')).toBe(false);
    expect(ids(r.visibleNodes)).toEqual(['A', 'B', 'L']);
  });

  it('treats missing measurements as inactive and reports stats', () => {
    const d = data('abundance');
    delete d.expression!.values.D;
    const r = computeContext(normalizeNetwork(d), { condition: 'c', threshold: 5 });
    expect(r.active.has('D')).toBe(false);
    expect(r.stats).toMatchObject({ totalNodes: 6, totalEdges: 4, activeNodes: 2 });
    expect(r.scaleMax).toBe(6);
  });

  it('rejects missing expression, unknown conditions and bad thresholds', () => {
    const noExpr = normalizeNetwork({ nodes: [{ id: 'A' }], edges: [] });
    expect(() => computeContext(noExpr, { condition: 'c', threshold: 1 })).toThrow(ContextError);
    const net = normalizeNetwork(data('abundance'));
    expect(() => computeContext(net, { condition: 'zzz', threshold: 1 })).toThrow(/Unknown condition/);
    expect(() => computeContext(net, { condition: 'c', threshold: Number.NaN })).toThrow(ContextError);
  });
});
