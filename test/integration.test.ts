import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
import { stableKey } from '../src/contextnet';
import type { NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(fcose);
  cytoscape.use(register);
});

const data: NetworkData = {
  compartments: [
    { id: 'nucleus', label: 'Nucleus' },
    { id: 'cytosol', label: 'Cytosol' },
  ],
  nodes: [
    {
      id: 'A',
      compartments: [
        { id: 'nucleus', score: 0.8 },
        { id: 'cytosol', score: 0.2 },
      ],
    },
    { id: 'B', compartments: ['nucleus'] },
    { id: 'C', compartments: ['cytosol'] },
    { id: 'D', compartments: ['cytosol'] },
  ],
  edges: [
    { source: 'A', target: 'B' },
    { source: 'A', target: 'C' },
    { source: 'C', target: 'D' },
  ],
  expression: {
    metric: 'log2fc',
    values: {
      A: { heat: 3 },
      B: { heat: 2.5 },
      C: { heat: 0.1 },
      D: { heat: -3 },
    },
  },
};

const visible = (cy: cytoscape.Core, sel: string) => cy.$(sel).filter((e) => !e.hasClass('ctx-hidden') && !e.hasClass('ctx-dim'));

describe('ContextNet (headless cytoscape)', () => {
  it('registers cy.contextnet and returns the same controller without options', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({ data });
    expect(cy.contextnet()).toBe(net);
    expect(net.conditions).toEqual(['heat']);
    expect(cy.nodes('.protein')).toHaveLength(4);
  });

  it('hides inactive proteins, their edges and now-empty compartments', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({ data, compartmentMode: 'pie' });
    const res = net.contextualize({ condition: 'heat', threshold: 2 });
    expect(res.stats.activeNodes).toBe(3);
    expect(
      visible(cy, 'node.protein')
        .map((n) => n.id())
        .sort(),
    ).toEqual(['A', 'B', 'D']);
    expect(visible(cy, 'edge.interaction').map((e) => e.id())).toEqual(['edge:0']); // A-B only
    expect(cy.getElementById('C').hasClass('ctx-hidden')).toBe(true);
    // nucleus keeps A and B; cytosol is a primary parent for D only => still shown
    expect(visible(cy, 'node.compartment')).toHaveLength(2);
    expect(cy.getElementById('A').data('ctxColor')).toMatch(/^#/);
    net.clearContext();
    expect(cy.$('.ctx-hidden')).toHaveLength(0);
    expect(cy.getElementById('A').data('ctxColor')).toBeUndefined();
  });

  it('dim mode keeps elements but adds ctx-dim', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({ data });
    net.contextualize({ condition: 'heat', threshold: 2, display: 'dim' });
    expect(cy.$('.ctx-hidden')).toHaveLength(0);
    expect(cy.getElementById('C').hasClass('ctx-dim')).toBe(true);
  });

  it('hides a compartment container when none of its proteins are visible', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({ data });
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'up' }); // only A
    expect(visible(cy, 'node.compartment').map((n) => n.id())).toEqual(['cmp:nucleus']);
    expect(cy.getElementById('cmp:cytosol').hasClass('ctx-hidden')).toBe(true);
  });

  it('clones mode: clones of an active protein share state and identity edges follow', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({ data, compartmentMode: 'clones' });
    expect(net.getProteinNodeIds('A')).toEqual(['clone:A@nucleus', 'clone:A@cytosol']);
    net.contextualize({ condition: 'heat', threshold: 2 });
    expect(cy.getElementById('clone:A@cytosol').hasClass('active')).toBe(true);
    expect(visible(cy, 'edge.identity')).toHaveLength(1);
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'up' }); // only A active
    expect(cy.getElementById('clone:B@nucleus').hasClass('ctx-hidden')).toBe(true);
    expect(visible(cy, 'edge.identity')).toHaveLength(1);
  });

  it('switching mode keeps the active context', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({ data, compartmentMode: 'pie' });
    net.contextualize({ condition: 'heat', threshold: 2 });
    net.setCompartmentMode('clones');
    expect(net.compartmentMode).toBe('clones');
    expect(cy.getElementById('clone:C@cytosol').hasClass('ctx-hidden')).toBe(true);
    expect(net.getContext()?.stats.activeNodes).toBe(3);
  });

  it('bubbles mode builds hubs and hides empty ones', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextnet({ data, compartmentMode: 'bubbles' });
    expect(cy.$('node.hub')).toHaveLength(2);
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'up' }); // only A (both hubs)
    expect(visible(cy, 'node.hub')).toHaveLength(2);
    // Only D (cytosol) active: the nucleus hub has no visible member and must be hidden.
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'down' });
    expect(visible(cy, 'node.hub').map((n) => n.id())).toEqual(['hub:cytosol']);
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'up', hideIsolated: true });
    expect(visible(cy, 'node.protein')).toHaveLength(0);
  });

  it('layout positions visible nodes and caches them per state', async () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data, compartmentMode: 'pie' });
    net.contextualize({ condition: 'heat', threshold: 2 });
    await net.layout();
    const first = cy.getElementById('A').position();
    expect(Number.isFinite(first.x) && Number.isFinite(first.y)).toBe(true);
    cy.getElementById('A').position({ x: 12345, y: 12345 });
    await net.layout(); // restored from cache
    expect(cy.getElementById('A').position()).toEqual(first);
    await net.layout({ cache: false });
    expect(cy.getElementById('A').position().x).not.toBe(12345);
  });

  it('does not reuse cached positions across different fcose options', async () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data, compartmentMode: 'pie' });
    await net.layout({ fcose: { nodeRepulsion: 4000, idealEdgeLength: 50 } });
    const first = { ...cy.getElementById('A').position() };
    cy.getElementById('A').position({ x: 12345, y: 12345 });
    // Same options, different key order: cache hit.
    await net.layout({ fcose: { idealEdgeLength: 50, nodeRepulsion: 4000 } });
    expect(cy.getElementById('A').position()).toEqual(first);
    cy.getElementById('A').position({ x: 12345, y: 12345 });
    // Different options: must run a new layout instead of restoring the old positions.
    await net.layout({ fcose: { nodeRepulsion: 20000, idealEdgeLength: 50 } });
    expect(cy.getElementById('A').position().x).not.toBe(12345);
  });

  it('stableKey ignores key order and keeps functions', () => {
    expect(stableKey({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(stableKey({ b: { d: [1, 2], c: 2 }, a: 1 }));
    expect(stableKey({ f: () => 1 })).not.toBe(stableKey({ f: () => 2 }));
    expect(stableKey({ a: 1, b: undefined })).toBe(stableKey({ a: 1 }));
  });

  it('throws helpful errors', () => {
    const cy = cytoscape({ headless: true });
    expect(() => cy.contextnet()).toThrow(/not been initialised/);
    const net = cy.contextnet({ data });
    expect(() => net.contextualize({ condition: 'nope', threshold: 1 })).toThrow(/Unknown condition/);
    net.destroy();
    expect(() => net.clearContext()).toThrow(/destroyed/);
  });
});
