/**
 * Captures the network figures with ContextNet's own exportPng in headless Chromium (Playwright, the demo page), so
 * every panel is what the package draws: real pies, Bubble Sets and territories. docs/figures/compose.py tiles and
 * letters the panels. Run: `npx tsx scripts/capture-figures.ts`, then `python3 docs/figures/compose.py` in docs/figures.
 * Starts the demo's dev server itself; repeatable for the same data and package version (scripts/lib/capture.ts).
 * Output: docs/figures/data/shots/ (not committed). The manual's images come from scripts/capture-manual.ts.
 */
import { anchored, captureJobs, type Jobs } from './lib/capture';

/** Optional filter: `npx tsx scripts/capture-figures.ts fig5 fig8` captures only panels whose name starts with these. */
const ONLY = process.argv.slice(2);

const territories = { style: 'territories', by: 'compartment' };
const aba = { threshold: 1, maxP: 0.05, keepLinkers: true, hideIsolated: true, display: 'hide' };
const JOBS: Jobs = {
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

await captureJobs(JOBS, 'docs/figures/data/shots', 5192, ONLY);
