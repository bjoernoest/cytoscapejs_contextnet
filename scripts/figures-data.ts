/**
 * Dumps layout geometry and benchmark numbers of the earlier case studies (photorespiration, aba_drought).
 * Run: `npx tsx scripts/figures-data.ts [outDir]`. Data: the real-data case studies in datasets/ (built by scripts/datasets/build.ts):
 * photorespiration (Figs 2, 4, 5, 7) and aba_drought (Figs 3, 6). Fig 1 is a schematic.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from '../src/index';
import type { CompartmentMode, LayoutOptions, NetworkData } from '../src/types';
import { cohesion, fmt, meanSd, seedMathRandom, type Stat } from './bench-utils';

cytoscape.use(fcose);
cytoscape.use(contextnet);

const out = process.argv[2] ?? 'docs/figures/data';
mkdirSync(out, { recursive: true });
const loadData = (name: string) => JSON.parse(readFileSync(`datasets/${name}.json`, 'utf8')) as NetworkData;
const photo = loadData('photorespiration'); // compartment story: Figs 2, 4, 5, 7
const aba = loadData('aba_drought'); // expression + GO annotations: Figs 3, 6
let data = photo;
/** fCoSE repeats per benchmark cell. The seeded anchored layout is deterministic and runs once. */
const RUNS = 20;
const SEED = 42;
seedMathRandom(SEED); // every number below is reproducible from this seed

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
  const edges = cy
    .edges(':visible')
    .map((e) => ({ source: e.source().id(), target: e.target().id(), classes: e.classes(), data: e.data() }));
  return { nodes, edges };
}

const dump = (name: string, obj: unknown) => writeFileSync(`${out}/${name}.json`, JSON.stringify(obj));
dump('network_photorespiration', { nodes: photo.nodes, compartments: photo.compartments, species: photo.species });
dump('network_aba_drought', { nodes: aba.nodes, compartments: aba.compartments, species: aba.species });

async function view(
  name: string,
  mode: CompartmentMode,
  setup: (net: ReturnType<cytoscape.Core['contextnet']>) => void,
  layout: LayoutOptions = {},
) {
  seedMathRandom(SEED); // each view is reproducible on its own, whatever ran before
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data, compartmentMode: mode });
  setup(net);
  await net.layout({ cache: false, fit: false, seed: null, tries: 1, ...layout });
  const m = net.metrics();
  dump(name, { ...snapshot(cy), metrics: m });
  console.log(name, m.visibleNodes, m.visibleEdges, m.edgeCrossings);
  net.destroy();
  cy.destroy();
}

const ctx = (condition: string) => ({
  condition,
  threshold: 1,
  maxP: 0.05, // every |log2FC| >= 1 protein already has p < 0.05 here, so this changes nothing, but it is the stated rule
  direction: 'both' as const,
  keepLinkers: true,
  hideIsolated: true,
  display: 'hide' as const,
});

// Fig 2: three compartment representations (photorespiration)
data = photo;
for (const mode of ['pie', 'clones', 'bubbles'] as const) await view(`mode_${mode}`, mode, () => {});
// Fig 3: contextualisation (ABA / drought, pie). Conditions are species specific; the Arabidopsis ones have the data.
data = aba;
const CTX_CONDITIONS = ['ABA_100uM', 'mannitol_300mM'];
await view('full_aba', 'pie', () => {});
for (const c of CTX_CONDITIONS) await view(`ctx_${c}`, 'pie', (n) => n.contextualize(ctx(c)));
data = photo;
// Fig 4: layouts
await view('layout_fcose', 'pie', () => {});
for (const lam of [0, 0.3, 0.6])
  await view(`layout_anchored_${lam}`, 'pie', () => {}, { algorithm: 'anchored', anchored: { centres: 'fixed', strength: lam } });
await view('layout_anchored_emergent_0.3', 'pie', () => {}, { algorithm: 'anchored', anchored: { centres: 'emergent', strength: 0.3 } });
// Fig 5: orthogroup view, split vs merged
await view('og_split', 'orthogroup-nodes', (net) => net.setEdgeView({ style: 'split' }));
await view('og_merged', 'orthogroup-nodes', (n) => n.setEdgeView({ style: 'merged' }));
await view('og_ath_specific', 'orthogroup-nodes', (n) =>
  n.setEdgeView({ style: 'merged', filter: { include: ['Ath'], absent: ['monocots'] } }),
);
// Fig 6: bubbles-mode layout of the ABA network (GO-process overlays are drawn from annotations in render.py)
data = aba;
await view('process_bubbles', 'bubbles', () => {}, { algorithm: 'anchored', anchored: { centres: 'fixed', strength: 0.3 } });
data = photo;

