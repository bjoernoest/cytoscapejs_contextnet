import { describe, expect, it } from 'vitest';
import { normalizeNetwork, NetworkDataError, UNASSIGNED_ID } from '../src/normalize';
import type { NetworkData } from '../src/types';

const base = (): NetworkData => ({
  compartments: [{ id: 'nucleus', color: '#111111' }],
  nodes: [
    { id: 'A', compartments: ['nucleus', { id: 'cytosol', score: 3 }] },
    { id: 'B' },
    { id: 'C', compartments: [{ id: 'nucleus', score: 0.7 }, { id: 'cytosol', score: 0.3 }] },
  ],
  edges: [{ source: 'A', target: 'B', weight: 0.5 }, { source: 'B', target: 'C' }],
});

describe('normalizeNetwork', () => {
  it('normalises scores into fractions summing to 1 and picks the primary', () => {
    const net = normalizeNetwork(base());
    const a = net.nodeIndex.get('A')!;
    expect(a.compartments.reduce((s, c) => s + c.fraction, 0)).toBeCloseTo(1);
    expect(a.primary).toBe('cytosol'); // score 3 vs 1
    expect(a.compartments[0].fraction).toBeCloseTo(0.75);
    expect(net.nodeIndex.get('C')!.primary).toBe('nucleus');
  });

  it('assigns nodes without compartments to the unassigned bucket', () => {
    const net = normalizeNetwork(base());
    expect(net.nodeIndex.get('B')!.primary).toBe(UNASSIGNED_ID);
    expect(net.compartments.has(UNASSIGNED_ID)).toBe(true);
  });

  it('auto-defines unknown compartments with colours and keeps given ones', () => {
    const net = normalizeNetwork(base());
    expect(net.compartments.get('nucleus')!.color).toBe('#111111');
    expect(net.compartments.get('cytosol')!.color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('defaults edge weight to 1 and drops self loops with a warning', () => {
    const data = base();
    data.edges.push({ source: 'A', target: 'A' });
    const net = normalizeNetwork(data);
    expect(net.edges).toHaveLength(2);
    expect(net.edges[1].weight).toBe(1);
    expect(net.warnings.some((w) => w.includes('self-loop'))).toBe(true);
  });

  it('merges duplicate assignments of the same compartment', () => {
    const net = normalizeNetwork({
      nodes: [{ id: 'A', compartments: ['x', 'x', 'y'] }],
      edges: [],
    });
    const shares = net.nodeIndex.get('A')!.compartments;
    expect(shares[0]).toMatchObject({ id: 'x' });
    expect(shares[0].fraction).toBeCloseTo(2 / 3);
  });

  it('throws on duplicate node ids, unknown edge endpoints and bad shapes', () => {
    expect(() =>
      normalizeNetwork({ nodes: [{ id: 'A' }, { id: 'A' }], edges: [] }),
    ).toThrow(NetworkDataError);
    expect(() =>
      normalizeNetwork({ nodes: [{ id: 'A' }], edges: [{ source: 'A', target: 'Z' }] }),
    ).toThrow(/unknown node/);
    expect(() => normalizeNetwork({} as NetworkData)).toThrow(NetworkDataError);
  });

  it('cleans expression data and derives conditions', () => {
    const net = normalizeNetwork({
      ...base(),
      expression: {
        metric: 'log2fc',
        values: {
          A: { c1: 2, c2: Number.NaN },
          GHOST: { c1: 1 },
        },
      },
    });
    expect(net.expression!.conditions.sort()).toEqual(['c1', 'c2']);
    expect(net.expression!.values.A).toEqual({ c1: 2 });
    expect(net.expression!.values.GHOST).toBeUndefined();
    expect(net.warnings.some((w) => w.includes('GHOST'))).toBe(true);
  });
});
