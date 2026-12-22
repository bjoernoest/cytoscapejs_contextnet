/**
 * Shared harness for the capture scripts: starts the demo's dev server, opens a dataset in headless Chromium
 * (Playwright) and renders views with ContextNet's own exportPng. Used by capture-figures.ts and capture-manual.ts.
 * Layouts use a seeded Math.random (seed 42) and the anchored layout its own seed, so a capture is repeatable for
 * the same data and package version.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, type Page } from '@playwright/test';
import { startDemoServer } from './demo-server';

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
  png?: { scale?: number; legend?: boolean; labels?: boolean; fontSize?: number; title?: string };
  /** Scale the exported image down so that its longer side is at most this many pixels. */
  maxSize?: number;
  /** Re-encode as WebP with this quality (0-1) instead of PNG; much smaller for the semi-transparent overlays. */
  webp?: number;
  /** Network data to load (`net.setData`) before this view, e.g. the dataset with an added annotation key. */
  data?: object;
  /** Lay out with these layers, then show `layers` on the same positions (so panels of one figure line up). */
  layoutLayers?: string[] | null;
  /** Keep only the captions of nodes with these labels. */
  labelOnly?: string[];
  /** Replace captions: label → new caption. */
  relabel?: Record<string, string>;
  /** Extra style for this image: selector → style properties (e.g. to emphasise identity edges). */
  style?: Record<string, Record<string, string | number>>;
  /** Ring the nodes whose centre lies inside the bubble of a group they do not belong to (as scripts/bubble-check.ts). */
  markIntruders?: boolean;
  /** Cytoscape selector of elements to leave out of the image. */
  hide?: string;
  /** A zoomed inset: a square of `size` model units around the node labelled `label` (inside `parent`, if given). */
  crop?: { label: string; parent?: string; size: number };
};

/** What a figure needs besides the image: the legend sections and the expression scale of the view. */
export type Sidecar = {
  legend: Array<{ title?: string; kind: string; entries: Array<{ color: string; label: string }> }>;
  scaleMax: number | null;
};

/** dataset ('' = the synthetic demo network; `name#suffix` opens `name` on a page of its own) → view name → view */
export type Jobs = Record<string, Record<string, View>>;

export const anchored = (strength: number) => ({ algorithm: 'anchored', anchored: { centres: 'fixed', strength, seed: 1 } });

/**
 * Runs `body` with the demo's dev server up and a Chromium instance; stops both afterwards. Pages open with
 * ContextNet's defaults (`view=plain`) unless a guided view of the demo is named.
 */
export async function withDemo(
  port: number,
  body: (open: (dataset: string, view?: string) => Promise<Page>) => Promise<void>,
): Promise<void> {
  const stopServer = await startDemoServer(port);
  try {
    const browser = await chromium.launch();
    try {
      await body(async (dataset, view = 'plain') => {
        const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
        // tsx/esbuild wraps named functions in __name(); evaluated code runs in the page, which lacks the helper
        await page.addInitScript(() => {
          (globalThis as any).__name = (f: unknown) => f;
        });
        await page.goto(`http://localhost:${port}/?data=${dataset || 'synthetic'}&view=${view}`);
        await page.waitForFunction(() => (window as any).net && (window as any).cy.nodes().length > 0);
        return page;
      });
    } finally {
      await browser.close();
    }
  } finally {
    await stopServer();
  }
}

