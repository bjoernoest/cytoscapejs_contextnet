/**
 * Revision plan 3.2: does the layout group proteins on a label it never used?
 *
 * aba_core, pie mode. The anchored layout is anchored on compartments (DeepLoc shares) only; cohesion is measured on
 * `role`, which comes from gene families (the seed that brought the orthogroup in). Role and compartment are
 * associated (PP2C and bZIP are nuclear, channels sit in the plasma membrane), so two nulls are used:
 *   global      roles shuffled among all proteins: is there any grouping by role?
 *   stratified  roles shuffled within each primary compartment: is there grouping by role beyond what the
 *               primary compartment explains (from secondary compartments or from the interactions)?
 *   label set   roles shuffled within each full set of predicted compartments (e.g. cytosol + nucleus): what is
 *               left is grouping that the localisation input cannot explain, i.e. from the interactions.
 * Cohesion = mean distance between proteins with the same label / mean distance between proteins with different
 * labels (lower = tighter, 1 = no grouping).
 *
 * Run: npx tsx scripts/role-grouping.ts [seeds=10] [shuffles=1000]. Writes docs/figures/data/role_grouping.{md,json}.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from '../src/index';
import { rng } from '../src/stats';
import type { LayoutOptions, NetworkData } from '../src/types';
import { meanSd, fmt, seedMathRandom } from './bench-utils';

cytoscape.use(fcose);
cytoscape.use(contextnet);

const SEEDS = Number(process.argv[2] ?? 10);
const SHUFFLES = Number(process.argv[3] ?? 1000);
const data = JSON.parse(readFileSync('datasets/aba_core.json', 'utf8')) as NetworkData;

const ids = data.nodes.map((n) => n.id);
const roleOf = new Map(data.nodes.map((n) => [n.id, String(n.annotations!.role)]));
const primaryOf = new Map(
  data.nodes.map((n) => {
    const cs = (n.compartments ?? []) as Array<{ id: string; score?: number }>;
    const top = [...cs].sort((a, b) => (b.score ?? 1) - (a.score ?? 1))[0];
    return [n.id, top?.id ?? 'none'];
  }),
);
const codes = (labelOf: Map<string, string>) => {
  const index = new Map<string, number>();
  return Int32Array.from(ids, (id) => {
    const l = labelOf.get(id)!;
    if (!index.has(l)) index.set(l, index.size);
    return index.get(l)!;
  });
};
const roleCodes = codes(roleOf);
const setOf = new Map(
  data.nodes.map((n) => [
    n.id,
    ((n.compartments ?? []) as Array<{ id: string }>)
      .map((c) => c.id)
      .sort()
      .join('+') || 'none',
  ]),
);
const setCodes = codes(setOf);
const compCodes = codes(primaryOf);
const N = ids.length;

/** Cramér's V of two labelings. */
function cramersV(a: Int32Array, b: Int32Array): number {
  const ka = Math.max(...a) + 1;
  const kb = Math.max(...b) + 1;
  const t = Array.from({ length: ka }, () => new Float64Array(kb));
  for (let i = 0; i < N; i++) t[a[i]][b[i]]++;
  const ra = t.map((r) => r.reduce((x, y) => x + y, 0));
  const cb = Array.from({ length: kb }, (_, j) => t.reduce((x, r) => x + r[j], 0));
  let chi = 0;
  for (let i = 0; i < ka; i++)
    for (let j = 0; j < kb; j++) {
      const e = (ra[i] * cb[j]) / N;
      if (e > 0) chi += (t[i][j] - e) ** 2 / e;
    }
  return Math.sqrt(chi / N / (Math.min(ka, kb) - 1));
}

/** Cohesion of a labelling given the pairwise distances (upper triangle, row-major). */
function cohesion(dist: Float64Array, lab: Int32Array): number {
  let s = 0;
  let sn = 0;
  let d = 0;
  let dn = 0;
  let k = 0;
  for (let i = 0; i < N; i++) {
    const li = lab[i];
    for (let j = i + 1; j < N; j++, k++) {
      if (lab[j] === li) {
        s += dist[k];
        sn++;
      } else {
        d += dist[k];
        dn++;
      }
    }
  }
  return s / sn / (d / dn);
}

function shuffleInPlace(a: Int32Array, idx: number[], rand: () => number): void {
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = a[idx[i]];
    a[idx[i]] = a[idx[j]];
    a[idx[j]] = t;
  }
}

const strata = new Map<number, number[]>();
compCodes.forEach((c, i) => (strata.get(c) ?? strata.set(c, []).get(c)!).push(i));
const all = ids.map((_, i) => i);
const setStrata = new Map<number, number[]>();
setCodes.forEach((c, i) => (setStrata.get(c) ?? setStrata.set(c, []).get(c)!).push(i));

interface Run {
  role: number;
  compartment: number;
  globalNull: number;
  stratNull: number;
  pGlobal: number;
  pStrat: number;
  setNull: number;
  pSet: number;
}

