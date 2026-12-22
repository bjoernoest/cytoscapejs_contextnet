/**
 * Revision plan 2.1: is the ABA filter's reduction more than any random selection of the same size would give?
 *
 * aba_core, each ABA condition in the one species where it was measured. Baseline: that species' full network.
 * Real filter: |log2FC| >= 1 and p <= 0.05, linkers kept (>= 2 active neighbours), isolated proteins hidden.
 * Control: RANDOM sets of proteins of the same size, drawn from the proteins measured in that condition, made "active"
 * and passed through the same rule. Reports proteins, linkers and edges for all draws, and edge crossings (fCoSE on the
 * visible network) for LAYOUT_DRAWS of them; the real filter's crossings are the mean of LAYOUT_DRAWS seeds. The
 * position of the real value in the control distribution is given as a two-sided empirical percentile.
 *
 * Run: npx tsx scripts/filter-control.ts [draws=1000] [layoutDraws=100]. Writes docs/figures/data/filter_control.{md,json}.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from '../src/index';
import { computeContext } from '../src/context';
import { normalizeNetwork } from '../src/normalize';
import { rng } from '../src/stats';
import type { ContextOptions, NetworkData } from '../src/types';
import { fmt, meanSd, seedMathRandom } from './bench-utils';

cytoscape.use(fcose);
cytoscape.use(contextnet);

const DRAWS = Number(process.argv[2] ?? 1000);
const LAYOUT_DRAWS = Number(process.argv[3] ?? 100);
const data = JSON.parse(readFileSync('datasets/aba_core.json', 'utf8')) as NetworkData;
const CONDITIONS = [
  { condition: 'ABA_Ath', species: 'Ath' },
  { condition: 'ABA_Osa_root_3h', species: 'Osa' },
];
const RULE: Omit<ContextOptions, 'condition'> = { threshold: 1, maxP: 0.05, keepLinkers: true, minActiveNeighbors: 2, hideIsolated: true };

/** Same network with the condition's values replaced: `active` get log2FC 2 (p 0), every other measured protein 0. */
function withActive(condition: string, measured: string[], active: Set<string>): NetworkData {
  const values = structuredClone(data.expression!.values);
  const pValues = structuredClone(data.expression!.pValues ?? {});
  for (const id of measured) {
    (values[id] ??= {})[condition] = active.has(id) ? 2 : 0;
    (pValues[id] ??= {})[condition] = active.has(id) ? 0 : 1;
  }
  return { ...data, expression: { ...data.expression!, values, pValues } };
}

const normalized = normalizeNetwork(data);
/** Counts only (no Cytoscape): the pure context computation on the normalised network with replaced values. */
function counts(condition: string, measured: string[], active: Set<string>) {
  const values = { ...normalized.expression!.values };
  const pValues = { ...normalized.expression!.pValues };
  for (const id of measured) {
    values[id] = { ...values[id], [condition]: active.has(id) ? 2 : 0 };
    pValues[id] = { ...pValues[id], [condition]: active.has(id) ? 0 : 1 };
  }
  const r = computeContext({ ...normalized, expression: { ...normalized.expression!, values, pValues } }, { condition, ...RULE });
  return { proteins: r.stats.visibleNodes, linkers: r.stats.linkerNodes, edges: r.stats.visibleEdges };
}

async function view(d: NetworkData, condition: string, seed: number | null) {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data: d, compartmentMode: 'pie' });
  const r = net.contextualize({ condition, ...RULE });
  let crossings: number | null = null;
  if (seed !== null) {
    seedMathRandom(seed);
    await net.layout({ cache: false, fit: false, seed: null, tries: 1 });
    crossings = net.metrics().edgeCrossings;
  }
  net.destroy();
  cy.destroy();
  return {
    proteins: r.stats.visibleNodes,
    linkers: r.stats.linkerNodes,
    edges: r.stats.visibleEdges,
    active: r.stats.activeNodes,
    crossings,
  };
}

/** Two-sided empirical percentile position of x in xs. */
const position = (xs: number[], x: number) => {
  const below = xs.filter((v) => v < x).length / xs.length;
  const above = xs.filter((v) => v > x).length / xs.length;
  return {
    below,
    above,
    p: Math.min(
      1,
      2 * Math.min(below + xs.filter((v) => v === x).length / xs.length, above + xs.filter((v) => v === x).length / xs.length),
    ),
  };
};

