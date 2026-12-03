import type {
  Core,
  ElementDefinition,
  NodeCollection,
  LayoutOptions as CyLayoutOptions,
  NodeSingular,
  EdgeSingular,
  StylesheetJson,
} from 'cytoscape';
import { categoricalColor, divergingColor, sequentialColor, sizeFor, withAlpha } from './colors';
import { computeContext, contextKey } from './context';
import { anchorPurity, buildFeatureSpace, pooledVector, runAnchoredAsync, type SimEdge, type SimNode } from './anchored';
import { buildElements, hubNodeId, orthogroupNodeId, pieData, speciesSlices } from './elements';
import { conservationTest as runConservationTest, enrichmentRows, type PairList } from './stats';
import {
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  CATEGORY_NOTE,
  type PairStat,
  categoryOf,
  computePairStats,
  conservationOf,
  pairKey,
  passesFilter,
  summarise,
} from './edges';
import { countCrossings, type HairballMetrics, type Segment } from './metrics';
import { normalizeNetwork, withLayers } from './normalize';
import { defaultStylesheet } from './style';
import { attachKeyboard } from './a11y';
import { buildSvg, svgToPng, type ExportOptions, type LegendSection, type SceneOverlays } from './export';
import { computeTerritoryField, territoryQuality, TerritoryLayer, type TerritoryField, type TerritoryPoint } from './territories';
import type {
  AnchorDiagnostics,
  CompartmentHintOptions,
  EdgeAnalysis,
  EdgeViewOptions,
  AnnotationGroup,
  CompartmentMode,
  Candidate,
  ConservationTestOptions,
  ConservationTestResult,
  ContextNetEventMap,
  ContextNetEventName,
  EdgeInfo,
  EnrichmentOptions,
  EnrichmentRow,
  NetworkDescription,
  NodeInfo,
  OverlayHit,
  SearchHit,
  SelectionTarget,
  SemanticZoomOptions,
  ContextOptions,
  ContextResult,
  AnchoredOptions,
  ContextNetOptions,
  LayoutOptions,
  NetworkData,
  NormalizedNetwork,
} from './types';
import { MAX_ANALYSIS_UNITS, COMPARTMENT_KEY } from './types';

type Pos = { x: number; y: number };
type BubbleMeta = { key: string; value: string; color: string; nodeIds: string[] };

interface BubblePathLike {
  remove(): boolean;
}
interface BubblePluginLike {
  addPath(nodes: unknown, edges?: unknown, avoid?: unknown, options?: Record<string, unknown>): BubblePathLike;
  destroy?(): void;
}

const OFF_SELECTOR = '.ctx-hidden, .ctx-dim, .ef-off';
/**
 * `setBubbleBy({ avoid: 'auto' })` routes bubbles around non-members up to this many shown nodes. Routing removes
 * almost all enclosed non-members but costs drawing time (about 1 s at 80 nodes and 10 s at 350 nodes, Chromium).
 */
const AVOID_AUTO_MAX = 200;
/** Collapsed-view edges replaced by the member-level edges of an expanded orthogroup (kept out of layouts and exports). */
const EXPANDED_OFF = '.ex-off';
const EVENT_PREFIX = 'contextnet:';

/** A protein's term vector seen from one of its clones: all compartment terms move onto the clone's compartment. */
function cloneVector(vec: Map<string, number>, compartment: string): Map<string, number> {
  const out = new Map<string, number>();
  let comp = 0;
  for (const [t, w] of vec) {
    if (t.startsWith('compartments:')) comp += w;
    else out.set(t, w);
  }
  if (comp > 0) out.set(`compartments:${compartment}`, comp);
  return out;
}

/**
 * Order-independent serialisation for cache keys. Object keys are sorted, functions are keyed by
 * their source text (JSON.stringify would drop them), so equal option objects give equal keys.
 */
/** Class of a visible protein under a context. */
const stateClass = (ctx: ContextResult, pid: string) =>
  ctx.active.has(pid) ? 'active' : ctx.unmeasured.has(pid) ? 'unmeasured' : 'linker';

export function stableKey(value: unknown): string {
  if (typeof value === 'function') return `fn:${value.toString()}`;
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableKey).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableKey(obj[k])}`)
    .join(',')}}`;
}

/**
 * Binds a normalised network, a compartment rendering mode and an expression
 * context to one Cytoscape instance. The instance owns *all* elements of `cy`.
 */
export class ContextNet {
  private net!: NormalizedNetwork;
  /** All edges; `net` holds only the shown layers. */
  private fullNet!: NormalizedNetwork;
  private shownLayers: string[] | null = null;
  private ctxOptions: ContextOptions | null = null;
  private mode: CompartmentMode;
  private ctx: ContextResult | null = null;
  private proteinNodes = new Map<string, string[]>();
  private positionCache = new Map<string, Map<string, Pos>>();
  private bubblePlugin: BubblePluginLike | null = null;
  private bubblePaths: BubblePathLike[] = [];
  private bubbleKey: string | null = null;
  private bubbleMinSpecies = 1;
  private bubbleAvoid: boolean | 'auto' = 'auto';
  private hints: Required<CompartmentHintOptions> | null = null;
  private territoryLayer: TerritoryLayer | null = null;
  private territoryFrame = 0;
  /** Recompute the territories once per frame while nodes move (drag, running layout). */
  private readonly onNodeMoved = () => {
    if (this.territoryFrame || typeof requestAnimationFrame !== 'function') return;
    this.territoryFrame = requestAnimationFrame(() => {
      this.territoryFrame = 0;
      if (!this.destroyed) this.refreshTerritories();
    });
  };
  private edgeView: EdgeViewOptions = {};
  private destroyed = false;
  private warnedMapStress = false;
  /** protein id -> collapsed node id ('orthogroup-nodes' mode). */
  private groupOf = new Map<string, string>();
  private baseProteinNodes = new Map<string, string[]>();
  /** Orthogroup node ids shown expanded into their member proteins, and the subset expanded by semantic zoom. */
  private expanded = new Set<string>();
  private autoExpanded = new Set<string>();
  private memberPos = new Map<string, Pos>();
  private zoomOptions: Required<SemanticZoomOptions> | null = null;
  private zoomFrame = 0;
  private readonly onViewport = () => {
    if (this.zoomFrame || typeof requestAnimationFrame !== 'function') return;
    this.zoomFrame = requestAnimationFrame(() => {
      this.zoomFrame = 0;
      if (!this.destroyed) this.updateSemanticZoom();
    });
  };
  /** What each drawn bubble path stands for (parallel to `bubblePaths`). */
  private bubbleMeta: BubbleMeta[] = [];
  private lastField: { field: TerritoryField; by: string } | null = null;
  /** Incremented by every layout() call; a running anchored layout stops when a newer one starts. */
  private layoutRun = 0;

  constructor(
    private readonly cy: Core,
    options: ContextNetOptions & { style?: StylesheetJson; applyDefaultStyle?: boolean },
  ) {
    this.mode = options.compartmentMode ?? 'pie';
    if (options.applyDefaultStyle !== false && this.styleEnabled) {
      this.cy
        .style()
        .fromJson([...defaultStylesheet(), ...(options.style ?? [])] as never)
        .update();
    }
    this.setData(options.data);
  }

  /* ------------------------------------------------------------ getters */

  get compartmentMode(): CompartmentMode {
    return this.mode;
  }
  get warnings(): readonly string[] {
    return this.net.warnings;
  }
  /** Available expression conditions (empty when no expression data was given). */
  get conditions(): readonly string[] {
    return this.net.expression?.conditions ?? [];
  }
  get metric() {
    return this.net.expression?.metric;
  }
  get compartments() {
    return [...this.net.compartments.values()];
  }
  get species() {
    return [...this.net.species.values()];
  }
  get orthogroups() {
    return this.net.orthogroups;
  }
  /** Annotation keys available for `setBubbleBy`. */
  get annotationKeys(): readonly string[] {
    return this.net.annotationKeys;
  }
  /** Keys accepted by `setBubbleBy` and `CompartmentHintOptions.by`: 'compartment' (when the data has compartments) plus the annotation keys. */
  get overlayKeys(): readonly string[] {
    return this.net.compartments.size ? [COMPARTMENT_KEY, ...this.net.annotationKeys] : this.net.annotationKeys;
  }
  /** Annotation key currently drawn as bubble overlays, if any. */
  get bubbleBy(): string | null {
    return this.bubbleKey;
  }
  getContext(): ContextResult | null {
    return this.ctx;
  }
  /** Cytoscape node ids that represent a protein (several in 'clones' mode). */
  getProteinNodeIds(proteinId: string): readonly string[] {
    return this.proteinNodes.get(proteinId) ?? [];
  }
  /** The default stylesheet, so callers can extend it. */
  stylesheet(): StylesheetJson {
    return defaultStylesheet();
  }

  /* ------------------------------------------------------------ events */

  /**
   * Subscribe to a ContextNet event (`data`, `mode`, `context`, `layout`, `overlay`, `edgeview`, `select`, `expand`,
   * `collapse`). The same events are emitted on the Cytoscape core as `contextnet:<name>` with the payload as the
   * first extra argument. Returns a function that unsubscribes.
   */
  on<K extends ContextNetEventName>(name: K, handler: (payload: ContextNetEventMap[K]) => void): () => void {
    const fn = (_e: unknown, payload: ContextNetEventMap[K]) => handler(payload);
    this.cy.on(EVENT_PREFIX + name, fn as never);
    return () => this.cy.off(EVENT_PREFIX + name, fn as never);
  }

  private emit<K extends ContextNetEventName>(name: K, payload: ContextNetEventMap[K]): void {
    if (!this.destroyed) this.cy.emit(EVENT_PREFIX + name, [payload] as never);
  }

  /* ------------------------------------------------------------ mutation */

  /** Replace the data. Keeps the current compartment mode, clears context and layout cache. */
  setData(data: NetworkData): void {
    this.assertAlive();
    this.fullNet = normalizeNetwork(data);
    this.shownLayers = null;
    this.net = this.fullNet;
    this.ctx = null;
    this.ctxOptions = null;
    this.expanded.clear();
    this.autoExpanded.clear();
    this.memberPos.clear();
    if (this.bubbleKey !== null && !this.net.annotationKeys.includes(this.bubbleKey)) this.bubbleKey = null;
    this.rebuild();
    this.emit('data', { proteins: this.net.nodes.length, interactions: this.net.edges.length });
  }

  setCompartmentMode(mode: CompartmentMode): void {
    this.assertAlive();
    if (mode === this.mode) return;
    this.mode = mode;
    this.expanded.clear();
    this.autoExpanded.clear();
    this.memberPos.clear();
    this.rebuild();
    this.emit('mode', { mode });
  }

  /**
   * Edge analysis for the 'orthogroup-nodes' mode. `style: 'merged'` draws one edge per orthogroup pair coloured
   * by conservation across the analysis units (species, or the groups in `NetworkData.speciesGroups`);
   * `filter` hides pairs by which units have / lack the interaction. Absence means "testable and absent".
   * Throws when more than 3 units are involved (define `speciesGroups`).
   */
  setEdgeView(options: EdgeViewOptions): void {
    this.assertAlive();
    const analysing = options.style === 'merged' || !!options.filter;
    if (analysing && this.net.units.length > MAX_ANALYSIS_UNITS) {
      throw new Error(
        `Edge analysis supports at most ${MAX_ANALYSIS_UNITS} species/groups, found ${this.net.units.length}; define "speciesGroups".`,
      );
    }
    for (const id of [...(options.filter?.include ?? []), ...(options.filter?.absent ?? [])]) {
      if (!this.net.units.some((u) => u.id === id)) throw new Error(`Unknown species/group "${id}" in edge filter.`);
    }
    const restyle = (options.style ?? 'split') !== (this.edgeView.style ?? 'split');
    this.edgeView = { style: options.style ?? 'split', filter: options.filter ?? null };
    if (this.mode === 'orthogroup-nodes') {
      if (restyle) this.rebuild();
      else this.applyContext();
    }
    this.emit('edgeview', { style: this.edgeView.style ?? 'split', filter: this.edgeView.filter ?? null });
  }

