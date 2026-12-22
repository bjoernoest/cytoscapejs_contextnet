import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
import { normalizeNetwork } from '../src/normalize';
import type { NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(fcose);
  cytoscape.use(register);
});

const n = (id: string, species: string) => ({ id, species, compartments: ['nuc'] });
const data = (): NetworkData => ({
  compartments: [{ id: 'nuc' }],
  species: [{ id: 'Ath' }, { id: 'Osa' }, { id: 'Zma' }],
  speciesGroups: [{ id: 'monocots', species: ['Osa', 'Zma'] }],
  nodes: [
    ...['A1', 'A2', 'A3', 'A4', 'A5'].map((i) => n(i, 'Ath')),
    ...['O1', 'O2', 'O3'].map((i) => n(i, 'Osa')),
    ...['Z1', 'Z2'].map((i) => n(i, 'Zma')),
  ],
  orthogroups: [
    { id: 'OG1', members: ['A1', 'O1', 'Z1'] },
    { id: 'OG2', members: ['A2', 'O2', 'Z2'] },
    { id: 'OG3', members: ['A3', 'O3'] }, // no Zma member
    { id: 'OG4', members: ['A4', 'A5'] }, // Ath only
  ],
  edges: [
    { source: 'A1', target: 'A2' },
    { source: 'O1', target: 'O2' },
    { source: 'Z1', target: 'Z2' },
    { source: 'A1', target: 'A3' }, // OG1-OG3 only in Ath, but testable in Ath and Osa
    { source: 'A1', target: 'A4' }, // OG4 exists only in Ath: untestable
    { source: 'A4', target: 'A5' }, // paralog self-loop
  ],
});

const make = (d = data()) => {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  return { cy, net: cy.contextnet({ data: d, compartmentMode: 'orthogroup-nodes' }) };
};
const pair = (cy: cytoscape.Core, a: string, b: string) =>
  cy.edges('.ogedge').filter((e) => [e.source().id(), e.target().id()].sort().join() === [a, b].sort().join());

describe('analysis units', () => {
  it('uses groups plus ungrouped species and warns above 3 units', () => {
    const net = normalizeNetwork(data());
    expect(net.units.map((u) => [u.id, u.species])).toEqual([
      ['monocots', ['Osa', 'Zma']],
      ['Ath', ['Ath']],
    ]);
    const d = data();
    delete d.speciesGroups;
    d.species!.push({ id: 'Sly' });
    d.nodes.push(n('S1', 'Sly'));
    const w = normalizeNetwork(d);
    expect(w.units.length).toBe(4);
    expect(w.warnings.some((x) => x.includes('at most 3'))).toBe(true);
  });

  it('rejects a species in two groups', () => {
    const d = data();
    d.speciesGroups!.push({ id: 'again', species: ['Osa'] });
    expect(() => normalizeNetwork(d)).toThrow(/several species groups/);
  });
});

