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
});

describe('ContextualNetwork.metrics', () => {
  beforeAll(() => {
    cytoscape.use(fcose);
    cytoscape.use(register);
  });

  it('reports visible nodes/edges and nodes per compartment', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextual({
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
    net.contextualize({ condition: 't', threshold: 1 });
    const ctx = net.metrics();
    expect(ctx.visibleNodes).toBe(2);
    expect(ctx.visibleEdges).toBe(1);
    expect(ctx.maxNodesPerCompartment).toBe(2);
  });
});