  /** Edge layers in the data (see `EdgeInput.layer`). */
  get layers(): readonly string[] {
    return this.fullNet.layers;
  }

  /** The layers currently shown, or `null` for all. */
  get shownEdgeLayers(): readonly string[] | null {
    return this.shownLayers;
  }

  /**
   * Show and analyse only the edges of the given layers (`null` = all). Context, layouts, `edgeAnalysis`,
   * `conservationTest`, `describe` and the statistics all see only these edges, so evidence of different kinds
   * (for example co-expression and curated databases) can be compared separately.
   */
  setEdgeLayers(layers: string[] | null): void {
    this.assertAlive();
    if (layers) {
      const unknown = layers.filter((l) => !this.fullNet.layers.includes(l));
      if (unknown.length) throw new Error(`Unknown edge layer(s) ${unknown.join(', ')}. Available: ${this.fullNet.layers.join(', ')}`);
    }
    const next = layers && layers.length < this.fullNet.layers.length ? [...layers] : null;
    if (stableKey(next) === stableKey(this.shownLayers)) return;
    this.shownLayers = next;
    this.net = withLayers(this.fullNet, next);
    this.ctx = this.ctxOptions ? computeContext(this.net, this.ctxOptions) : null;
    this.rebuild();
    this.emit('layers', { layers: next, interactions: this.net.edges.length });
  }

  /** Analysis units: user-defined species groups plus ungrouped species. */
  get units() {
    return this.net.units;
  }

  /** Counts per category (recorded in all / some / one, not comparable, cross-species only) of the orthogroup pairs shown. */
  edgeAnalysis(): EdgeAnalysis {
    this.assertAlive();
    if (this.mode !== 'orthogroup-nodes') throw new Error("edgeAnalysis() needs the 'orthogroup-nodes' mode.");
    const seen = new Set<string>();
    const shown: PairStat[] = [];
    const ctx = this.ctx;
    const stats = computePairStats(
      this.net,
      this.groupOf,
      (i) => !ctx || ctx.visibleEdges.has(i),
      (pid) => !ctx || ctx.visibleNodes.has(pid),
    );
    this.cy
      .edges('.ogedge')
      .not('.mEdge')
      .not(OFF_SELECTOR)
      .forEach((e) => {
        const k = pairKey(e.data('source') as string, e.data('target') as string);
        const st = stats.get(k);
        if (st && !seen.has(k)) {
          seen.add(k);
          shown.push(st);
        }
      });
    return summarise(
      shown,
      this.net.units.map((u) => u.id),
    );
  }

  /** Activate an expression context (see `ContextOptions`). Returns the computed result. */
  contextualize(options: ContextOptions): ContextResult {
    this.assertAlive();
    this.ctx = computeContext(this.net, options);
    this.ctxOptions = options;
    this.applyContext();
    this.emit('context', { context: this.ctx });
    return this.ctx;
  }

  /**
   * Overlay a bubble path on all visible nodes sharing a value of the annotation `key`
   * (e.g. a GO term or pathway), or sharing a compartment when `key` is 'compartment'. `null` removes the
   * overlays. Needs cytoscape-bubblesets.
   * Independent of the compartment mode. `minSpecies: 2` keeps only values shared across species
   * (cross-crop clusters). `avoid` routes each outline around the shown nodes that are not in the group, so a
   * bubble does not enclose non-members: `true`, `false`, or `'auto'` (default: on up to 200 shown nodes, where
   * the extra drawing time stays near a second).
   */
  setBubbleBy(key: string | null, options: { minSpecies?: number; avoid?: boolean | 'auto' } = {}): void {
    this.assertAlive();
    if (key !== null) this.assertOverlayKey(key);
    this.bubbleKey = key;
    this.bubbleMinSpecies = Math.max(1, options.minSpecies ?? 1);
    this.bubbleAvoid = options.avoid ?? 'auto';
    this.refreshBubbles();
    this.emitOverlay();
  }

  private emitOverlay(): void {
    this.emit('overlay', {
      bubbleBy: this.bubbleKey,
      hints: this.hints ? { style: this.hints.style, by: this.hints.by } : null,
    });
  }

  /**
   * Faint background hints that show which compartments are involved, without boxes or clones. With `by` they
   * can show an annotation (e.g. 'trait') instead, independently of what `setBubbleBy` draws.
   * `style: 'bubbles'` (default) draws one soft bubble per compartment around the visible nodes that carry
   * it (a node in two compartments sits in the overlap) and needs cytoscape-bubblesets.
   * `style: 'territories'` colours the background by the dominant compartment instead (no overlap, no
   * extra library). Combine freely with `setBubbleBy`. `null` removes them.
   * Not drawn in 'bubbles' mode (it already draws compartment bubbles).
   */
  setCompartmentHints(options: CompartmentHintOptions | boolean | null = true): void {
    this.assertAlive();
    const o = typeof options === 'object' && options !== null ? options : {};
    const style = o.style ?? 'bubbles';
    if (o.by !== undefined) this.assertOverlayKey(o.by);
    this.hints =
      options === null || options === false
        ? null
        : {
            minFraction: Math.max(0, o.minFraction ?? 0.2),
            opacity: Math.min(1, Math.max(0, o.opacity ?? (style === 'territories' ? 0.28 : 0.09))),
            style,
            by: o.by ?? COMPARTMENT_KEY,
            bandwidth: Math.max(0, o.bandwidth ?? 0),
            labels: o.labels ?? true,
          };
    this.refreshBubbles();
    this.emitOverlay();
  }

  /** Groups of currently visible nodes per value of an annotation key (default: the active bubble key). */
  getAnnotationGroups(key: string | null = this.bubbleKey): AnnotationGroup[] {
    this.assertAlive();
    if (key === null) return [];
    this.assertOverlayKey(key);
    if (key === COMPARTMENT_KEY) return this.compartmentGroups();
    const values = new Set<string>();
    for (const n of this.net.nodes) for (const v of n.annotations[key] ?? []) values.add(v);
    const sorted = [...values].sort();
    const groups = new Map<string, AnnotationGroup>(
      sorted.map((value, i) => [value, { value, color: categoricalColor(i), proteins: [], nodeIds: [], species: [] }]),
    );
    for (const [pid, cyIds] of this.proteinNodes) {
      const vals = this.net.nodeIndex.get(pid)?.annotations[key];
      if (!vals) continue;
      if (this.ctx && !this.ctx.visibleNodes.has(pid)) continue;
      const shown = cyIds.filter((id) => !this.cy.getElementById(id).is(OFF_SELECTOR));
      if (shown.length === 0) continue;
      const sp = this.net.nodeIndex.get(pid)?.species;
      for (const v of vals) {
        const g = groups.get(v)!;
        g.proteins.push(pid);
        for (const id of shown) if (!g.nodeIds.includes(id)) g.nodeIds.push(id);
        if (sp && !g.species.includes(sp)) g.species.push(sp);
      }
    }
    return [...groups.values()].filter((g) => g.proteins.length > 0);
  }

  /**
   * The visible network, with the active overlays, as a self-contained SVG string. Framed on the network, so
   * pan and zoom do not matter. Territories are embedded as an image (they are a raster field), everything
   * else is vector. Needs a core with a style engine; overlays need a DOM.
   */
  exportSvg(options: ExportOptions = {}): string {
    this.assertAlive();
    return buildSvg(this.cy, this.sceneOverlays(), options).svg;
  }

  /** Same scene as `exportSvg`, rasterised to PNG (`options.scale` pixels per model unit, default 2). Browser only. */
  async exportPng(options: ExportOptions = {}): Promise<Blob> {
    this.assertAlive();
    const { svg, width, height } = buildSvg(this.cy, this.sceneOverlays(), options);
    return svgToPng(svg, width, height, options.scale ?? 2);
  }

  /** The territory field again on a fine grid, so exports are sharp (the live layer uses a coarse one). */
  private fineTerritoryField(): TerritoryField | null {
    if (!this.wantsTerritories || !this.hints) return null;
    const { minFraction, bandwidth, by } = this.hints;
    return computeTerritoryField(this.territoryPoints(by, minFraction), [...this.overlayDefs(by).keys()], {
      bandwidth,
      maxCells: 250_000,
      minCellFraction: 0.08,
    });
  }

  private sceneOverlays(): SceneOverlays {
    const territory = this.territoryLayer?.snapshot(this.fineTerritoryField() ?? undefined) ?? null;
    const bubbles: SceneOverlays['bubbles'] = [];
    const container = this.cy.container();
    if (container && this.bubblePaths.length) {
      container.querySelectorAll('svg path').forEach((el) => {
        const p = el as SVGPathElement;
        const d = p.getAttribute('d');
        if (!d) return;
        bubbles.push({
          d,
          fill: p.style.fill || p.getAttribute('fill') || 'none',
          stroke: p.style.stroke || p.getAttribute('stroke') || 'none',
          strokeWidth: p.style.strokeWidth || p.getAttribute('stroke-width') || '1',
        });
      });
    }
    const legend: LegendSection[] = [];
    if (this.net.species.size)
      legend.push({ kind: 'dot', entries: [...this.net.species.values()].map((s) => ({ color: s.color, label: s.label })) });
    if (this.mode !== 'orthogroup-nodes' && this.net.compartments.size && !(territory && this.hints?.by === COMPARTMENT_KEY)) {
      legend.push({
        kind: 'swatch',
        title: 'Compartment',
        entries: [...this.net.compartments.values()].map((c) => ({ color: c.color, label: c.label })),
      });
    }
    if (territory && this.hints) {
      const defs = this.overlayDefs(this.hints.by);
      const present = new Set(territory.labels.map((l) => l.text));
      legend.push({
        kind: 'swatch',
        title: `Background: ${this.hints.by === COMPARTMENT_KEY ? 'compartment' : this.hints.by}`,
        entries: [...defs.values()].filter((d) => !present.size || present.has(d.label)).map((d) => ({ color: d.color, label: d.label })),
      });
    }
    if (this.bubbleKey !== null && bubbles.length) {
      legend.push({
        kind: 'swatch',
        title: `Bubbles: ${this.bubbleKey === COMPARTMENT_KEY ? 'compartment' : this.bubbleKey}`,
        entries: this.getAnnotationGroups()
          .filter((g) => g.nodeIds.length >= 2 && (this.bubbleMinSpecies <= 1 || g.species.length >= this.bubbleMinSpecies))
          .map((g) => ({ color: g.color, label: `${g.value} (${g.proteins.length})` })),
      });
    }
    const titleOf = (id: string) => this.info(id)?.summary;
    return {
      territory,
      bubbles,
      legend,
      nodeTitle: (n) => titleOf(n.id()) ?? (n.data('label') as string | undefined) ?? n.id(),
      edgeTitle: (e) => titleOf(e.id()) ?? '',
      description: this.describe().text,
    };
  }

  /** Show the full network again. */
  clearContext(): void {
    this.assertAlive();
    this.ctx = null;
    this.ctxOptions = null;
    this.applyContext();
    this.emit('context', { context: null });
  }

  /**
   * Run (or restore from cache) a layout. Resolves once positions are applied.
   * The anchored layout runs in time slices so large networks do not freeze the page; it emits
   * `layoutprogress` (fraction 0..1) on the core while running. Starting another layout abandons
   * a running anchored layout (its promise resolves without changing positions).
   */
  async layout(options: LayoutOptions = {}): Promise<void> {
    this.assertAlive();
    const t0 = Date.now();
    const done = await this.runLayout(options);
    if (done) this.emit('layout', { ...done, mode: this.mode, milliseconds: Date.now() - t0 });
  }

