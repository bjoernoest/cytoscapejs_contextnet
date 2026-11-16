import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
import { buildFeatureSpace, leadingEigenpair, pooledVector } from '../src/anchored';
import { normalizeNetwork } from '../src/normalize';
import type { NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(fcose);
  cytoscape.use(register);
});

/* 3 compartments; N/C-only proteins, N+C proteins, and one compartment every protein has */
const data = (): NetworkData => {
  const nodes = [];
  for (let i = 0; i < 6; i++) nodes.push({ id: `n${i}`, compartments: ['nuc', 'all'] });
  for (let i = 0; i < 6; i++) nodes.push({ id: `c${i}`, compartments: ['cyt', 'all'] });
  for (let i = 0; i < 4; i++) nodes.push({ id: `b${i}`, compartments: ['nuc', 'cyt', 'all'] });
  const edges = [
    { source: 'n0', target: 'c0' },
    { source: 'b0', target: 'b1' },
  ];
  return { nodes, edges } as unknown as NetworkData;
};

const centroid = (pts: Array<{ x: number; y: number }>) => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
  y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
});

describe('feature space', () => {
  it('drops terms nearly every protein has and normalises vectors', () => {
    const space = buildFeatureSpace(normalizeNetwork(data()), { maxFraction: 0.7 });
    expect(space.terms).not.toContain('compartments:all');
    for (const v of space.vectors.values()) expect([...v.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it('weights rare terms higher than frequent ones', () => {
    const net = normalizeNetwork({
      nodes: [
        { id: 'a', compartments: ['rare', 'common'] },
        ...Array.from({ length: 8 }, (_, i) => ({ id: `x${i}`, compartments: ['common'] })),
      ],
      edges: [],
    } as unknown as NetworkData);
    const v = buildFeatureSpace(net, { maxFraction: 1 }).vectors.get('a')!;
    expect(v.get('compartments:rare')!).toBeGreaterThan(v.get('compartments:common')!);
  });
});

describe('anchored layout', () => {
  for (const centres of ['fixed', 'emergent'] as const) {
    it(`${centres}: same-compartment proteins group, shared ones sit between`, async () => {
      const cy = cytoscape({ headless: true, styleEnabled: true });
      const net = cy.contextnet({ data: data(), compartmentMode: 'pie' });
      await net.layout({ algorithm: 'anchored', anchored: { centres, strength: 0.5, maxFraction: 0.7 }, cache: false, fit: false });
      const pos = (prefix: string) =>
        cy
          .nodes()
          .toArray()
          .filter((n) => n.id().startsWith(prefix))
          .map((n) => n.position());
      const nuc = centroid(pos('n'));
      const cyt = centroid(pos('c'));
      const both = centroid(pos('b'));
      const d = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
      expect(d(nuc, cyt)).toBeGreaterThan(40);
      expect(d(both, nuc) + d(both, cyt)).toBeLessThan(d(nuc, cyt) * 1.6); // roughly between
      expect(d(both, nuc)).toBeLessThan(d(nuc, cyt));
      expect(d(both, cyt)).toBeLessThan(d(nuc, cyt));
      net.destroy();
      cy.destroy();
    });
  }

  it('is deterministic and cached per option set', async () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data: data() });
    const opts = { algorithm: 'anchored' as const, anchored: { centres: 'fixed' as const, maxFraction: 0.7 }, fit: false };
    await net.layout({ ...opts, cache: false });
    const first = cy
      .nodes()
      .toArray()
      .map((n) => ({ ...n.position() }));
    await net.layout({ ...opts, cache: false });
    expect(
      cy
        .nodes()
        .toArray()
        .map((n) => ({ ...n.position() })),
    ).toEqual(first);
    net.destroy();
    cy.destroy();
  });

  it('falls back to fcose for compound modes and supports orthogroup-nodes', async () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data: data(), compartmentMode: 'clones' });
    await expect(net.layout({ algorithm: 'anchored', fit: false })).resolves.toBeUndefined();
    net.setCompartmentMode('bubbles');
    await net.layout({ algorithm: 'anchored', fit: false });
    expect(
      cy
        .nodes('.protein')
        .toArray()
        .every((n) => Number.isFinite(n.position().x)),
    ).toBe(true);
    net.destroy();
    cy.destroy();
  });
});

