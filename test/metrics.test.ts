import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
import { countCrossings } from '../src/metrics';

const seg = (u: string, v: string, a: [number, number], b: [number, number]) => ({
  u,
  v,
  a: { x: a[0], y: a[1] },
  b: { x: b[0], y: b[1] },
});

describe('countCrossings', () => {
  it('counts proper crossings only', () => {
    const x1 = seg('a', 'b', [0, 0], [10, 10]);
    const x2 = seg('c', 'd', [0, 10], [10, 0]);
    const shared = seg('a', 'e', [0, 0], [10, 0]);
    const far = seg('f', 'g', [20, 20], [30, 30]);
    expect(countCrossings([x1, x2, shared, far])).toBe(1);
  });

  it('counts two crossing interactions once, however many clone segments cross', () => {
    // interaction 1 drawn twice (two shared compartments), both copies crossing interaction 2
    const a1 = { ...seg('a1', 'b1', [0, 0], [10, 10]), key: 1 };
    const a2 = { ...seg('a2', 'b2', [1, 0], [11, 10]), key: 1 };
    const c = { ...seg('c', 'd', [0, 10], [12, 0]), key: 2 };
    expect(countCrossings([a1, a2, c])).toBe(1);
    expect(
      countCrossings([
        { ...a1, key: undefined },
        { ...a2, key: undefined },
        { ...c, key: undefined },
      ]),
    ).toBe(2);
  });
});

describe('ContextNet.metrics', () => {
  beforeAll(() => {
    cytoscape.use(fcose);
    cytoscape.use(register);
  });

  it('reports visible nodes/edges and nodes per compartment', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({
      compartmentMode: 'clones',
      data: {
        nodes: [
          { id: 'A', compartments: ['n', 'c'] },
          { id: 'B', compartments: ['c'] },
          { id: 'C', compartments: ['c'] },
        ],
        edges: [
          { source: 'A', target: 'B' },
          { source: 'B', target: 'C' },
        ],
        expression: { metric: 'abundance', values: { A: { t: 5 }, B: { t: 5 }, C: { t: 0 } } },
      },
    });
    const full = net.metrics();
    expect(full.visibleNodes).toBe(3);
    expect(full.visibleEdges).toBe(2);
    expect(full.nodesPerCompartment).toEqual({ n: 1, c: 3 });
    // Each protein has exactly one primary compartment.
    expect(Object.values(full.nodesPerPrimaryCompartment).reduce((a, b) => a + b, 0)).toBe(3);
    net.contextualize({ condition: 't', threshold: 1 });
    const ctx = net.metrics();
    expect(ctx.visibleNodes).toBe(2);
    expect(ctx.visibleEdges).toBe(1);
    expect(ctx.maxNodesPerCompartment).toBe(2);
    // The per-compartment counts do not depend on how the proteins are drawn.
    for (const mode of ['pie', 'bubbles', 'orthogroups'] as const) {
      net.setCompartmentMode(mode);
      expect(net.metrics().nodesPerCompartment).toEqual(ctx.nodesPerCompartment);
      expect(net.metrics().nodesPerPrimaryCompartment).toEqual(ctx.nodesPerPrimaryCompartment);
    }
  });
});