  private runLayout(options: LayoutOptions): Promise<{ algorithm: 'fcose' | 'anchored'; nodes: number; cached: boolean } | null> {
    const run = ++this.layoutRun;
    const scope = options.scope ?? 'visible';
    const incremental = options.incremental ?? false;
    const useCache = (options.cache ?? true) && !incremental;
    const fit = options.fit ?? true;
    const algorithm = options.algorithm ?? 'fcose';
    const anchored = algorithm === 'anchored';
    // Anchored layouts do not keep the members of a compartment box together, so those boxes would only mislead;
    // orthogroup boxes stay (the layout pulls their members together).
    this.cy.nodes('.compartment').not('.orthogroup').toggleClass('box-off', anchored);
    const key = [
      this.mode,
      scope,
      contextKey(this.ctx?.options ?? null),
      stableKey(this.edgeView), // edge filters change which elements a 'visible' layout sees
      this.shownLayers ? this.shownLayers.join(',') : '*', // so do edge layers
      [...this.expanded].sort().join(','), // expanded orthogroups add nodes
      anchored ? `anchored${stableKey(options.anchored ?? {})}` : `fcose${stableKey(options.fcose ?? {})}`,
    ].join('#');

    const eles = (scope === 'visible' ? this.cy.elements().not(OFF_SELECTOR) : this.cy.elements()).not(EXPANDED_OFF);
    if (eles.nodes().empty()) return Promise.resolve(null);
    const info = (cached: boolean) => ({ algorithm: algorithm as 'fcose' | 'anchored', nodes: eles.nodes().length, cached });

    const cached = useCache ? this.positionCache.get(key) : undefined;
    if (cached) {
      this.cy.batch(() => {
        eles.nodes().forEach((n) => {
          const p = cached.get(n.id());
          if (p && !n.isParent()) n.position({ ...p });
        });
      });
      if (fit) this.cy.fit(eles, 30);
      this.refreshBubbles();
      return Promise.resolve(info(true));
    }

    if (anchored) {
      return this.runAnchoredLayout(eles, options.anchored ?? {}, run, incremental).then((applied) => {
        if (!applied) return null;
        if (useCache) {
          const snap = new Map<string, Pos>();
          eles.nodes().forEach((n) => {
            snap.set(n.id(), { ...n.position() });
          });
          this.positionCache.set(key, snap);
        }
        if (fit) this.cy.fit(eles, 30);
        this.refreshBubbles();
        return info(false);
      });
    }

    return new Promise((resolve, reject) => {
      let layout: ReturnType<typeof eles.layout>;
      try {
        layout = eles.layout({
          name: 'fcose',
          animate: false,
          randomize: !incremental,
          quality: 'default',
          packComponents: true,
          nodeDimensionsIncludeLabels: true,
          tile: this.styleEnabled,
          nodeSeparation: 80,
          nodeRepulsion: () => 9000,
          idealEdgeLength: (edge: { hasClass(c: string): boolean }) =>
            edge.hasClass('hubedge') ? 45 : edge.hasClass('identity') ? 220 : 75,
          edgeElasticity: (edge: { hasClass(c: string): boolean }) =>
            edge.hasClass('hubedge') ? 0.9 : edge.hasClass('identity') ? 0.05 : 0.45,
          gravityRangeCompound: 1.5,
          gravityCompound: 1.0,
          fit,
          padding: 30,
          ...(options.fcose ?? {}),
        } as unknown as CyLayoutOptions);
      } catch (err) {
        reject(
          new Error(
            '[ContextNet] the default layout needs cytoscape-fcose: install it and call cytoscape.use(fcose), ' +
              `or use layout({ algorithm: 'anchored' }). (${(err as Error).message})`,
          ),
        );
        return;
      }
      layout.one('layoutstop', () => {
        if (useCache && run === this.layoutRun) {
          const snap = new Map<string, Pos>();
          eles.nodes().forEach((n) => {
            if (!n.isParent()) snap.set(n.id(), { ...n.position() });
          });
          this.positionCache.set(key, snap);
        }
        this.refreshBubbles();
        resolve(info(false));
      });
      layout.run();
    });
  }

  /**
   * How well the anchored layout's 2D term map represents the term relations, for the given features.
   * `anchorPurity` below about 0.9, or `stress` above about 0.35, means anchors may land nearest a term the
   * protein does not carry; consider fewer or coarser terms.
   */
  anchorDiagnostics(opts: AnchoredOptions = {}): AnchorDiagnostics {
    this.assertAlive();
    const space = buildFeatureSpace(this.net, opts);
    const p = anchorPurity(space);
    return {
      terms: [...space.coords].map(([term, [x, y]]) => ({ term, x, y })),
      stress: space.mapStress,
      anchorPurity: p.purity,
      proteins: p.proteins,
      offTerm: p.offTerm,
    };
  }

  /** Annotation-anchored force layout (see anchored.ts). Resolves false when abandoned. */
  private async runAnchoredLayout(
    eles: ReturnType<Core['elements']>,
    opts: AnchoredOptions,
    run: number,
    incremental = false,
  ): Promise<boolean> {
    const space = buildFeatureSpace(this.net, opts);
    if (space.mapStress > 0.35 && !this.warnedMapStress) {
      this.warnedMapStress = true;
      console.warn(
        `[ContextNet] the anchored layout's term map fits the term relations poorly (stress ${space.mapStress.toFixed(2)}); ` +
          'anchors may land near terms a protein does not carry. See anchorDiagnostics().',
      );
    }
    const simNodes: SimNode[] = [];
    const ctx = this.ctx;
    const speciesOf = opts.orthogroupPooling === 'species' ? (pid: string) => this.net.nodeIndex.get(pid)?.species : undefined;
    eles.nodes().forEach((n) => {
      if (n.hasClass('hub') || n.isParent()) return;
      let members: string[] | undefined = n.hasClass('ogroup') ? (n.data('members') as string[]) : undefined;
      // Under a context, an orthogroup is described by its visible members only (as are its pie and size).
      if (members && ctx) {
        const shown = members.filter((pid) => ctx.visibleNodes.has(pid));
        if (shown.length) members = shown;
      }
      const pid = n.data('protein') as string | undefined;
      let vec = members ? pooledVector(space, members, speciesOf) : pid ? space.vectors.get(pid) : undefined;
      // A clone sits in one compartment: its compartment terms collapse onto that compartment.
      if (vec && n.hasClass('clone')) vec = cloneVector(vec, n.data('compartment') as string);
      simNodes.push({
        id: n.id(),
        radius: this.styleEnabled ? Math.max(n.outerWidth(), 10) / 2 : 15,
        vec,
        ...(incremental ? { start: { ...n.position() } } : {}),
      });
    });
    const ids = new Set(simNodes.map((x) => x.id));
    const simEdges: SimEdge[] = [];
    const L = opts.idealEdgeLength ?? 75;
    eles.edges().forEach((e) => {
      if (e.hasClass('hubedge') || !ids.has(e.source().id()) || !ids.has(e.target().id())) return;
      // clones of one protein are tied loosely (they belong to different compartments), as in the fcose layout
      const loose = e.hasClass('identity');
      simEdges.push({ source: e.source().id(), target: e.target().id(), length: loose ? 3 * L : L, elasticity: loose ? 0.05 : 0.45 });
    });
    // orthogroup boxes: tie the members of a box together (the box itself is not part of the simulation)
    if (this.mode === 'orthogroups') {
      const first = new Map<string, string>();
      for (const sn of simNodes) {
        const og = this.cy.getElementById(sn.id).data('orthogroup') as string | undefined;
        if (!og) continue;
        const head = first.get(og);
        if (head === undefined) first.set(og, sn.id);
        else simEdges.push({ source: head, target: sn.id, length: 0.8 * L, elasticity: 0.7 });
      }
    }
    const res = await runAnchoredAsync(simNodes, simEdges, space, opts, {
      cancelled: () => this.destroyed || run !== this.layoutRun,
      onProgress: (f) => this.cy.emit('layoutprogress', [f] as never),
    });
    if (!res || this.destroyed || run !== this.layoutRun) return false;
    this.cy.batch(() => {
      for (const [id, p] of res.positions) this.cy.getElementById(id).position({ ...p });
      eles.nodes('.hub').forEach((hub) => {
        const c = res.termCentres.get(`compartments:${hub.data('compartment') as string}`);
        if (c) hub.position({ ...c });
      });
    });
    return true;
  }

  /**
   * Hairball metrics of what is currently shown (call after `layout()` for meaningful crossings).
   * Intended for before/after comparisons of contextualisation.
   */
  metrics(): HairballMetrics {
    this.assertAlive();
    const shown = this.cy.elements().not(OFF_SELECTOR).not(EXPANDED_OFF);
    const grouped = this.mode === 'orthogroup-nodes';

    // Visible proteins, independent of how they are drawn (for orthogroup nodes: their visible members).
    const proteinIds = new Set<string>();
    if (grouped) {
      const ctx = this.ctx;
      shown.nodes('.ogroup').forEach((n) => {
        for (const pid of n.data('members') as string[]) if (!ctx || ctx.visibleNodes.has(pid)) proteinIds.add(pid);
      });
    } else {
      shown.nodes('.protein').forEach((n) => {
        proteinIds.add(n.data('protein') as string);
      });
    }

    // Same definitions in every mode, so the numbers can be compared across modes.
    const all = new Map<string, number>();
    const primary = new Map<string, number>();
    const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
    for (const pid of proteinIds) {
      const p = this.net.nodeIndex.get(pid);
      if (!p) continue;
      for (const c of p.compartments) inc(all, c.id);
      inc(primary, p.primary);
    }
    const record = (m: Map<string, number>) => Object.fromEntries([...m].sort((x, y) => (x[0] < y[0] ? -1 : 1)));
    const maxOf = (m: Map<string, number>) => Math.max(0, ...m.values());

    const segments: Segment[] = [];
    const seg = (e: EdgeSingular, key?: number): void => {
      segments.push({
        key,
        a: { ...e.source().position() },
        b: { ...e.target().position() },
        u: e.source().id(),
        v: e.target().id(),
      });
    };
    let visibleNodes: number;
    let visibleEdges: number;
    if (grouped) {
      const ogEdges = shown.edges('.ogedge');
      ogEdges.forEach(seg);
      visibleNodes = shown.nodes('.ogroup').length;
      visibleEdges = ogEdges.length;
    } else {
      const edgeIds = new Set<number>();
      shown.edges('.interaction').forEach((e) => {
        edgeIds.add(e.data('index') as number);
        seg(e, e.data('index') as number);
      });
      visibleNodes = proteinIds.size;
      visibleEdges = edgeIds.size;
    }

    return {
      visibleNodes,
      visibleEdges,
      edgeCrossings: countCrossings(segments),
      nodesPerCompartment: record(all),
      maxNodesPerCompartment: maxOf(all),
      nodesPerPrimaryCompartment: record(primary),
      maxNodesPerPrimaryCompartment: maxOf(primary),
      ...this.territoryMetrics(),
    };
  }

  /* ------------------------------------------------------------ semantic zoom */

  /** Orthogroup node ids currently shown expanded into their member proteins. */
  get expandedOrthogroups(): string[] {
    return [...this.expanded];
  }

  /**
   * Show an orthogroup node (id `og:X`, orthogroup id `X`, or any member protein id) as a box around its member
   * proteins, with the member-level interactions instead of the aggregated edges. Needs the 'orthogroup-nodes' mode.
   * Members start on a spiral around the node's position; run `layout()` to arrange them with the rest.
   * Returns the node ids that changed.
   */
  expandOrthogroup(ids: string | string[]): string[] {
    return this.setExpanded(ids, true, false);
  }

  /** Collapse expanded orthogroups back to single nodes. */
  collapseOrthogroup(ids: string | string[]): string[] {
    return this.setExpanded(ids, false, false);
  }

