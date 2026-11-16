import { describe, expect, it } from 'vitest';
import { buildElements, cloneNodeId, compartmentNodeId, MAX_PIE_SLICES } from '../src/elements';
import { normalizeNetwork } from '../src/normalize';
import { divergingColor, sequentialColor, sizeFor } from '../src/colors';

const net = () =>
  normalizeNetwork({
    compartments: [
      { id: 'n', color: '#0000ff' },
      { id: 'c', color: '#00ff00' },
    ],
    nodes: [
      {
        id: 'A',
        compartments: [
          { id: 'n', score: 0.7 },
          { id: 'c', score: 0.3 },
        ],
      },
      { id: 'B', compartments: ['c'] },
      { id: 'D', compartments: ['n'] },
    ],
    edges: [
      { source: 'A', target: 'B' }, // shared: c
      { source: 'B', target: 'D' }, // no shared compartment -> cross edge
    ],
  });

const byGroup = (els: ReturnType<typeof buildElements>['elements'], g: 'nodes' | 'edges') => els.filter((e) => e.group === g);

describe('buildElements', () => {
  it('pie: one node per protein, parent = primary, pie slices sum to 100', () => {
    const { elements, proteinNodes } = buildElements(net(), 'pie');
    const a = elements.find((e) => e.data.id === 'A')!;
    expect(a.data.parent).toBe(compartmentNodeId('n'));
    let sum = 0;
    for (let i = 1; i <= MAX_PIE_SLICES; i++) sum += a.data[`pf${i}`] as number;
    expect(sum).toBeCloseTo(100);
    expect(a.data.pc1).toBe('#0000ff');
    expect(a.data.pc2).toBe('#00ff00');
    expect(proteinNodes.get('A')).toEqual(['A']);
    expect(byGroup(elements, 'edges')).toHaveLength(2);
  });

  it('clones: one node per (protein, compartment) with identity edges', () => {
    const { elements, proteinNodes } = buildElements(net(), 'clones');
    expect(proteinNodes.get('A')).toEqual([cloneNodeId('A', 'n'), cloneNodeId('A', 'c')]);
    const identity = elements.filter((e) => String(e.classes).includes('identity'));
    expect(identity).toHaveLength(1);
    const clones = elements.filter((e) => String(e.classes).includes('clone'));
    expect(clones).toHaveLength(4); // A x2, B, D
    expect(clones.find((c) => c.data.id === 'clone:A@n')!.data.parent).toBe('cmp:n');
  });

  it('clones: interaction edges connect inside a shared compartment, else primary-primary', () => {
    const { elements } = buildElements(net(), 'clones');
    const inter = elements.filter((e) => String(e.classes).includes('interaction'));
    expect(inter).toHaveLength(2);
    const ab = inter.find((e) => e.data.index === 0)!;
    expect([ab.data.source, ab.data.target]).toEqual(['clone:A@c', 'clone:B@c']);
    const bd = inter.find((e) => e.data.index === 1)!;
    expect(String(bd.classes)).toContain('cross');
    expect([bd.data.source, bd.data.target]).toEqual(['clone:B@c', 'clone:D@n']);
  });

  it('bubbles: no compound parents, hubs linked to members', () => {
    const { elements } = buildElements(net(), 'bubbles');
    expect(elements.some((e) => e.data.parent !== undefined)).toBe(false);
    expect(elements.filter((e) => String(e.classes) === 'hub')).toHaveLength(2);
    expect(elements.filter((e) => String(e.classes) === 'hubedge')).toHaveLength(4);
  });

  it('collapses more than MAX_PIE_SLICES compartments into an "other" slice', () => {
    const many = Array.from({ length: 20 }, (_, i) => `k${i}`);
    const n = normalizeNetwork({ nodes: [{ id: 'X', compartments: many }], edges: [] });
    const { elements } = buildElements(n, 'pie');
    const x = elements.find((e) => e.data.id === 'X')!;
    expect(x.data[`pc${MAX_PIE_SLICES}`]).toBe('#cccccc');
    let sum = 0;
    for (let i = 1; i <= MAX_PIE_SLICES; i++) sum += x.data[`pf${i}`] as number;
    expect(sum).toBeCloseTo(100);
  });
});

describe('colors', () => {
  it('diverging: white at 0, red positive, blue negative, clamped', () => {
    expect(divergingColor(0, 3)).toBe('#f7f7f7');
    expect(divergingColor(3, 3)).toBe('#b2182b');
    expect(divergingColor(-3, 3)).toBe('#2166ac');
    expect(divergingColor(99, 3)).toBe('#b2182b');
    expect(divergingColor(1, 0)).toBe('#f7f7f7');
  });
  it('sequential and size are monotonic', () => {
    expect(sequentialColor(0, 10)).toBe('#feedde');
    expect(sequentialColor(10, 10)).toBe('#a63603');
    expect(sizeFor(0, 10)).toBe(20);
    expect(sizeFor(10, 10)).toBe(44);
    expect(sizeFor(-10, 10)).toBe(44);
  });
});
