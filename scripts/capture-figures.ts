/**
 * Captures the network figures with ContextNet's own exportPng in headless Chromium (Playwright, the demo page), so
 * every panel is what the package draws: real pies, Bubble Sets and territories. docs/figures/compose.py tiles and
 * letters the panels. Run: `npx tsx scripts/capture-figures.ts`, then `python3 docs/figures/compose.py` in docs/figures.
 * Starts the demo's dev server itself. Layouts use a seeded Math.random (seed 42) and the anchored layout its own seed,
 * so a capture is repeatable for the same data and package version. Output: docs/figures/data/shots/ (not committed).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const PORT = 5192;
/** Optional filter: `npx tsx scripts/capture-figures.ts fig5 fig8` captures only panels whose name starts with these. */
const ONLY = process.argv.slice(2);
const OUT = 'docs/figures/data/shots';
mkdirSync(OUT, { recursive: true });

type View = {
  mode?: string;
  layout?: object;
  bubbles?: string;
  minSpecies?: number;
  hints?: object;
  context?: object;
  layers?: string[];
  edgeStyle?: 'split' | 'merged';
  /** Bubble Sets avoid set; default 'auto' as in the package. */
  avoid?: boolean | 'auto';
};
const anchored = (strength: number) => ({ algorithm: 'anchored', anchored: { centres: 'fixed', strength, seed: 1 } });
const territories = { style: 'territories', by: 'compartment' };
const aba = { threshold: 1, maxP: 0.05, keepLinkers: true, hideIsolated: true, display: 'hide' };
const JOBS: Record<string, Record<string, View>> = {
  photo_core: {
    fig2_pie: { mode: 'pie' },
    fig2_clones: { mode: 'clones' },
    fig2_bubbles: { mode: 'bubbles' },
    fig4_fcose: { mode: 'pie' },
    fig4_l0: { mode: 'pie', layout: anchored(0) },
    fig4_l03: { mode: 'pie', layout: anchored(0.3) },
    fig4_l06: { mode: 'pie', layout: anchored(0.6) },
    fig7_fcose: { mode: 'pie', hints: territories },
    fig7_anchored: { mode: 'pie', layout: anchored(0.3), hints: territories },
  },
  aba_core: {
    fig3_ath: { mode: 'pie', context: { condition: 'ABA_Ath', ...aba }, bubbles: 'role' },
    fig3_osa: { mode: 'pie', context: { condition: 'ABA_Osa_root_3h', ...aba }, bubbles: 'role' },
    fig5_coex: { mode: 'orthogroup-nodes', layers: ['coexpression'], edgeStyle: 'merged', layout: anchored(0.3) },
    fig5_string: { mode: 'orthogroup-nodes', layers: ['string'], edgeStyle: 'merged', layout: anchored(0.3) },
    fig6_all: { mode: 'pie', layout: anchored(0.3), bubbles: 'go_bp_exp', avoid: false },
    fig6_shared: { mode: 'pie', layout: anchored(0.3), bubbles: 'go_bp_exp', minSpecies: 2, avoid: false },
  },
  flowering_time: {
    fig8_gwas: { mode: 'orthogroup-nodes', bubbles: 'trait', hints: territories },
    fig8_curated: { mode: 'orthogroup-nodes', bubbles: 'trait_curated', hints: territories },
  },
};

const server = spawn('npx', ['vite', '--config', 'vite.demo.config.ts', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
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
  for (const [dataset, allViews] of Object.entries(JOBS)) {
    const views = Object.fromEntries(Object.entries(allViews).filter(([name]) => !ONLY.length || ONLY.some((p) => name.startsWith(p))));
    if (!Object.keys(views).length) continue;
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    // tsx/esbuild wraps named functions in __name(); evaluated code runs in the page, which lacks the helper
    await page.addInitScript(() => {
      (globalThis as any).__name = (f: unknown) => f;
    });
    await page.goto(`http://localhost:${PORT}/?data=${dataset}`);
    await page.waitForFunction(() => (window as any).net && (window as any).cy.nodes().length > 0);
    for (const [name, view] of Object.entries(views)) {
      const { png } = await page.evaluate(async (v: View) => {
        const { net, cy } = window as any;
        let a = 42; // seeded Math.random (mulberry32) for the fCoSE start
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
        net.setEdgeLayers(v.layers ?? null);
        net.setCompartmentMode(v.mode ?? 'pie');
        net.setEdgeView({ style: v.edgeStyle ?? 'split' });
        if (v.context) net.contextualize(v.context);
        net.clearLayoutCache();
        await net.layout({ cache: false, ...(v.layout ?? {}) });
        if (v.bubbles) net.setBubbleBy(v.bubbles, { minSpecies: v.minSpecies ?? 1, avoid: v.avoid ?? 'auto' });
        if (v.hints) net.setCompartmentHints(v.hints);
        cy.fit(cy.elements().not('.ctx-hidden'), 30);
        await new Promise((r) => setTimeout(r, 1200));
        const blob: Blob = await net.exportPng({ scale: 2 });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { png: btoa(bin) };
      }, view);
      writeFileSync(`${OUT}/${name}.png`, Buffer.from(png, 'base64'));
      console.log('captured', name);
    }
    await page.close();
  }
  await browser.close();
} finally {
  server.kill();
}