  /** Expand every visible orthogroup, smallest first, until `maxMembers` (default 150) member proteins are shown. */
  expandAll(options: { maxMembers?: number } = {}): string[] {
    this.assertGrouped('expandAll');
    let budget = options.maxMembers ?? 150;
    const open = this.cy
      .nodes('.ogroup')
      .not(OFF_SELECTOR)
      .filter((n: NodeSingular) => !this.expanded.has(n.id()) && this.shownMembers(n) >= 2)
      .sort((a: NodeSingular, b: NodeSingular) => this.shownMembers(a) - this.shownMembers(b));
    const pick: string[] = [];
    open.forEach((n: NodeSingular) => {
      const k = this.shownMembers(n);
      if (k > budget) return;
      budget -= k;
      pick.push(n.id());
    });
    return this.setExpanded(pick, true, false);
  }

  collapseAll(): string[] {
    return this.setExpanded([...this.expanded], false, false);
  }

  /**
   * Expand and collapse automatically with the zoom level: from `zoom` upwards the orthogroups in view are expanded
   * (nearest to the centre first, at most `maxMembers` proteins at once), below it those expansions are undone.
   * Pass `false` or `null` to switch it off. Expansions made with `expandOrthogroup` are never undone by it.
   */
  setSemanticZoom(options: SemanticZoomOptions | boolean | null = true): void {
    this.assertAlive();
    this.cy.off('viewport', this.onViewport);
    if (options === null || options === false) {
      this.zoomOptions = null;
      if (this.autoExpanded.size) this.setExpanded([...this.autoExpanded], false, true);
      return;
    }
    const o = typeof options === 'object' ? options : {};
    this.zoomOptions = { zoom: o.zoom ?? 1.5, maxMembers: o.maxMembers ?? 150 };
    this.cy.on('viewport', this.onViewport);
    this.updateSemanticZoom();
  }

  private assertGrouped(what: string): void {
    this.assertAlive();
    if (this.mode !== 'orthogroup-nodes') throw new Error(`${what}() needs the 'orthogroup-nodes' mode.`);
  }

  private shownMembers(n: NodeSingular): number {
    return (n.data('nShown') as number | undefined) ?? (n.data('members') as string[]).length;
  }

  /** Collapsed node id for an orthogroup node id, an orthogroup id or a member protein id. */
  private resolveGroup(id: string): string | null {
    for (const cand of [id, orthogroupNodeId(id)]) {
      const n = this.cy.getElementById(cand);
      if (n.nonempty() && n.hasClass('ogroup')) return cand;
    }
    return this.groupOf.get(id) ?? null;
  }

  private setExpanded(ids: string | string[], open: boolean, auto: boolean): string[] {
    this.assertGrouped(open ? 'expandOrthogroup' : 'collapseOrthogroup');
    const changed: string[] = [];
    for (const raw of Array.isArray(ids) ? ids : [ids]) {
      const id = this.resolveGroup(raw);
      if (!id) continue;
      if (open) {
        const members = this.cy.getElementById(id).data('members') as string[];
        if (members.length < 2 || this.expanded.has(id)) continue;
        this.expanded.add(id);
        if (auto) this.autoExpanded.add(id);
        else this.autoExpanded.delete(id);
      } else {
        if (!this.expanded.delete(id)) continue;
        this.autoExpanded.delete(id);
      }
      changed.push(id);
    }
    if (!changed.length) return changed;
    this.applyContext();
    for (const id of changed) {
      if (open) this.emit('expand', { orthogroup: id, members: this.cy.getElementById(id).data('members') as string[], auto });
      else this.emit('collapse', { orthogroup: id, auto });
    }
    return changed;
  }

  private updateSemanticZoom(): void {
    const z = this.zoomOptions;
    if (!z || this.mode !== 'orthogroup-nodes') return;
    if (this.cy.zoom() < z.zoom) {
      if (this.autoExpanded.size) this.setExpanded([...this.autoExpanded], false, true);
      return;
    }
    const ext = this.cy.extent();
    const everything = !(ext.w > 0 && ext.h > 0); // no viewport (headless): everything counts as in view
    const inView = (p: Pos) => everything || (p.x >= ext.x1 && p.x <= ext.x2 && p.y >= ext.y1 && p.y <= ext.y2);
    const leave = [...this.autoExpanded].filter((id) => {
      const n = this.cy.getElementById(id);
      return n.empty() || !inView(n.position());
    });
    let used = 0;
    for (const id of this.expanded) if (!leave.includes(id)) used += this.shownMembers(this.cy.getElementById(id));
    const cx = everything ? 0 : (ext.x1 + ext.x2) / 2;
    const cy = everything ? 0 : (ext.y1 + ext.y2) / 2;
    const near = this.cy
      .nodes('.ogroup')
      .not(OFF_SELECTOR)
      .filter((n: NodeSingular) => !this.expanded.has(n.id()) && this.shownMembers(n) >= 2 && inView(n.position()))
      .sort((a: NodeSingular, b: NodeSingular) => {
        const da = Math.hypot(a.position().x - cx, a.position().y - cy);
        const db = Math.hypot(b.position().x - cx, b.position().y - cy);
        return da - db;
      });
    const pick: string[] = [];
    near.forEach((n: NodeSingular) => {
      const k = this.shownMembers(n);
      if (used + k > z.maxMembers) return;
      used += k;
      pick.push(n.id());
    });
    if (leave.length) this.setExpanded(leave, false, true);
    if (pick.length) this.setExpanded(pick, true, true);
  }

  /** Remove the member nodes and edges of expanded orthogroups, remembering where they were. Returns the box centres. */
  private dropMembers(): Map<string, Pos> {
    const open = new Map<string, Pos>();
    const { cy } = this;
    if (cy.nodes('.member').empty() && cy.nodes('.og-open').empty()) return open;
    cy.nodes('.og-open').forEach((n) => {
      open.set(n.id(), { ...n.position() });
    });
    cy.nodes('.member').forEach((n) => {
      this.memberPos.set(n.id(), { ...n.position() });
    });
    cy.batch(() => {
      cy.edges('.mEdge').remove();
      cy.nodes('.member').remove();
      cy.nodes('.og-open').removeClass('og-open');
      cy.edges(EXPANDED_OFF).removeClass('ex-off');
    });
    return open;
  }

  /** Build the member proteins and member-level edges of the expanded orthogroups (after the context was applied). */
  private applyExpansion(prev: Map<string, Pos>): void {
    const { cy } = this;
    const ctx = this.ctx;
    this.proteinNodes = new Map(this.baseProteinNodes);
    const open = [...this.expanded]
      .map((id) => cy.getElementById(id))
      .filter((n) => n.nonempty() && n.hasClass('ogroup') && !n.is('.ctx-hidden, .ctx-dim'));
    const openIds = new Set(open.map((n) => n.id()));
    for (const [id, p] of prev) if (!openIds.has(id)) cy.getElementById(id).position(p);
    if (!open.length) return;

    const off = ctx ? (ctx.options.display === 'hide' ? 'ctx-hidden' : 'ctx-dim') : '';
    const GOLDEN = 2.399963229728653;
    cy.batch(() => {
      for (const og of open) {
        const members = og.data('members') as string[];
        const centre = prev.get(og.id()) ?? { ...og.position() };
        og.addClass('og-open');
        members.forEach((pid, k) => {
          const p = this.net.nodeIndex.get(pid)!;
          const sp = p.species ? this.net.species.get(p.species) : undefined;
          const r = 22 * Math.sqrt(k + 0.5);
          const at = this.memberPos.get(pid) ?? { x: centre.x + r * Math.cos(k * GOLDEN), y: centre.y + r * Math.sin(k * GOLDEN) };
          const color = (id: string) => this.net.compartments.get(id)!.color;
          const node = cy.add({
            group: 'nodes',
            data: {
              id: pid,
              protein: pid,
              label: p.label,
              primary: p.primary,
              color: color(p.primary),
              parent: og.id(),
              ...(sp ? { species: sp.id, speciesColor: sp.color } : {}),
              ...pieData(p.compartments.map((c) => ({ color: color(c.id), pct: c.fraction * 100 }))),
            },
            classes: 'protein pie member',
            position: at,
          } as ElementDefinition);
          this.proteinNodes.set(pid, [pid]);
          if (!ctx) return;
          node.addClass(ctx.visibleNodes.has(pid) ? stateClass(ctx, pid) : off);
          const v = ctx.values.get(pid);
          if (v !== undefined) {
            node.data('expr', v);
            node.data('ctxColor', ctx.metric === 'log2fc' ? divergingColor(v, ctx.scaleMax) : sequentialColor(v, ctx.scaleMax));
            node.data('ctxSize', sizeFor(v, ctx.scaleMax));
          }
        });
      }
      const endpoint = (pid: string) => (openIds.has(this.groupOf.get(pid) ?? '') ? pid : this.groupOf.get(pid)!);
      const parents = cy.edges('.ogedge').filter((e) => openIds.has(e.data('source') as string) || openIds.has(e.data('target') as string));
      parents.forEach((e) => {
        e.addClass('ex-off');
        const forward = (ne: { source: string }) => this.groupOf.get(ne.source) === e.data('source');
        for (const idx of e.data('indices') as number[]) {
          const ne = this.net.edges[idx];
          const [a, b] = forward(ne) ? [ne.source, ne.target] : [ne.target, ne.source];
          const classes = ['interaction', 'ogedge', 'mEdge'];
          if (e.hasClass('ogmerged')) classes.push('ogmerged');
          if (e.hasClass('ef-off')) classes.push('ef-off');
          if (ctx && !ctx.visibleEdges.has(idx)) classes.push(off);
          cy.add({
            group: 'edges',
            data: {
              ...e.data(),
              id: `mx:${idx}`,
              source: endpoint(a),
              target: endpoint(b),
              indices: [idx],
              index: idx,
              count: 1,
              width: 2,
              weight: ne.weight,
              evidence: ne.evidence,
              parentEdge: e.id(),
            },
            classes: classes.join(' '),
          } as ElementDefinition);
        }
      });
    });
  }

  /* ------------------------------------------------------------ inspection, selection, search */

  /** Displayed protein and orthogroup nodes that are not hidden (an expanded orthogroup's box is not one). */
  private shownNodes(): NodeCollection {
    return this.cy.nodes('.protein, .ogroup').not(OFF_SELECTOR).not('.og-open');
  }

  private degreeOf(n: NodeSingular): number {
    return n.connectedEdges('.interaction').not(OFF_SELECTOR).not(EXPANDED_OFF).length;
  }

  private labelOfProtein(pid: string): string {
    return this.net.nodeIndex.get(pid)?.label ?? pid;
  }

  /**
   * What the element at `id` stands for, for tooltips and screen readers: a node (protein or orthogroup) or an
   * interaction (with its evidence), or null for helper elements.
   */
  info(id: string): NodeInfo | EdgeInfo | null {
    this.assertAlive();
    const el = this.cy.getElementById(id);
    if (el.empty()) return null;
    return el.isEdge() ? this.edgeInfo(el as unknown as EdgeSingular) : this.nodeInfo(el as unknown as NodeSingular);
  }

