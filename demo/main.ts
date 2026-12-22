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

// `?data=<name>` loads datasets/<name>.json (e.g. ?data=flowering_time, ?data=aba_drought); `synthetic` is the generated
// network, and without a name the page opens the core ABA module. `?view=<id>` opens a guided view (see STEPS below);
// `?view=plain` leaves every option at ContextNet's own default, which the capture and benchmark scripts rely on.
const datasetLoaders = import.meta.glob('../datasets/*.json', { import: 'default' }) as Record<string, () => Promise<NetworkData>>;
const params = new URLSearchParams(location.search);
const wanted = params.get('data') || 'aba_core';
const loader = datasetLoaders[`../datasets/${wanted}.json`] as (() => Promise<NetworkData>) | undefined;
// dataset picker: reloads the page with ?data=<name> (the networks are bundled and loaded on demand)
const datasetSelect = document.getElementById('dataset') as HTMLSelectElement;
// datasets that are only reachable by URL (e.g. aba_drought) get an entry of their own
if (loader && ![...datasetSelect.options].some((o) => o.value === wanted)) datasetSelect.add(new Option(wanted, wanted));
datasetSelect.value = loader ? wanted : 'synthetic';
datasetSelect.addEventListener('change', () => {
  const url = new URL(location.href);
  url.search = '';
  url.searchParams.set('data', datasetSelect.value);
  location.href = url.toString();
});
if (!loader && wanted !== 'synthetic')
  console.warn(`[demo] unknown dataset "${wanted}"; available: ${Object.keys(datasetLoaders).join(', ')}`);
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
  if (collapsed) parts.push('<div>Node = gene family (orthogroup), slices = species</div>');
  if (merged) {
    // only the kinds of link the current filter can show
    const filter = $<HTMLSelectElement>('edgeFilter').value;
    const only = net.units.filter((u) => filter !== 'conserved' && (!filter.startsWith('only:') || filter === `only:${u.id}`));
    if (!filter.startsWith('only:')) parts.push(row('#2a9d8f', 'recorded in every comparable species'));
    if (!filter || filter === 'nopara') parts.push(row('#e9a23b', 'recorded in some'));
    parts.push(...only.map((u) => row(u.color, `recorded in ${u.label} only (dashed)`)));
    if (!filter || filter === 'nopara') parts.push(row('#9aa0a6', 'not comparable (dotted)'), row('#7a7f85', 'cross-species only'));
    parts.push('<div class="note">Recorded = present in the input at the analysis cut-off</div>');
  } else if (collapsed) parts.push('<div>Edge colour = species</div>');
  if (net.species.length) {
    parts.push('<hr/>', ...net.species.map((s) => row(s.color, `<i>${s.label}</i>${collapsed ? '' : ' (halo)'}`)));
  }
  if (collapsed && $<HTMLSelectElement>('hints').value === 'territories' && hintsBy.value === 'compartment') {
    parts.push('<hr/><div>Background = compartment</div>', ...net.compartments.map((c) => row(c.color, c.label)));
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

// Live stats use only cheap counts. Crossings compare every pair of edges (seconds on large networks), so they
// are computed on demand with the "Count crossings" button and cleared whenever the view changes.
function renderStats(): void {
  const ctx = net.getContext();
  const protein = cy.nodes('.protein, .ogroup').length;
  const ea =
    net.compartmentMode === 'orthogroup-nodes' && $<HTMLSelectElement>('edgeStyle').value === 'merged'
      ? (() => {
          const a = net.edgeAnalysis();
          return `\npairs ${a.pairs}: recorded in all ${a.conserved}, some ${a.partial}, one ${a.specific}, not comparable ${a.untestable}`;
        })()
      : '';
  $('stats').textContent =
    (ctx
      ? [
          `proteins     ${ctx.stats.totalNodes}`,
          `active       ${ctx.stats.activeNodes}`,
          `linkers      ${ctx.stats.linkerNodes}`,
          ...(ctx.stats.unmeasuredNodes ? [`unmeasured   ${ctx.stats.unmeasuredNodes}`] : []),
          `visible      ${ctx.stats.visibleNodes}`,
          `edges        ${ctx.stats.visibleEdges} / ${ctx.stats.totalEdges}`,
          `cy nodes     ${protein}`,
        ].join('\n')
      : `no context\ncy nodes     ${protein}`) + ea;
  $('crossings').textContent = '';
}
$('crossBtn').addEventListener('click', () => {
  $('crossings').textContent = 'counting…';
  // let the label paint before the (possibly long) count
  setTimeout(() => {
    const t0 = performance.now();
    const m = net.metrics();
    $('crossings').textContent =
      `crossings ${m.edgeCrossings}, max per compartment ${m.maxNodesPerCompartment} (${Math.round(performance.now() - t0)} ms)`;
  }, 20);
});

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
      unmeasured: $<HTMLInputElement>('unmeasured').checked ? 'keep' : 'inactive',
      display: $<HTMLSelectElement>('display').value as ContextDisplay,
    });
  }
  renderStats();
}

