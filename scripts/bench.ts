/**
 * Scaling benchmark: how long ContextNet operations take on networks of 100 to 5,000 proteins.
 * Run: `npx tsx scripts/bench.ts [--quick]`. Writes docs/figures/data/bench.md (median of RUNS runs, ms).
 * Headless Cytoscape (no rendering); the territory field is the part of the overlay cost that does not need a DOM.
 */
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from '../src/index';
import { computeTerritoryField } from '../src/territories';
import { seedMathRandom, syntheticNetwork } from './bench-utils';

cytoscape.use(fcose);
cytoscape.use(contextnet);

const quick = process.argv.includes('--quick');
const SIZES = quick ? [100, 500] : [100, 500, 1000, 2000, 5000];
const RUNS = quick ? 3 : 7;
const LAYOUT_MAX = 2000; // both layouts take many minutes on 5,000 nodes; reported as 'not run'

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
async function time(fn: () => unknown, runs = RUNS): Promise<number> {
  const t: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    await fn();
    t.push(performance.now() - t0);
  }
  return median(t);
}

const rows: Array<Record<string, number | string>> = [];
for (const n of SIZES) {
  seedMathRandom(42);
  const data = syntheticNetwork(n);
  const fresh = (mode: 'pie' | 'clones' | 'orthogroup-nodes') => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    return { cy, net: cy.contextnet({ data, compartmentMode: mode }) };
  };
  const row: Record<string, number | string> = { n, edges: data.edges.length };
  for (const mode of ['pie', 'clones', 'orthogroup-nodes'] as const) {
    row[`build ${mode}`] = await time(() => fresh(mode).net.destroy());
  }
  const { cy, net } = fresh('pie');
  row['contextualize'] = await time(() => net.contextualize({ condition: 'cond', threshold: 1, keepLinkers: true, hideIsolated: true }));
  net.clearContext();
  const runs = n > 1000 ? 3 : RUNS;
  row['layout anchored'] =
    n > LAYOUT_MAX ? 'not run' : await time(() => net.layout({ algorithm: 'anchored', cache: false, fit: false }), runs);
  row['layout fcose'] = n <= LAYOUT_MAX ? await time(() => net.layout({ cache: false, fit: false }), runs) : 'not run';
  row['territory field'] = await time(() => {
    const pts = cy
      .nodes('.protein')
      .map((nd) => ({ x: nd.position('x'), y: nd.position('y'), shares: new Map([[String(nd.data('primary') ?? 'x'), 1]]) }));
    return computeTerritoryField(pts, [...new Set(pts.flatMap((p) => [...p.shares.keys()]))]);
  });
  row['export svg'] = await time(() => net.exportSvg(), runs);
  net.destroy();
  const og = fresh('orthogroup-nodes');
  row['edge analysis'] = await time(() => og.net.edgeAnalysis());
  og.net.destroy();
  rows.push(row);
  console.log(JSON.stringify(row));
}

const cols = Object.keys(rows[0]);
const fmtCell = (v: number | string) => (typeof v === 'number' ? (v < 10 ? v.toFixed(1) : Math.round(v).toString()) : v);
const md = [
  `**Scaling benchmark** (median of ${RUNS} runs, ms; layouts and SVG export: ${quick ? RUNS : 3} runs above 1,000 proteins). ${os.cpus()[0].model}, Node ${process.version}, headless Cytoscape. Synthetic network: 2 species, 6 compartments, about 3 edges per protein.`,
  '',
  `| ${cols.join(' | ')} |`,
  `|${cols.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${cols.map((c) => fmtCell(r[c])).join(' | ')} |`),
  '',
].join('\n');
if (!quick) writeFileSync('docs/figures/data/bench.md', md);
console.log(md);