  private nodeInfo(n: NodeSingular): NodeInfo | null {
    const isGroup = n.hasClass('ogroup');
    const pid = n.data('protein') as string | undefined;
    if (!isGroup && !pid) return null;
    const all = isGroup ? (n.data('members') as string[]) : [pid!];
    const shown = this.membersOfNode(n);
    const shares = [...this.compartmentSharesOfNode(n)].sort((a, b) => b[1] - a[1]);
    const compartments = shares.map(([cid, fraction]) => ({ id: cid, label: this.net.compartments.get(cid)?.label ?? cid, fraction }));
    const annotations: Record<string, string[]> = {};
    for (const m of shown) {
      for (const [k, vals] of Object.entries(this.net.nodeIndex.get(m)?.annotations ?? {})) {
        const list = (annotations[k] ??= []);
        for (const v of vals) if (!list.includes(v)) list.push(v);
      }
    }
    const expr = n.data('expr') as number | undefined;
    const expression =
      this.ctx && expr !== undefined ? { condition: this.ctx.options.condition, metric: this.ctx.metric, value: expr } : null;
    const state = n.hasClass('active') ? 'active' : n.hasClass('linker') ? 'linker' : n.hasClass('unmeasured') ? 'unmeasured' : 'plain';
    const degree = this.degreeOf(n);
    const label = (n.data('label') as string | undefined) ?? n.id();
    const sp = isGroup ? undefined : this.net.nodeIndex.get(pid!)?.species;
    const comp = compartments
      .slice(0, 3)
      .map((c) => `${c.label} ${Math.round(c.fraction * 100)}%`)
      .join(', ');
    const parts: string[] = [];
    if (isGroup) {
      const counts = new Map<string, number>();
      for (const m of shown) {
        const s = this.net.nodeIndex.get(m)?.species ?? 'unknown';
        counts.set(s, (counts.get(s) ?? 0) + 1);
      }
      const spText = [...counts].map(([s, k]) => `${k} ${this.net.species.get(s)?.label ?? s}`).join(', ');
      parts.push(`Orthogroup ${label}: ${shown.length} protein${shown.length === 1 ? '' : 's'}${spText ? ` (${spText})` : ''}`);
    } else {
      parts.push(`Protein ${label}${sp ? ` (${this.net.species.get(sp)?.label ?? sp})` : ''}`);
    }
    if (comp) parts.push(`compartments: ${comp}`);
    parts.push(`${degree} visible interaction${degree === 1 ? '' : 's'}`);
    if (expression)
      parts.push(`${expression.metric === 'log2fc' ? 'log2FC' : 'abundance'} ${expression.value.toFixed(2)} in ${expression.condition}`);
    if (state === 'linker') parts.push('shown as a linker');
    if (state === 'unmeasured') parts.push(`not measured in ${this.ctx?.options.condition ?? 'this condition'}`);
    const ann = Object.entries(annotations)
      .map(([k, v]) => `${k}: ${v.slice(0, 3).join(', ')}${v.length > 3 ? ', ...' : ''}`)
      .join('; ');
    if (ann) parts.push(ann);
    const og = isGroup ? undefined : this.net.orthogroupOf.get(pid!);
    return {
      kind: isGroup ? 'orthogroup' : 'protein',
      id: n.id(),
      label,
      species: sp,
      compartments,
      annotations,
      expression,
      degree,
      orthogroup: og ? (this.net.orthogroups.find((x) => x.id === og)?.label ?? og) : undefined,
      members: isGroup
        ? all.map((m) => ({
            id: m,
            label: this.labelOfProtein(m),
            species: this.net.nodeIndex.get(m)?.species,
            visible: shown.includes(m),
          }))
        : undefined,
      state,
      summary: `${parts.join('; ')}.`,
    };
  }

  private edgeInfo(e: EdgeSingular): EdgeInfo | null {
    if (!e.hasClass('interaction')) return null;
    const ogEdge = e.hasClass('ogedge');
    const indices: number[] = ogEdge ? (e.data('indices') as number[]) : [e.data('index') as number];
    const interactions = indices.map((i) => {
      const ne = this.net.edges[i];
      return {
        source: ne.source,
        target: ne.target,
        weight: ne.weight,
        evidence: [...ne.evidence],
        layer: ne.layer,
        scores: { ...ne.scores },
      };
    });
    const evidence = [...new Set(interactions.flatMap((x) => x.evidence))];
    const layers = [...new Set(interactions.map((x) => x.layer))];
    const species = (e.data('species') as string | undefined) || null;
    const name = (id: string) =>
      ogEdge ? ((e.cy().getElementById(id).data('label') as string | undefined) ?? id) : this.labelOfProtein(id);
    const a = name(e.data('source') as string);
    const b = name(e.data('target') as string);
    const category = e.data('category') as string | undefined;
    const present = e.data('present') as string[] | undefined;
    const testable = e.data('testable') as string[] | undefined;
    const conservation = e.data('conservation') as number | null | undefined;
    const parts = [`Interaction ${a} – ${b}`];
    if (ogEdge) parts.push(`${interactions.length} underlying interaction${interactions.length === 1 ? '' : 's'}`);
    else parts.push(`weight ${interactions[0].weight}`);
    if (species) parts.push(this.net.species.get(species)?.label ?? species);
    if (category && this.edgeView.style === 'merged') {
      parts.push(
        category === 'conserved'
          ? `${CATEGORY_LABELS.conserved} comparable units`
          : category === 'specific'
            ? `${CATEGORY_LABELS.specific} unit: ${(present ?? []).join(', ')}`
            : category === 'partial'
              ? `${CATEGORY_LABELS.partial} units: ${(present ?? []).join(', ')} of ${(testable ?? []).join(', ')}`
              : category === 'untestable'
                ? `${CATEGORY_LABELS.untestable} (fewer than two comparable units)`
                : CATEGORY_LABELS.cross,
      );
    }
    if (this.fullNet.layers.length > 1) parts.push(`layer ${layers.join(', ')}`);
    if (!ogEdge) {
      const sc = Object.entries(interactions[0].scores);
      if (sc.length) parts.push(sc.map(([k, v]) => `${k} ${Number.isInteger(v) ? v : v.toFixed(2)}`).join(', '));
    }
    parts.push(
      evidence.length ? `evidence: ${evidence.slice(0, 4).join(', ')}${evidence.length > 4 ? ', ...' : ''}` : 'no evidence recorded',
    );
    return {
      kind: 'interaction',
      id: e.id(),
      source: e.data('source') as string,
      target: e.data('target') as string,
      interactions,
      species,
      category,
      conservation,
      presentIn: present,
      testableIn: testable,
      evidence,
      summary: `${parts.join('; ')}.`,
    };
  }

  /** Visible proteins and orthogroups whose id, label or annotation value contains `query` (case-insensitive), best match first. */
  search(query: string, options: { limit?: number } = {}): SearchHit[] {
    this.assertAlive();
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const rank = (text: string) => (text === q ? 0 : text.startsWith(q) ? 1 : text.includes(q) ? 2 : -1);
    const found: Array<SearchHit & { r: number }> = [];
    const visible = (id: string) => {
      const n = this.cy.getElementById(id);
      return n.nonempty() && !n.is(OFF_SELECTOR);
    };
    for (const p of this.net.nodes) {
      const nodeId = this.proteinNodes.get(p.id)?.find(visible);
      if (!nodeId) continue;
      let best = Math.min(...[rank(p.id.toLowerCase()), rank(p.label.toLowerCase())].map((r) => (r < 0 ? 9 : r)));
      let matched = rank(p.id.toLowerCase()) >= 0 && rank(p.id.toLowerCase()) <= rank(p.label.toLowerCase()) ? 'id' : 'label';
      if (best === 9) {
        for (const [k, vals] of Object.entries(p.annotations)) {
          if (vals.some((v) => v.toLowerCase().includes(q))) {
            best = 3;
            matched = `annotation:${k}`;
            break;
          }
        }
      }
      if (best < 9) found.push({ kind: 'protein', nodeId, id: p.id, label: p.label, matched, r: best });
    }
    for (const og of this.net.orthogroups) {
      const nodeId = this.mode === 'orthogroup-nodes' || this.mode === 'orthogroups' ? orthogroupNodeId(og.id) : null;
      if (!nodeId || !visible(nodeId)) continue;
      const r = Math.min(...[rank(og.id.toLowerCase()), rank(og.label.toLowerCase())].map((x) => (x < 0 ? 9 : x)));
      if (r < 9) found.push({ kind: 'orthogroup', nodeId, id: og.id, label: og.label, matched: 'label', r });
    }
    return found
      .sort((a, b) => a.r - b.r || a.label.localeCompare(b.label))
      .slice(0, options.limit ?? 20)
      .map(({ r: _r, ...hit }) => hit);
  }

  /** Current selection as protein ids and Cytoscape node ids. */
  getSelection(): { proteins: string[]; nodeIds: string[] } {
    this.assertAlive();
    const nodes = this.cy.nodes(':selected');
    const proteins = new Set<string>();
    nodes.forEach((n: NodeSingular) => {
      if (n.hasClass('ogroup') || n.data('protein')) for (const m of this.membersOfNode(n)) proteins.add(m);
    });
    return { proteins: [...proteins], nodeIds: nodes.map((n: NodeSingular) => n.id()) };
  }

  /**
   * Select nodes by protein id, node id or overlay group (all visible members of one bubble or territory value).
   * Replaces the current selection; an empty target or `null` clears it. Emits `select`.
   */
  select(
    target: SelectionTarget | string[] | null,
    source: ContextNetEventMap['select']['source'] = 'api',
  ): { proteins: string[]; nodeIds: string[] } {
    this.assertAlive();
    const t: SelectionTarget = target === null ? {} : Array.isArray(target) ? { proteins: target } : target;
    const ids = new Set<string>();
    for (const pid of t.proteins ?? []) for (const id of this.proteinNodes.get(pid) ?? []) ids.add(id);
    for (const id of t.nodeIds ?? []) ids.add(id);
    if (t.group) {
      const g = this.getAnnotationGroups(t.group.key).find((x) => x.value === t.group!.value);
      if (!g) throw new Error(`No visible group "${t.group.value}" for key "${t.group.key}".`);
      for (const id of g.nodeIds) ids.add(id);
    }
    this.selecting = true;
    try {
      this.cy.batch(() => {
        this.cy.nodes(':selected').unselect();
        for (const id of ids) {
          const n = this.cy.getElementById(id);
          if (n.nonempty() && !n.is(OFF_SELECTOR)) n.select();
        }
      });
    } finally {
      this.selecting = false;
    }
    const sel = this.getSelection();
    this.emit('select', { ...sel, source });
    return sel;
  }

  clearSelection(): void {
    this.select(null);
  }

  private selecting = false;
  private readonly onNativeSelect = () => {
    if (this.selecting || this.nativeSelectQueued) return;
    this.nativeSelectQueued = true;
    queueMicrotask(() => {
      this.nativeSelectQueued = false;
      if (!this.destroyed) this.emit('select', { ...this.getSelection(), source: 'click' });
    });
  };
  private nativeSelectQueued = false;

  /** Select the best search match and bring it into view. Returns the hit, or null. */
  focus(query: string): SearchHit | null {
    const hit = this.search(query, { limit: 1 })[0] ?? null;
    if (!hit) return null;
    this.select({ nodeIds: [hit.nodeId] }, 'search');
    const n = this.cy.getElementById(hit.nodeId);
    if (this.cy.container()) this.cy.animate({ center: { eles: n }, zoom: Math.max(this.cy.zoom(), 1.2) }, { duration: 250 });
    return hit;
  }

  /** Bubbles and territory regions that contain a point in model coordinates (bubbles first, smallest first). */
  hitTest(point: { x: number; y: number }): OverlayHit[] {
    this.assertAlive();
    const hits: OverlayHit[] = [];
    const members = (nodeIds: string[]) => {
      const set = new Set<string>();
      for (const id of nodeIds) {
        const n = this.cy.getElementById(id);
        if (n.nonempty()) for (const m of this.membersOfNode(n)) set.add(m);
      }
      return [...set];
    };
    const paths = this.cy.container()?.querySelectorAll('svg path');
    const exact = paths && paths.length === this.bubbleMeta.length;
    const candidates: Array<{ meta: BubbleMeta; area: number }> = [];
    this.bubbleMeta.forEach((meta, i) => {
      if (exact) {
        const el = paths[i] as unknown as SVGGeometryElement;
        if (typeof el.isPointInFill === 'function' && el.isPointInFill(new DOMPoint(point.x, point.y))) {
          const bb = el.getBBox();
          candidates.push({ meta, area: bb.width * bb.height });
        }
        return;
      }
      const bb = this.cy
        .nodes()
        .filter((n: NodeSingular) => meta.nodeIds.includes(n.id()))
        .boundingBox({ includeLabels: false });
      const pad = 12;
      if (point.x >= bb.x1 - pad && point.x <= bb.x2 + pad && point.y >= bb.y1 - pad && point.y <= bb.y2 + pad) {
        candidates.push({ meta, area: (bb.w + 2 * pad) * (bb.h + 2 * pad) });
      }
    });
    candidates.sort((a, b) => a.area - b.area);
    for (const { meta } of candidates) {
      hits.push({
        overlay: 'bubble',
        key: meta.key,
        value: meta.value,
        color: meta.color,
        proteins: members(meta.nodeIds),
        nodeIds: meta.nodeIds,
      });
    }
    const lf = this.lastField;
    if (lf && this.wantsTerritories) {
      const f = lf.field;
      const i = Math.floor((point.x - f.x0) / f.cell);
      const j = Math.floor((point.y - f.y0) / f.cell);
      if (i >= 0 && j >= 0 && i < f.cols && j < f.rows) {
        const k = f.owner[j * f.cols + i];
        if (k >= 0) {
          const def = this.overlayDefs(lf.by).get(f.ids[k]);
          const g = def ? this.getAnnotationGroups(lf.by).find((x) => x.value === def.label) : undefined;
          if (def && g)
            hits.push({ overlay: 'territory', key: lf.by, value: def.label, color: def.color, proteins: g.proteins, nodeIds: g.nodeIds });
        }
      }
    }
    return hits;
  }

