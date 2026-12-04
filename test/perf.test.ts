import cytoscape from 'cytoscape';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
import { computeTerritoryField } from '../src/territories';
import { seedMathRandom, syntheticNetwork } from '../scripts/bench-utils';

beforeAll(() => {
  cytoscape.use(register);
});

/**
 * Regression guard, not a benchmark: the limits are about 10 times what scripts/bench.ts measures on a laptop
 * (docs/figures/data/bench.md), so only a change in complexity (for example O(n) becoming O(n^2)) trips them.
 */
const N = 1000;
const data = syntheticNetwork(N);
const ms = async (fn: () => unknown) => {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
};

describe(`performance on ${N} proteins`, () => {
  it('builds every mode quickly', { timeout: 60_000 }, async () => {
    for (const mode of ['pie', 'clones', 'orthogroup-nodes'] as const) {
      const cy = cytoscape({ headless: true, styleEnabled: true });
      expect(await ms(() => cy.contextnet({ data, compartmentMode: mode }))).toBeLessThan(10_000);
    }
  });

  it('contextualises, analyses edges and exports within bounds', { timeout: 60_000 }, async () => {
    seedMathRandom(1);
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data, compartmentMode: 'orthogroup-nodes' });
    expect(await ms(() => net.edgeAnalysis())).toBeLessThan(3_000);
    expect(await ms(() => net.contextualize({ condition: 'cond', threshold: 1, keepLinkers: true, hideIsolated: true }))).toBeLessThan(
      3_000,
    );
    // Cytoscape computes every element's style once, on first use (~5 s here for 4,000 cold elements); a real view
    // has done that when it was drawn, so warm the styles first and time the export itself
    cy.elements().forEach((e) => {
      e.style('display');
    });
    expect(await ms(() => net.exportSvg())).toBeLessThan(10_000);
  });

  it('describes, ranks, tests and expands within bounds', { timeout: 60_000 }, async () => {
    seedMathRandom(3);
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data, compartmentMode: 'orthogroup-nodes' });
    net.contextualize({ condition: 'cond', threshold: 1, keepLinkers: true });
    expect(await ms(() => net.describe())).toBeLessThan(5_000);
    expect(await ms(() => net.findCandidates())).toBeLessThan(3_000);
    expect(await ms(() => net.conservationTest({ permutations: 100 }))).toBeLessThan(20_000);
    expect(await ms(() => net.expandAll({ maxMembers: 300 }))).toBeLessThan(10_000);
    expect(await ms(() => net.search('a'))).toBeLessThan(2_000);
  });

  it('computes the territory field in linear-ish time', { timeout: 60_000 }, async () => {
    seedMathRandom(2);
    const pts = (n: number) =>
      Array.from({ length: n }, () => ({
        x: Math.random() * 3000,
        y: Math.random() * 3000,
        shares: new Map([[`c${Math.floor(Math.random() * 6)}`, 1]]),
      }));
    const ids = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'];
    expect(await ms(() => computeTerritoryField(pts(5000), ids, { maxCells: 250_000 }))).toBeLessThan(10_000);
  });
});
