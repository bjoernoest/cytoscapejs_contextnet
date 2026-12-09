/**
 * Captures the network figures with ContextNet's own exportPng in headless Chromium (Playwright, the demo page), so
 * every panel is what the package draws: real pies, Bubble Sets and territories. docs/figures/compose.py tiles and
 * letters the panels and draws their legends from the sidecar files. Run: `npx tsx scripts/capture-figures.ts`, then
 * `python3 compose.py` in docs/figures. Starts the demo's dev server itself; repeatable for the same data and package
 * version (scripts/lib/capture.ts). Output: docs/figures/data/shots/<panel>.png and .json (not committed).
 * Panel names start with their figure number. The manual's images come from scripts/capture-manual.ts.
 */
import { readFileSync } from 'node:fs';
import { anchored, captureJobs, type Jobs, type View } from './lib/capture';
import type { NetworkData } from '../src/types';

/** Optional filter: `npx tsx scripts/capture-figures.ts fig4 fig8` captures only panels whose name starts with these. */
const ONLY = process.argv.slice(2);

const load = (name: string): NetworkData => JSON.parse(readFileSync(`datasets/${name}.json`, 'utf8'));

/** The dataset with one more annotation key, `key`, set from the value of `from` and named per species. */
function bySpecies(data: NetworkData, key: string, from: string, names: Record<string, string>): NetworkData {
  return {
    ...data,
    nodes: data.nodes.map((n) => {
      const v = n.annotations?.[from];
      return v && n.species && names[n.species] ? { ...n, annotations: { ...n.annotations, [key]: names[n.species] } } : n;
    }),
  };
}

// Figure 3: captions only for the named members of the four core families
const CORE_ROLES = new Set(['ABA receptor', 'PP2C phosphatase', 'SnRK2 kinase', 'bZIP transcription factor']);
const coreLabels = load('aba_core')
  .nodes.filter((n) => CORE_ROLES.has(String(n.annotations?.role)) && !/^(Os\d|Zm\d|AT\dG|F\d)/.test(n.label ?? ''))
  .map((n) => n.label!);

// Figure 7: the five largest experimental GO terms, so that what routing changes can be seen
const GO_TOP = new Set([
  'response to water deprivation',
  'abscisic acid-activated signaling pathway',
  'response to salt stress',
  'response to abscisic acid',
  'response to osmotic stress',
]);
const abaCore = load('aba_core');
const goTop: NetworkData = {
  ...abaCore,
  nodes: abaCore.nodes.map((n) => {
    const v = n.annotations?.go_bp_exp;
    const top = (Array.isArray(v) ? v : v ? [v] : []).filter((t) => GO_TOP.has(String(t)));
    return top.length ? { ...n, annotations: { ...n.annotations, go_top: top } } : n;
  }),
};

const goCrop: View = { labelOnly: [], markIntruders: true, crop: { label: 'ABF3', size: 650 }, png: { scale: 3 } };

// Figure 8: one trait bubble per species, so orthogroups with evidence in both lie where the bubbles overlap
let flowering = load('flowering_time');
flowering = bySpecies(flowering, 'trait_split', 'trait', { Ath: 'A. thaliana: GWAS hit', Osa: 'O. sativa: curated' });
flowering = bySpecies(flowering, 'curated_split', 'trait_curated', { Ath: 'A. thaliana: FLOR-ID', Osa: 'O. sativa: funRiceGenes' });

const territories = { style: 'territories', by: 'compartment' };
const aba = { threshold: 1, maxP: 0.05, keepLinkers: true, hideIsolated: true, display: 'hide' };
const overview = { png: { fontSize: 26 }, labelOnly: [] as string[] }; // box captions only
// Figure 2: the catalases (peroxisome and cytosol) in each representation, around CAT2 (in bubbles around CATB, where the
// two outlines overlap); identity edges emphasised
const catalases = ['CAT1', 'CAT2', 'CAT3', 'CATA', 'CATB'];
const identity = { 'edge.identity': { width: 4, opacity: 1 } };
const inset = {
  crop: { label: 'CAT2', parent: 'peroxisome', size: 300 },
  labelOnly: catalases,
  style: identity,
  png: { fontSize: 18, scale: 4 },
};
const ogLabels = {
  'ABI1/ABI2/HAB1…': 'PP2C A',
  'PYR1/PYL1/PYL2…': 'PYR/PYL',
  'SnRK2.2/SnRK2.3/OST1': 'SnRK2',
  'ABF2/ABF3/ABF4': 'ABF',
  'RBOHF/RBOHD': 'RBOH',
};
// Figure 6: longer edges than the default (75) so that the large orthogroup nodes and their captions do not overlap
const ogLayout = { algorithm: 'anchored', anchored: { centres: 'fixed', strength: 0.3, seed: 1, idealEdgeLength: 170 } };
const og: View = {
  mode: 'orthogroup-nodes',
  edgeStyle: 'merged',
  layout: ogLayout,
  layoutLayers: ['coexpression', 'string'],
  relabel: ogLabels,
  png: { fontSize: 22 },
};

const JOBS: Jobs = {
  photo_core: {
    fig2_pie: { mode: 'pie', ...overview },
    fig2_clones: { mode: 'clones', ...overview, style: identity },
    fig2_bubbles: { mode: 'bubbles', ...overview },
    fig2_pie_inset: { mode: 'pie', ...inset },
    fig2_clones_inset: { mode: 'clones', ...inset },
    fig2_bubbles_inset: { mode: 'bubbles', ...inset, crop: { label: 'CATB', size: 300 } },
    fig4_fcose: { mode: 'pie', hints: territories, ...overview },
    fig4_l0: { mode: 'pie', layout: anchored(0), hints: territories, ...overview },
    fig4_l03: { mode: 'pie', layout: anchored(0.3), hints: territories, ...overview },
    fig4_l06: { mode: 'pie', layout: anchored(0.6), hints: territories, ...overview },
  },
  aba_core: {
    fig3_ath: { mode: 'pie', context: { condition: 'ABA_Ath', ...aba }, labelOnly: coreLabels, png: { fontSize: 20 } },
    fig3_osa: { mode: 'pie', context: { condition: 'ABA_Osa_root_3h', ...aba }, labelOnly: coreLabels, png: { fontSize: 20 } },
    fig6_coex: { ...og, layers: ['coexpression'] },
    fig6_string: { ...og, layers: ['string'] },
    fig6_conserved: { ...og, layers: ['coexpression'], hide: 'edge[category != "conserved"]' },
  },
  'aba_core#go': {
    fig7_plain: { mode: 'pie', data: goTop, layout: anchored(0.3), bubbles: 'go_top', avoid: false, ...goCrop },
    fig7_avoid: { mode: 'pie', data: goTop, layout: anchored(0.3), bubbles: 'go_top', avoid: true, ...goCrop },
  },
  'flowering_time#split': {
    fig8_gwas: { mode: 'orthogroup-nodes', data: flowering, bubbles: 'trait_split', hints: territories, ...overview },
    fig8_curated: { mode: 'orthogroup-nodes', data: flowering, bubbles: 'curated_split', hints: territories, ...overview },
  },
};

await captureJobs(JOBS, 'docs/figures/data/shots', 5192, ONLY, true);
