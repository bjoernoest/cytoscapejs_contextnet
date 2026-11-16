/**
 * Captures Figures 2, 6, 7 and 8 with ContextNet's own exportPng in headless Chromium (Playwright).
 * Run: `npx tsx scripts/capture-figures.ts`, then `python3 docs/figures/render.py` tiles the images.
 * Starts the demo's dev server itself. Layouts use a seeded Math.random, so a capture is repeatable
 * for the same data and package version. Output: docs/figures/data/shots/ (not committed).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const PORT = 5192;
const OUT = 'docs/figures/data/shots';
mkdirSync(OUT, { recursive: true });

type View = { mode?: string; layout?: object; bubbles?: string; minSpecies?: number; hints?: object };
const anchored = { algorithm: 'anchored', anchored: { centres: 'fixed', strength: 0.3 } };
const territories = { style: 'territories', by: 'compartment' };
const JOBS: Record<string, Record<string, View>> = {
  photorespiration: {
    fig2_pie: { mode: 'pie' },
    fig2_clones: { mode: 'clones' },
    fig2_bubbles: { mode: 'bubbles' },
    fig7_fcose: { hints: territories },
    fig7_anchored: { layout: anchored, hints: territories },
  },
  aba_drought: {
    fig6_all: { layout: anchored, bubbles: 'process' },
    fig6_shared: { layout: anchored, bubbles: 'process', minSpecies: 2 },
  },
  flowering_time: {
    fig8: { mode: 'orthogroup-nodes', bubbles: 'trait', hints: territories },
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
  for (const [dataset, views] of Object.entries(JOBS)) {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    await page.goto(`http://localhost:${PORT}/?data=${dataset}`);
    await page.waitForFunction(() => (window as any).net && (window as any).cy.nodes().length > 0);
    for (const [name, view] of Object.entries(views)) {
      const { png, svg } = await page.evaluate(async (v: View) => {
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
        net.setCompartmentMode(v.mode ?? 'pie');
        net.clearLayoutCache();
        await net.layout({ cache: false, ...(v.layout ?? {}) });
        if (v.bubbles) net.setBubbleBy(v.bubbles, { minSpecies: v.minSpecies ?? 1 });
        if (v.hints) net.setCompartmentHints(v.hints);
        cy.fit(cy.elements().not('.ctx-hidden'), 30);
        await new Promise((r) => setTimeout(r, 800));
        const blob: Blob = await net.exportPng({ scale: 2 });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { png: btoa(bin), svg: net.exportSvg() as string };
      }, view);
      writeFileSync(`${OUT}/${name}.png`, Buffer.from(png, 'base64'));
      if (name === 'fig8') writeFileSync(`${OUT}/${name}.svg`, svg);
      console.log('captured', name);
    }
    await page.close();
  }
  await browser.close();
} finally {
  server.kill();
}
