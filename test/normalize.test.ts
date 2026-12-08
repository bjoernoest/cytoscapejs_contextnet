import { describe, expect, it } from 'vitest';
import { normalizeNetwork, NetworkDataError, UNASSIGNED_ID } from '../src/normalize';
import type { NetworkData } from '../src/types';

const base = (): NetworkData => ({
  compartments: [{ id: 'nucleus', color: '#111111' }],
  nodes: [
    { id: 'A', compartments: ['nucleus', { id: 'cytosol', score: 3 }] },
    { id: 'B' },
    {
      id: 'C',
      compartments: [
        { id: 'nucleus', score: 0.7 },
        { id: 'cytosol', score: 0.3 },
      ],
    },
  ],
  edges: [
    { source: 'A', target: 'B', weight: 0.5 },
    { source: 'B', target: 'C' },
  ],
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

  it('throws on duplicate node ids, reserved id prefixes and bad shapes', () => {
    expect(() => normalizeNetwork({ nodes: [{ id: 'A' }, { id: 'A' }], edges: [] })).toThrow(NetworkDataError);
    expect(() => normalizeNetwork({ nodes: [{ id: 'edge:0' }], edges: [] })).toThrow(/reserved prefix/);
    // member-level edges of an expanded orthogroup
    expect(() => normalizeNetwork({ nodes: [{ id: 'mx:0' }], edges: [] })).toThrow(/reserved prefix "mx:"/);
    expect(() => normalizeNetwork({} as NetworkData)).toThrow(NetworkDataError);
  });

  it('drops edges to unknown nodes with a warning', () => {
    const net = normalizeNetwork({
      nodes: [{ id: 'A' }, { id: 'B' }],
      edges: [
        { source: 'A', target: 'Z' },
        { source: 'A', target: 'B' },
      ],
    });
    expect(net.edges).toHaveLength(1);
    expect(net.edges[0].index).toBe(0);
    expect(net.warnings.some((w) => w.includes('unknown node'))).toBe(true);
  });

  it('merges duplicate interactions in either direction and keeps the highest weight', () => {
    const net = normalizeNetwork({
      nodes: [{ id: 'A' }, { id: 'B' }, { id: 'C' }],
      edges: [
        { source: 'A', target: 'B', weight: 0.2 },
        { source: 'B', target: 'A', weight: 0.9 },
        { source: 'A', target: 'B', weight: 0.5 },
        { source: 'B', target: 'C' },
      ],
    });
    expect(net.edges.map((e) => [e.source, e.target, e.weight])).toEqual([
      ['A', 'B', 0.9],
      ['B', 'C', 1],
    ]);
    expect(net.warnings.some((w) => w.startsWith('2 duplicate'))).toBe(true);
  });

  it('keeps protein ids that merely look like generated ids', () => {
    // "e0" used to collide with the first edge id and silently drop that edge.
    const net = normalizeNetwork({ nodes: [{ id: 'e0' }, { id: 'A@n' }], edges: [{ source: 'e0', target: 'A@n' }] });
    expect(net.edges).toHaveLength(1);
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
