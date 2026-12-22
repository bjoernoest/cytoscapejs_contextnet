/**
 * Captures the images in README.md and docs/MANUAL.md: the demo page and ContextNet's own exportPng output on the
 * demo's synthetic network (110 proteins, three species, six compartments), so they show exactly what the package
 * draws. Run: `npm run manual:images` (needs `npx playwright install chromium`). Output: docs/images/ (committed).
 * Starts the demo's dev server itself; repeatable for the same package version (scripts/lib/capture.ts).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { anchored, captureJobs, withDemo, type Jobs } from './lib/capture';

const OUT = 'docs/images';
const PORT = 5193;
/** Optional filter: `npm run manual:images -- mode-` captures only images whose name starts with these. */
const ONLY = process.argv.slice(2);

const png = { scale: 2 };
/** Longer side of the network images in pixels (sharp at the 700-900 px they are shown at on GitHub). */
const S = 1400;
const context = { threshold: 1, keepLinkers: true, display: 'hide' };
const JOBS: Jobs = {
  '': {
    // section 4: compartment modes
    'mode-pie': { mode: 'pie', png, maxSize: S, webp: 0.9 },
    'mode-clones': { mode: 'clones', png, maxSize: S, webp: 0.9 },
    'mode-bubbles': { mode: 'bubbles', png, maxSize: S, webp: 0.9 },
    'mode-orthogroups': { mode: 'orthogroups', png, maxSize: S, webp: 0.9 },
    'mode-orthogroup-nodes': { mode: 'orthogroup-nodes', png, maxSize: S, webp: 0.9 },
    'hints-territories': {
      mode: 'pie',
      layout: anchored(0.3),
      hints: { style: 'territories', by: 'compartment' },
      png,
      maxSize: S,
      webp: 0.9,
    },
    // section 5: contextualisation
    'context-full': { mode: 'pie', png, maxSize: S, webp: 0.9 },
    'context-condition': { mode: 'pie', firstCondition: true, context, png, maxSize: S, webp: 0.9 },
    // section 6: layouts
    'layout-fcose': { mode: 'pie', png, maxSize: S, webp: 0.9 },
    'layout-anchored': { mode: 'pie', layout: anchored(0.3), png, maxSize: S, webp: 0.9 },
    // section 7: species comparison on orthogroup nodes
    'species-merged': { mode: 'orthogroup-nodes', edgeStyle: 'merged', layout: anchored(0.3), png, maxSize: S, webp: 0.9 },
    // section 8: annotation overlays
    'overlay-pathway': { mode: 'pie', layout: anchored(0.3), bubbles: 'pathway', png, maxSize: S, webp: 0.9 },
  },
};

mkdirSync(OUT, { recursive: true });
if (!ONLY.length || ONLY.some((p) => 'demo'.startsWith(p))) {
  // the demo page itself, for the README
  await withDemo(PORT, async (open) => {
    const page = await open('aba_core', 'cell');
    await page.waitForTimeout(2500); // initial layout
    writeFileSync(`${OUT}/demo.jpg`, await page.screenshot({ type: 'jpeg', quality: 90 }));
    console.log('captured demo');
    await page.close();
  });
}
await captureJobs(JOBS, OUT, PORT, ONLY);
