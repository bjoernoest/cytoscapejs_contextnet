/**
 * Dumps layout geometry and benchmark numbers for the paper figures (docs/figures/render.py).
 * Run: `npx tsx scripts/figures-data.ts [outDir]`. All data are the synthetic demo network.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextual from '../src/index';
import type { CompartmentMode, LayoutOptions } from '../src/types';
import { makeDemoData } from '../demo/data';

cytoscape.use(fcose);
cytoscape.use(contextual);

const out = process.argv[2] ?? 'docs/figures/data';
mkdirSync(out, { recursive: true });
const data = makeDemoData();
const RUNS = 5;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function snapshot(cy: cytoscape.Core) {
  const nodes = cy.nodes(':visible').map((n) => {
    const bb = n.boundingBox({ includeLabels: false, includeOverlays: false });
    return {
      id: n.id(),
      classes: n.classes(),
      parent: n.data('parent') ?? null,
      x: n.position('x'),
      y: n.position('y'),
      bb: [bb.x1, bb.y1, bb.x2, bb.y2],
      data: n.data(),
      children: n.children().length,
    };
  });
  const edges = cy.edges(':visible').map((e) => ({ source: e.source().id(), target: e.target().id(), classes: e.classes(), data: e.data() }));
  return { nodes, edges };
}

const dump = (name: string, obj: unknown) => writeFileSync(`${out}/${name}.json`, JSON.stringify(obj));
dump('network', { nodes: data.nodes, compartments: data.compartments, species: data.species });

async function view(name: string, mode: CompartmentMode, setup: (net: ReturnType<cytoscape.Core['contextual']>) => void, layout: LayoutOptions = {}) {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextual({ data, compartmentMode: mode });
  setup(net);
  await net.layout({ cache: false, fit: false, ...layout });
  const m = net.metrics();
  dump(name, { ...snapshot(cy), metrics: m });
  console.log(name, m.visibleNodes, m.visibleEdges, m.edgeCrossings);
  net.destroy();
  cy.destroy();
}

const ctx = (condition: string) => ({ condition, threshold: 1, direction: 'both' as const, keepLinkers: true, hideIsolated: true, display: 'hide' as const });

// Fig 2: three compartment representations
for (const mode of ['pie', 'clones', 'bubbles'] as const) await view(`mode_${mode}`, mode, () => {});
// Fig 3: contextualisation (pie)
for (const c of ['drought_1h', 'heat_stress']) await view(`ctx_${c}`, 'pie', (n) => n.contextualize(ctx(c)));
// Fig 4: layouts
await view('layout_fcose', 'pie', () => {});
for (const lam of [0, 0.3, 0.6]) await view(`layout_anchored_${lam}`, 'pie', () => {}, { algorithm: 'anchored', anchored: { centres: 'fixed', strength: lam } });
await view('layout_anchored_emergent_0.3', 'pie', () => {}, { algorithm: 'anchored', anchored: { centres: 'emergent', strength: 0.3 } });
// Fig 5: orthogroup view, split vs merged
await view('og_split', 'orthogroup-nodes', () => {});
await view('og_merged', 'orthogroup-nodes', (n) => n.setEdgeView({ style: 'merged' }));
await view('og_ath_specific', 'orthogroup-nodes', (n) => n.setEdgeView({ style: 'merged', filter: { include: ['Ath'], absent: ['monocots'] } }));
// Fig 6/7: bubbles-mode layout (trait overlays are drawn from annotations in render.py)
await view('trait_bubbles', 'bubbles', () => {}, { algorithm: 'anchored', anchored: { centres: 'fixed', strength: 0.3 } });

// benchmark tables
const cohesion = (cy: cytoscape.Core) => {
  const ns = cy.nodes('.protein').toArray();
  let s = 0, sn = 0, d = 0, dn = 0;
  for (let i = 0; i < ns.length; i++)
    for (let j = i + 1; j < ns.length; j++) {
      const a = ns[i].position(), b = ns[j].position();
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (ns[i].data('primary') === ns[j].data('primary')) { s += dist; sn++; } else { d += dist; dn++; }
    }
  return s / sn / (d / dn);
};

const ctxRows: unknown[] = [];
for (const mode of ['pie', 'clones', 'bubbles'] as const) {
  for (const c of [null, ...data.expression!.conditions!]) {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextual({ data, compartmentMode: mode });
    if (c) net.contextualize(ctx(c));
    const cr: number[] = [];
    for (let i = 0; i < RUNS; i++) { await net.layout({ scope: 'visible', cache: false, fit: false }); cr.push(net.metrics().edgeCrossings); }
    const m = net.metrics();
    ctxRows.push({ mode, condition: c ?? 'full', nodes: m.visibleNodes, edges: m.visibleEdges, crossings: mean(cr), maxPerCompartment: m.maxNodesPerCompartment });
    net.destroy(); cy.destroy();
  }
}
dump('table_context', ctxRows);

const layRows: unknown[] = [];
{
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextual({ data, compartmentMode: 'pie' });
  const variants: [string, string, number, LayoutOptions][] = [['fcose', '-', 0, {}]];
  for (const centres of ['fixed', 'emergent'] as const)
    for (const lam of [0, 0.1, 0.2, 0.3, 0.45, 0.6, 0.8]) variants.push([`anchored-${centres}`, centres, lam, { algorithm: 'anchored', anchored: { centres, strength: lam } }]);
  for (const [name, centres, lam, opts] of variants) {
    const cr: number[] = [], co: number[] = [];
    for (let i = 0; i < RUNS; i++) { await net.layout({ ...opts, cache: false, fit: false }); cr.push(net.metrics().edgeCrossings); co.push(cohesion(cy)); }
    layRows.push({ name, centres, lambda: lam, crossings: mean(cr), cohesion: mean(co) });
  }
  net.destroy(); cy.destroy();
}
dump('table_layout', layRows);

{
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextual({ data, compartmentMode: 'orthogroup-nodes' });
  net.setEdgeView({ style: 'merged' });
  const all = net.edgeAnalysis();
  net.setEdgeView({ style: 'merged', filter: { include: ['Ath'], absent: ['monocots'] } });
  dump('table_edges', { all, athSpecific: net.edgeAnalysis() });
  net.destroy(); cy.destroy();
}
console.log('done');
