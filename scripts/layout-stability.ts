/**
 * Revision plan 3.5: how much does the picture change when a condition is applied?
 *
 * For each dataset / condition / layout: lay out the full network, apply the condition (hide inactive proteins),
 * lay out again (a) from scratch and (b) incrementally from the full-network positions (`incremental: true`), and
 * measure, for proteins shown in both views, the mean displacement relative to the RMS radius of the full layout:
 *   raw       what the reader sees (positions as drawn)
 *   aligned   after the best rotation, reflection and translation (Procrustes), i.e. change of shape only
 * plus the edge crossings of the condition view, so the cost of keeping positions is visible.
 *
 * Run: npx tsx scripts/layout-stability.ts [seeds=10]. Writes docs/figures/data/layout_stability.{md,json}.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from '../src/index';
import type { ContextOptions, LayoutOptions, NetworkData } from '../src/types';
import { fmt, meanSd, seedMathRandom } from './bench-utils';

cytoscape.use(fcose);
cytoscape.use(contextnet);

const SEEDS = Number(process.argv[2] ?? 10);
const JOBS: Array<{ dataset: string; condition: string; unmeasured?: 'keep' }> = [
  { dataset: 'aba_core', condition: 'ABA_Ath' },
  { dataset: 'aba_core', condition: 'ABA_Ath', unmeasured: 'keep' },
  { dataset: 'aba_core', condition: 'ABA_Osa_root_3h', unmeasured: 'keep' },
];
const LAYOUTS: Array<[string, LayoutOptions]> = [
  ['fCoSE', {}],
  ['anchored λ=0.3', { algorithm: 'anchored', anchored: { centres: 'fixed', strength: 0.3 } }],
];

type P = { x: number; y: number };
const rms = (ps: P[]) => {
  const cx = ps.reduce((s, p) => s + p.x, 0) / ps.length;
  const cy = ps.reduce((s, p) => s + p.y, 0) / ps.length;
  return Math.sqrt(ps.reduce((s, p) => s + (p.x - cx) ** 2 + (p.y - cy) ** 2, 0) / ps.length);
};
const meanDist = (a: P[], b: P[]) => a.reduce((s, p, i) => s + Math.hypot(p.x - b[i].x, p.y - b[i].y), 0) / a.length;

/** b moved onto a by the best rotation (with reflection allowed) and translation; returns the moved copy of b. */
function procrustes(a: P[], b: P[]): P[] {
  const n = a.length;
  const ca = { x: a.reduce((s, p) => s + p.x, 0) / n, y: a.reduce((s, p) => s + p.y, 0) / n };
  const cb = { x: b.reduce((s, p) => s + p.x, 0) / n, y: b.reduce((s, p) => s + p.y, 0) / n };
  const best = [1, -1].map((refl) => {
    // 2D: optimal angle from the cross-covariance of a and the (possibly reflected) b
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      const ax = a[i].x - ca.x;
      const ay = a[i].y - ca.y;
      const bx = (b[i].x - cb.x) * refl;
      const by = b[i].y - cb.y;
      sxx += ax * bx + ay * by;
      sxy += ay * bx - ax * by;
    }
    const t = Math.atan2(sxy, sxx);
    const c = Math.cos(t);
    const s = Math.sin(t);
    const moved = b.map((p) => {
      const bx = (p.x - cb.x) * refl;
      const by = p.y - cb.y;
      return { x: ca.x + c * bx - s * by, y: ca.y + s * bx + c * by };
    });
    return { moved, d: meanDist(a, moved) };
  });
  return (best[0].d <= best[1].d ? best[0] : best[1]).moved;
}

