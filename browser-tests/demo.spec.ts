import { expect, test, type Page } from '@playwright/test';

/** Smoke test of the demo in a real browser: overlays, export and mode switching. */
type DemoWindow = { net: any; cy: any };

async function open(page: Page, dataset: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`/?data=${dataset}&view=plain`);
  await page.waitForFunction(() => (window as unknown as DemoWindow).net && (window as unknown as DemoWindow).cy.nodes().length > 0);
  await page.waitForTimeout(1500); // initial layout
  // the sidebar sections start closed
  await page.evaluate(() => document.querySelectorAll('#controls details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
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

test('semantic zoom: orthogroups expand into proteins, export stays valid, collapse restores', async ({ page }) => {
  const errors = await open(page, 'flowering_time');
  const before = await page.evaluate(() => (window as unknown as DemoWindow).cy.nodes().length);
  const after = await page.evaluate(async () => {
    const { net, cy } = window as unknown as DemoWindow;
    const opened: string[] = net.expandAll({ maxMembers: 40 });
    await net.layout({ cache: false });
    return { opened: opened.length, members: cy.nodes('.member').length, boxes: cy.nodes('.og-open').length, svg: net.exportSvg() };
  });
  expect(after.opened).toBeGreaterThan(0);
  expect(after.members).toBeGreaterThan(1);
  expect(after.boxes).toBe(after.opened);
  expect(await parseOk(page, after.svg)).toBeNull();
  expect(after.svg).toContain('<rect'); // the boxes
  const collapsed = await page.evaluate(() => {
    const { net, cy } = window as unknown as DemoWindow;
    net.collapseAll();
    return cy.nodes().length;
  });
  expect(collapsed).toBe(before);
  expect(errors).toEqual([]);
});

test('search, tooltip, selection and the analysis buttons work in the browser', async ({ page }) => {
  const errors = await open(page, 'flowering_time');
  const label = await page.evaluate(() => (window as unknown as DemoWindow).cy.nodes('.ogroup')[0].data('label') as string);

  await page.fill('#search', label);
  await page.press('#search', 'Enter');
  await expect(page.locator('#selection')).toContainText(label);
  expect(await page.evaluate(() => (window as unknown as DemoWindow).cy.nodes(':selected').length)).toBe(1);

  // hover tooltip on the selected node (the view centres on it first)
  await page.waitForTimeout(600);
  const pos = await page.evaluate(() => {
    const { cy } = window as unknown as DemoWindow;
    const n = cy.nodes(':selected')[0];
    const p = n.renderedPosition();
    const box = document.getElementById('cy')!.getBoundingClientRect();
    return { x: box.left + p.x, y: box.top + p.y };
  });
  await page.mouse.move(pos.x - 40, pos.y - 40);
  await page.mouse.move(pos.x, pos.y, { steps: 4 });
  await expect(page.locator('#tip')).toBeVisible();
  await expect(page.locator('#tip')).toContainText(/Orthogroup|Protein/);

  await page.click('#describe');
  await expect(page.locator('#analysis')).toContainText('Protein interaction network in collapsed orthogroup view');
  await page.click('#conservation');
  await expect(page.locator('#analysis')).toContainText(/Pairs shared by 2\+ units|Needs at least two/);
  await page.selectOption('#enrichKey', 'compartment');
  await page.selectOption('#enrichSet', 'selection');
  await page.click('#enrich');
  await expect(page.locator('#analysis')).not.toBeEmpty();
  expect(errors).toEqual([]);
});

test('the canvas is keyboard operable and announces what is selected', async ({ page }) => {
  const errors = await open(page, 'flowering_time');
  const cyBox = page.locator('#cy');
  await expect(cyBox).toHaveAttribute('role', 'application');
  await expect(cyBox).toHaveAttribute('tabindex', '0');
  await cyBox.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[role=status][aria-live=polite]').first()).not.toBeEmpty();
  expect(await page.evaluate(() => (window as unknown as DemoWindow).cy.nodes(':selected').length)).toBe(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('d');
  await expect(page.locator('[role=status][aria-live=polite]').first()).toContainText('Protein interaction network');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as unknown as DemoWindow).cy.nodes(':selected').length)).toBe(0);
  expect(errors).toEqual([]);
});

test('the guided views reduce the network step by step and keep the controls in sync', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.locator('#caption')).toContainText('24 shared links');
  await expect(page.locator('#steps [aria-pressed=true]')).toHaveText('Place in the cell');

  await page.click('#steps [data-step=raw]');
  await expect(page.locator('#caption')).toContainText('352 proteins and 1,426 interactions');
  await expect(page.locator('#mode')).toHaveValue('pie');

  await page.click('#steps [data-step=shared]');
  await expect(page.locator('#caption')).toContainText('24 links are');
  await expect(page.locator('#edgeFilter')).toHaveValue('conserved');
  expect(page.url()).toContain('view=shared');

  await page.click('#steps [data-step=response]');
  await expect(page.locator('#caption')).toContainText('ABA_Ath');
  await expect(page.locator('#ctxOn')).toBeChecked();

  // changing a control by hand leaves the guided view
  await page.click('#controls summary:has-text("Interactions")');
  await page.selectOption('#edgeFilter', 'only:Osa');
  await expect(page.locator('#steps [aria-pressed=true]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('on a phone the network comes first and the controls open in a sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/');
  await expect(page.locator('#caption')).toContainText('shared links');
  await expect(page.locator('#controls')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect((await page.locator('#cy').boundingBox())!.width).toBeGreaterThan(380);
  await page.click('#openControls');
  await expect(page.locator('#dataset')).toBeVisible();
  await page.click('#closeControls');
  await expect(page.locator('#controls')).toBeHidden();
});