/** "Re-run layout" moves on to the next seed; everything else keeps the arrangement it had. */
let layoutSeed = 1;
async function relayout(incremental = false): Promise<void> {
  await net.layout({ ...layoutOptions(), incremental, seed: layoutSeed });
  renderStats();
  renderLegend();
}

async function refresh(): Promise<void> {
  applyContext();
  // switching a condition keeps nodes near where they were (a fresh layout moved them 2-4x further)
  await relayout(true);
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
  renderLegend();
};
$('hints').addEventListener('change', applyHints);
hintsBy.addEventListener('change', applyHints);
const applyEdges = () => {
  const only = /^only:(.+)$/.exec($<HTMLSelectElement>('edgeFilter').value)?.[1];
  const f: Record<string, EdgeFilter | null> = {
    '': null,
    conserved: { minConservation: 1, selfLoops: false },
    nopara: { selfLoops: false },
  };
  net.setEdgeView({
    style: $<HTMLSelectElement>('edgeStyle').value as 'split' | 'merged',
    filter: only
      ? { include: [only], absent: net.units.map((u) => u.id).filter((id) => id !== only), selfLoops: false }
      : f[$<HTMLSelectElement>('edgeFilter').value],
  });
  renderLegend();
  renderStats();
};
$('edgeStyle').addEventListener('change', () => {
  applyEdges();
  void relayout();
});
$('edgeFilter').addEventListener('change', applyEdges);

// Evidence layers (e.g. aba_core: 'coexpression' and 'string'): shown and analysed one at a time or together.
const edgeLayer = $<HTMLSelectElement>('edgeLayer');
if (net.layers.length > 1) {
  net.layers.forEach((l) => edgeLayer.add(new Option(l, l)));
  $('edgeLayerLabel').hidden = false;
}
edgeLayer.addEventListener('change', () => {
  net.setEdgeLayers(edgeLayer.value ? [edgeLayer.value] : null);
  renderLegend();
  renderStats();
  void relayout();
});
// one "only in X" filter per species or species group of this dataset
if (net.units.length > 1 && net.units.length <= 3) {
  net.units.forEach((u) => $<HTMLSelectElement>('edgeFilter').add(new Option(`recorded in ${u.label} only`, `only:${u.id}`)));
}
$('thr').addEventListener('input', () => {
  $('thrVal').textContent = Number($<HTMLInputElement>('thr').value).toFixed(1);
});
for (const id of ['ctxOn', 'cond', 'dir', 'thr', 'linkers', 'isolated', 'unmeasured', 'display']) {
  $(id).addEventListener('change', () => void refresh());
}
$('lam').addEventListener('input', () => {
  $('lamVal').textContent = Number($<HTMLInputElement>('lam').value).toFixed(2);
});
for (const id of ['algo', 'feat']) $(id).addEventListener('change', () => void relayout());
$('lam').addEventListener('change', () => void relayout());
$('relayout').addEventListener('click', async () => {
  layoutSeed++;
  await relayout();
});
// territories reach beyond the nodes, so they need a wider margin
function fitView(): void {
  const share = $<HTMLSelectElement>('hints').value ? 0.11 : 0.05;
  cy.fit(cy.elements(':visible'), Math.min(cy.width(), cy.height()) * share);
}
$('fit').addEventListener('click', fitView);
// an open legend has its own column beside the network on wide screens
$('legendBox').addEventListener('toggle', () => {
  cy.resize();
  fitView();
});

