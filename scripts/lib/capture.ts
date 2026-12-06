/**
 * Shared harness for the capture scripts: starts the demo's dev server, opens a dataset in headless Chromium
 * (Playwright) and renders views with ContextNet's own exportPng. Used by capture-figures.ts and capture-manual.ts.
 * Layouts use a seeded Math.random (seed 42) and the anchored layout its own seed, so a capture is repeatable for
 * the same data and package version.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, type Page } from '@playwright/test';

export type View = {
  mode?: string;
  layout?: object;
  bubbles?: string;
  minSpecies?: number;
  hints?: object;
  context?: object;
  /** Use the first condition of the dataset when `context.condition` is not given. */
  firstCondition?: boolean;
  layers?: string[];
  edgeStyle?: 'split' | 'merged';
  /** Bubble Sets avoid set; default 'auto' as in the package. */
  avoid?: boolean | 'auto';
  /** exportPng options (default scale 2). */
  png?: { scale?: number; legend?: boolean; labels?: boolean; title?: string };
  /** Scale the exported image down so that its longer side is at most this many pixels. */
  maxSize?: number;
  /** Re-encode as WebP with this quality (0-1) instead of PNG; much smaller for the semi-transparent overlays. */
  webp?: number;
};

/** dataset ('' = the synthetic demo network) → view name → view */
export type Jobs = Record<string, Record<string, View>>;

export const anchored = (strength: number) => ({ algorithm: 'anchored', anchored: { centres: 'fixed', strength, seed: 1 } });

/** Runs `body` with the demo's dev server up and a Chromium instance; stops both afterwards. */
export async function withDemo(port: number, body: (open: (dataset: string) => Promise<Page>) => Promise<void>): Promise<void> {
  const server = spawn('npx', ['vite', '--config', 'vite.demo.config.ts', '--port', String(port), '--strictPort'], { stdio: 'ignore' });
  try {
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(`http://localhost:${port}`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (i > 60) throw new Error('dev server did not start');
      await new Promise((r) => setTimeout(r, 1000));
    }
    const browser = await chromium.launch();
    try {
      await body(async (dataset) => {
        const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
        // tsx/esbuild wraps named functions in __name(); evaluated code runs in the page, which lacks the helper
        await page.addInitScript(() => {
          (globalThis as any).__name = (f: unknown) => f;
        });
        await page.goto(`http://localhost:${port}/${dataset ? `?data=${dataset}` : ''}`);
        await page.waitForFunction(() => (window as any).net && (window as any).cy.nodes().length > 0);
        return page;
      });
    } finally {
      await browser.close();
    }
  } finally {
    server.kill();
  }
}

/** Renders one view on an open demo page and returns the image (PNG, or WebP with `view.webp`). */
export async function renderView(page: Page, view: View): Promise<Buffer> {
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
    const context = v.firstCondition ? { condition: net.conditions[0], ...(v.context ?? {}) } : v.context;
    if (context) net.contextualize(context);
    net.clearLayoutCache();
    await net.layout({ cache: false, ...(v.layout ?? {}) });
    if (v.bubbles) net.setBubbleBy(v.bubbles, { minSpecies: v.minSpecies ?? 1, avoid: v.avoid ?? 'auto' });
    if (v.hints) net.setCompartmentHints(v.hints);
    cy.fit(cy.elements().not('.ctx-hidden'), 30);
    await new Promise((r) => setTimeout(r, 1200));
    let blob: Blob = await net.exportPng({ scale: 2, ...(v.png ?? {}) });
    if (v.maxSize || v.webp) {
      const img = await createImageBitmap(blob);
      const k = v.maxSize ? Math.min(1, v.maxSize / Math.max(img.width, img.height)) : 1;
      const canvas = new OffscreenCanvas(Math.round(img.width * k), Math.round(img.height * k));
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff'; // WebP and downscaling: flatten onto white, as the export is shown
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      blob = await canvas.convertToBlob(v.webp ? { type: 'image/webp', quality: v.webp } : { type: 'image/png' });
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { png: btoa(bin) };
  }, view);
  return Buffer.from(png, 'base64');
}

/** Captures every job (optionally only names starting with one of `only`) into `outDir/<name>.png` (`.webp`). */
export async function captureJobs(jobs: Jobs, outDir: string, port: number, only: string[] = []): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  await withDemo(port, async (open) => {
    for (const [dataset, allViews] of Object.entries(jobs)) {
      const views = Object.entries(allViews).filter(([name]) => !only.length || only.some((p) => name.startsWith(p)));
      if (!views.length) continue;
      const page = await open(dataset);
      for (const [name, view] of views) {
        writeFileSync(`${outDir}/${name}.${view.webp ? 'webp' : 'png'}`, await renderView(page, view));
        console.log('captured', name);
      }
      await page.close();
    }
  });
}
