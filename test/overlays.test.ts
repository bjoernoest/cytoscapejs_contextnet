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
  compartments: [{ id: 'nuc', label: 'Nucleus', color: '#4e79a7' }, { id: 'cyt', label: 'Cytosol', color: '#f28e2b' }],
  species: [{ id: 'Ath' }, { id: 'Osa' }],
  orthogroups: [{ id: 'OG1', members: ['A1', 'B1'] }],
  nodes: [
    { id: 'A1', compartments: ['nuc'], species: 'Ath', annotations: { trait: 'flowering' } },
    { id: 'A2', compartments: ['cyt'], species: 'Ath' },
    { id: 'A3', compartments: ['nuc', 'cyt'], species: 'Ath', annotations: { trait: 'flowering' } },
    { id: 'B1', compartments: ['nuc'], species: 'Osa' },
  ],
  edges: [{ source: 'A1', target: 'A2' }, { source: 'A1', target: 'B1' }],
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