const download = (blob: Blob, name: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('exportPng').addEventListener('click', async () => download(await net.exportPng({ scale: 3 }), 'contextnet.png'));
$('exportSvg').addEventListener('click', () => download(new Blob([net.exportSvg()], { type: 'image/svg+xml' }), 'contextnet.svg'));

// ---- exploration: tooltips, click selection, search, expand / collapse, analysis ------------------
net.enableKeyboard();
net.enableOverlayClick();

const tip = $('tip');
const showTip = (text: string, x: number, y: number) => {
  tip.textContent = text;
  tip.hidden = false;
  const box = $('cy').getBoundingClientRect();
  tip.style.left = `${Math.min(x + 14, box.width - 330)}px`;
  tip.style.top = `${y + 14}px`;
};
cy.on('mouseover', 'node, edge', (e) => {
  const info = net.info(e.target.id());
  if (info)
    showTip(info.summary, e.renderedPosition?.x ?? e.target.renderedMidpoint().x, e.renderedPosition?.y ?? e.target.renderedMidpoint().y);
});
cy.on('mouseout pan zoom drag', () => {
  tip.hidden = true;
});

// double click: expand an orthogroup node, collapse an open one
let lastTap = { id: '', at: 0 };
cy.on('tap', 'node', (e) => {
  const n = e.target;
  const now = Date.now();
  const id = n.id();
  const dbl = lastTap.id === id && now - lastTap.at < 350;
  lastTap = { id, at: now };
  if (!dbl || net.compartmentMode !== 'orthogroup-nodes') return;
  const group = n.hasClass('member') ? (n.data('parent') as string) : id;
  if (net.expandedOrthogroups.includes(group)) net.collapseOrthogroup(group);
  else net.expandOrthogroup(group);
  void relayout();
});

const selection = $('selection');
net.on('select', ({ proteins, nodeIds }) => {
  if (!proteins.length) {
    selection.textContent = 'Nothing selected.';
    return;
  }
  const first = nodeIds.length === 1 ? net.info(nodeIds[0]) : null;
  selection.textContent = first
    ? first.summary
    : `${proteins.length} proteins selected: ${proteins.slice(0, 12).join(', ')}${proteins.length > 12 ? ', ...' : ''}`;
});
for (const name of ['mode', 'layout', 'context', 'overlay', 'expand', 'collapse'] as const) {
  net.on(name, () => {
    $('lastEvent').textContent = `last event: contextnet:${name}`;
  });
}

const search = $<HTMLInputElement>('search');
search.addEventListener('input', () => {
  $('hits').replaceChildren(
    ...net.search(search.value, { limit: 8 }).map((h) => {
      const o = new Option(`${h.label} (${h.kind}, ${h.matched})`, h.label);
      return o;
    }),
  );
});
search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !net.focus(search.value)) $('selection').textContent = `No match for "${search.value}".`;
});
search.addEventListener('change', () => void net.focus(search.value));

