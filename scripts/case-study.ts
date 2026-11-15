/**
 * Thesis case study: hairball metrics before / after contextualisation on the
 * synthetic demo network. Run: `npm run case-study [-- --csv] [-- --runs=N]`.
 *
 * fcose is randomised, so crossings are averaged over several layout runs.
 */
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextual from '../src/index';
import type { CompartmentMode, ContextOptions } from '../src/types';
import { makeDemoData } from '../demo/data';

cytoscape.use(fcose);
cytoscape.use(contextual);

const args = process.argv.slice(2);
const csv = args.includes('--csv');
const runs = Number(args.find((a) => a.startsWith('--runs='))?.split('=')[1] ?? 5);

const data = makeDemoData();
const modes: CompartmentMode[] = ['pie', 'clones', 'bubbles'];
const conditions = data.expression!.conditions!;
const context = (condition: string): ContextOptions => ({
  condition,
  threshold: 1,
  direction: 'both',
  keepLinkers: true,
  hideIsolated: true,
  display: 'hide',
});

interface Row {
  mode: string;
  condition: string;
  state: 'full' | 'context';
  nodes: number;
  edges: number;
  crossings: number;
  maxPerCompartment: number;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

async function measure(mode: CompartmentMode, condition: string | null): Promise<Row> {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextual({ data, compartmentMode: mode });
  if (condition) net.contextualize(context(condition));
  const crossings: number[] = [];
  for (let i = 0; i < runs; i++) {
    await net.layout({ scope: 'visible', cache: false, fit: false });
    crossings.push(net.metrics().edgeCrossings);
  }
  const m = net.metrics();
  net.destroy();
  cy.destroy();
  return {
    mode,
    condition: condition ?? '-',
    state: condition ? 'context' : 'full',
    nodes: m.visibleNodes,
    edges: m.visibleEdges,
    crossings: Math.round(mean(crossings) * 10) / 10,
    maxPerCompartment: m.maxNodesPerCompartment,
  };
}

const rows: Row[] = [];
for (const mode of modes) {
  rows.push(await measure(mode, null));
  for (const c of conditions) rows.push(await measure(mode, c));
}

const cols: Array<[string, (r: Row) => string | number]> = [
  ['mode', (r) => r.mode],
  ['condition', (r) => r.condition],
  ['state', (r) => r.state],
  ['nodes', (r) => r.nodes],
  ['edges', (r) => r.edges],
  [`crossings (mean of ${runs})`, (r) => r.crossings],
  ['max nodes/compartment', (r) => r.maxPerCompartment],
];

if (csv) {
  console.log(cols.map(([h]) => h).join(','));
  for (const r of rows) console.log(cols.map(([, f]) => f(r)).join(','));
} else {
  console.log(`| ${cols.map(([h]) => h).join(' | ')} |`);
  console.log(`|${cols.map(() => '---').join('|')}|`);
  for (const r of rows) console.log(`| ${cols.map(([, f]) => f(r)).join(' | ')} |`);
}

/* ---- layout algorithm comparison (pie mode, full network) ------------------------------
 * crossings: fewer is better. cohesion: mean distance between proteins sharing a primary
 * compartment divided by the mean distance between all other pairs (lower = tighter groups).
 */
if (!csv) {
  const cyL = cytoscape({ headless: true, styleEnabled: true });
  const netL = cyL.contextual({ data, compartmentMode: 'pie' });
  const cohesion = () => {
    const ns = cyL.nodes('.protein').toArray();
    let s = 0, sn = 0, d = 0, dn = 0;
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        const pa = ns[i].position();
        const pb = ns[j].position();
        const dist = Math.hypot(pa.x - pb.x, pa.y - pb.y);
        if (ns[i].data('primary') === ns[j].data('primary')) { s += dist; sn++; } else { d += dist; dn++; }
      }
    }
    return s / sn / (d / dn);
  };
  const variants: Array<[string, Parameters<typeof netL.layout>[0]]> = [
    ['fcose', {}],
    ...(['fixed', 'emergent'] as const).flatMap((centres) =>
      [0, 0.1, 0.3, 0.6].map((strength): [string, Parameters<typeof netL.layout>[0]] => [
        `anchored ${centres} λ=${strength}`,
        { algorithm: 'anchored', anchored: { centres, strength } },
      ]),
    ),
  ];
  console.log(`\n| layout (pie, full network) | crossings (mean of ${runs}) | cohesion (lower = tighter) |`);
  console.log('|---|---|---|');
  for (const [name, opts] of variants) {
    const cr: number[] = [];
    const co: number[] = [];
    for (let i = 0; i < runs; i++) {
      await netL.layout({ ...opts, cache: false, fit: false });
      cr.push(netL.metrics().edgeCrossings);
      co.push(cohesion());
    }
    console.log(`| ${name} | ${mean(cr).toFixed(1)} | ${mean(co).toFixed(2)} |`);
  }
  netL.destroy();
  cyL.destroy();
}
