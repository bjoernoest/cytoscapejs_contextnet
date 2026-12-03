/**
 * Revision plan 3.4: do the Bubble Sets enclose nodes that are not members of the group?
 *
 * Renders the overlays in headless Chromium (Playwright, the demo's dev server) and tests every shown node's centre
 * against every bubble path with SVGGeometryElement.isPointInFill, in model coordinates (as hitTest does).
 * For each dataset, overlay key, layout and with / without `avoid` (the Bubble Sets avoid set: the shown non-members):
 *   enclosed      non-member nodes inside a bubble, summed over bubbles, and as a share of the non-members
 *   foreign@k     share of shown nodes that lie inside at least one bubble of another group when the k largest groups
 *                 are shown together, for k = 1 .. all; the largest k with foreign@k <= 5 % is reported
 *
 * Run: npx tsx scripts/bubble-check.ts [seeds=3]. Writes docs/figures/data/bubble_check.{md,json}.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const PORT = 5193;
const SEEDS = Number(process.argv[2] ?? 3);
const LIMIT = 0.05;
const anchored = { algorithm: 'anchored', anchored: { centres: 'fixed', strength: 0.3 } };
const JOBS: Array<{ dataset: string; key: string; mode: string }> = [
  { dataset: 'aba_core', key: 'role', mode: 'pie' },
  { dataset: 'aba_drought', key: 'process', mode: 'pie' },
  { dataset: 'photorespiration', key: 'role', mode: 'pie' },
];
const LAYOUTS: Array<[string, object]> = [
  ['fCoSE', {}],
  ['anchored λ=0.3', anchored],
];

interface PathResult {
  value: string;
  members: number;
  nonMembers: number;
  enclosed: number;
  enclosedIds: string[];
}

const server = spawn('npx', ['vite', '--config', 'vite.demo.config.ts', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const rows: Array<Record<string, unknown>> = [];
try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`http://localhost:${PORT}`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (i > 60) throw new Error('dev server did not start');
    await new Promise((r) => setTimeout(r, 1000));
  }
  const browser = await chromium.launch();
  for (const job of JOBS) {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    await page.goto(`http://localhost:${PORT}/?data=${job.dataset}`);
    await page.waitForFunction(() => (window as any).net && (window as any).cy.nodes().length > 0);
    for (const [layoutName, layout] of LAYOUTS) {
      for (const avoid of [false, true]) {
        for (let seed = 1; seed <= SEEDS; seed++) {
          const res = await page.evaluate(
            async ({ job, layout, avoid, seed }) => {
              const { net, cy } = window as any;
              let a = seed;
              Math.random = () => {
                a = (a + 0x6d2b79f5) >>> 0;
                let t = a;
                t = Math.imul(t ^ (t >>> 15), t | 1);
                t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
              };
              net.clearContext();
              net.setBubbleBy(null);
              net.setCompartmentHints(null);
              net.setCompartmentMode(job.mode);
              net.clearLayoutCache();
              const l = layout as any;
              await net.layout({ cache: false, fit: true, ...l, ...(l.anchored ? { anchored: { ...l.anchored, seed } } : {}) });
              const t0 = performance.now();
              net.setBubbleBy(job.key, { avoid });
              await new Promise((r) => setTimeout(r, 600)); // the bubble layer renders on the next frames
              const drawMs = performance.now() - t0 - 600;
              const meta = net.bubbleMeta as Array<{ value: string; nodeIds: string[] }>;
              const paths = [...cy.container().querySelectorAll('svg path')] as SVGGeometryElement[];
              if (paths.length !== meta.length) return { error: `${paths.length} paths for ${meta.length} groups` };
              const shown = cy.nodes('.protein, .ogroup').filter((n: any) => n.visible());
              const pos = shown.map((n: any) => ({ id: n.id(), ...n.position() }));
              const out = meta.map((m, i) => {
                const ids = new Set(m.nodeIds);
                const enclosedIds = pos
                  .filter((p: any) => !ids.has(p.id) && paths[i].isPointInFill(new DOMPoint(p.x, p.y)))
                  .map((p: any) => p.id);
                return {
                  value: m.value,
                  members: m.nodeIds.length,
                  nonMembers: pos.length - m.nodeIds.length,
                  enclosed: enclosedIds.length,
                  enclosedIds,
                };
              });
              return { shown: pos.length, ids: pos.map((p: any) => p.id), drawMs, paths: out };
            },
            { job, layout, avoid, seed },
          );
          if ('error' in res) {
            console.warn(job.dataset, layoutName, avoid, seed, res.error);
            continue;
          }
          const paths = res.paths as PathResult[];
          const byId = new Map(paths.map((p) => [p.value, p]));
          // foreign coverage for the k largest groups
          const order = [...paths].sort((x, y) => y.members - x.members);
          const foreign: number[] = [];
          for (let k = 1; k <= order.length; k++) {
            const covered = new Set<string>();
            for (const p of order.slice(0, k)) for (const id of byId.get(p.value)!.enclosedIds) covered.add(id);
            foreign.push(covered.size / res.shown);
          }
          let maxK = 0;
          for (let k = 1; k <= foreign.length; k++) if (foreign[k - 1] <= LIMIT) maxK = k;
          const enclosed = paths.reduce((s, p) => s + p.enclosed, 0);
          const nonMembers = paths.reduce((s, p) => s + p.nonMembers, 0);
          const row = {
            dataset: job.dataset,
            key: job.key,
            layout: layoutName,
            avoid,
            seed,
            shown: res.shown,
            groups: paths.length,
            enclosed,
            enclosedShare: nonMembers ? enclosed / nonMembers : 0,
            bubblesWithIntruders: paths.filter((p) => p.enclosed > 0).length,
            foreignAll: foreign[foreign.length - 1] ?? 0,
            maxGroupsWithin5pct: maxK,
            drawMs: res.drawMs,
            foreign,
          };
          rows.push(row);
          console.log(
            job.dataset,
            job.key,
            layoutName,
            avoid ? 'avoid' : 'plain',
            seed,
            `groups ${row.groups}, enclosed ${enclosed} (${(100 * row.enclosedShare).toFixed(1)} %), foreign(all) ${(100 * row.foreignAll).toFixed(1)} %, max k ${maxK}, ${Math.round(res.drawMs)} ms`,
          );
        }
      }
    }
    await page.close();
  }
  await browser.close();
} finally {
  server.kill();
}

// aggregate over seeds
const groups = new Map<string, Array<(typeof rows)[number]>>();
for (const r of rows) {
  const k = `${r.dataset}|${r.key}|${r.layout}|${r.avoid}`;
  (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const md = [
  `<!-- generated by scripts/bubble-check.ts (${SEEDS} layouts per setting); do not edit by hand -->`,
  '',
  `**Bubble Sets and non-members (headless Chromium, mean of ${SEEDS} layouts).** Enclosed: non-member node centres inside a group's bubble, as a share of all (bubble, non-member) pairs. Bubbles with intruders: bubbles that enclose at least one non-member. Foreign coverage: share of shown nodes inside at least one bubble of another group when all groups are shown. Max groups: the largest number of the biggest groups that can be shown together with at most ${LIMIT * 100} % of nodes inside a foreign bubble. "avoid" passes the shown non-members to Bubble Sets as nodes to route around.`,
  '',
  '| Dataset | Overlay | Layout | Avoid | Groups | Enclosed | Bubbles with intruders | Foreign coverage | Max groups (≤ 5 %) | Draw time (ms) |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...[...groups.values()].map((rs) => {
    const r = rs[0];
    return `| ${r.dataset} | ${r.key} | ${r.layout} | ${r.avoid ? 'yes' : 'no'} | ${r.groups} | ${(100 * mean(rs.map((x) => x.enclosedShare as number))).toFixed(1)} % | ${mean(rs.map((x) => x.bubblesWithIntruders as number)).toFixed(1)} | ${(100 * mean(rs.map((x) => x.foreignAll as number))).toFixed(1)} % | ${mean(rs.map((x) => x.maxGroupsWithin5pct as number)).toFixed(1)} | ${Math.round(mean(rs.map((x) => x.drawMs as number)))} |`;
  }),
  '',
].join('\n');
writeFileSync('docs/figures/data/bubble_check.md', md);
writeFileSync('docs/figures/data/bubble_check.json', JSON.stringify({ seeds: SEEDS, limit: LIMIT, rows }, null, 1));
console.log(md);