describe('merged edge view', () => {
  it('classifies pairs by testable-and-present across units', () => {
    const { cy, net } = make();
    net.setEdgeView({ style: 'merged' });
    const cat = (a: string, b: string) => pair(cy, a, b).data('category');
    expect(pair(cy, 'og:OG1', 'og:OG2').length).toBe(1); // three per-species edges merged into one
    expect(pair(cy, 'og:OG1', 'og:OG2').data('count')).toBe(3);
    expect(cat('og:OG1', 'og:OG2')).toBe('conserved');
    expect(cat('og:OG1', 'og:OG3')).toBe('specific'); // testable in Ath + monocots, present in Ath only
    expect(cat('og:OG1', 'og:OG4')).toBe('untestable');
    expect(cat('og:OG4', 'og:OG4')).toBe('untestable');
    expect(pair(cy, 'og:OG1', 'og:OG3').data('conservation')).toBe(0.5);
    const a = net.edgeAnalysis();
    expect(a).toMatchObject({ pairs: 4, conserved: 1, specific: 1, untestable: 2, partial: 0 });
    expect(a.perUnit).toEqual({ monocots: 1, Ath: 4 });
    net.destroy();
    cy.destroy();
  });

  it('filters on presence, testable absence and conservation', () => {
    const { cy, net } = make();
    net.setEdgeView({ style: 'merged', filter: { absent: ['monocots'] } });
    // OG1-OG3: monocots testable (Osa) and absent. OG1-OG4: not testable in monocots, so not "absent".
    expect(
      cy
        .edges('.ogedge')
        .not('.ef-off')
        .map((e) => e.data('category')),
    ).toEqual(['specific']);
    net.setEdgeView({ style: 'merged', filter: { include: ['monocots', 'Ath'] } });
    expect(cy.edges('.ogedge').not('.ef-off').length).toBe(1);
    net.setEdgeView({ style: 'merged', filter: { minConservation: 0.5, selfLoops: false } });
    expect(cy.edges('.ogedge').not('.ef-off').length).toBe(2);
    expect(net.edgeAnalysis().pairs).toBe(2);
    net.setEdgeView({ style: 'merged', filter: null });
    expect(cy.edges('.ogedge').not('.ef-off').length).toBe(4);
    net.destroy();
    cy.destroy();
  });

  it('keeps split edges unchanged and recomputes under a context', () => {
    const { cy, net } = make();
    net.setEdgeView({ style: 'split' });
    expect(cy.edges('.ogedge').length).toBe(6); // 3 + 3 species-specific edges
    net.setEdgeView({ style: 'merged' });
    expect(cy.edges('.ogedge').length).toBe(4);
    net.setEdgeView({ style: 'split' });
    expect(cy.edges('.ogedge').length).toBe(6);
    net.destroy();
    cy.destroy();
  });

  it('decides testability per species inside a species group', () => {
    // In OG5/OG6 the monocot members come from different species (Osa vs Zma), so no
    // within-species interaction is possible in monocots. Same for the OG7 self-loop
    // (one Osa + one Zma member). Before the fix these counted as testable-and-absent.
    const d: NetworkData = {
      compartments: [{ id: 'nuc' }],
      species: [{ id: 'Ath' }, { id: 'Osa' }, { id: 'Zma' }],
      speciesGroups: [{ id: 'monocots', species: ['Osa', 'Zma'] }],
      nodes: [
        ...['A1', 'A2', 'A3', 'A4'].map((i) => n(i, 'Ath')),
        ...['O1', 'O2'].map((i) => n(i, 'Osa')),
        ...['Z1', 'Z2'].map((i) => n(i, 'Zma')),
      ],
      orthogroups: [
        { id: 'OG5', members: ['A1', 'O1'] },
        { id: 'OG6', members: ['A2', 'Z1'] },
        { id: 'OG7', members: ['A3', 'A4', 'O2', 'Z2'] },
      ],
      edges: [
        { source: 'A1', target: 'A2' }, // OG5-OG6 in Ath
        { source: 'A3', target: 'A4' }, // OG7 self-loop in Ath
      ],
    };
    const { cy, net } = make(d);
    net.setEdgeView({ style: 'merged' });
    expect(pair(cy, 'og:OG5', 'og:OG6').data('testable')).toEqual(['Ath']);
    expect(pair(cy, 'og:OG5', 'og:OG6').data('category')).toBe('untestable');
    expect(pair(cy, 'og:OG7', 'og:OG7').data('testable')).toEqual(['Ath']);
    expect(pair(cy, 'og:OG7', 'og:OG7').data('category')).toBe('untestable');
    expect(pair(cy, 'og:OG5', 'og:OG6').data('crossCount')).toBe(0);
    net.setEdgeView({ style: 'merged', filter: { absent: ['monocots'] } });
    expect(cy.edges('.ogedge').not('.ef-off').length).toBe(0);
    net.destroy();
    cy.destroy();
  });

  it('colours an orthogroup by its strongest change and flags mixed directions', () => {
    const d = data();
    d.expression = { metric: 'log2fc', values: { A1: { t: 2 }, O1: { t: -3 }, Z1: { t: 0.2 }, A2: { t: 1.5 }, O2: { t: 1.2 } } };
    const { cy, net } = make(d);
    net.contextualize({ condition: 't', threshold: 1 });
    const og1 = cy.getElementById('og:OG1');
    expect(og1.data('expr')).toBe(-3); // not the mean (-0.27), which would look unchanged
    expect(og1.data('exprMixed')).toBe(true);
    expect(cy.getElementById('og:OG2').data('exprMixed')).toBe(false);
    net.destroy();
    cy.destroy();
  });

  it('refuses analysis with more than 3 units', () => {
    const d = data();
    delete d.speciesGroups;
    d.species!.push({ id: 'Sly' });
    d.nodes.push(n('S1', 'Sly'));
    const { cy, net } = make(d);
    expect(() => net.setEdgeView({ style: 'merged' })).toThrow(/at most 3/);
    expect(() => net.setEdgeView({ style: 'split' })).not.toThrow();
    net.destroy();
    cy.destroy();
  });
});
