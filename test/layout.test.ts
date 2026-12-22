import { readFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it } from 'vitest';
import { syntheticNetwork } from '../scripts/bench-utils';
import register from '../src/index';
import { removeOverlaps, type Rect } from '../src/overlap';
import { mulberry32 } from '../src/random';
import { computeTerritoryField, placeTerritoryLabels, type TerritoryPoint } from '../src/territories';
import type { CompartmentMode, NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(fcose);
  cytoscape.use(register);
});

const make = (data: NetworkData, compartmentMode: CompartmentMode = 'pie') => {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  return { cy, net: cy.contextnet({ data, compartmentMode }) };
};
const positions = (cy: cytoscape.Core) =>
  Object.fromEntries(cy.nodes().filter((n) => !n.isParent()).map((n) => [n.id(), { ...n.position() }])); // prettier-ignore
const overlapping = (rects: Rect[], slack = 0.01) => {
  let pairs = 0;
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const [a, b] = [rects[i], rects[j]];
      if ((a.w + b.w) / 2 - Math.abs(a.x - b.x) > slack && (a.h + b.h) / 2 - Math.abs(a.y - b.y) > slack) pairs++;
    }
  }
  return pairs;
};
const rectsOf = (nodes: cytoscape.NodeCollection) =>
  nodes.map((n) => {
    const bb = n.boundingBox({ includeLabels: false, includeOverlays: false });
    return { x: (bb.x1 + bb.x2) / 2, y: (bb.y1 + bb.y2) / 2, w: bb.w, h: bb.h };
  });

describe('removeOverlaps', () => {
  it('leaves separated rectangles alone', () => {
    const rects = [{ x: 0, y: 0, w: 10, h: 10 }, { x: 30, y: 0, w: 10, h: 10 }]; // prettier-ignore
    expect(removeOverlaps(rects, 5)).toBe(false);
    expect(rects.map((r) => r.x)).toEqual([0, 30]);
  });

  it('separates by the shorter way and lets the smaller rectangle give way', () => {
    const rects = [{ x: 0, y: 0, w: 100, h: 100 }, { x: 52, y: 3, w: 10, h: 10 }]; // prettier-ignore
    expect(removeOverlaps(rects)).toBe(true);
    expect(overlapping(rects)).toBe(0);
    expect(Math.abs(rects[0].x)).toBeLessThan(0.5);
    expect(rects[1].y).toBe(3);
  });

  it('resolves crowded and coincident rectangles', () => {
    const rand = mulberry32(3);
    const crowded = Array.from({ length: 300 }, () => ({ x: rand() * 200, y: rand() * 200, w: 5 + rand() * 60, h: 5 + rand() * 40 }));
    removeOverlaps(crowded, 2);
    expect(overlapping(crowded)).toBe(0);
    const same = Array.from({ length: 40 }, () => ({ x: 7, y: 7, w: 20, h: 10 }));
    removeOverlaps(same);
    expect(overlapping(same)).toBe(0);
    expect(same.every((r) => Number.isFinite(r.x) && Number.isFinite(r.y))).toBe(true);
  });
});

describe('layouts', () => {
  it('fcose: the same view gets the same layout, another seed another one, and Math.random is left as it was', async () => {
    const random = Math.random;
    const data = syntheticNetwork(60);
    const a = make(data);
    const b = make(data);
    await a.net.layout();
    await b.net.layout();
    expect(positions(b.cy)).toEqual(positions(a.cy));
    await b.net.layout({ seed: 2 });
    expect(positions(b.cy)).not.toEqual(positions(a.cy));
    expect(Math.random).toBe(random);
  });

  it('fcose: several tries never have more crossings than the first alone', async () => {
    const { net } = make(syntheticNetwork(60));
    await net.layout({ tries: 1, avoidOverlap: false });
    const one = net.metrics().edgeCrossings;
    await net.layout({ tries: 5, avoidOverlap: false });
    expect(net.metrics().edgeCrossings).toBeLessThanOrEqual(one);
  });

  it.each(['pie', 'clones'] as const)('%s: compartment boxes and nodes do not overlap', async (mode) => {
    const data = JSON.parse(readFileSync(new URL('../datasets/photo_core.json', import.meta.url), 'utf8')) as NetworkData;
    const { cy, net } = make(data, mode);
    await net.layout({ tries: 1 });
    expect(overlapping(rectsOf(cy.nodes('.compartment')))).toBe(0);
    expect(overlapping(rectsOf(cy.nodes('.protein')))).toBe(0);
  });

  it('anchored: nodes do not overlap', async () => {
    const { cy, net } = make(syntheticNetwork(120));
    await net.layout({ algorithm: 'anchored' });
    expect(overlapping(rectsOf(cy.nodes('.protein')))).toBe(0);
  });
});

describe('default edge view', () => {
  const data = (species: string[]): NetworkData => ({
    nodes: species.flatMap((s) => ['1', '2', '3'].map((i) => ({ id: s + i, species: s }))),
    orthogroups: [
      { id: 'OG1', members: species.flatMap((s) => [`${s}1`, `${s}2`]) },
      { id: 'OG2', members: species.map((s) => `${s}3`) },
    ],
    edges: species.flatMap((s) => [
      { source: `${s}1`, target: `${s}2` }, // paralogs: a self-loop when collapsed
      { source: `${s}1`, target: `${s}3` },
    ]),
  });
  const shown = (cy: cytoscape.Core) => cy.edges('.ogedge').not('.ef-off').length;

  it('merges edges for 2-3 units without self-loops, until a view is set', () => {
    const { cy, net } = make(data(['A', 'B', 'C']), 'orthogroup-nodes');
    expect(shown(cy)).toBe(1);
    expect(net.edgeAnalysis().conserved).toBe(1);
    net.setEdgeView({});
    expect(shown(cy)).toBe(6);
    net.setData(data(['A', 'B'])); // a view that was set stays
    expect(shown(cy)).toBe(4);
    net.setEdgeView(null);
    expect(shown(cy)).toBe(1);
  });

  it('stays split and unfiltered where the units cannot be compared', () => {
    const { cy } = make(data(['A', 'B', 'C', 'D']), 'orthogroup-nodes');
    expect(shown(cy)).toBe(8);
  });
});

describe('placeTerritoryLabels', () => {
  const pts: TerritoryPoint[] = [0, 60, 120].map((x) => ({ x, y: 0, shares: new Map([['nuc', 1]]) }));
  const field = computeTerritoryField(pts, ['nuc'], { bandwidth: 60 })!;
  const size = { w: 50, h: 14 };

  it('keeps a label off the nodes and on its territory', () => {
    const obstacles = pts.map((p) => ({ x1: p.x - 20, y1: p.y - 20, x2: p.x + 20, y2: p.y + 35 }));
    const { x, y } = placeTerritoryLabels(field, new Map([['nuc', size]]), obstacles).get('nuc')!;
    for (const o of obstacles) {
      const apart = x + 25 <= o.x1 || x - 25 >= o.x2 || y + 7 <= o.y1 || y - 7 >= o.y2;
      expect(apart).toBe(true);
    }
    const cell = Math.floor((y - field.y0) / field.cell) * field.cols + Math.floor((x - field.x0) / field.cell);
    expect(field.owner[cell]).toBe(0);
  });

  it('still places a label when everything is covered', () => {
    const all = [{ x1: -1e4, y1: -1e4, x2: 1e4, y2: 1e4 }];
    expect(placeTerritoryLabels(field, new Map([['nuc', size]]), all).has('nuc')).toBe(true);
  });
});