  /**
   * Make the overlays clickable: a click on a bubble or territory selects its members, a click on empty
   * background clears the selection. Native node selection is reported as `select` events too.
   * Returns a function that removes the handlers.
   */
  enableOverlayClick(): () => void {
    this.assertAlive();
    const onTap = (e: { target: unknown; position: { x: number; y: number } }) => {
      if (e.target !== this.cy) return;
      const hit = this.hitTest(e.position)[0];
      if (hit) this.select({ nodeIds: hit.nodeIds }, 'click');
      else this.select(null, 'click');
    };
    this.cy.on('tap', onTap as never);
    this.cy.on('select unselect', 'node', this.onNativeSelect);
    return () => {
      this.cy.off('tap', onTap as never);
      this.cy.off('select unselect', 'node', this.onNativeSelect);
    };
  }

  /**
   * Keyboard and screen-reader support for the canvas: arrow keys move between nodes, Enter expands or collapses an
   * orthogroup, Escape clears, +/- zoom, D reads the description. Adds a live region that announces the selection.
   * Returns a function that removes everything it added.
   */
  enableKeyboard(): () => void {
    this.assertAlive();
    return attachKeyboard(this.cy, {
      info: (id) => this.info(id),
      describe: () => this.describe().text,
      select: (nodeIds) => this.select({ nodeIds }, 'keyboard'),
      toggle: (id) => {
        if (this.mode !== 'orthogroup-nodes') return;
        const n = this.cy.getElementById(id);
        const g = n.hasClass('member') ? (n.data('parent') as string) : id;
        if (this.expanded.has(g)) this.collapseOrthogroup(g);
        else this.expandOrthogroup(g);
      },
    });
  }

  /* ------------------------------------------------------------ description and ranking */

  /**
   * A plain-language summary of what is shown (counts, species, compartments, context, overlays, conservation
   * and the top candidates) as text and as data. Meant for captions, alt text, screen readers and LLM prompts.
   */
  describe(options: { maxGroups?: number; maxCandidates?: number } = {}): NetworkDescription {
    this.assertAlive();
    const ctx = this.ctx;
    const shownPids = this.net.nodes.map((n) => n.id).filter((id) => !ctx || ctx.visibleNodes.has(id));
    const shownSet = new Set(shownPids);
    const countBy = (pick: (pid: string) => string[]) => {
      const m = new Map<string, number>();
      for (const pid of shownPids) for (const k of pick(pid)) m.set(k, (m.get(k) ?? 0) + 1);
      return m;
    };
    const species = [...countBy((pid) => [this.net.nodeIndex.get(pid)?.species ?? '']).entries()]
      .filter(([id]) => id)
      .map(([id, proteins]) => ({ id, label: this.net.species.get(id)?.label ?? id, proteins }));
    const comp = countBy((pid) => {
      const p = this.net.nodeIndex.get(pid)!;
      return p.compartments.filter((c) => c.fraction >= 0.2 || c.id === p.primary).map((c) => c.id);
    });
    const compartments = [...comp]
      .map(([id, proteins]) => ({ id, label: this.net.compartments.get(id)?.label ?? id, proteins }))
      .sort((a, b) => b.proteins - a.proteins);
    const interactionsShown = ctx ? ctx.visibleEdges.size : this.net.edges.length;
    const maxGroups = options.maxGroups ?? 6;
    const groups = this.bubbleKey
      ? this.getAnnotationGroups()
          .filter((g) => g.nodeIds.length >= 2 && (this.bubbleMinSpecies <= 1 || g.species.length >= this.bubbleMinSpecies))
          .sort((a, b) => b.proteins.length - a.proteins.length)
          .slice(0, maxGroups)
          .map((g) => ({ value: g.value, proteins: g.proteins.length, species: g.species.length }))
      : [];
    const edgeAnalysis = this.mode === 'orthogroup-nodes' && this.net.units.length <= MAX_ANALYSIS_UNITS ? this.edgeAnalysis() : null;
    const candidates = this.findCandidates({ limit: options.maxCandidates ?? 5 });
    const keyName = (k: string) => (k === COMPARTMENT_KEY ? 'compartment' : k);

    const modeText: Record<CompartmentMode, string> = {
      pie: 'pie view (one node per protein, compartments as pie slices)',
      clones: 'clone view (one node per protein and compartment)',
      bubbles: 'bubble view (compartments as overlays)',
      orthogroups: 'orthogroup box view',
      'orthogroup-nodes': 'collapsed orthogroup view (one node per orthogroup, pie = species)',
    };
    const text: string[] = [];
    text.push(
      `Protein interaction network in ${modeText[this.mode]}: ${shownSet.size} of ${this.net.nodes.length} proteins and ${interactionsShown} of ${this.net.edges.length} interactions are shown.`,
    );
    if (species.length) text.push(`Species: ${species.map((s) => `${s.label} (${s.proteins})`).join(', ')}.`);
    if (compartments.length)
      text.push(
        `Compartments (proteins with at least 20% share): ${compartments
          .slice(0, 6)
          .map((c) => `${c.label} (${c.proteins})`)
          .join(', ')}.`,
      );
    if (ctx) {
      const o = ctx.options;
      text.push(
        `Expression context: condition "${o.condition}", ${ctx.metric === 'log2fc' ? `|log2FC| >= ${o.threshold} (${o.direction})` : `abundance >= ${o.threshold}`}${o.maxP === Infinity ? '' : `, p <= ${o.maxP}`}; ${ctx.stats.activeNodes} active proteins and ${ctx.stats.linkerNodes} linkers${ctx.stats.unmeasuredNodes ? `, ${ctx.stats.unmeasuredNodes} shown without a measurement` : ''}.`,
      );
    }
    if (this.bubbleKey)
      text.push(
        groups.length
          ? `Bubbles group proteins by ${keyName(this.bubbleKey)}: ${groups.map((g) => `${g.value} (${g.proteins} proteins, ${g.species} species)`).join('; ')}.`
          : `Bubbles by ${keyName(this.bubbleKey)}: no group with two or more visible nodes.`,
      );
    if (this.hints) text.push(`The background shows ${this.hints.style} by ${keyName(this.hints.by)}.`);
    if (edgeAnalysis)
      text.push(
        `Orthogroup pairs: ${edgeAnalysis.pairs}; ${CATEGORY_LABELS.conserved} comparable units ${edgeAnalysis.conserved}, ${CATEGORY_LABELS.partial} ${edgeAnalysis.partial}, ${CATEGORY_LABELS.specific} ${edgeAnalysis.specific}, ${CATEGORY_LABELS.untestable} ${edgeAnalysis.untestable}, ${CATEGORY_LABELS.cross} ${edgeAnalysis.crossOnly} (${CATEGORY_NOTE}).`,
      );
    if (this.expanded.size)
      text.push(
        `Expanded orthogroups: ${[...this.expanded].map((id) => (this.cy.getElementById(id).data('label') as string) ?? id).join(', ')}.`,
      );
    if (candidates.nodes.length)
      text.push(
        `Most notable ${candidates.nodes[0].kind}s: ${candidates.nodes.map((c) => `${c.label} (${c.reasons.slice(0, 2).join('; ')})`).join('; ')}.`,
      );
    if (candidates.interactions.length)
      text.push(
        `Most notable interactions: ${candidates.interactions.map((c) => `${c.label} (${c.reasons.slice(0, 2).join('; ')})`).join('; ')}.`,
      );
    if (this.net.warnings.length) text.push(`${this.net.warnings.length} data warning${this.net.warnings.length === 1 ? '' : 's'}.`);

    return {
      text: text.join(' '),
      mode: this.mode,
      proteins: { total: this.net.nodes.length, shown: shownSet.size },
      interactions: { total: this.net.edges.length, shown: interactionsShown },
      species,
      compartments,
      context: ctx
        ? {
            condition: ctx.options.condition,
            metric: ctx.metric,
            threshold: ctx.options.threshold,
            direction: ctx.options.direction,
            active: ctx.stats.activeNodes,
            linkers: ctx.stats.linkerNodes,
          }
        : null,
      overlays: { bubbleBy: this.bubbleKey, hints: this.hints ? `${this.hints.style} by ${keyName(this.hints.by)}` : null, groups },
      edgeAnalysis,
      expanded: [...this.expanded],
      candidates,
      warnings: [...this.net.warnings],
    };
  }