const rows: Array<Record<string, unknown>> = [];
for (const job of JOBS) {
  const data = JSON.parse(readFileSync(`datasets/${job.dataset}.json`, 'utf8')) as NetworkData;
  const ctx: ContextOptions = {
    condition: job.condition,
    threshold: 1,
    maxP: 0.05,
    keepLinkers: true,
    hideIsolated: true,
    ...(job.unmeasured ? { unmeasured: job.unmeasured } : {}),
  };
  for (const [name, layout] of LAYOUTS) {
    const res = {
      freshRaw: [] as number[],
      freshAligned: [] as number[],
      incRaw: [] as number[],
      incAligned: [] as number[],
      freshCross: [] as number[],
      incCross: [] as number[],
      shown: 0,
    };
    for (let seed = 1; seed <= SEEDS; seed++) {
      const opts = (s: number): LayoutOptions =>
        layout.algorithm === 'anchored' ? { ...layout, anchored: { ...layout.anchored, seed: s } } : layout;
      const cy = cytoscape({ headless: true, styleEnabled: true });
      const net = cy.contextnet({ data, compartmentMode: 'pie' });
      seedMathRandom(seed);
      await net.layout({ ...opts(seed), cache: false, fit: false, seed: null, tries: 1 });
      const full = new Map(cy.nodes('.protein').map((n) => [n.id(), { ...n.position() }]));
      const radius = rms([...full.values()]);
      net.contextualize(ctx);
      const ids = cy
        .nodes('.protein')
        .filter((n) => n.visible())
        .map((n) => n.id());
      res.shown = ids.length;
      const before = ids.map((id) => full.get(id)!);
      const measure = (raw: number[], aligned: number[], cross: number[]) => {
        const after = ids.map((id) => ({ ...cy.getElementById(id).position() }));
        raw.push(meanDist(before, after) / radius);
        aligned.push(meanDist(before, procrustes(before, after)) / radius);
        cross.push(net.metrics().edgeCrossings);
      };
      // (a) fresh layout of the condition view (a different seed, as a new session would get)
      seedMathRandom(1000 + seed);
      await net.layout({ ...opts(1000 + seed), cache: false, fit: false, seed: null, tries: 1 });
      measure(res.freshRaw, res.freshAligned, res.freshCross);
      // (b) incremental, from the full-network positions
      cy.batch(() => {
        for (const [id, p] of full) cy.getElementById(id).position({ ...p });
      });
      seedMathRandom(2000 + seed);
      await net.layout({ ...opts(2000 + seed), cache: false, fit: false, seed: null, tries: 1, incremental: true });
      measure(res.incRaw, res.incAligned, res.incCross);
      net.destroy();
      cy.destroy();
    }
    const row = {
      dataset: job.dataset,
      condition: job.condition + (job.unmeasured ? ' (unmeasured kept)' : ''),
      layout: name,
      shown: res.shown,
      freshRaw: meanSd(res.freshRaw),
      freshAligned: meanSd(res.freshAligned),
      incRaw: meanSd(res.incRaw),
      incAligned: meanSd(res.incAligned),
      freshCross: meanSd(res.freshCross),
      incCross: meanSd(res.incCross),
    };
    rows.push(row);
    console.log(
      row.dataset,
      row.condition,
      name,
      `fresh ${fmt(row.freshRaw, 2)} / ${fmt(row.freshAligned, 2)}, incremental ${fmt(row.incRaw, 2)} / ${fmt(row.incAligned, 2)}, crossings ${fmt(row.freshCross)} vs ${fmt(row.incCross)}`,
    );
  }
}

const md = [
  `<!-- generated by scripts/layout-stability.ts (${SEEDS} seeds per setting); do not edit by hand -->`,
  '',
  `**Layout stability when a condition is applied (pie mode, |log2FC| ≥ 1, p ≤ 0.05, linkers kept, isolated proteins hidden; mean ± SD of ${SEEDS} runs).** Displacement: mean distance a protein shown in both views moves, relative to the RMS radius of the full layout; raw = as drawn, aligned = after the best rotation, reflection and translation. Fresh = new layout of the condition view; incremental = \`layout({ incremental: true })\` from the full-network positions.`,
  '',
  '| Dataset | Condition | Layout | Proteins shown | Fresh: raw | Fresh: aligned | Incremental: raw | Incremental: aligned | Crossings fresh | Crossings incremental |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.dataset} | ${r.condition} | ${r.layout} | ${r.shown} | ${fmt(r.freshRaw as never, 2)} | ${fmt(r.freshAligned as never, 2)} | ${fmt(r.incRaw as never, 2)} | ${fmt(r.incAligned as never, 2)} | ${fmt(r.freshCross as never)} | ${fmt(r.incCross as never)} |`,
  ),
  '',
].join('\n');
writeFileSync('docs/figures/data/layout_stability.md', md);
writeFileSync('docs/figures/data/layout_stability.json', JSON.stringify({ seeds: SEEDS, rows }, null, 1));
console.log(md);
