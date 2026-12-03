/**
 * Revision plan 1.1: is the overlap of interaction networks across species more than expected?
 *
 * aba_core, one evidence layer at a time (co-expression from ATTED-II, measured separately per species; direct STRING
 * evidence as a contrast). Statistic: orthogroup pairs (different orthogroups) with a within-species interaction in at
 * least 2 species, and in all 3. Degree-preserving null with PERMS randomisations:
 *   orthogroup  rewire each species' orthogroup-level network (keeps how many partner families each family has;
 *               this is net.conservationTest). Strict: sharing caused by "hub" families is part of the null.
 *   gene        rewire each species' gene-level network, then collapse to orthogroups (keeps each gene's number of
 *               partners). Kept for transparency but not used: it spreads a family's edges over many more partner
 *               families than the data has, so it inflates the number of orthogroup pairs per species (reported as
 *               pairsPerSpecies) and with it the expected overlap.
 *
 * Run: npx tsx scripts/conservation.ts [perms=10000]. Writes docs/figures/data/conservation.{md,json}.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import contextnet from '../src/index';
import { randomise, rng } from '../src/stats';
import type { NetworkData } from '../src/types';

cytoscape.use(contextnet);

const PERMS = Number(process.argv[2] ?? 10_000);
const data = JSON.parse(readFileSync('datasets/aba_core.json', 'utf8')) as NetworkData;
const ogOf = new Map<string, string>();
for (const og of data.orthogroups ?? []) for (const m of og.members) ogOf.set(m, og.id);
const spOf = new Map(data.nodes.map((n) => [n.id, n.species!]));
const SPECIES = ['Ath', 'Osa', 'Zma'];

/** Gene-level null: rewire each species' gene graph, collapse to orthogroup pairs, count shared pairs. */
function geneNull(layer: string, minUnits: number) {
  const genes = data.nodes.map((n) => n.id);
  const gi = new Map(genes.map((g, i) => [g, i]));
  const ogIndex = new Map<string, number>();
  const ogi = (g: string) => {
    const og = ogOf.get(g) ?? `solo:${g}`;
    if (!ogIndex.has(og)) ogIndex.set(og, ogIndex.size);
    return ogIndex.get(og)!;
  };
  const ogOfGene = genes.map((g) => ogi(g));
  const nOg = ogIndex.size;
  const perSp = SPECIES.map((sp) => {
    const seen = new Set<number>();
    const list: Array<[number, number]> = [];
    for (const e of data.edges) {
      if ((e.layer ?? 'default') !== layer || spOf.get(e.source) !== sp || spOf.get(e.target) !== sp) continue;
      const a = gi.get(e.source)!;
      const b = gi.get(e.target)!;
      const k = a < b ? a * genes.length + b : b * genes.length + a;
      if (a === b || seen.has(k)) continue;
      seen.add(k);
      list.push([a, b]);
    }
    return list;
  });
  const collapse = (keys: Iterable<number>) => {
    const out = new Set<number>();
    for (const k of keys) {
      const a = ogOfGene[Math.floor(k / genes.length)];
      const b = ogOfGene[k % genes.length];
      if (a !== b) out.add(a < b ? a * nOg + b : b * nOg + a);
    }
    return out;
  };
  const shared = (sets: Array<Set<number>>) => {
    const c = new Map<number, number>();
    for (const s of sets) for (const k of s) c.set(k, (c.get(k) ?? 0) + 1);
    let n = 0;
    for (const v of c.values()) if (v >= minUnits) n++;
    return n;
  };
  const observed = shared(perSp.map((l) => collapse(l.map(([a, b]) => (a < b ? a * genes.length + b : b * genes.length + a)))));
  const observedPairs = perSp.map((l) => collapse(l.map(([a, b]) => (a < b ? a * genes.length + b : b * genes.length + a))).size);
  const randomPairs = SPECIES.map(() => 0);
  const rand = rng(7);
  let sum = 0;
  let sumSq = 0;
  let atLeast = 0;
  for (let r = 0; r < PERMS; r++) {
    const sets = perSp.map((l) => collapse(randomise(l, genes.length, 5 * l.length, rand)));
    sets.forEach((x, i) => (randomPairs[i] += x.size / PERMS));
    const stat = shared(sets);
    sum += stat;
    sumSq += stat * stat;
    if (stat >= observed) atLeast++;
  }
  const expected = sum / PERMS;
  const sd = Math.sqrt(Math.max(0, sumSq / PERMS - expected * expected));
  return {
    observed,
    expected,
    sd,
    z: sd ? (observed - expected) / sd : 0,
    pValue: (1 + atLeast) / (1 + PERMS),
    edges: perSp.map((l) => l.length),
    pairsPerSpecies: { observed: observedPairs, randomMean: randomPairs.map((x) => Number(x.toFixed(1))) },
  };
}

const rows: Array<Record<string, unknown>> = [];
for (const layer of ['coexpression', 'string']) {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data, compartmentMode: 'orthogroup-nodes' });
  net.setEdgeLayers([layer]);
  for (const minUnits of [2, 3]) {
    const og = net.conservationTest({ permutations: PERMS, seed: 1, minUnits });
    const ge = geneNull(layer, minUnits);
    rows.push({ layer, minUnits, orthogroupNull: { ...og, note: undefined }, geneNull: ge });
    console.log(
      layer,
      `>= ${minUnits}`,
      `orthogroup null: ${og.observed} vs ${og.expected.toFixed(1)} ± ${og.sd.toFixed(1)}, p ${og.pValue.toFixed(4)}`,
      `| gene null: ${ge.observed} vs ${ge.expected.toFixed(1)} ± ${ge.sd.toFixed(1)}, p ${ge.pValue.toFixed(4)}`,
    );
  }
  net.destroy();
  cy.destroy();
}

const p = (x: number) => (x <= 1 / (1 + PERMS) ? `< ${(1 / PERMS).toFixed(4)}` : x.toFixed(4));
const md = [
  `<!-- generated by scripts/conservation.ts (${PERMS} randomisations per test); do not edit by hand -->`,
  '',
  `**Shared interactions across Arabidopsis, rice and maize (aba_core, one evidence layer at a time; ${PERMS.toLocaleString('en')} degree-preserving randomisations).** Observed: orthogroup pairs (two different orthogroups) with a within-species interaction in at least 2 species, or in all 3. Null: each species' orthogroup network rewired by edge swaps (keeps how many partner families each family has and the number of orthogroup pairs per species).`,
  '',
  '| Layer | Shared in | Observed | Expected | z | p |',
  '|---|---|---|---|---|---|',
  ...rows.map((r: any) => {
    const og = r.orthogroupNull;
    return `| ${r.layer} | ${r.minUnits === 3 ? 'all 3 species' : '≥ 2 species'} | ${og.observed} | ${og.expected.toFixed(1)} ± ${og.sd.toFixed(1)} | ${og.z.toFixed(1)} | ${p(og.pValue)} |`;
  }),
  '',
  (() => {
    const ge = (rows[0] as any).geneNull.pairsPerSpecies;
    return `A gene-level null (each species' gene network rewired, then collapsed) is not used: it spreads a family's edges over more partner families than the data has (co-expression, orthogroup pairs per species: observed ${ge.observed.join(' / ')}, randomised ${ge.randomMean.join(' / ')}), which inflates the expected overlap. Both results are in conservation.json.`;
  })(),
  '',
].join('\n');
writeFileSync('docs/figures/data/conservation.md', md);
writeFileSync('docs/figures/data/conservation.json', JSON.stringify({ permutations: PERMS, rows }, null, 1));
console.log(md);