// benchmark tables (single source for the numbers in the README)
const ctxRows: Array<{
  mode: string;
  condition: string;
  nodes: number;
  edges: number;
  crossings: Stat;
  maxPerCompartment: number;
  maxPerPrimary: number;
}> = [];
data = aba;
for (const mode of ['pie', 'clones', 'bubbles'] as const) {
  for (const c of [null, ...CTX_CONDITIONS]) {
    seedMathRandom(SEED); // same seed per cell: the pie/full cell equals the fCoSE row of Table 2
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data, compartmentMode: mode });
    if (c) net.contextualize(ctx(c));
    const cr: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      await net.layout({ scope: 'visible', cache: false, fit: false, seed: null, tries: 1 });
      cr.push(net.metrics().edgeCrossings);
    }
    const m = net.metrics();
    ctxRows.push({
      mode,
      condition: c ?? 'full',
      nodes: m.visibleNodes,
      edges: m.visibleEdges,
      crossings: meanSd(cr),
      maxPerCompartment: m.maxNodesPerCompartment,
      maxPerPrimary: m.maxNodesPerPrimaryCompartment,
    });
    net.destroy();
    cy.destroy();
  }
}
dump('table_context', ctxRows);
data = photo;

const layRows: Array<{ name: string; centres: string; lambda: number; crossings: Stat; cohesion: Stat }> = [];
{
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data, compartmentMode: 'pie' });
  const variants: [string, string, number, LayoutOptions][] = [['fcose', '-', 0, {}]];
  for (const centres of ['fixed', 'emergent'] as const)
    for (const lam of [0, 0.1, 0.2, 0.3, 0.45, 0.6, 0.8])
      variants.push([`anchored-${centres}`, centres, lam, { algorithm: 'anchored', anchored: { centres, strength: lam } }]);
  for (const [name, centres, lam, opts] of variants) {
    seedMathRandom(SEED);
    const runs = opts.algorithm === 'anchored' ? 1 : RUNS; // seeded, so repeats are identical
    const cr: number[] = [],
      co: number[] = [];
    for (let i = 0; i < runs; i++) {
      await net.layout({ ...opts, cache: false, fit: false, seed: null, tries: 1 });
      cr.push(net.metrics().edgeCrossings);
      co.push(cohesion(cy));
    }
    layRows.push({ name, centres, lambda: lam, crossings: meanSd(cr), cohesion: meanSd(co) });
  }
  net.destroy();
  cy.destroy();
}
dump('table_layout', layRows);

// Dual-localised proteins vs the line between their two compartment centres (anchored, fixed centres, lambda 0.3).
// A centre is the centroid of the single-compartment proteins of that compartment in the layout.
// A protein is measurable only if both of its compartments have single-compartment proteins to define a centre.
const dual = { n: 0, near: 0, ratios: [] as number[], skipped: [] as string[] };
const median = (xs: number[]) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
{
  seedMathRandom(SEED);
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data, compartmentMode: 'pie' });
  await net.layout({
    algorithm: 'anchored',
    anchored: { centres: 'fixed', strength: 0.3 },
    cache: false,
    fit: false,
    seed: null,
    tries: 1,
  });
  const pos = new Map(cy.nodes('.protein').map((n) => [n.id(), n.position()]));
  const comps = (id: string) => (data.nodes.find((x) => x.id === id)!.compartments ?? []).map((c) => (typeof c === 'string' ? c : c.id));
  const centre = (cid: string) => {
    const pts = data.nodes.filter((x) => comps(x.id).length === 1 && comps(x.id)[0] === cid && pos.has(x.id)).map((x) => pos.get(x.id)!);
    if (!pts.length) return null;
    return { x: pts.reduce((a, q) => a + q.x, 0) / pts.length, y: pts.reduce((a, q) => a + q.y, 0) / pts.length };
  };
  for (const n of data.nodes) {
    const cs = comps(n.id);
    if (cs.length !== 2 || !pos.has(n.id)) continue;
    const [a, b] = [centre(cs[0]), centre(cs[1])],
      p = pos.get(n.id)!;
    if (!a || !b) {
      dual.skipped.push(n.id); // e.g. a compartment that no protein carries alone
      continue;
    }
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const ratio = (Math.hypot(p.x - a.x, p.y - a.y) + Math.hypot(p.x - b.x, p.y - b.y)) / d;
    dual.n++;
    dual.ratios.push(ratio);
    if (ratio <= 1.5) dual.near++;
  }
  net.destroy();
  cy.destroy();
}
dump('table_dual', dual);

