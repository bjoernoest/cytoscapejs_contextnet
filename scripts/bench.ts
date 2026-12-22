/**
 * Scaling benchmark: how long ContextNet operations take on networks of 100 to 5,000 proteins.
 * Run: `npx tsx scripts/bench.ts [--quick]`. Writes docs/figures/data/bench.md (median and interquartile range of
 * RUNS timed runs after one discarded warm-up run, ms).
 * Headless Cytoscape (no rendering); the territory field is the part of the overlay cost that does not need a DOM.
 */
import { readFileSync, writeFileSync } from 'node:fs';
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
const RUNS = quick ? 3 : 10;
const SLOW_RUNS = 3; // layouts and SVG export above 1,000 proteins (minutes per run)
const LAYOUT_MAX = 2000; // both layouts take many minutes on 5,000 nodes; reported as 'not run'

/** Linear-interpolation quantile of sorted values. */
const quantile = (s: number[], q: number) => {
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
};
interface Timing {
  median: number;
  q1: number;
  q3: number;
  runs: number;
}
/** One discarded warm-up run (JIT, caches), then `runs` timed runs. */
async function time(fn: () => unknown, runs = RUNS): Promise<Timing> {
  await fn();
  const t: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    await fn();
    t.push(performance.now() - t0);
  }
  const s = t.sort((a, b) => a - b);
  return { median: quantile(s, 0.5), q1: quantile(s, 0.25), q3: quantile(s, 0.75), runs };
}

const version = (pkg: string) => (JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, 'utf8')) as { version: string }).version;
const rows: Array<Record<string, Timing | number | string>> = [];
const shape: string[] = [];
for (const n of SIZES) {
  seedMathRandom(42);
  const data = syntheticNetwork(n);
  const cores: cytoscape.Core[] = []; // destroyed after each size: a live core keeps Node from exiting
  const fresh = (mode: 'pie' | 'clones' | 'orthogroup-nodes') => {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    cores.push(cy);
    return { cy, net: cy.contextnet({ data, compartmentMode: mode }) };
  };
  const row: Record<string, Timing | number | string> = { n, edges: data.edges.length };
  const multi = data.nodes.filter((x) => (x.compartments?.length ?? 0) > 1).length;
  shape.push(
    `${n}: ${data.edges.length} edges (mean degree ${((2 * data.edges.length) / n).toFixed(1)}), ${((100 * multi) / n).toFixed(0)} % multi-localised`,
  );
  for (const mode of ['pie', 'clones', 'orthogroup-nodes'] as const) {
    row[`build ${mode}`] = await time(() => fresh(mode).net.destroy());
  }
  const { cy, net } = fresh('pie');
  row['contextualize'] = await time(() => net.contextualize({ condition: 'cond', threshold: 1, keepLinkers: true, hideIsolated: true }));
  net.clearContext();
  const runs = n > 1000 ? SLOW_RUNS : RUNS;
  row['layout anchored'] =
    n > LAYOUT_MAX
      ? 'not run'
      : await time(() => net.layout({ algorithm: 'anchored', cache: false, fit: false, seed: null, tries: 1 }), runs);
  row['layout fcose'] =
    n <= LAYOUT_MAX ? await time(() => net.layout({ cache: false, fit: false, seed: null, tries: 1 }), runs) : 'not run';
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
  for (const c of cores) c.destroy();
  rows.push(row);
  console.log(JSON.stringify(row));
}

const cols = Object.keys(rows[0]);
const ms = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toString());
const fmtCell = (v: Timing | number | string) =>
  typeof v === 'object' ? `${ms(v.median)} (${ms(v.q1)}–${ms(v.q3)})` : typeof v === 'number' ? String(v) : v;
const md = [
  `**Scaling benchmark** (ms: median and interquartile range of ${RUNS} runs after one discarded warm-up run; layouts and SVG export above 1,000 proteins: ${quick ? RUNS : SLOW_RUNS} runs). ` +
    `${os.cpus()[0].model} (${os.cpus().length} threads), ${Math.round(os.totalmem() / 2 ** 30)} GB RAM, Node ${process.version}, Cytoscape.js ${version('cytoscape')}, cytoscape-fcose ${version('cytoscape-fcose')}; headless, no rendering. ` +
    `Synthetic networks (scripts/bench-utils.ts, seed 42): 2 species, 6 compartments; ${shape.join('; ')}.`,
  '',
  `| ${cols.join(' | ')} |`,
  `|${cols.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${cols.map((c) => fmtCell(r[c])).join(' | ')} |`),
  '',
].join('\n');
if (!quick) writeFileSync('docs/figures/data/bench.md', md);
console.log(md);
