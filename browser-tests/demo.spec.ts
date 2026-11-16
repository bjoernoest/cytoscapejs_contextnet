import { expect, test, type Page } from '@playwright/test';

/** Smoke test of the demo in a real browser: overlays, export and mode switching. */
type DemoWindow = { net: any; cy: any };

async function open(page: Page, dataset: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`/?data=${dataset}`);
  await page.waitForFunction(() => (window as unknown as DemoWindow).net && (window as unknown as DemoWindow).cy.nodes().length > 0);
  await page.waitForTimeout(1500); // initial layout
  return errors;
}

const parseOk = (page: Page, svg: string) =>
  page.evaluate((s) => {
    const doc = new DOMParser().parseFromString(s, 'image/svg+xml');
    return doc.querySelector('parsererror')?.textContent ?? null;
  }, svg);

test('flowering_time: territories and Bubble Sets appear in the SVG and PNG exports', async ({ page }) => {
  const errors = await open(page, 'flowering_time');
  await page.evaluate(() => {
    const { net } = window as unknown as DemoWindow;
    net.setBubbleBy('trait');
    net.setCompartmentHints({ style: 'territories', by: 'compartment' });
  });
  await page.waitForTimeout(500);

  const svg = await page.evaluate(() => (window as unknown as DemoWindow).net.exportSvg());
  expect(await parseOk(page, svg)).toBeNull();
  expect(svg).toContain('<image'); // territory map
  expect(svg).toMatch(/<path d="M[^"]+" fill="[^"]*" stroke="[^"]*" stroke-width/); // Bubble Sets region
  expect(svg).toContain('flowering time'); // legend
  expect(svg).toContain('Nucleus');

  // PNG: valid signature, real size, and the territory image is on a fine grid (sharp)
  const png = await page.evaluate(async () => {
    const blob: Blob = await (window as unknown as DemoWindow).net.exportPng({ scale: 1 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const bmp = await createImageBitmap(blob);
    const href = /<image[^>]*href="([^"]+)"/.exec((window as unknown as DemoWindow).net.exportSvg())![1];
    const tex = await createImageBitmap(await (await fetch(href)).blob());
    return { sig: Array.from(bytes.slice(0, 4)), w: bmp.width, h: bmp.height, territoryPixels: tex.width * tex.height };
  });
  expect(png.sig).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expect(png.w).toBeGreaterThan(300);
  expect(png.h).toBeGreaterThan(300);
  expect(png.territoryPixels).toBeGreaterThan(40_000);
  expect(errors).toEqual([]);
});

test('every compartment mode lays out and exports well-formed SVG', async ({ page }) => {
  const errors = await open(page, 'photorespiration');
  for (const mode of ['pie', 'clones', 'bubbles', 'orthogroups', 'orthogroup-nodes']) {
    const svg = await page.evaluate(async (m) => {
      const { net } = window as unknown as DemoWindow;
      net.clearContext();
      net.setCompartmentMode(m);
      await net.layout({ cache: false });
      return net.exportSvg();
    }, mode);
    expect(await parseOk(page, svg), mode).toBeNull();
    expect(svg.match(/<circle /g)?.length ?? 0, `${mode}: nodes drawn`).toBeGreaterThan(10);
    if (mode === 'clones' || mode === 'orthogroups') expect(svg, `${mode}: boxes`).toContain('<rect');
  }
  expect(errors).toEqual([]);
});

test('the Export buttons download an SVG and a PNG', async ({ page }) => {
  await open(page, 'aba_drought');
  const [svg] = await Promise.all([page.waitForEvent('download'), page.click('#exportSvg')]);
  expect(svg.suggestedFilename()).toBe('contextnet.svg');
  const [png] = await Promise.all([page.waitForEvent('download'), page.click('#exportPng')]);
  expect(png.suggestedFilename()).toBe('contextnet.png');
});

test('the selectors drive bubbles and hints independently', async ({ page }) => {
  const errors = await open(page, 'flowering_time');
  await page.selectOption('#bubbleBy', 'trait');
  await page.selectOption('#hints', 'territories');
  await page.selectOption('#hintsBy', 'compartment');
  expect(await page.evaluate(() => (window as unknown as DemoWindow).net.bubbleBy)).toBe('trait');
  await page.selectOption('#bubbleBy', 'compartment');
  await page.selectOption('#hintsBy', 'trait');
  expect(await page.evaluate(() => (window as unknown as DemoWindow).net.bubbleBy)).toBe('compartment');
  expect(errors).toEqual([]);
});