$('semZoom').addEventListener('change', (e) =>
  net.setSemanticZoom((e.target as HTMLInputElement).checked ? { zoom: 1.4, maxMembers: 120 } : null),
);
$('expandAll').addEventListener('click', () => {
  net.expandAll({ maxMembers: 120 });
  void relayout();
});
$('collapseAll').addEventListener('click', () => {
  net.collapseAll();
  void relayout();
});
const syncExplore = () => {
  const grouped = net.compartmentMode === 'orthogroup-nodes';
  for (const id of ['semZoom', 'expandAll', 'collapseAll']) $<HTMLInputElement>(id).disabled = !grouped;
};
$('mode').addEventListener('change', syncExplore);

const enrichKey = $<HTMLSelectElement>('enrichKey');
net.overlayKeys.forEach((k) => enrichKey.add(new Option(keyLabel(k), k)));
const out = $('analysis');
const fmt = (p: number) => (p < 0.001 ? p.toExponential(1) : p.toFixed(3));
$('describe').addEventListener('click', () => {
  out.textContent = net.describe().text;
});
$('conservation').addEventListener('click', () => {
  const r = net.conservationTest({ permutations: 500 });
  out.textContent =
    r.units.length < 2
      ? 'Needs at least two species/groups with interactions.'
      : `Pairs shared by 2+ units: ${r.observed} (expected ${r.expected.toFixed(1)} ± ${r.sd.toFixed(1)}, z = ${r.z.toFixed(1)}, p = ${fmt(r.pValue)}, ${r.permutations} permutations)\n${r.note}`;
});
$('enrich').addEventListener('click', () => {
  try {
    const bySelection = $<HTMLSelectElement>('enrichSet').value === 'selection';
    const rows = net.enrichment({ key: enrichKey.value, set: bySelection ? net.getSelection().proteins : 'active', minCount: 2 });
    out.textContent = rows.length
      ? rows
          .slice(0, 8)
          .map(
            (r) =>
              `${r.value}: ${r.inSet}/${r.setSize} vs ${r.inUniverse}/${r.universeSize}, fold ${r.fold.toFixed(2)}, p = ${fmt(r.pValue)}, q = ${fmt(r.qValue)}`,
          )
          .join('\n')
      : 'No value reaches the minimum count in this set.';
  } catch (err) {
    out.textContent = (err as Error).message;
  }
});
syncExplore();

// datasets without expression data: switch the expression context off and disable its controls
if (net.conditions.length === 0) {
  $<HTMLInputElement>('ctxOn').checked = false;
  for (const id of ['ctxOn', 'cond', 'dir', 'thr', 'linkers', 'isolated', 'unmeasured', 'display']) $<HTMLInputElement>(id).disabled = true;
}
$<HTMLSelectElement>('mode').value = net.compartmentMode;

// ---- guided views ----------------------------------------------------------
// Each view sets the same controls a visitor can set by hand, so the sidebar always shows how a view was made.
type Settings = Partial<Record<'mode' | 'hints' | 'edgeStyle' | 'edgeFilter' | 'algo', string>> & { context?: boolean };
type Step = { id: string; label: string; settings: Settings; caption: (nodes: number, edges: number) => string };

const num = (n: number) => n.toLocaleString('en');
const count = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
const interactions = (n: number) => count(n, 'interaction', 'interactions');
const collapsedView: Settings = { mode: 'orthogroup-nodes', edgeStyle: 'merged', edgeFilter: 'nopara' };
const shared: Settings = { ...collapsedView, edgeFilter: 'conserved' };
const inCell: Settings = { ...shared, hints: 'territories', algo: 'fixed' };

