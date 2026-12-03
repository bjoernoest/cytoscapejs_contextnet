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

describe('p-value filter (maxP)', () => {
  const net = normalizeNetwork({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    edges: [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'c' },
    ],
    expression: {
      metric: 'log2fc',
      values: { a: { x: 2 }, b: { x: 3 }, c: { x: -2 } },
      pValues: { a: { x: 0.01 }, b: { x: 0.2 }, c: { x: 7 } }, // c: out of range, ignored
    },
  });

  it('keeps only proteins that pass both the fold change and maxP', () => {
    expect([...computeContext(net, { condition: 'x', threshold: 1 }).active].sort()).toEqual(['a', 'b', 'c']);
    expect([...computeContext(net, { condition: 'x', threshold: 1, maxP: 0.05 }).active]).toEqual(['a']);
    expect([...computeContext(net, { condition: 'x', threshold: 1, maxP: 0.5 }).active].sort()).toEqual(['a', 'b']);
  });

  it('rejects maxP outside [0, 1] or without p-values', () => {
    expect(() => computeContext(net, { condition: 'x', threshold: 1, maxP: 2 })).toThrow(ContextError);
    const noP = normalizeNetwork({ nodes: [{ id: 'a' }], edges: [], expression: { metric: 'log2fc', values: { a: { x: 2 } } } });
    expect(() => computeContext(noP, { condition: 'x', threshold: 1, maxP: 0.05 })).toThrow(/pValues/);
  });
});

describe('unmeasured proteins', () => {
  // Ath measured (a1 responds, a2 does not); Osa has no value for the condition
  const net = normalizeNetwork({
    species: [{ id: 'Ath' }, { id: 'Osa' }],
    nodes: [
      { id: 'a1', species: 'Ath' },
      { id: 'a2', species: 'Ath' },
      { id: 'a3', species: 'Ath' },
      { id: 'o1', species: 'Osa' },
      { id: 'o2', species: 'Osa' },
    ],
    edges: [
      { source: 'a1', target: 'a2' },
      { source: 'a2', target: 'a3' },
      { source: 'o1', target: 'o2' },
    ],
    expression: { metric: 'log2fc', values: { a1: { ABA_Ath: 2 }, a2: { ABA_Ath: 0.1 }, a3: { ABA_Ath: 0 } } },
  });

  it('are hidden by default, like proteins that did not respond', () => {
    const r = computeContext(net, { condition: 'ABA_Ath', threshold: 1, keepLinkers: true, minActiveNeighbors: 1 });
    expect([...r.visibleNodes].sort()).toEqual(['a1', 'a2']);
    expect(r.unmeasured.size).toBe(0);
  });

  it("'keep' shows them and their interactions, never as active or linker", () => {
    const r = computeContext(net, {
      condition: 'ABA_Ath',
      threshold: 1,
      keepLinkers: true,
      minActiveNeighbors: 1,
      unmeasured: 'keep',
      hideIsolated: true,
    });
    expect([...r.unmeasured].sort()).toEqual(['o1', 'o2']);
    expect([...r.visibleNodes].sort()).toEqual(['a1', 'a2', 'o1', 'o2']); // a3: inactive, not a linker
    expect([...r.linkers]).toEqual(['a2']);
    expect(r.visibleEdges.size).toBe(2); // a1-a2 (active end) and o1-o2 (both unmeasured); a2-a3 hidden
    expect(r.stats.unmeasuredNodes).toBe(2);
  });
});
