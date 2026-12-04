import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it } from 'vitest';
import register, { COMPARTMENT_KEY } from '../src/index';
import type { CompartmentMode, NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(fcose);
  cytoscape.use(register);
});

const data = (): NetworkData => ({
  compartments: [
    { id: 'nuc', label: 'Nucleus', color: '#4e79a7' },
    { id: 'cyt', label: 'Cytosol', color: '#f28e2b' },
  ],
  species: [{ id: 'Ath' }, { id: 'Osa' }],
  orthogroups: [{ id: 'OG1', members: ['A1', 'B1'] }],
  nodes: [
    { id: 'A1', compartments: ['nuc'], species: 'Ath', annotations: { trait: 'flowering' } },
    { id: 'A2', compartments: ['cyt'], species: 'Ath' },
    { id: 'A3', compartments: ['nuc', 'cyt'], species: 'Ath', annotations: { trait: 'flowering' } },
    { id: 'B1', compartments: ['nuc'], species: 'Osa' },
  ],
  edges: [
    { source: 'A1', target: 'A2' },
    { source: 'A1', target: 'B1' },
  ],
});

const build = (mode: CompartmentMode = 'pie') => {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  return { cy, net: cy.contextnet({ data: data(), compartmentMode: mode }) };
};

describe('overlay keys: compartment and annotations side by side', () => {
  it('offers the compartment key before the annotation keys', () => {
    const { net } = build();
    expect(net.overlayKeys).toEqual([COMPARTMENT_KEY, 'trait']);
    expect(net.annotationKeys).toEqual(['trait']);
  });

  it("groups by compartment for the key 'compartment' (same colours and labels as the compartments)", () => {
    const { net } = build();
    net.setBubbleBy(COMPARTMENT_KEY);
    const groups = net.getAnnotationGroups();
    const nuc = groups.find((g) => g.value === 'Nucleus')!;
    expect(nuc.color).toBe('#4e79a7');
    expect(nuc.proteins.sort()).toEqual(['A1', 'A3', 'B1']);
    expect(nuc.species.sort()).toEqual(['Ath', 'Osa']);
    expect(groups.find((g) => g.value === 'Cytosol')!.proteins.sort()).toEqual(['A2', 'A3']);
  });

  it('compartment groups of the collapsed view hold orthogroup nodes', () => {
    const { net } = build('orthogroup-nodes');
    const nuc = net.getAnnotationGroups(COMPARTMENT_KEY).find((g) => g.value === 'Nucleus')!;
    expect(nuc.nodeIds).toContain('og:OG1');
  });

  it('accepts hints from an annotation while bubbles use the compartment, and the other way round', () => {
    const { net } = build();
    expect(() => net.setCompartmentHints({ style: 'territories', by: 'trait' })).not.toThrow();
    expect(() => net.setBubbleBy(COMPARTMENT_KEY)).not.toThrow();
    expect(net.bubbleBy).toBe(COMPARTMENT_KEY);
    expect(() => net.setBubbleBy('trait')).not.toThrow();
    expect(() => net.setCompartmentHints({ by: COMPARTMENT_KEY })).not.toThrow();
  });

  it('rejects unknown keys for both the bubbles and the hints', () => {
    const { net } = build();
    expect(() => net.setBubbleBy('nope')).toThrow(/Unknown annotation key/);
    expect(() => net.setCompartmentHints({ by: 'nope' })).toThrow(/Unknown annotation key/);
  });
});

