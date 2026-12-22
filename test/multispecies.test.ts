import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
import { buildElements } from '../src/elements';
import { normalizeNetwork } from '../src/normalize';
import type { NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(fcose);
  cytoscape.use(register);
});

const data = (): NetworkData => ({
  compartments: [{ id: 'nuc' }, { id: 'cyt' }],
  species: [{ id: 'Ath', color: '#111111' }],
  orthogroups: [
    { id: 'OG1', members: ['A1', 'B1', 'A2', 'GHOST'] }, // A1/A2 are paralogs, B1 an ortholog
    { id: 'OG2', members: ['A3', 'A1'] }, // A1 already taken
    { id: 'OG3', members: ['C1'] }, // single member: dropped
  ],
  nodes: [
    { id: 'A1', compartments: ['nuc'], species: 'Ath', annotations: { path: 'glyc', go: ['g1', 'g2'] } },
    { id: 'A2', compartments: ['cyt'], species: 'Ath', annotations: { path: 'glyc' } },
    { id: 'A3', compartments: ['cyt'], species: 'Ath', annotations: { go: 'g1' } },
    { id: 'B1', compartments: ['nuc'], species: 'Osa', annotations: { path: 'calvin' } },
    { id: 'C1', compartments: ['nuc'] },
  ],
  edges: [{ source: 'A1', target: 'B1' }],
});

describe('multispecies normalisation', () => {
  it('builds orthogroups, species and annotation keys with warnings', () => {
    const net = normalizeNetwork(data());
    expect(net.orthogroups.map((o) => [o.id, o.members])).toEqual([['OG1', ['A1', 'B1', 'A2']]]);
    expect(net.orthogroups[0].species.sort()).toEqual(['Ath', 'Osa']);
    expect(net.species.get('Ath')!.color).toBe('#111111');
    expect(net.species.get('Osa')!.color).toMatch(/^#/);
    expect(net.annotationKeys).toEqual(['go', 'path']);
    expect(net.nodeIndex.get('A1')!.annotations.go).toEqual(['g1', 'g2']);
    expect(net.warnings.some((w) => w.includes('GHOST'))).toBe(true);
    expect(net.warnings.some((w) => w.includes('several orthogroups'))).toBe(true);
  });

  it('rejects duplicate orthogroup ids', () => {
    const d = data();
    d.orthogroups!.push({ id: 'OG1', members: ['A1', 'A2'] });
    expect(() => normalizeNetwork(d)).toThrow(/Duplicate orthogroup/);
  });
});

describe('orthogroups mode', () => {
  it('parents members to an orthogroup box', () => {
    const { elements } = buildElements(normalizeNetwork(data()), 'orthogroups');
    const box = elements.find((e) => e.data.id === 'og:OG1');
    expect(box?.classes).toContain('orthogroup');
    const parent = (id: string) => elements.find((e) => e.data.id === id)?.data.parent;
    expect(['A1', 'A2', 'B1'].map(parent)).toEqual(['og:OG1', 'og:OG1', 'og:OG1']);
    expect(parent('A3')).toBeUndefined();
  });
});

describe('setBubbleBy', () => {
  it('groups only visible proteins per annotation value', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({ data: data() });
    net.setBubbleBy('path');
    expect(net.bubbleBy).toBe('path');
    const groups = Object.fromEntries(net.getAnnotationGroups().map((g) => [g.value, g.proteins.sort()]));
    expect(groups).toEqual({ glyc: ['A1', 'A2'], calvin: ['B1'] });
    expect(() => net.setBubbleBy('nope')).toThrow(/Unknown annotation key/);
    net.setBubbleBy(null);
    expect(net.getAnnotationGroups()).toEqual([]);
    net.destroy();
    cy.destroy();
  });
});

describe('orthogroup-nodes mode', () => {
  const build = () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const d = data();
    d.edges.push({ source: 'A1', target: 'A3' }, { source: 'A2', target: 'A3' });
    d.expression = { metric: 'log2fc', values: { A1: { c: 3 }, B1: { c: 0 }, A2: { c: 0 }, A3: { c: 0 }, C1: { c: 0 } } };
    return { cy, net: cy.contextnet({ data: d, compartmentMode: 'orthogroup-nodes' }) };
  };

  it('collapses to one node per orthogroup with per-species edges and species pies', () => {
    const { cy, net } = build();
    net.setEdgeView({ style: 'split' });
    // OG1 {A1,B1,A2}, singletons A3, C1
    expect(cy.nodes('.ogroup').length).toBe(3);
    const og = cy.getElementById('og:OG1');
    expect(og.data('nMembers')).toBe(3);
    const pcts = [1, 2].map((i) => og.data(`pf${i}`));
    expect(pcts[0]).toBeCloseTo(66.67, 1); // 2 Ath : 1 Osa
    // A1-B1 is cross-species ('' = mixed); A1-A3 and A2-A3 collapse into one Ath edge OG1-solo:A3
    const edges = cy.edges('.ogedge');
    expect(edges.length).toBe(2);
    const ath = edges.filter((e) => e.data('species') === 'Ath');
    expect(ath.length).toBe(1);
    expect(ath[0].data('count')).toBe(2);
    expect(net.metrics().visibleNodes).toBe(3);
    net.destroy();
    cy.destroy();
  });

  it('contextualisation hides groups and edges without active members', () => {
    const { cy, net } = build();
    net.contextualize({ condition: 'c', threshold: 1, keepLinkers: false, display: 'hide' });
    const shown = cy.nodes('.ogroup').not('.ctx-hidden');
    expect(shown.map((n) => n.id())).toEqual(['og:OG1']);
    expect(shown[0].data('nShown')).toBe(1);
    expect(cy.edges('.ogedge').not('.ctx-hidden').length).toBe(0);
    net.destroy();
    cy.destroy();
  });

  it('filters bubble groups to cross-species values', () => {
    const { cy, net } = build();
    net.setBubbleBy('path', { minSpecies: 2 });
    const groups = net.getAnnotationGroups().filter((g) => g.species.length >= 2);
    expect(groups.map((g) => g.value)).toEqual([]); // glyc: A1,A2 (Ath) in one OG; calvin: B1 only
    expect(net.getAnnotationGroups().find((g) => g.value === 'glyc')!.nodeIds).toEqual(['og:OG1']);
    net.destroy();
    cy.destroy();
  });
});