const STEPS: Step[] = [
  {
    id: 'raw',
    label: 'Every protein',
    settings: { mode: 'pie' },
    caption: (n, e) => `${count(n, 'protein', 'proteins')} and ${interactions(e)}, boxed by compartment. This is the hairball.`,
  },
  {
    id: 'families',
    label: 'Gene families',
    settings: collapsedView,
    caption: (n, e) =>
      `One node per gene family: ${count(n, 'node', 'nodes')}, ${count(e, 'link', 'links')}. Colour shows which species have each link.`,
  },
  {
    id: 'shared',
    label: 'Shared links',
    settings: shared,
    caption: (_n, e) => `${count(e, 'link is', 'links are')} recorded in every species where it could be compared.`,
  },
  {
    id: 'cell',
    label: 'Place in the cell',
    settings: inCell,
    caption: (_n, e) => `The same ${count(e, 'shared link', 'shared links')}, arranged by the compartments of the proteins.`,
  },
  {
    id: 'response',
    label: 'Response',
    settings: { ...inCell, context: true },
    caption: () =>
      `Shared links under ${cond.value}. Rings show expression change: red up, blue down. Choose another condition in Controls.`,
  },
];
const steps = STEPS.filter((s) => {
  if (s.settings.context) return net.conditions.length > 0;
  return s.id === 'raw' || net.units.length > 1;
});

const caption = $('caption');
const markStep = (id: string | null) => {
  for (const b of $('steps').querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.step === id));
    // the strip scrolls sideways on a phone
    if (b.dataset.step === id) $('steps').scrollLeft = b.offsetLeft - ($('steps').clientWidth - b.offsetWidth) / 2;
  }
};
let run = 0;
async function showStep(step: Step): Promise<void> {
  const current = ++run;
  const { context = false, ...values } = step.settings;
  const defaults = { hints: '', edgeStyle: 'split', edgeFilter: '', algo: 'fcose', bubbleBy: '', edgeLayer: '', feat: '' };
  for (const [id, value] of Object.entries({ ...defaults, ...values })) $<HTMLSelectElement>(id).value = value;
  hintsBy.value = 'compartment';
  $<HTMLInputElement>('ctxOn').checked = context;
  markStep(step.id);
  net.setEdgeLayers(null);
  net.setCompartmentMode($<HTMLSelectElement>('mode').value as CompartmentMode);
  syncExplore();
  applyContext();
  applyBubbles();
  applyHints();
  applyEdges();
  await relayout();
  if (current !== run) return; // another view was chosen meanwhile
  fitView();
  const nodes = cy.nodes('.protein, .ogroup').filter(':visible').length;
  caption.textContent = step.caption(nodes, cy.edges(':visible').length);
}
for (const step of steps) {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.step = step.id;
  b.textContent = step.label;
  b.addEventListener('click', () => {
    const url = new URL(location.href);
    url.searchParams.set('data', datasetSelect.value);
    url.searchParams.set('view', step.id);
    history.replaceState(null, '', url);
    void showStep(step);
  });
  $('steps').append(b);
}
markStep(null);
// a control changed by hand: the page no longer shows the guided view
const customView = () => {
  run++;
  markStep(null);
  caption.textContent = 'Custom view. Pick a step to return to a guided view.';
};
$('controls').addEventListener('change', (e) => {
  if (e.target !== datasetSelect && !['enrichSet', 'enrichKey', 'semZoom'].includes((e.target as HTMLElement).id)) customView();
});

const sheet = (open: boolean) => {
  document.body.classList.toggle('controls-open', open);
  $('openControls').setAttribute('aria-expanded', String(open));
  $(open ? 'closeControls' : 'openControls').focus();
};
$('openControls').addEventListener('click', () => sheet(true));
$('closeControls').addEventListener('click', () => sheet(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('controls-open')) sheet(false);
});
if (matchMedia('(max-width: 760px)').matches) $<HTMLDetailsElement>('legendBox').open = false;

renderLegend();
cy.resize(); // the step buttons and the legend took room since the core was created
const view = params.get('view');
const first = view === 'plain' ? undefined : (steps.find((s) => s.id === view) ?? steps.find((s) => s.id === 'cell') ?? steps[0]);
if (first) void showStep(first);
else {
  caption.textContent = 'ContextNet defaults. Pick a step for a guided view.';
  void refresh();
}

// expose for debugging in the console
(window as unknown as { cy: typeof cy; net: typeof net }).cy = cy;
(window as unknown as { net: typeof net }).net = net;