async function runVariant(name: string, layout: LayoutOptions, seed: number): Promise<Run> {
  seedMathRandom(seed);
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data, compartmentMode: 'pie' });
  const opts: LayoutOptions = layout.algorithm === 'anchored' ? { ...layout, anchored: { ...layout.anchored, seed } } : layout;
  await net.layout({ ...opts, cache: false, fit: false, seed: null, tries: 1 });
  const pos = ids.map((id) => cy.getElementById(id).position());
  net.destroy();
  cy.destroy();
  const dist = new Float64Array((N * (N - 1)) / 2);
  let k = 0;
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) dist[k++] = Math.hypot(pos[i].x - pos[j].x, pos[i].y - pos[j].y);

  const role = cohesion(dist, roleCodes);
  const rand = rng(1000 + seed);
  const lab = Int32Array.from(roleCodes);
  let gSum = 0;
  let gLe = 0;
  let sSum = 0;
  let sLe = 0;
  let qSum = 0;
  let qLe = 0;
  for (let r = 0; r < SHUFFLES; r++) {
    lab.set(roleCodes);
    shuffleInPlace(lab, all, rand);
    const g = cohesion(dist, lab);
    gSum += g;
    if (g <= role) gLe++;
    lab.set(roleCodes);
    for (const idx of strata.values()) shuffleInPlace(lab, idx, rand);
    const st = cohesion(dist, lab);
    sSum += st;
    if (st <= role) sLe++;
    lab.set(roleCodes);
    for (const idx of setStrata.values()) shuffleInPlace(lab, idx, rand);
    const q = cohesion(dist, lab);
    qSum += q;
    if (q <= role) qLe++;
  }
  console.log(`${name} seed ${seed}: role ${role.toFixed(3)}`);
  return {
    role,
    compartment: cohesion(dist, compCodes),
    globalNull: gSum / SHUFFLES,
    stratNull: sSum / SHUFFLES,
    pGlobal: (1 + gLe) / (1 + SHUFFLES),
    pStrat: (1 + sLe) / (1 + SHUFFLES),
    setNull: qSum / SHUFFLES,
    pSet: (1 + qLe) / (1 + SHUFFLES),
  };
}

const variants: Array<[string, number | null, LayoutOptions]> = [
  ['fCoSE (compound boxes)', null, {}],
  ...[0, 0.3, 0.6].map(
    (lam) =>
      ['anchored, fixed', lam, { algorithm: 'anchored', anchored: { centres: 'fixed', strength: lam } }] as [string, number, LayoutOptions],
  ),
];

const rows: Array<Record<string, unknown>> = [];
for (const [name, lam, layout] of variants) {
  const runs: Run[] = [];
  for (let s = 1; s <= SEEDS; s++) runs.push(await runVariant(`${name} ${lam ?? ''}`, layout, s));
  const st = (f: (r: Run) => number) => meanSd(runs.map(f));
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  rows.push({
    layout: name,
    lambda: lam,
    role: st((r) => r.role),
    compartment: st((r) => r.compartment),
    globalNull: st((r) => r.globalNull),
    stratNull: st((r) => r.stratNull),
    pGlobalMedian: median(runs.map((r) => r.pGlobal)),
    pStratMedian: median(runs.map((r) => r.pStrat)),
    stratSignificant: runs.filter((r) => r.pStrat < 0.05).length,
    setNull: st((r) => r.setNull),
    pSetMedian: median(runs.map((r) => r.pSet)),
    setSignificant: runs.filter((r) => r.pSet < 0.05).length,
    runs: runs.length,
  });
}

const v = cramersV(roleCodes, compCodes);
const p = (x: number) => (x <= 1 / (1 + SHUFFLES) ? `< ${(1 / SHUFFLES).toFixed(3)}` : x.toFixed(3));
const md = [
  `<!-- generated by scripts/role-grouping.ts (${SEEDS} seeds per layout, ${SHUFFLES} shuffles per run); do not edit by hand -->`,
  '',
  `**Grouping on an independent label (aba_core, ${N} proteins, pie mode).** The anchored layout is anchored on compartments only; cohesion is measured on the family-derived \`role\` (${new Set(roleCodes).size} roles). Cohesion = mean same-label distance / mean different-label distance (lower = tighter). Role and primary compartment are associated (Cramér's V = ${v.toFixed(2)}), so two stratified nulls shuffle roles within each primary compartment and within each full set of predicted compartments (${new Set(setCodes).size} sets). Values are mean ± SD over ${SEEDS} layouts; p is the median over layouts, in brackets the number of layouts with p < 0.05.`,
  '',
  '| Layout | λ | Role cohesion | Global null | Primary-compartment null | Label-set null | p global | p primary (layouts < 0.05) | p label set (layouts < 0.05) | Compartment cohesion |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.layout} | ${r.lambda ?? '–'} | ${fmt(r.role as never, 3)} | ${fmt(r.globalNull as never, 3)} | ${fmt(r.stratNull as never, 3)} | ${fmt(r.setNull as never, 3)} | ${p(r.pGlobalMedian as number)} | ${p(r.pStratMedian as number)} (${r.stratSignificant} / ${r.runs}) | ${p(r.pSetMedian as number)} (${r.setSignificant} / ${r.runs}) | ${fmt(r.compartment as never, 3)} |`,
  ),
  '',
].join('\n');
writeFileSync('docs/figures/data/role_grouping.md', md);
writeFileSync(
  'docs/figures/data/role_grouping.json',
  JSON.stringify({ seeds: SEEDS, shuffles: SHUFFLES, cramersV: v, cramersVLabelSet: cramersV(roleCodes, setCodes), rows }, null, 1),
);
console.log(md);