let edgeTables: {
  all: ReturnType<ReturnType<cytoscape.Core['contextnet']>['edgeAnalysis']>;
  athSpecific: ReturnType<ReturnType<cytoscape.Core['contextnet']>['edgeAnalysis']>;
};
{
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data, compartmentMode: 'orthogroup-nodes' });
  net.setEdgeView({ style: 'merged' });
  const all = net.edgeAnalysis();
  net.setEdgeView({ style: 'merged', filter: { include: ['Ath'], absent: ['monocots'] } });
  edgeTables = { all, athSpecific: net.edgeAnalysis() };
  dump('table_edges', edgeTables);
  net.destroy();
  cy.destroy();
}

// Markdown version of the tables, to copy into the README.
const md: string[] = [
  `<!-- generated by scripts/figures-data.ts (seed ${SEED}, ${RUNS} fCoSE runs per cell); do not edit by hand -->`,
  '',
  `**Table 1. Effect of contextualisation on the ABA / drought network (fCoSE: mean ± SD of ${RUNS} layouts).** Max per compartment counts a protein in every compartment it carries; max per primary counts it once.`,
  '',
  '| Mode | State | Nodes | Edges | Crossings | Max / compartment | Max / primary compartment |',
  '|---|---|---|---|---|---|---|',
  ...ctxRows.map(
    (r) => `| ${r.mode} | ${r.condition} | ${r.nodes} | ${r.edges} | ${fmt(r.crossings)} | ${r.maxPerCompartment} | ${r.maxPerPrimary} |`,
  ),
  '',
  `**Table 2. Layouts on the full photorespiration network, pie mode (fCoSE: mean ± SD of ${RUNS}; anchored layouts are seeded and deterministic, one run).**`,
  '',
  '| Layout | λ | Crossings | Cohesion (lower = tighter) |',
  '|---|---|---|---|',
  ...layRows.map(
    (r) =>
      `| ${r.name === 'fcose' ? 'fCoSE (compound)' : `anchored, ${r.centres}`} | ${r.name === 'fcose' ? '–' : r.lambda} | ${fmt(r.crossings)} | ${fmt(r.cohesion, 2)} |`,
  ),
  '',
  '**Edge analysis (photorespiration, orthogroup-nodes, merged).**',
  '',
  '| | Pairs | Conserved | Partial | Specific | Untestable | Cross only |',
  '|---|---|---|---|---|---|---|',
  ...(['all', 'athSpecific'] as const).map((k) => {
    const e = edgeTables[k];
    return `| ${k === 'all' ? 'all pairs' : 'present in Ath, absent in monocots'} | ${e.pairs} | ${e.conserved} | ${e.partial} | ${e.specific} | ${e.untestable} | ${e.crossOnly} |`;
  }),
  '',
  `**Dual-localised proteins (anchored, fixed, λ = 0.3, photorespiration).** ${dual.near} of ${dual.n} measurable proteins with two compartments lie within 1.5 × the distance between their two compartment centres (path length ratio); median ratio ${median(dual.ratios).toFixed(2)}.${dual.skipped.length ? ` Not measurable (a compartment has no single-compartment proteins to define its centre): ${dual.skipped.join(', ')}.` : ''}`,
  '',
  `**Datasets.** photorespiration: ${photo.nodes.length} proteins, ${photo.edges.length} edges, ${photo.orthogroups!.length} orthogroups; aba_drought: ${aba.nodes.length} proteins, ${aba.edges.length} edges, ${aba.orthogroups!.length} orthogroups (see datasets/README.md).`,
  '',
];
writeFileSync(`${out}/tables.md`, md.join('\n'));
console.log(md.join('\n'));
console.log('done');