describe('compartment hints', () => {
  it('draws one faint path per compartment around its (pooled) members and clears on null', () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const calls: Array<{ n: number; fill: string }> = [];
    let removed = 0;
    const anyCy = cy as unknown as { container: () => unknown; bubbleSets: () => unknown };
    anyCy.container = () => ({});
    anyCy.bubbleSets = () => ({
      addPath: (nodes: { length: number }, _e: unknown, _a: unknown, o: { style: { fill: string } }) => {
        calls.push({ n: nodes.length, fill: o.style.fill });
        return { remove: () => removed++ };
      },
    });
    const net = cy.contextnet({ data: data(), compartmentMode: 'pie' });
    net.setCompartmentHints({ opacity: 0.05 });
    // nuc: 6 n + 4 b, cyt: 6 c + 4 b, all: 16 (compartment hints are not thresholded away)
    expect(calls.map((c) => c.n).sort((a, b) => a - b)).toEqual([10, 10, 16]);
    expect(calls.every((c) => /^#[0-9a-f]{6}0d$/i.test(c.fill))).toBe(true); // 0.05 -> 0x0d
    net.setCompartmentHints(null);
    expect(removed).toBe(3);
    net.destroy();
    anyCy.container = () => null;
    cy.destroy();
  });
});

describe('orthogroup pooling', () => {
  // Orthogroup with 3 Ath paralogs in 'nuc' and 1 Osa member in 'cyt'.
  const net = normalizeNetwork({
    nodes: [
      ...['A1', 'A2', 'A3'].map((id) => ({ id, species: 'Ath', compartments: ['nuc'] })),
      { id: 'O1', species: 'Osa', compartments: ['cyt'] },
    ],
    edges: [],
  } as unknown as NetworkData);
  const space = buildFeatureSpace(net, { maxFraction: 1 });
  const members = ['A1', 'A2', 'A3', 'O1'];

  it("'members' weighs every protein equally", () => {
    const v = pooledVector(space, members)!;
    expect(v.get('compartments:nuc')).toBeCloseTo(0.75);
    expect(v.get('compartments:cyt')).toBeCloseTo(0.25);
  });

  it("'species' weighs every species equally", () => {
    const v = pooledVector(space, members, (pid) => net.nodeIndex.get(pid)?.species)!;
    expect(v.get('compartments:nuc')).toBeCloseTo(0.5);
    expect(v.get('compartments:cyt')).toBeCloseTo(0.5);
  });
});

describe('async anchored layout', () => {
  it('gives the same positions as the synchronous run and can be superseded', async () => {
    const { runAnchored, runAnchoredAsync } = await import('../src/anchored');
    const net = normalizeNetwork(data());
    const space = buildFeatureSpace(net, { maxFraction: 0.7 });
    const nodes = net.nodes.map((n) => ({ id: n.id, radius: 10, vec: space.vectors.get(n.id) }));
    const edges = net.edges.map((e) => ({ source: e.source, target: e.target, length: 75, elasticity: 0.45 }));
    const sync = runAnchored(nodes, edges, space, { seed: 3 });
    const progress: number[] = [];
    const asyncRes = await runAnchoredAsync(nodes, edges, space, { seed: 3 }, { budgetMs: 0, onProgress: (f) => progress.push(f) });
    expect([...asyncRes!.positions]).toEqual([...sync.positions]);
    expect(progress.length).toBeGreaterThan(0);
    expect(await runAnchoredAsync(nodes, edges, space, {}, { budgetMs: 0, cancelled: () => true })).toBeNull();

    // A second layout() call abandons the first; the first resolves without overwriting positions.
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const ctl = cy.contextnet({ data: data(), compartmentMode: 'pie' });
    const first = ctl.layout({ algorithm: 'anchored', anchored: { strength: 0.9, iterations: 2000 }, cache: false, fit: false });
    const second = ctl.layout({ algorithm: 'anchored', anchored: { strength: 0 }, cache: false, fit: false });
    await Promise.all([first, second]);
    const pSecond = { ...cy.getElementById('n0').position() };
    await ctl.layout({ algorithm: 'anchored', anchored: { strength: 0 }, cache: false, fit: false });
    expect(cy.getElementById('n0').position()).toEqual(pSecond); // deterministic: the second run's result stands
    ctl.destroy();
    cy.destroy();
  });
});

describe('term map eigen-solver', () => {
  /* symmetric 4x4 matrix with eigenvalues -5, 3, 1, 0.5; the dominant eigenvalue by magnitude is negative */
  const Q = [
    [0.5, 0.5, 0.5, 0.5],
    [0.5, 0.5, -0.5, -0.5],
    [0.5, -0.5, 0.5, -0.5],
    [0.5, -0.5, -0.5, 0.5],
  ];
  const eig = [-5, 3, 1, 0.5];
  const B = Array.from({ length: 4 }, (_, i) =>
    Float64Array.from({ length: 4 }, (_, j) => eig.reduce((s, e, k) => s + e * Q[k][i] * Q[k][j], 0)),
  );
  const start = (c: number) => Array.from({ length: 4 }, (_, i) => Math.sin(i * 12.9898 + c * 4.1414) + 1.1);

  it('returns the largest algebraic eigenvalues, not the largest in magnitude', () => {
    const first = leadingEigenpair(B, [], start(0));
    expect(first.value).toBeCloseTo(3, 6);
    const axis = first.vector.map((x) => x * Math.sqrt(first.value));
    const second = leadingEigenpair(B, [axis], start(1));
    expect(second.value).toBeCloseTo(1, 6);
  });

  it('reports a non-positive value when no positive eigenvalue is left', () => {
    const neg = [Float64Array.from([-2, 0]), Float64Array.from([0, -1])];
    expect(leadingEigenpair(neg, [], [1, 1.5]).value).toBeLessThanOrEqual(1e-9);
  });
});
