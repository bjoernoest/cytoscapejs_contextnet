import cytoscape from 'cytoscape';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
import { normalizeNetwork, withLayers } from '../src/normalize';
import type { NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(register);
});

/* Two species, two orthogroups. A-B interact in Ath by co-expression and by database; in Osa by database only. */
const data = (): NetworkData => ({
  species: [{ id: 'Ath' }, { id: 'Osa' }],
  orthogroups: [
    { id: 'OGA', members: ['a1', 'o1'] },
    { id: 'OGB', members: ['a2', 'o2'] },
  ],
  nodes: [
    { id: 'a1', species: 'Ath' },
    { id: 'a2', species: 'Ath' },
    { id: 'o1', species: 'Osa' },
    { id: 'o2', species: 'Osa' },
  ],
  edges: [
    { source: 'a1', target: 'a2', layer: 'coexpression', scores: { z: 3.2 } },
    { source: 'a2', target: 'a1', layer: 'database', weight: 0.9 },
    { source: 'o1', target: 'o2', layer: 'database', weight: 0.7 },
  ],
  expression: { metric: 'log2fc', values: { a1: { x: 2 }, a2: { x: 0 }, o1: { x: 2 }, o2: { x: 0 } } },
});

describe('edge layers', () => {
  it('keeps the same pair in two layers apart and lists the layers', () => {
    const net = normalizeNetwork(data());
    expect(net.edges).toHaveLength(3);
    expect(net.layers).toEqual(['coexpression', 'database']);
    expect(net.edges[0].scores).toEqual({ z: 3.2 });
    expect(withLayers(net, ['database']).edges.map((e) => e.index)).toEqual([0, 1]);
    expect(normalizeNetwork({ nodes: [{ id: 'x' }, { id: 'y' }], edges: [{ source: 'x', target: 'y' }] }).layers).toEqual(['default']);
  });

  it('setEdgeLayers filters what is shown, recomputes the context and the edge analysis', () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data: data(), compartmentMode: 'orthogroup-nodes' });
    const events: Array<string[] | null> = [];
    net.on('layers', (p) => events.push(p.layers));
    net.setEdgeView({ style: 'merged' });
    expect(net.edgeAnalysis().conserved).toBe(1); // recorded in both species (database in Osa, both layers in Ath)

    net.setEdgeLayers(['coexpression']);
    expect(net.shownEdgeLayers).toEqual(['coexpression']);
    const a = net.edgeAnalysis();
    expect(a.conserved).toBe(0);
    expect(a.specific).toBe(1); // co-expression is recorded only in Ath

    net.contextualize({ condition: 'x', threshold: 1, keepLinkers: true, minActiveNeighbors: 1 }); // a2, o2 stay as linkers
    net.setEdgeLayers(['database']);
    expect(net.edgeAnalysis().conserved).toBe(1); // the context was recomputed on the database edges

    net.setEdgeLayers(null);
    expect(events).toEqual([['coexpression'], ['database'], null]);
    expect(() => net.setEdgeLayers(['nope'])).toThrow(/Unknown edge layer/);
    net.destroy();
    cy.destroy();
  });

  it('describes the layer and scores of an interaction', () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data: data(), compartmentMode: 'pie' });
    const edge = cy.edges('.interaction').filter((e) => e.data('layer') === 'coexpression')[0];
    const info = net.info(edge.id());
    expect(info?.summary).toContain('layer coexpression');
    expect(info?.summary).toContain('z 3.20');
    net.destroy();
    cy.destroy();
  });
});

describe('unmeasured species in the view', () => {
  it('marks them, keeps their pies and reports the state', () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({
      data: {
        species: [{ id: 'Ath' }, { id: 'Osa' }],
        nodes: [
          { id: 'a1', species: 'Ath' },
          { id: 'o1', species: 'Osa' },
          { id: 'o2', species: 'Osa' },
        ],
        edges: [{ source: 'o1', target: 'o2' }],
        expression: { metric: 'log2fc', values: { a1: { x: 2 } } },
      },
      compartmentMode: 'pie',
    });
    net.contextualize({ condition: 'x', threshold: 1, unmeasured: 'keep' });
    expect(cy.getElementById('o1').hasClass('unmeasured')).toBe(true);
    expect(cy.getElementById('a1').hasClass('active')).toBe(true);
    expect(net.info('o1')?.summary).toContain('not measured in x');
    expect(net.describe().text).toContain('2 shown without a measurement');
    net.destroy();
    cy.destroy();
  });
});