  /**
   * Rank what is shown by how notable it is, with the reasons. Nodes: connectivity, expression change, species
   * coverage (orthogroups) and multi-compartment localisation. Interactions ('orthogroup-nodes' mode): conservation
   * across the analysis units and the amount of underlying evidence. Scores are a reading aid, not statistics.
   */
  findCandidates(options: { limit?: number } = {}): { nodes: Candidate[]; interactions: Candidate[] } {
    this.assertAlive();
    const limit = options.limit ?? 10;
    const ctx = this.ctx;
    const nodes = this.shownNodes().filter((n: NodeSingular) => !n.hasClass('clone') || n.hasClass('primary'));
    const degrees = nodes.map((n: NodeSingular) => this.degreeOf(n));
    const maxDeg = Math.max(1, ...degrees);
    const nSpecies = this.net.species.size;
    const scored: Candidate[] = [];
    nodes.forEach((n: NodeSingular, i: number) => {
      const isGroup = n.hasClass('ogroup');
      const members = this.membersOfNode(n);
      const label = (n.data('label') as string | undefined) ?? n.id();
      const reasons: string[] = [];
      const deg = degrees[i];
      const degN = deg / maxDeg;
      let score = 0.4 * degN;
      if (deg > 0) reasons.push(`${deg} visible interaction${deg === 1 ? '' : 's'}`);
      const expr = n.data('expr') as number | undefined;
      if (ctx && expr !== undefined && ctx.scaleMax > 0) {
        score += 0.3 * Math.min(1, Math.abs(expr) / ctx.scaleMax);
        reasons.push(`${ctx.metric === 'log2fc' ? 'log2FC' : 'abundance'} ${expr.toFixed(2)} in ${ctx.options.condition}`);
      }
      if (isGroup && nSpecies > 1) {
        const sp = new Set(members.map((m) => this.net.nodeIndex.get(m)?.species).filter(Boolean));
        score += 0.2 * (sp.size / nSpecies);
        if (sp.size > 1) reasons.push(`members in ${sp.size} of ${nSpecies} species`);
      }
      const nComp = [...this.compartmentSharesOfNode(n)].filter(([, f]) => f >= 0.2).length;
      if (nComp > 1) {
        score += 0.1;
        reasons.push(`localised in ${nComp} compartments`);
      }
      if (score > 0)
        scored.push({
          kind: isGroup ? 'orthogroup' : 'protein',
          id: isGroup ? n.id() : (n.data('protein') as string),
          label,
          score: Math.round(score * 1000) / 1000,
          reasons,
        });
    });
    scored.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));

    const interactions: Candidate[] = [];
    if (this.mode === 'orthogroup-nodes' && this.net.units.length >= 2) {
      const seen = new Set<string>();
      const label = (id: string) => (this.cy.getElementById(id).data('label') as string | undefined) ?? id;
      const weight: Record<string, number> = { conserved: 1, specific: 0.7, partial: 0.6, cross: 0.3, untestable: 0.2 };
      this.cy
        .edges('.ogedge')
        .not('.mEdge')
        .not(OFF_SELECTOR)
        .forEach((e: EdgeSingular) => {
          const a = e.data('source') as string;
          const b = e.data('target') as string;
          const k = pairKey(a, b);
          const cat = e.data('category') as string | undefined;
          if (!cat || seen.has(k) || a === b) return;
          seen.add(k);
          const count = (e.data('indices') as number[]).length;
          const present = (e.data('present') as string[] | undefined) ?? [];
          const testable = (e.data('testable') as string[] | undefined) ?? [];
          const reasons: string[] = [];
          if (cat === 'conserved') reasons.push(`recorded in all ${testable.length} comparable units`);
          else if (cat === 'specific')
            reasons.push(`recorded only in ${present.join(', ')} although comparable in ${testable.length} units`);
          else if (cat === 'partial') reasons.push(`recorded in ${present.length} of ${testable.length} comparable units`);
          else if (cat === 'untestable') reasons.push(`${CATEGORY_LABELS.untestable} (fewer than two comparable units)`);
          else reasons.push(CATEGORY_LABELS.cross);
          reasons.push(`${count} underlying interaction${count === 1 ? '' : 's'}`);
          interactions.push({
            kind: 'interaction',
            id: k,
            label: `${label(a)} – ${label(b)}`,
            score: Math.round((0.7 * (weight[cat] ?? 0) + 0.3 * Math.min(1, Math.log2(1 + count) / 4)) * 1000) / 1000,
            reasons,
          });
        });
      interactions.sort((x, y) => y.score - x.score || x.label.localeCompare(y.label));
    }
    return { nodes: scored.slice(0, limit), interactions: interactions.slice(0, limit) };
  }

  /* ------------------------------------------------------------ statistics */

  /**
   * Is the overlap of the interaction networks of the analysis units larger than chance? A permutation test on the
   * orthogroup pairs with a within-species interaction, using degree-preserving edge swaps (see
   * `ConservationTestResult`). Respects the active expression context. Needs at least two units (species or groups).
   */
  conservationTest(options: ConservationTestOptions = {}): ConservationTestResult {
    this.assertAlive();
    const ctx = this.ctx;
    const index = new Map<string, number>();
    const idx = (g: string) => {
      let i = index.get(g);
      if (i === undefined) index.set(g, (i = index.size));
      return i;
    };
    const groupOf = (pid: string) => {
      const og = this.net.orthogroupOf.get(pid);
      return og ? orthogroupNodeId(og) : `solo:${pid}`;
    };
    const perUnit: Record<string, PairList> = Object.fromEntries(this.net.units.map((u) => [u.id, [] as PairList]));
    const seen = new Set<string>();
    for (const e of this.net.edges) {
      if (ctx && !ctx.visibleEdges.has(e.index)) continue;
      const a = this.net.nodeIndex.get(e.source)!;
      const b = this.net.nodeIndex.get(e.target)!;
      if (!a.species || a.species !== b.species) continue;
      const unit = this.net.unitOf.get(a.species);
      const ga = groupOf(a.id);
      const gb = groupOf(b.id);
      if (!unit || ga === gb) continue;
      const k = `${unit}|${pairKey(ga, gb)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      perUnit[unit].push([idx(ga), idx(gb)]);
    }
    return runConservationTest(perUnit, index.size, options);
  }

  /**
   * Over-representation of the values of an annotation key (or of 'compartment') in a set of proteins, by the
   * hypergeometric test with Benjamini-Hochberg adjustment. Proteins without any value of the key are excluded from
   * both the set and the background, so annotation coverage does not drive the result.
   */
  enrichment(options: EnrichmentOptions): EnrichmentRow[] {
    this.assertAlive();
    this.assertOverlayKey(options.key);
    const ctx = this.ctx;
    const where = options.set ?? (ctx ? 'active' : undefined);
    let set: string[];
    if (where === undefined) throw new Error("enrichment() needs a set: pass `set`, or activate an expression context for 'active'.");
    else if (where === 'active' || where === 'visible') {
      if (!ctx) {
        if (where === 'active') throw new Error("enrichment(): the 'active' set needs an expression context.");
        set = this.net.nodes.map((n) => n.id);
      } else set = [...(where === 'active' ? ctx.active : ctx.visibleNodes)];
    } else if (Array.isArray(where)) set = where;
    else {
      const g = this.getAnnotationGroups(where.key).find((x) => x.value === where.value);
      if (!g) throw new Error(`No visible group "${where.value}" for key "${where.key}".`);
      set = g.proteins;
    }
    const labelOf = (cid: string) => this.net.compartments.get(cid)?.label ?? cid;
    const values = (pid: string): string[] => {
      const p = this.net.nodeIndex.get(pid);
      if (!p) return [];
      return options.key === COMPARTMENT_KEY
        ? p.compartments.filter((c) => c.fraction >= 0.2 || c.id === p.primary).map((c) => labelOf(c.id))
        : (p.annotations[options.key] ?? []);
    };
    return enrichmentRows(
      this.net.nodes.map((n) => n.id),
      set,
      values,
      options.minCount ?? 2,
    );
  }

  clearLayoutCache(): void {
    this.positionCache.clear();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.cy.off('viewport', this.onViewport);
    this.cy.off('select unselect', 'node', this.onNativeSelect);
    this.clearBubbles();
    this.dropTerritories();
    this.bubblePlugin?.destroy?.();
    this.bubblePlugin = null;
    this.cy.elements().remove();
    this.positionCache.clear();
    this.destroyed = true;
  }

  /* ------------------------------------------------------------ internals */

  /** False for headless cores, which have no style engine / node dimensions. */
  private get styleEnabled(): boolean {
    return (this.cy as unknown as { styleEnabled(): boolean }).styleEnabled();
  }

  private assertAlive(): void {
    if (this.destroyed) throw new Error('ContextNet was destroyed.');
  }

  private rebuild(): void {
    this.clearBubbles();
    this.positionCache.clear();
    const { elements, proteinNodes } = buildElements(this.net, this.mode, this.edgeView);
    this.baseProteinNodes = proteinNodes;
    this.proteinNodes = new Map(proteinNodes);
    this.groupOf = new Map();
    if (this.mode === 'orthogroup-nodes') for (const [pid, ids] of proteinNodes) this.groupOf.set(pid, ids[0]);
    this.cy.batch(() => {
      this.cy.elements().remove();
      this.cy.add(elements as ElementDefinition[]);
    });
    if (this.ctx || this.mode === 'orthogroup-nodes') this.applyContext();
    else this.refreshBubbles();
  }

  /** Context for the collapsed orthogroup graph: a group is shown when any member is. */
  private applyContextGrouped(): void {
    const { cy } = this;
    const ctx = this.ctx;
    const open = this.dropMembers();
    cy.batch(() => {
      cy.elements().removeClass('ctx-hidden ctx-dim active linker unmeasured');
      cy.nodes('.ogroup').removeData('ctxColor expr exprMixed');
      const off = ctx ? (ctx.options.display === 'hide' ? 'ctx-hidden' : 'ctx-dim') : '';
      cy.nodes('.ogroup').forEach((n) => {
        const members = n.data('members') as string[];
        const shown = ctx ? members.filter((m) => ctx.visibleNodes.has(m)) : members;
        n.data('nShown', shown.length);
        Object.assign(n.data(), pieData(speciesSlices(this.net, shown.length ? shown : members)));
        n.data('size', 22 + 7 * Math.sqrt(shown.length || members.length));
        if (!ctx) return;
        if (shown.length === 0) return void n.addClass(off);
        n.addClass(shown.some((m) => ctx.active.has(m)) ? 'active' : shown.every((m) => ctx.unmeasured.has(m)) ? 'unmeasured' : 'linker');
        const vals = shown.map((m) => ctx.values.get(m)).filter((v): v is number => v !== undefined);
        if (vals.length) {
          if (ctx.metric === 'log2fc') {
            // Strongest change, not the mean: an up- and a down-regulated paralog must not cancel to white.
            const strongest = vals.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a));
            n.data('expr', strongest);
            n.data('ctxColor', divergingColor(strongest, ctx.scaleMax));
            const act = shown.filter((m) => ctx.active.has(m)).map((m) => ctx.values.get(m) ?? 0);
            n.data('exprMixed', act.some((v) => v > 0) && act.some((v) => v < 0));
          } else {
            const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
            n.data('expr', mean);
            n.data('ctxColor', sequentialColor(mean, ctx.scaleMax));
          }
        }
      });
      cy.edges('.ogedge').removeClass('ef-off');
      const stats = computePairStats(
        this.net,
        this.groupOf,
        (i) => !ctx || ctx.visibleEdges.has(i),
        (pid) => !ctx || ctx.visibleNodes.has(pid),
      );
      const merged = this.edgeView.style === 'merged';
      const units = new Map(this.net.units.map((u) => [u.id, u]));
      cy.edges('.ogedge').forEach((e) => {
        const all = e.data('indices') as number[];
        const kept = ctx ? all.filter((i) => ctx.visibleEdges.has(i)) : all;
        e.data('count', kept.length);
        e.data('width', 1.5 + 1.2 * Math.log2(1 + (kept.length || all.length)));
        if (ctx && kept.length === 0) e.addClass(off);
        const st = stats.get(pairKey(e.data('source') as string, e.data('target') as string));
        if (!st) return;
        const cat = categoryOf(st);
        e.data('category', cat);
        e.data('conservation', conservationOf(st));
        e.data('present', [...st.present]);
        e.data('testable', st.testable);
        e.data('crossCount', st.cross); // cross-species interactions behind this pair (kept even when the category is not 'cross')
        if (merged) {
          e.data('count', st.indices.length);
          e.data('width', 1.5 + 1.2 * Math.log2(1 + st.indices.length));
          e.data('color', cat === 'specific' ? units.get([...st.present][0])!.color : CATEGORY_COLORS[cat]);
        }
        if (!passesFilter(st, this.edgeView.filter)) e.addClass('ef-off');
      });
    });
    this.applyExpansion(open);
    cy.emit('contextualize', [ctx] as never);
    this.refreshBubbles();
  }

  private applyContext(): void {
    if (this.mode === 'orthogroup-nodes') return this.applyContextGrouped();
    const { cy } = this;
    const ctx = this.ctx;
    cy.batch(() => {
      cy.elements().removeClass('ctx-hidden ctx-dim active linker unmeasured');
      cy.nodes('.protein').removeData('expr ctxColor ctxSize');
      if (!ctx) return;

      const off = ctx.options.display === 'hide' ? 'ctx-hidden' : 'ctx-dim';
      const isVisibleProtein = (pid: string) => ctx.visibleNodes.has(pid);

      for (const [pid, cyIds] of this.proteinNodes) {
        const visible = isVisibleProtein(pid);
        const cls = visible ? stateClass(ctx, pid) : off;
        const v = ctx.values.get(pid);
        for (const id of cyIds) {
          const node = cy.getElementById(id);
          node.addClass(cls);
          if (v !== undefined) {
            node.data('expr', v);
            node.data('ctxColor', ctx.metric === 'log2fc' ? divergingColor(v, ctx.scaleMax) : sequentialColor(v, ctx.scaleMax));
            node.data('ctxSize', sizeFor(v, ctx.scaleMax));
          }
        }
      }

      // edges
      cy.edges().forEach((e) => {
        if (e.hasClass('interaction')) {
          if (!ctx.visibleEdges.has(e.data('index') as number)) e.addClass(off);
        } else if (e.hasClass('identity') || e.hasClass('hubedge')) {
          if (!isVisibleProtein(e.data('protein') as string)) e.addClass(off);
        }
      });

      // containers / hubs only stay when something inside is shown
      cy.nodes('.compartment').forEach((c) => {
        if (c.children('.protein').not(OFF_SELECTOR).empty()) c.addClass(off);
      });
      cy.nodes('.hub').forEach((hub) => {
        if (hub.connectedEdges('.hubedge').not(OFF_SELECTOR).empty()) {
          hub.addClass(off);
          hub.connectedEdges('.hubedge').addClass(off);
        }
      });
    });
    cy.emit('contextualize', [ctx] as never);
    this.refreshBubbles();
  }

  /* bubble sets (optional peer dependency) */

  private clearBubbles(): void {
    for (const p of this.bubblePaths) {
      try {
        p.remove();
      } catch {
        /* path already gone */
      }
    }
    this.bubblePaths = [];
    this.bubbleMeta = [];
  }

  private get wantsTerritories(): boolean {
    return this.hints?.style === 'territories' && this.mode !== 'bubbles';
  }

  private dropTerritories(): void {
    this.lastField = null;
    if (!this.territoryLayer) return;
    this.cy.off('position', 'node', this.onNodeMoved);
    this.territoryLayer.destroy();
    this.territoryLayer = null;
  }

  private territoryMetrics(): { territoryPurity: number | null; territoryStrayArea: number | null } {
    const points = this.territoryPoints(COMPARTMENT_KEY, 0.2);
    const field = computeTerritoryField(points, [...this.overlayDefs(COMPARTMENT_KEY).keys()]);
    if (!field) return { territoryPurity: null, territoryStrayArea: null };
    const q = territoryQuality(field, points, 0.2);
    return { territoryPurity: q.purity, territoryStrayArea: q.strayArea };
  }

  /** Points the territory map is built from: visible nodes with their (pooled) shares over the values of `key`. */
  private territoryPoints(key: string, minFraction: number): TerritoryPoint[] {
    const points: TerritoryPoint[] = [];
    this.shownNodes().forEach((n: NodeSingular) => {
      const shares = this.sharesOfNode(key, n);
      const kept = new Map([...shares].filter(([, f]) => f >= minFraction));
      const { x, y } = n.position();
      points.push({ x, y, shares: kept.size ? kept : shares });
    });
    return points;
  }

  private refreshTerritories(): void {
    if (!this.wantsTerritories || !this.cy.container()) {
      this.dropTerritories();
      return;
    }
    if (!this.territoryLayer) {
      this.territoryLayer = TerritoryLayer.create(this.cy as never);
      if (!this.territoryLayer) return;
      this.cy.on('position', 'node', this.onNodeMoved);
    }
    const { minFraction, opacity, bandwidth, labels, by } = this.hints!;
    const defs = this.overlayDefs(by);
    const field = computeTerritoryField(this.territoryPoints(by, minFraction), [...defs.keys()], { bandwidth });
    this.lastField = field ? { field, by } : null;
    this.territoryLayer.update(field, { defs, opacity, labels });
  }

  private assertOverlayKey(key: string): void {
    if (key === COMPARTMENT_KEY ? this.net.compartments.size > 0 : this.net.annotationKeys.includes(key)) return;
    throw new Error(`Unknown annotation key "${key}". Available: ${this.overlayKeys.join(', ') || '(none)'}.`);
  }

  /** Values of an overlay key with their colour and label, in a fixed order (same colours as `getAnnotationGroups`). */
  private overlayDefs(key: string): Map<string, { color: string; label: string }> {
    if (key === COMPARTMENT_KEY) {
      return new Map([...this.net.compartments].map(([id, d]) => [id, { color: d.color, label: d.label }]));
    }
    const values = new Set<string>();
    for (const n of this.net.nodes) for (const v of n.annotations[key] ?? []) values.add(v);
    return new Map([...values].sort().map((v, i) => [v, { color: categoricalColor(i), label: v }]));
  }

  /** Members of a displayed node that count for it (visible ones under a context, for orthogroup nodes). */
  private membersOfNode(n: NodeSingular): string[] {
    let members: string[] = n.hasClass('ogroup') ? (n.data('members') as string[]) : [n.data('protein') as string];
    const ctx = this.ctx;
    if (ctx && members.length > 1) {
      const shown = members.filter((m) => ctx.visibleNodes.has(m));
      if (shown.length) members = shown;
    }
    return members;
  }

  /** Shares of a displayed node over the values of an overlay key (summing to 1, or empty when it has none). */
  private sharesOfNode(key: string, n: NodeSingular): Map<string, number> {
    if (key === COMPARTMENT_KEY) return this.compartmentSharesOfNode(n);
    const members = this.membersOfNode(n);
    const sum = new Map<string, number>();
    for (const m of members) {
      const vals = this.net.nodeIndex.get(m)?.annotations[key] ?? [];
      for (const v of vals) sum.set(v, (sum.get(v) ?? 0) + 1 / (members.length * vals.length));
    }
    return sum;
  }

  /** Bubble groups by compartment: one per compartment, over the displayed nodes that carry it (share >= 0.2). */
  private compartmentGroups(): AnnotationGroup[] {
    const defs = this.overlayDefs(COMPARTMENT_KEY);
    const groups = new Map<string, AnnotationGroup>(
      [...defs].map(([id, d]) => [id, { value: d.label, color: d.color, proteins: [], nodeIds: [], species: [] }]),
    );
    this.shownNodes().forEach((n: NodeSingular) => {
      const members = this.membersOfNode(n);
      for (const cid of this.compartmentsOfNode(n, 0.2)) {
        const g = groups.get(cid);
        if (!g) continue;
        g.nodeIds.push(n.id());
        for (const m of members) {
          if (!g.proteins.includes(m)) g.proteins.push(m);
          const sp = this.net.nodeIndex.get(m)?.species;
          if (sp && !g.species.includes(sp)) g.species.push(sp);
        }
      }
    });
    return [...groups.values()].filter((g) => g.proteins.length > 0);
  }

  /** Compartment shares of a displayed node, summing to 1 (mean over the visible members for orthogroup nodes). */
  private compartmentSharesOfNode(n: NodeSingular): Map<string, number> {
    if (n.hasClass('clone')) return new Map([[n.data('compartment') as string, 1]]);
    let members: string[] = n.hasClass('ogroup') ? (n.data('members') as string[]) : [n.data('protein') as string];
    const ctx = this.ctx;
    if (ctx && members.length > 1) {
      const shown = members.filter((m) => ctx.visibleNodes.has(m));
      if (shown.length) members = shown;
    }
    const sum = new Map<string, number>();
    for (const m of members) {
      for (const c of this.net.nodeIndex.get(m)?.compartments ?? []) {
        sum.set(c.id, (sum.get(c.id) ?? 0) + c.fraction / members.length);
      }
    }
    return sum;
  }

  /** Compartments a displayed node belongs to with at least `minFraction` (pooled over members for orthogroup nodes). */
  private compartmentsOfNode(n: NodeSingular, minFraction: number): string[] {
    if (n.hasClass('clone')) return [n.data('compartment') as string];
    let members: string[] = n.hasClass('ogroup') ? (n.data('members') as string[]) : [n.data('protein') as string];
    // Orthogroup nodes: only the members visible under the context (as for pie, size and layout anchor).
    const ctx = this.ctx;
    if (ctx && members.length > 1) {
      const shown = members.filter((m) => ctx.visibleNodes.has(m));
      if (shown.length) members = shown;
    }
    const sum = new Map<string, number>();
    for (const m of members) {
      for (const c of this.net.nodeIndex.get(m)?.compartments ?? []) sum.set(c.id, (sum.get(c.id) ?? 0) + c.fraction);
    }
    const out = [...sum].filter(([, f]) => f / members.length >= minFraction).map(([id]) => id);
    if (out.length) return out;
    const top = [...sum].sort((a, b) => b[1] - a[1])[0];
    return top ? [top[0]] : [];
  }

  private refreshBubbles(): void {
    this.clearBubbles();
    this.refreshTerritories();
    const wantsCompartments = this.mode === 'bubbles';
    const wantsHints = this.hints !== null && !wantsCompartments && !this.wantsTerritories;
    if ((!wantsCompartments && !wantsHints && this.bubbleKey === null) || !this.cy.container()) return;
    const anyCy = this.cy as unknown as { bubbleSets?: () => BubblePluginLike };
    if (typeof anyCy.bubbleSets !== 'function') {
      console.warn('[ContextNet] bubble overlays need cytoscape-bubblesets: cytoscape.use(bubbleSets).');
      return;
    }
    this.bubblePlugin ??= anyCy.bubbleSets();
    const plugin = this.bubblePlugin;
    const draw = (
      members: NodeCollection,
      color: string,
      faint: boolean,
      meta: { key: string; value: string },
      avoid: NodeCollection | null = null,
    ) => {
      if (members.empty()) return;
      this.bubbleMeta.push({ ...meta, color, nodeIds: members.map((n: NodeSingular) => n.id()) });
      this.bubblePaths.push(
        plugin.addPath(members, null, avoid, {
          virtualEdges: true,
          style: {
            fill: withAlpha(color, faint ? this.hints!.opacity : 0.18),
            stroke: faint ? withAlpha(color, Math.min(1, this.hints!.opacity * 2.5)) : color,
            strokeWidth: faint ? '1' : '1.5',
          } as unknown as Partial<CSSStyleDeclaration>,
        }),
      );
    };

    if (wantsHints) {
      const { minFraction, by } = this.hints!;
      const byValue = new Map<string, Set<string>>();
      this.shownNodes().forEach((n: NodeSingular) => {
        const shares = this.sharesOfNode(by, n);
        const ids =
          by === COMPARTMENT_KEY
            ? this.compartmentsOfNode(n, minFraction)
            : [...shares].filter(([, f]) => f >= minFraction).map(([v]) => v);
        for (const v of ids) {
          const set = byValue.get(v);
          if (set) set.add(n.id());
          else byValue.set(v, new Set([n.id()]));
        }
      });
      for (const [v, def] of this.overlayDefs(by)) {
        const ids = byValue.get(v);
        if (ids && ids.size > 1)
          draw(
            this.cy.nodes().filter((n: NodeSingular) => ids.has(n.id())),
            def.color,
            true,
            { key: by, value: def.label },
          );
      }
    }

    if (wantsCompartments) {
      for (const def of this.net.compartments.values()) {
        const hub = this.cy.getElementById(hubNodeId(def.id));
        if (hub.empty() || hub.hasClass('ctx-hidden') || hub.hasClass('ctx-dim')) continue;
        draw(
          hub
            .connectedEdges('.hubedge')
            .not(OFF_SELECTOR)
            .connectedNodes()
            .filter((n: NodeSingular) => n.hasClass('protein')),
          def.color,
          false,
          { key: COMPARTMENT_KEY, value: def.label },
        );
      }
    }
    if (this.bubbleKey !== null) {
      for (const g of this.getAnnotationGroups(this.bubbleKey)) {
        if (g.nodeIds.length < 2) continue; // a bubble around one node says nothing
        if (this.bubbleMinSpecies > 1 && g.species.length < this.bubbleMinSpecies) continue; // data without species: no filter
        const ids = new Set(g.nodeIds);
        const members = this.cy.nodes().filter((n) => ids.has(n.id()));
        // avoid: route the outline around shown non-members (Bubble Sets' avoid set). Only nodes near the group can
        // end up inside its outline, so the set is limited to its bounding box plus a margin, which keeps it fast.
        let avoid: NodeCollection | null = null;
        if (this.bubbleAvoid === true || (this.bubbleAvoid === 'auto' && this.shownNodes().length <= AVOID_AUTO_MAX)) {
          const bb = members.boundingBox({ includeLabels: false });
          const m = 40;
          avoid = this.shownNodes().filter((n: NodeSingular) => {
            if (ids.has(n.id())) return false;
            const { x, y } = n.position();
            return x >= bb.x1 - m && x <= bb.x2 + m && y >= bb.y1 - m && y <= bb.y2 + m;
          });
        }
        draw(members, g.color, false, { key: this.bubbleKey, value: g.value }, avoid);
      }
    }
  }
}