const rows: Array<Record<string, unknown>> = [];
for (const { condition, species } of CONDITIONS) {
  const measured = data.nodes
    .filter((n) => n.species === species && typeof data.expression!.values[n.id]?.[condition] === 'number')
    .map((n) => n.id);
  const pv = data.expression!.pValues ?? {};
  const passing = measured.filter((id) => Math.abs(data.expression!.values[id][condition]!) >= 1 && (pv[id]?.[condition] ?? 1) <= 0.05);
  const spNodes = data.nodes.filter((n) => n.species === species).map((n) => n.id);
  const spSet = new Set(spNodes);
  const baseline = { proteins: spNodes.length, edges: data.edges.filter((e) => spSet.has(e.source) && spSet.has(e.target)).length };

  const real = await view(data, condition, null);
  const realCross: number[] = [];
  for (let s = 1; s <= LAYOUT_DRAWS; s++) realCross.push((await view(data, condition, s)).crossings!);

  const rand = rng(11);
  const ctl: Array<{ proteins: number; linkers: number; edges: number }> = [];
  const ctlCross: number[] = [];
  for (let i = 0; i < DRAWS; i++) {
    const pool = [...measured];
    for (let k = pool.length - 1; k > 0; k--) {
      const j = Math.floor(rand() * (k + 1));
      [pool[k], pool[j]] = [pool[j], pool[k]];
    }
    const active = new Set(pool.slice(0, passing.length));
    ctl.push(counts(condition, measured, active));
    if (i < LAYOUT_DRAWS) ctlCross.push((await view(withActive(condition, measured, active), condition, 5000 + i)).crossings!);
  }
  const row = {
    condition,
    species,
    measured: measured.length,
    passing: passing.length,
    baseline,
    real: { ...real, crossings: meanSd(realCross) },
    control: {
      proteins: meanSd(ctl.map((c) => c.proteins)),
      linkers: meanSd(ctl.map((c) => c.linkers)),
      edges: meanSd(ctl.map((c) => c.edges)),
      crossings: meanSd(ctlCross),
    },
    position: {
      proteins: position(
        ctl.map((c) => c.proteins),
        real.proteins,
      ),
      linkers: position(
        ctl.map((c) => c.linkers),
        real.linkers,
      ),
      edges: position(
        ctl.map((c) => c.edges),
        real.edges,
      ),
      crossings: position(ctlCross, meanSd(realCross).mean),
    },
  };
  rows.push(row);
  console.log(JSON.stringify({ condition, measured: row.measured, passing: row.passing, baseline, real: row.real, control: row.control }));
}

const pf = (x: number) => (x < 0.001 ? '< 0.001' : x.toFixed(3));
const md = [
  `<!-- generated by scripts/filter-control.ts (${DRAWS} random draws, ${LAYOUT_DRAWS} with layouts); do not edit by hand -->`,
  '',
  `**The ABA filter against random selections of the same size (aba_core).** Each condition is filtered within the species where it was measured; the baseline is that species' full network. Real: |log2FC| ≥ 1, p ≤ 0.05, linkers kept (≥ 2 active neighbours), isolated proteins hidden. Control: ${DRAWS} random sets of measured proteins of the same size, same rule (crossings: fCoSE, ${LAYOUT_DRAWS} draws; real: ${LAYOUT_DRAWS} seeds). p: two-sided empirical position of the real value in the control distribution.`,
  '',
  '| Condition | Baseline proteins / edges | Measured / passing | | Proteins shown | Linkers | Edges | Crossings |',
  '|---|---|---|---|---|---|---|---|',
  ...rows.flatMap((r: any) => [
    `| ${r.condition} | ${r.baseline.proteins} / ${r.baseline.edges} | ${r.measured} / ${r.passing} | real | ${r.real.proteins} | ${r.real.linkers} | ${r.real.edges} | ${fmt(r.real.crossings)} |`,
    `| | | | random | ${fmt(r.control.proteins)} | ${fmt(r.control.linkers)} | ${fmt(r.control.edges)} | ${fmt(r.control.crossings)} |`,
    `| | | | p | ${pf(r.position.proteins.p)} | ${pf(r.position.linkers.p)} | ${pf(r.position.edges.p)} | ${pf(r.position.crossings.p)} |`,
  ]),
  '',
].join('\n');
writeFileSync('docs/figures/data/filter_control.md', md);
writeFileSync('docs/figures/data/filter_control.json', JSON.stringify({ draws: DRAWS, layoutDraws: LAYOUT_DRAWS, rows }, null, 1));
console.log(md);
