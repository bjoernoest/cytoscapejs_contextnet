// @vitest-environment jsdom
import cytoscape from 'cytoscape';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import register from '../src/index';
import type { NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(register);
});

const data: NetworkData = {
  species: [{ id: 'Ath' }, { id: 'Osa' }],
  orthogroups: [{ id: 'OG1', members: ['A1', 'B1'] }],
  nodes: [
    { id: 'A1', compartments: ['nuc'], species: 'Ath' },
    { id: 'B1', compartments: ['nuc'], species: 'Osa' },
    { id: 'A2', compartments: ['cyt'], species: 'Ath' },
  ],
  edges: [
    { source: 'A1', target: 'A2' },
    { source: 'B1', target: 'A2' },
  ],
};

describe('keyboard support', () => {
  it('announces the state an orthogroup is in after Enter', () => {
    vi.useFakeTimers();
    const box = document.createElement('div');
    document.body.appendChild(box);
    const cy = cytoscape({ headless: true });
    // A headless core has no container; give the keyboard handler one to listen on.
    (cy as unknown as { container: () => HTMLElement }).container = () => box;
    const net = cy.contextnet({ data, compartmentMode: 'orthogroup-nodes' });
    const detach = net.enableKeyboard();
    const live = document.querySelector('[role=status]')!;
    const press = (key: string) => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key }));
      vi.advanceTimersByTime(50);
    };

    net.select({ nodeIds: ['og:OG1'] });
    press('Enter');
    expect(net.expandedOrthogroups).toEqual(['og:OG1']);
    expect(live.textContent).toBe('Expanded OG1.');

    press('Enter');
    expect(net.expandedOrthogroups).toEqual([]);
    expect(live.textContent).toBe('Collapsed OG1.');

    detach();
    net.destroy();
    cy.destroy();
    vi.useRealTimers();
  });
});
