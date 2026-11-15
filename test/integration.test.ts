import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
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
    { id: 'A', compartments: [{ id: 'nucleus', score: 0.8 }, { id: 'cytosol', score: 0.2 }] },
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

const visible = (cy: cytoscape.Core, sel: string) =>
  cy.$(sel).filter((e) => !e.hasClass('ctx-hidden') && !e.hasClass('ctx-dim'));

describe('ContextualNetwork (headless cytoscape)', () => {
  it('registers cy.contextual and returns the same controller without options', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextual({ data });
    expect(cy.contextual()).toBe(net);
    expect(net.conditions).toEqual(['heat']);
    expect(cy.nodes('.protein')).toHaveLength(4);
  });

  it('hides inactive proteins, their edges and now-empty compartments', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextual({ data, compartmentMode: 'pie' });
    const res = net.contextualize({ condition: 'heat', threshold: 2 });
    expect(res.stats.activeNodes).toBe(3);
    expect(visible(cy, 'node.protein').map((n) => n.id()).sort()).toEqual(['A', 'B', 'D']);
    expect(visible(cy, 'edge.interaction').map((e) => e.id())).toEqual(['e0']); // A-B only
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
    const net = cy.contextual({ data });
    net.contextualize({ condition: 'heat', threshold: 2, display: 'dim' });
    expect(cy.$('.ctx-hidden')).toHaveLength(0);
    expect(cy.getElementById('C').hasClass('ctx-dim')).toBe(true);
  });

  it('hides a compartment container when none of its proteins are visible', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextual({ data });
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'up' }); // only A
    expect(visible(cy, 'node.compartment').map((n) => n.id())).toEqual(['cmp:nucleus']);
    expect(cy.getElementById('cmp:cytosol').hasClass('ctx-hidden')).toBe(true);
  });

  it('clones mode: clones of an active protein share state and identity edges follow', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextual({ data, compartmentMode: 'clones' });
    expect(net.getProteinNodeIds('A')).toEqual(['A@nucleus', 'A@cytosol']);
    net.contextualize({ condition: 'heat', threshold: 2 });
    expect(cy.getElementById('A@cytosol').hasClass('active')).toBe(true);
    expect(visible(cy, 'edge.identity')).toHaveLength(1);
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'up' }); // only A active
    expect(cy.getElementById('B@nucleus').hasClass('ctx-hidden')).toBe(true);
    expect(visible(cy, 'edge.identity')).toHaveLength(1);
  });

  it('switching mode keeps the active context', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextual({ data, compartmentMode: 'pie' });
    net.contextualize({ condition: 'heat', threshold: 2 });
    net.setCompartmentMode('clones');
    expect(net.compartmentMode).toBe('clones');
    expect(cy.getElementById('C@cytosol').hasClass('ctx-hidden')).toBe(true);
    expect(net.getContext()?.stats.activeNodes).toBe(3);
  });

  it('bubbles mode builds hubs and hides empty ones', () => {
    const cy = cytoscape({ headless: true });
    const net = cy.contextual({ data, compartmentMode: 'bubbles' });
    expect(cy.$('node.hub')).toHaveLength(2);
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'up' }); // only A (both hubs)
    expect(visible(cy, 'node.hub')).toHaveLength(2);
    net.contextualize({ condition: 'heat', threshold: 2.8, direction: 'up', hideIsolated: true });
    expect(visible(cy, 'node.protein')).toHaveLength(0);
  });

  it('layout positions visible nodes and caches them per state', async () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextual({ data, compartmentMode: 'pie' });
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

  it('throws helpful errors', () => {
    const cy = cytoscape({ headless: true });
    expect(() => cy.contextual()).toThrow(/not been initialised/);
    const net = cy.contextual({ data });
    expect(() => net.contextualize({ condition: 'nope', threshold: 1 })).toThrow(/Unknown condition/);
    net.destroy();
    expect(() => net.clearContext()).toThrow(/destroyed/);
  });
});