/** Renders one view on an open demo page and returns the image (PNG, or WebP with `view.webp`) and its sidecar. */
export async function renderView(page: Page, view: View): Promise<{ image: Buffer; sidecar: Sidecar }> {
  const { png, sidecar } = await page.evaluate(async (v: View) => {
    const { net, cy } = window as any;
    let a = 42; // seeded Math.random (mulberry32) for the fCoSE start
    Math.random = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    if (v.data) net.setData(v.data);
    net.clearContext();
    net.setBubbleBy(null);
    net.setCompartmentHints(null);
    net.setEdgeLayers((v.layoutLayers !== undefined ? v.layoutLayers : v.layers) ?? null);
    net.setCompartmentMode(v.mode ?? 'pie');
    net.setEdgeView({ style: v.edgeStyle ?? 'split' });
    const context = v.firstCondition ? { condition: net.conditions[0], ...(v.context ?? {}) } : v.context;
    if (context) net.contextualize(context);
    net.clearLayoutCache();
    await net.layout({ cache: false, ...(v.layout ?? {}) });
    if (v.layoutLayers !== undefined) {
      const placed = new Map(cy.nodes().map((n: any) => [n.id(), { ...n.position() }]));
      net.setEdgeLayers(v.layers ?? null);
      cy.nodes().forEach((n: any) => {
        if (!n.isParent() && placed.has(n.id())) n.position(placed.get(n.id()));
      });
    }
    if (v.bubbles) net.setBubbleBy(v.bubbles, { minSpecies: v.minSpecies ?? 1, avoid: v.avoid ?? 'auto' });
    if (v.hints) net.setCompartmentHints(v.hints);
    cy.fit(cy.elements().not('.ctx-hidden'), 30);
    // style bypasses for this image only; removed again after the export
    const touched = cy.collection();
    const leaves = () => cy.nodes().filter((n: any) => !n.isParent() && n.style('display') !== 'none');
    if (v.labelOnly)
      touched.merge(
        leaves()
          .filter((n: any) => !v.labelOnly!.includes(n.data('label')))
          .style('text-opacity', 0),
      );
    if (v.relabel)
      leaves().forEach((n: any) => {
        const to = v.relabel![n.data('label')];
        if (to !== undefined) touched.merge(n.style('label', to));
      });
    for (const [sel, st] of Object.entries(v.style ?? {})) touched.merge(cy.elements(sel).style(st));
    let intruders: { nodes: number; shown: number } | undefined;
    if (v.markIntruders) {
      const meta = net.overlays.meta as Array<{ nodeIds: string[] }>;
      const paths = [...cy.container().querySelectorAll('svg path')] as SVGGeometryElement[];
      const shown = cy.nodes('.protein, .ogroup').filter((n: any) => n.visible());
      const inside = shown.filter((n: any) =>
        meta.some((m, i) => !m.nodeIds.includes(n.id()) && paths[i]?.isPointInFill(new DOMPoint(n.position().x, n.position().y))),
      );
      touched.merge(inside.style({ 'border-width': 5, 'border-color': '#111111', 'border-style': 'solid' }));
      intruders = { nodes: inside.length, shown: shown.length };
    }
    if (v.hide) touched.merge(cy.elements(v.hide).style('display', 'none'));
    await new Promise((r) => setTimeout(r, 1200));
    let blob: Blob;
    if (v.crop) {
      const c = v.crop;
      const at = leaves()
        .filter((n: any) => n.data('label') === c.label && (!c.parent || !n.data('parent') || String(n.data('parent')).includes(c.parent)))
        .first()
        .position();
      const scale = v.png?.scale ?? 2;
      const box = [at.x - c.size / 2, at.y - c.size / 2, c.size, c.size].join(' ');
      const svg = (net.exportSvg({ ...(v.png ?? {}), legend: false }) as string).replace(
        /viewBox="[^"]*" width="[^"]*" height="[^"]*"/,
        `viewBox="${box}" width="${c.size}" height="${c.size}"`,
      );
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      await img.decode();
      const canvas = new OffscreenCanvas(c.size * scale, c.size * scale);
      const g = canvas.getContext('2d')!;
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      blob = await canvas.convertToBlob({ type: 'image/png' });
    } else blob = await net.exportPng({ scale: 2, ...(v.png ?? {}) });
    const sidecar = { legend: net.overlays.exportScene().legend, scaleMax: net.getContext()?.scaleMax ?? null, intruders };
    touched.removeStyle();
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
    return { png: btoa(bin), sidecar };
  }, view);
  return { image: Buffer.from(png, 'base64'), sidecar };
}

/**
 * Captures every job (optionally only names starting with one of `only`) into `outDir/<name>.png` (`.webp`), with
 * `outDir/<name>.json` (the legend and the expression scale) when `sidecars` is set; the image then has no legend.
 */
export async function captureJobs(jobs: Jobs, outDir: string, port: number, only: string[] = [], sidecars = false): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  await withDemo(port, async (open) => {
    for (const [dataset, allViews] of Object.entries(jobs)) {
      const views = Object.entries(allViews).filter(([name]) => !only.length || only.some((p) => name.startsWith(p)));
      if (!views.length) continue;
      const page = await open(dataset.split('#')[0]);
      for (const [name, view] of views) {
        const { image, sidecar } = await renderView(page, sidecars ? { ...view, png: { legend: false, ...view.png } } : view);
        writeFileSync(`${outDir}/${name}.${view.webp ? 'webp' : 'png'}`, image);
        if (sidecars) writeFileSync(`${outDir}/${name}.json`, JSON.stringify(sidecar, null, 1));
        console.log('captured', name);
      }
      await page.close();
    }
  });
}
