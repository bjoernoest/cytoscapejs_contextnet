import cytoscape from 'cytoscape';
import { beforeAll, describe, expect, it } from 'vitest';
import register from '../src/index';
import { computeTerritoryField, defaultBandwidth, territoryQuality, type TerritoryField, type TerritoryPoint } from '../src/territories';
import type { NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(register);
});

const pt = (x: number, y: number, shares: Record<string, number>): TerritoryPoint => ({
  x,
  y,
  shares: new Map(Object.entries(shares)),
});

const ownerAt = (f: TerritoryField, x: number, y: number): string | null => {
  const i = Math.floor((x - f.x0) / f.cell);
  const j = Math.floor((y - f.y0) / f.cell);
  if (i < 0 || j < 0 || i >= f.cols || j >= f.rows) return null;
  const k = f.owner[j * f.cols + i];
  return k < 0 ? null : f.ids[k];
};

/* two clusters 360 apart, and one protein shared by both in the middle */
const points = (): TerritoryPoint[] => {
  const out: TerritoryPoint[] = [];
  for (let i = 0; i < 8; i++) out.push(pt(Math.cos(i) * 40, Math.sin(i) * 40, { nuc: 1 }));
  for (let i = 0; i < 8; i++) out.push(pt(360 + Math.cos(i) * 40, Math.sin(i) * 40, { cyt: 1 }));
  out.push(pt(180, 0, { nuc: 0.5, cyt: 0.5 }));
  return out;
};

describe('computeTerritoryField', () => {
  it('gives each area to the dominant compartment and leaves far areas empty', () => {
    const f = computeTerritoryField(points(), ['nuc', 'cyt', 'unused'], { bandwidth: 60 })!;
    expect(ownerAt(f, 0, 0)).toBe('nuc');
    expect(ownerAt(f, 360, 0)).toBe('cyt');
    expect(ownerAt(f, 0, 260)).toBeNull(); // more than 3 bandwidths from the nearest node
    expect(f.regions.map((r) => r.id)).toEqual(['nuc', 'cyt']); // no region for a compartment without nodes
  });

  it('puts a protein shared by two compartments on their border', () => {
    const f = computeTerritoryField(points(), ['nuc', 'cyt'], { bandwidth: 60 })!;
    expect(ownerAt(f, 180 - 2 * f.cell, 0)).toBe('nuc');
    expect(ownerAt(f, 180 + 2 * f.cell, 0)).toBe('cyt');
  });

  it('is strongest inside a cluster and fades towards the edge', () => {
    const f = computeTerritoryField(points(), ['nuc', 'cyt'], { bandwidth: 60 })!;
    const at = (x: number, y: number) => f.strength[Math.floor((y - f.y0) / f.cell) * f.cols + Math.floor((x - f.x0) / f.cell)];
    expect(at(0, 0)).toBe(1);
    expect(at(0, 165)).toBeGreaterThan(0);
    expect(at(0, 165)).toBeLessThan(1);
  });

  it('labels each region inside its own territory', () => {
    const f = computeTerritoryField(points(), ['nuc', 'cyt'], { bandwidth: 60 })!;
    for (const r of f.regions) expect(ownerAt(f, r.labelX, r.labelY)).toBe(r.id);
  });

  it('respects the cell budget and handles empty input', () => {
    const f = computeTerritoryField(points(), ['nuc', 'cyt'], { bandwidth: 30, maxCells: 500 })!;
    expect(f.cols * f.rows).toBeLessThanOrEqual(600);
    expect(computeTerritoryField([], ['nuc'])).toBeNull();
    expect(computeTerritoryField([pt(NaN, 0, { nuc: 1 })], ['nuc'])).toBeNull();
    expect(defaultBandwidth(points())).toBeGreaterThanOrEqual(30);
  });
});

describe('territory hints on a core', () => {
  it('needs no bubblesets plugin and is a no-op without a DOM', () => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const anyCy = cy as unknown as { container: () => unknown; bubbleSets: () => unknown };
    let asked = 0;
    anyCy.container = () => ({});
    anyCy.bubbleSets = () => {
      asked++;
      return { addPath: () => ({ remove: () => true }) };
    };
    const data = {
      nodes: [
        { id: 'a', compartments: ['nuc'] },
        { id: 'b', compartments: ['cyt'] },
      ],
      edges: [{ source: 'a', target: 'b' }],
    } as unknown as NetworkData;
    const net = cy.contextnet({ data, compartmentMode: 'pie' });
    net.setCompartmentHints({ style: 'territories' });
    expect(asked).toBe(0);
    net.setCompartmentHints({ style: 'bubbles' });
    expect(asked).toBe(1);
    net.setCompartmentHints(null);
    net.destroy();
    anyCy.container = () => null;
    cy.destroy();
  });
});

describe('territoryQuality', () => {
  const cluster = (cx: number, id: string, n = 12) =>
    Array.from({ length: n }, (_, i) => ({ x: cx + 20 * Math.cos(i), y: 20 * Math.sin(i * 1.7), shares: new Map([[id, 1]]) }));

  it('is pure with little stray area for two separate compartments', () => {
    const pts = [...cluster(0, 'a'), ...cluster(400, 'b')];
    const field = computeTerritoryField(pts, ['a', 'b'])!;
    const q = territoryQuality(field, pts);
    expect(q.purity).toBe(1);
    expect(q.points).toBe(24);
    expect(q.strayArea).toBeLessThan(0.5);
    expect(q.cells).toBeGreaterThan(0);
  });

  it('drops when a node sits inside the other compartment', () => {
    const pts = [...cluster(0, 'a'), ...cluster(400, 'b'), { x: 405, y: 2, shares: new Map([['a', 1]]) }];
    const q = territoryQuality(computeTerritoryField(pts, ['a', 'b'])!, pts);
    expect(q.purity).toBeCloseTo(24 / 25);
  });

  it('counts a dual-localised node as pure in either of its territories', () => {
    const pts = [
      ...cluster(0, 'a'),
      ...cluster(400, 'b'),
      {
        x: 400,
        y: 0,
        shares: new Map([
          ['a', 0.4],
          ['b', 0.6],
        ]),
      },
    ];
    expect(territoryQuality(computeTerritoryField(pts, ['a', 'b'])!, pts).purity).toBe(1);
  });
});
