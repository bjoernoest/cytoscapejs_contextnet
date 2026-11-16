/// <reference types="vite/client" />
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import bubbleSets from 'cytoscape-bubblesets';
import contextnet from '../src/index';
import type { CompartmentMode, EdgeFilter, ContextDirection, ContextDisplay, LayoutOptions, NetworkData } from '../src/types';
import { makeDemoData } from './data';

cytoscape.use(fcose);
cytoscape.use(bubbleSets);
cytoscape.use(contextnet);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const cy = cytoscape({
  container: $('cy'),
  wheelSensitivity: 0.25,
  minZoom: 0.1,
  maxZoom: 4,
});

// `?data=<name>` loads datasets/<name>.json (e.g. ?data=flowering_time, ?data=aba_drought); default: synthetic demo data.
const datasetLoaders = import.meta.glob('../datasets/*.json', { import: 'default' }) as Record<string, () => Promise<NetworkData>>;
const wanted = new URLSearchParams(location.search).get('data');
const loader = wanted ? datasetLoaders[`../datasets/${wanted}.json`] : undefined;
if (wanted && !loader) console.warn(`[demo] unknown dataset "${wanted}"; available: ${Object.keys(datasetLoaders).join(', ')}`);
const net = cy.contextnet({ data: loader ? await loader() : makeDemoData(), compartmentMode: loader ? 'orthogroup-nodes' : 'pie' });

// ---- controls -------------------------------------------------------------
const cond = $<HTMLSelectElement>('cond');
net.conditions.forEach((c) => cond.add(new Option(c, c)));

const bubbleBy = $<HTMLSelectElement>('bubbleBy');
// 'compartment' (localisation) and every annotation key can drive the bubbles and, independently, the background hints
const keyLabel = (k: string) => (k === 'compartment' ? 'compartment (localisation)' : k);
net.overlayKeys.forEach((k) => bubbleBy.add(new Option(keyLabel(k), k)));
const hintsBy = $<HTMLSelectElement>('hintsBy');
net.overlayKeys.forEach((k) => hintsBy.add(new Option(keyLabel(k), k)));

const feat = $<HTMLSelectElement>('feat');
net.annotationKeys.filter((k) => k !== 'trait').forEach((k) => feat.add(new Option(k, k)));

function layoutOptions(): LayoutOptions {
  const algo = $<HTMLSelectElement>('algo').value;
  if (algo === 'fcose') return {};
  return {
    algorithm: 'anchored',
    anchored: {
      centres: algo as 'emergent' | 'fixed',
      strength: Number($<HTMLInputElement>('lam').value),
      features: [{ key: 'compartments' }, ...(feat.value ? [{ key: feat.value, weight: 0.7 }] : [])],
    },
  };
}

function renderLegend(): void {
  const row = (color: string, label: string) => `<div><span class="sw" style="background:${color}"></span>${label}</div>`;
  const collapsed = net.compartmentMode === 'orthogroup-nodes';
  const parts = collapsed ? [] : net.compartments.map((c) => row(c.color, c.label));
  const merged = collapsed && $<HTMLSelectElement>('edgeStyle').value === 'merged';
  if (collapsed) parts.push('<div>Node = orthogroup (pie = species)</div>');
  if (merged) {
    parts.push(
      row('#2a9d8f', 'conserved (all testable units)'),
      row('#e9a23b', 'partial'),
      ...net.units.map((u) => row(u.color, `${u.label} only (dashed)`)),
      row('#9aa0a6', 'untestable (dotted)'),
      row('#7a7f85', 'cross-species only'),
    );
  } else if (collapsed) parts.push('<div>Edge colour = species</div>');
  if (net.species.length) {
    parts.push('<hr/>', ...net.species.map((s) => row(s.color, `<i>${s.label}</i>${collapsed ? '' : ' (halo)'}`)));
  }
  const key = net.bubbleBy;
  if (key) {
    const min = $<HTMLInputElement>('crossSpecies').checked ? 2 : 1;
    parts.push(
      '<hr/>',
      ...net
        .getAnnotationGroups()
        .filter((g) => g.species.length >= min)
        .map((g) => row(g.color, `${g.value} (${g.proteins.length}, ${g.species.length} sp.)`)),
    );
  }
  $('legend').innerHTML = parts.join('');
}