describe('export', () => {
  it('exportSvg draws visible nodes, edges and pie slices, framed on the network', () => {
    const { net, cy } = build('pie');
    const svg = net.exportSvg({ legend: false });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).not.toMatch(/NaN|undefined/);
    expect(svg.match(/<line /g)?.length ?? 0).toBe(cy.edges().length - cy.edges('.hubedge').length);
    expect(svg).toContain('<path d="M'); // A3 has two compartments: pie wedges
    expect(svg).toMatch(/<circle [^>]*r="1[0-9.]+"/); // node radius comes from the style (22 px wide)
    expect(svg).toMatch(/viewBox="[-\d. ]+"/);
  });

  it('adds a legend with species and omits captions on request', () => {
    const { net } = build('pie');
    const withLegend = net.exportSvg();
    expect(withLegend).toContain('Ath');
    const bare = net.exportSvg({ legend: false, labels: false });
    expect(bare).not.toContain('<text');
  });

  it('writes well-formed XML in every mode (also without box borders)', () => {
    for (const mode of ['pie', 'clones', 'bubbles', 'orthogroups', 'orthogroup-nodes'] as const) {
      const { net } = build(mode);
      const svg = net.exportSvg();
      const attrs = [...svg.matchAll(/<(\w+)((?:\s+[\w:-]+="[^"]*")+)\s*\/?>/g)];
      for (const [, , list] of attrs) {
        const names = [...list.matchAll(/([\w:-]+)="/g)].map((m) => m[1]);
        expect(new Set(names).size, `${mode}: duplicate attribute in <${list.slice(0, 60)}>`).toBe(names.length);
      }
    }
  });

  it('skips hidden nodes', () => {
    const { net } = build('pie');
    const all = net.exportSvg({ legend: false });
    net.setCompartmentMode('orthogroup-nodes');
    expect(net.exportSvg({ legend: false })).not.toBe(all);
  });
});

describe('bubble avoid set', () => {
  // two groups side by side; 'x' sits between the members of group A
  const data = {
    nodes: [
      { id: 'a1', annotations: { g: 'A' } },
      { id: 'a2', annotations: { g: 'A' } },
      { id: 'b1', annotations: { g: 'B' } },
      { id: 'b2', annotations: { g: 'B' } },
      { id: 'x' },
      { id: 'far' },
    ],
    edges: [],
  };
  const setup = () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const calls: Array<{ members: string[]; avoid: string[] | null }> = [];
    const anyCy = cy as unknown as { container: () => unknown; bubbleSets: () => unknown };
    anyCy.container = () => ({});
    anyCy.bubbleSets = () => ({
      addPath: (
        nodes: { map: (f: (n: { id(): string }) => string) => string[] },
        _e: unknown,
        avoid: { map: (f: (n: { id(): string }) => string) => string[] } | null,
      ) => {
        calls.push({ members: nodes.map((n) => n.id()), avoid: avoid ? avoid.map((n) => n.id()) : null });
        return { remove: () => undefined };
      },
    });
    const net = cy.contextnet({ data, compartmentMode: 'pie' });
    const at: Record<string, [number, number]> = { a1: [0, 0], a2: [100, 0], x: [50, 0], b1: [400, 0], b2: [500, 0], far: [5000, 5000] };
    for (const [id, [x, y]] of Object.entries(at)) cy.getElementById(id).position({ x, y });
    return { cy, net, calls, anyCy };
  };

  it("routes around nearby non-members by default ('auto' on small networks)", () => {
    const { cy, net, calls, anyCy } = setup();
    net.setBubbleBy('g');
    const a = calls.find((c) => c.members.includes('a1'))!;
    expect(a.avoid).toContain('x'); // between the members
    expect(a.avoid).not.toContain('far'); // far outside the group: not needed
    expect(a.avoid).not.toContain('a1');
    net.destroy();
    anyCy.container = () => null;
    cy.destroy();
  });

  it('can be switched off', () => {
    const { cy, net, calls, anyCy } = setup();
    net.setBubbleBy('g', { avoid: false });
    expect(calls.every((c) => c.avoid === null)).toBe(true);
    net.destroy();
    anyCy.container = () => null;
    cy.destroy();
  });
});

it('draws bubbles for data without species (minSpecies only filters when above 1)', () => {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  let paths = 0;
  const anyCy = cy as unknown as { container: () => unknown; bubbleSets: () => unknown };
  anyCy.container = () => ({});
  anyCy.bubbleSets = () => ({ addPath: () => (paths++, { remove: () => undefined }) });
  const net = cy.contextnet({
    data: {
      nodes: [
        { id: 'p', annotations: { g: 'A' } },
        { id: 'q', annotations: { g: 'A' } },
      ],
      edges: [],
    },
  });
  net.setBubbleBy('g');
  expect(paths).toBe(1);
  net.destroy();
  anyCy.container = () => null;
  cy.destroy();
});

it('orthogroup edges show their species (split) and category (merged) colours', () => {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({
    data: {
      species: [
        { id: 'Ath', color: '#2b8a3e' },
        { id: 'Osa', color: '#e8590c' },
      ],
      orthogroups: [
        { id: 'A', members: ['a1', 'o1'] },
        { id: 'B', members: ['a2', 'o2'] },
      ],
      nodes: [
        { id: 'a1', species: 'Ath' },
        { id: 'a2', species: 'Ath' },
        { id: 'o1', species: 'Osa' },
        { id: 'o2', species: 'Osa' },
      ],
      edges: [
        { source: 'a1', target: 'a2' },
        { source: 'o1', target: 'o2' },
      ],
    },
    compartmentMode: 'orthogroup-nodes',
  });
  const grey = cytoscape({
    headless: true,
    styleEnabled: true,
    elements: [{ data: { id: 'x' } }],
    style: [{ selector: 'node', style: { 'background-color': '#9aa0a6' } }],
  })
    .getElementById('x')
    .style('background-color');
  const line = () => cy.edges('.ogedge').map((e) => e.style('line-color'));
  expect(line().every((c) => c !== grey)).toBe(true);
  net.setEdgeView({ style: 'merged' });
  const e = cy.edges('.ogedge')[0];
  expect(e.style('line-color')).not.toBe(grey);
  expect(e.data('category')).toBe('conserved');
  net.destroy();
  cy.destroy();
});
