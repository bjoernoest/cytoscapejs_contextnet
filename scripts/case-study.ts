/**
 * Case study: hairball metrics before / after contextualisation on the
 * synthetic demo network. Run: `npm run case-study [-- --csv] [-- --runs=N] [-- --seed=S]`.
 *
 * fcose is randomised: crossings are mean ± SD over several runs, from a fixed seed (reproducible).
 */
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from '../src/index';
import type { CompartmentMode, ContextOptions } from '../src/types';
import { makeDemoData } from '../demo/data';
import { cohesion as cohesionOf, fmt, meanSd, seedMathRandom } from './bench-utils';

cytoscape.use(fcose);
cytoscape.use(contextnet);

const args = process.argv.slice(2);
const csv = args.includes('--csv');
const runs = Number(args.find((a) => a.startsWith('--runs='))?.split('=')[1] ?? 20);
const seed = Number(args.find((a) => a.startsWith('--seed='))?.split('=')[1] ?? 42);
seedMathRandom(seed); // fCoSE uses Math.random: same seed, same numbers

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
  crossings: string;
  maxPerCompartment: number;
  maxPerPrimary: number;
}

async function measure(mode: CompartmentMode, condition: string | null): Promise<Row> {
  seedMathRandom(seed);
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data, compartmentMode: mode });
  if (condition) net.contextualize(context(condition));
  const crossings: number[] = [];
  for (let i = 0; i < runs; i++) {
    await net.layout({ scope: 'visible', cache: false, fit: false, seed: null, tries: 1 });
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
    crossings: fmt(meanSd(crossings)),
    maxPerCompartment: m.maxNodesPerCompartment,
    maxPerPrimary: m.maxNodesPerPrimaryCompartment,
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
  [`crossings (mean ± SD of ${runs})`, (r) => r.crossings],
  ['max nodes/compartment', (r) => r.maxPerCompartment],
  ['max nodes/primary compartment', (r) => r.maxPerPrimary],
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
  const netL = cyL.contextnet({ data, compartmentMode: 'pie' });
  const cohesion = () => cohesionOf(cyL);
  const variants: Array<[string, Parameters<typeof netL.layout>[0]]> = [
    ['fcose', {}],
    ...(['fixed', 'emergent'] as const).flatMap((centres) =>
      [0, 0.1, 0.3, 0.6].map((strength): [string, Parameters<typeof netL.layout>[0]] => [
        `anchored ${centres} λ=${strength}`,
        { algorithm: 'anchored', anchored: { centres, strength } },
      ]),
    ),
  ];
  console.log(
    `\n| layout (pie, full network) | crossings (fCoSE: mean ± SD of ${runs}; anchored: seeded, 1 run) | cohesion (lower = tighter) |`,
  );
  console.log('|---|---|---|');
  for (const [name, opts] of variants) {
    seedMathRandom(seed);
    const cr: number[] = [];
    const co: number[] = [];
    const n = opts?.algorithm === 'anchored' ? 1 : runs; // seeded anchored layout is deterministic
    for (let i = 0; i < n; i++) {
      await netL.layout({ ...opts, cache: false, fit: false, seed: null, tries: 1 });
      cr.push(netL.metrics().edgeCrossings);
      co.push(cohesion());
    }
    console.log(`| ${name} | ${fmt(meanSd(cr))} | ${fmt(meanSd(co), 2)} |`);
  }
  netL.destroy();
  cyL.destroy();
}