function renderStats(): void {
  const ctx = net.getContext();
  const protein = cy.nodes('.protein, .ogroup').length;
  const m = net.metrics();
  const ea =
    net.compartmentMode === 'orthogroup-nodes' && $<HTMLSelectElement>('edgeStyle').value === 'merged'
      ? (() => {
          const a = net.edgeAnalysis();
          return `\npairs ${a.pairs}: conserved ${a.conserved}, partial ${a.partial}, specific ${a.specific}, untestable ${a.untestable}`;
        })()
      : '';
  $('stats').textContent =
    (ctx
      ? [
          `proteins     ${ctx.stats.totalNodes}`,
          `active       ${ctx.stats.activeNodes}`,
          `linkers      ${ctx.stats.linkerNodes}`,
          `visible      ${ctx.stats.visibleNodes}`,
          `edges        ${ctx.stats.visibleEdges} / ${ctx.stats.totalEdges}`,
          `cy nodes     ${protein}`,
          `crossings    ${m.edgeCrossings}`,
          `max/compart. ${m.maxNodesPerCompartment}`,
        ].join('\n')
      : `no context\ncy protein nodes ${protein}\ncrossings    ${m.edgeCrossings}\nmax/compart. ${m.maxNodesPerCompartment}`) + ea;
}

function applyContext(): void {
  if (!$<HTMLInputElement>('ctxOn').checked) {
    net.clearContext();
  } else {
    net.contextualize({
      condition: cond.value,
      threshold: Number($<HTMLInputElement>('thr').value),
      direction: $<HTMLSelectElement>('dir').value as ContextDirection,
      keepLinkers: $<HTMLInputElement>('linkers').checked,
      hideIsolated: $<HTMLInputElement>('isolated').checked,
      display: $<HTMLSelectElement>('display').value as ContextDisplay,
    });
  }
  renderStats();
}

async function relayout(): Promise<void> {
  await net.layout(layoutOptions());
  renderStats();
  renderLegend();
}

async function refresh(): Promise<void> {
  applyContext();
  await relayout();
}

$('mode').addEventListener('change', async (e) => {
  net.setCompartmentMode((e.target as HTMLSelectElement).value as CompartmentMode);
  await refresh();
});
const applyBubbles = () => {
  net.setBubbleBy(bubbleBy.value || null, { minSpecies: $<HTMLInputElement>('crossSpecies').checked ? 2 : 1 });
  renderLegend();
};
bubbleBy.addEventListener('change', applyBubbles);
$('crossSpecies').addEventListener('change', applyBubbles);
const applyHints = () => {
  const style = $<HTMLSelectElement>('hints').value as '' | 'bubbles' | 'territories';
  net.setCompartmentHints(style ? { style, by: hintsBy.value } : null);
};
$('hints').addEventListener('change', applyHints);
hintsBy.addEventListener('change', applyHints);
const applyEdges = () => {
  const f: Record<string, EdgeFilter | null> = {
    '': null,
    conserved: { minConservation: 1 },
    'Ath-only': { include: ['Ath'], absent: ['monocots'] },
    'monocots-only': { include: ['monocots'], absent: ['Ath'] },
    shared: { include: ['Ath', 'monocots'] },
    nopara: { selfLoops: false },
  };
  net.setEdgeView({
    style: $<HTMLSelectElement>('edgeStyle').value as 'split' | 'merged',
    filter: f[$<HTMLSelectElement>('edgeFilter').value],
  });
  renderLegend();
  renderStats();
};
$('edgeStyle').addEventListener('change', () => {
  applyEdges();
  void relayout();
});
$('edgeFilter').addEventListener('change', applyEdges);
$('thr').addEventListener('input', () => {
  $('thrVal').textContent = Number($<HTMLInputElement>('thr').value).toFixed(1);
});
for (const id of ['ctxOn', 'cond', 'dir', 'thr', 'linkers', 'isolated', 'display']) {
  $(id).addEventListener('change', () => void refresh());
}
$('lam').addEventListener('input', () => {
  $('lamVal').textContent = Number($<HTMLInputElement>('lam').value).toFixed(2);
});
for (const id of ['algo', 'feat']) $(id).addEventListener('change', () => void relayout());
$('lam').addEventListener('change', () => void relayout());
$('relayout').addEventListener('click', async () => {
  net.clearLayoutCache();
  await relayout();
});
$('fit').addEventListener('click', () => cy.fit(cy.elements().not('.ctx-hidden'), 30));

const download = (blob: Blob, name: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('exportPng').addEventListener('click', async () => download(await net.exportPng({ scale: 3 }), 'contextnet.png'));
$('exportSvg').addEventListener('click', () => download(new Blob([net.exportSvg()], { type: 'image/svg+xml' }), 'contextnet.svg'));

// datasets without expression data: switch the expression context off and disable its controls
if (net.conditions.length === 0) {
  $<HTMLInputElement>('ctxOn').checked = false;
  for (const id of ['ctxOn', 'cond', 'dir', 'thr', 'linkers', 'isolated', 'display']) $<HTMLInputElement>(id).disabled = true;
}
$<HTMLSelectElement>('mode').value = net.compartmentMode;

renderLegend();
void refresh();

// expose for debugging in the console
(window as unknown as { cy: typeof cy; net: typeof net }).cy = cy;
(window as unknown as { net: typeof net }).net = net;
