import type { Core, StylesheetJson } from 'cytoscape';
import { attachKeyboard } from './a11y';
import * as analysis from './analysis';
import { anchorPurity, buildFeatureSpace } from './anchored';
import { computeContext } from './context';
import * as inspect from './describe';
import { planSemanticZoom, pickSmallestFirst, resolveGroup } from './expansion';
import { buildSvg, svgToPng, type ExportOptions, type SceneOverlays } from './export';
import { Layouts, stableKey } from './layout';
import type { HairballMetrics } from './metrics';
import { normalizeNetwork, withLayers } from './normalize';
import { annotationGroups, Overlays } from './overlays';
import { applyContext, buildScene } from './render';
import { defaultEdgeView, OFF_SELECTOR, Scene } from './scene';
import { defaultStylesheet } from './style';
import type {
  AnchorDiagnostics,
  AnchoredOptions,
  AnnotationGroup,
  Candidate,
  CompartmentHintOptions,
  CompartmentMode,
  ConservationTestOptions,
  ConservationTestResult,
  ContextNetEventMap,
  ContextNetEventName,
  ContextNetOptions,
  ContextOptions,
  ContextResult,
  EdgeAnalysis,
  EdgeInfo,
  EdgeViewOptions,
  EnrichmentOptions,
  EnrichmentRow,
  LayoutOptions,
  NetworkData,
  NetworkDescription,
  NodeInfo,
  OverlayHit,
  SearchHit,
  SelectionTarget,
  SemanticZoomOptions,
} from './types';
import { MAX_ANALYSIS_UNITS } from './types';

const EVENT_PREFIX = 'contextnet:';

/**
 * Binds a normalised network, a compartment rendering mode and an expression
 * context to one Cytoscape instance. The instance owns *all* elements of `cy`.
 *
 * The work is done by modules that share one `Scene`: `render` (elements and context classes), `expansion` (semantic
 * zoom), `layout`, `overlays` (bubbles and territories), `describe` (info, search, description, candidates) and
 * `analysis` (metrics and statistics). This class holds the public API, validates input and emits the events.
 */
export class ContextNet {
  private readonly s: Scene;
  private readonly overlays: Overlays;
  private readonly layouts: Layouts;
  private ctxOptions: ContextOptions | null = null;
  private zoomOptions: Required<SemanticZoomOptions> | null = null;
  private zoomFrame = 0;
  private readonly onViewport = () => {
    if (this.zoomFrame || typeof requestAnimationFrame !== 'function') return;
    this.zoomFrame = requestAnimationFrame(() => {
      this.zoomFrame = 0;
      if (!this.s.destroyed) this.updateSemanticZoom();
    });
  };
  /** True while `select()` changes the selection, so native select events are not reported twice. */
  private selecting = false;
  private nativeSelectQueued = false;
  /** Reports clicks on nodes as one `select` event per burst of native select/unselect events. */
  private readonly onNativeSelect = () => {
    if (this.selecting || this.nativeSelectQueued) return;
    this.nativeSelectQueued = true;
    queueMicrotask(() => {
      this.nativeSelectQueued = false;
      if (!this.s.destroyed) this.emit('select', { ...this.getSelection(), source: 'click' });
    });
  };

  constructor(
    private readonly cy: Core,
    options: ContextNetOptions & { style?: StylesheetJson; applyDefaultStyle?: boolean },
  ) {
    this.s = new Scene(cy, options.compartmentMode ?? 'pie');
    this.overlays = new Overlays(this.s);
    this.layouts = new Layouts(this.s, () => this.overlays.refresh());
    if (options.applyDefaultStyle !== false && this.s.styleEnabled) {
      this.cy
        .style()
        .fromJson([...defaultStylesheet(), ...(options.style ?? [])] as never)
        .update();
    }
    this.setData(options.data);
  }

  /* ------------------------------------------------------------ getters */

  get compartmentMode(): CompartmentMode {
    return this.s.mode;
  }
  get warnings(): readonly string[] {
    return this.s.net.warnings;
  }
  /** Available expression conditions (empty when no expression data was given). */
  get conditions(): readonly string[] {
    return this.s.net.expression?.conditions ?? [];
  }
  get metric() {
    return this.s.net.expression?.metric;
  }
  get compartments() {
    return [...this.s.net.compartments.values()];
  }
  get species() {
    return [...this.s.net.species.values()];
  }
  get orthogroups() {
    return this.s.net.orthogroups;
  }
  /** Annotation keys available for `setBubbleBy`. */
  get annotationKeys(): readonly string[] {
    return this.s.net.annotationKeys;
  }
  /** Keys accepted by `setBubbleBy` and `CompartmentHintOptions.by`: 'compartment' (when the data has compartments) plus the annotation keys. */
  get overlayKeys(): readonly string[] {
    return this.s.overlayKeys;
  }
  /** Annotation key currently drawn as bubble overlays, if any. */
  get bubbleBy(): string | null {
    return this.overlays.bubbleKey;
  }
  /** Edge layers in the data (see `EdgeInput.layer`). */
  get layers(): readonly string[] {
    return this.s.fullNet.layers;
  }
  /** The layers currently shown, or `null` for all. */
  get shownEdgeLayers(): readonly string[] | null {
    return this.s.shownLayers;
  }
  /** Analysis units: user-defined species groups plus ungrouped species. */
  get units() {
    return this.s.net.units;
  }
  getContext(): ContextResult | null {
    return this.s.ctx;
  }
  /** Cytoscape node ids that represent a protein (several in 'clones' mode). */
  getProteinNodeIds(proteinId: string): readonly string[] {
    return this.s.proteinNodes.get(proteinId) ?? [];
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
    if (!this.s.destroyed) this.cy.emit(EVENT_PREFIX + name, [payload] as never);
  }

  /* ------------------------------------------------------------ data, mode, edges, context */

  /** Replace the data. Keeps the current compartment mode, clears context and layout cache. */
  setData(data: NetworkData): void {
    this.assertAlive();
    const { s } = this;
    s.fullNet = normalizeNetwork(data);
    s.shownLayers = null;
    s.net = s.fullNet;
    if (!s.edgeViewSet) s.edgeView = defaultEdgeView(s.net);
    s.ctx = null;
    this.ctxOptions = null;
    this.resetExpansion();
    if (this.overlays.bubbleKey !== null && !s.net.annotationKeys.includes(this.overlays.bubbleKey)) this.overlays.bubbleKey = null;
    this.rebuild();
    this.emit('data', { proteins: s.net.nodes.length, interactions: s.net.edges.length });
  }

  setCompartmentMode(mode: CompartmentMode): void {
    this.assertAlive();
    if (mode === this.s.mode) return;
    this.s.mode = mode;
    this.resetExpansion();
    this.rebuild();
    this.emit('mode', { mode });
  }

  /**
   * Edge analysis for the 'orthogroup-nodes' mode. `style: 'merged'` draws one edge per orthogroup pair coloured
   * by conservation across the analysis units (species, or the groups in `NetworkData.speciesGroups`);
   * `filter` hides pairs by which units have / lack the interaction. Absence means "testable and absent".
   * Until it is called, and after `setEdgeView(null)`, the view follows the data: merged edges when there are 2 or 3
   * units, otherwise split ones, without paralog self-loops. Options given here are taken as they are: `{}` is split,
   * unfiltered.
   * Throws when more than 3 units are involved (define `speciesGroups`).
   */
  setEdgeView(view: EdgeViewOptions | null): void {
    this.assertAlive();
    const { s } = this;
    const options = view ?? defaultEdgeView(s.net);
    const analysing = options.style === 'merged' || !!options.filter;
    if (analysing && s.net.units.length > MAX_ANALYSIS_UNITS) {
      throw new Error(
        `Edge analysis supports at most ${MAX_ANALYSIS_UNITS} species/groups, found ${s.net.units.length}; define "speciesGroups".`,
      );
    }
    for (const id of [...(options.filter?.include ?? []), ...(options.filter?.absent ?? [])]) {
      if (!s.net.units.some((u) => u.id === id)) throw new Error(`Unknown species/group "${id}" in edge filter.`);
    }
    const restyle = (options.style ?? 'split') !== (s.edgeView.style ?? 'split');
    s.edgeView = { style: options.style ?? 'split', filter: options.filter ?? null };
    s.edgeViewSet = view !== null;
    if (s.mode === 'orthogroup-nodes') {
      if (restyle) this.rebuild();
      else this.applyContext();
    }
    this.emit('edgeview', { style: s.edgeView.style ?? 'split', filter: s.edgeView.filter ?? null });
  }

  /**
   * Show and analyse only the edges of the given layers (`null` = all). Context, layouts, `edgeAnalysis`,
   * `conservationTest`, `describe` and the statistics all see only these edges, so evidence of different kinds
   * (for example co-expression and curated databases) can be compared separately.
   */
  setEdgeLayers(layers: string[] | null): void {
    this.assertAlive();
    const { s } = this;
    if (layers) {
      const unknown = layers.filter((l) => !s.fullNet.layers.includes(l));
      if (unknown.length) throw new Error(`Unknown edge layer(s) ${unknown.join(', ')}. Available: ${s.fullNet.layers.join(', ')}`);
    }
    const next = layers && layers.length < s.fullNet.layers.length ? [...layers] : null;
    if (stableKey(next) === stableKey(s.shownLayers)) return;
    s.shownLayers = next;
    s.net = withLayers(s.fullNet, next);
    s.ctx = this.ctxOptions ? computeContext(s.net, this.ctxOptions) : null;
    this.rebuild();
    this.emit('layers', { layers: next, interactions: s.net.edges.length });
  }

  /** Activate an expression context (see `ContextOptions`). Returns the computed result. */
  contextualize(options: ContextOptions): ContextResult {
    this.assertAlive();
    const ctx = computeContext(this.s.net, options);
    this.s.ctx = ctx;
    this.ctxOptions = options;
    this.applyContext();
    this.emit('context', { context: ctx });
    return ctx;
  }

  /** Show the full network again. */
  clearContext(): void {
    this.assertAlive();
    this.s.ctx = null;
    this.ctxOptions = null;
    this.applyContext();
    this.emit('context', { context: null });
  }

  /* ------------------------------------------------------------ overlays and export */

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
    this.overlays.setBubbleBy(key, options);
    this.overlays.refresh();
    this.emit('overlay', this.overlays.state);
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
    this.overlays.setHints(options);
    this.overlays.refresh();
    this.emit('overlay', this.overlays.state);
  }

  /** Groups of currently visible nodes per value of an annotation key (default: the active bubble key). */
  getAnnotationGroups(key: string | null = this.overlays.bubbleKey): AnnotationGroup[] {
    this.assertAlive();
    if (key === null) return [];
    this.s.assertOverlayKey(key);
    return annotationGroups(this.s, key);
  }

  /** Bubbles and territory regions that contain a point in model coordinates (bubbles first, smallest first). */
  hitTest(point: { x: number; y: number }): OverlayHit[] {
    this.assertAlive();
    return this.overlays.hitTest(point);
  }

  /**
   * The visible network, with the active overlays, as a self-contained SVG string. Framed on the network, so
   * pan and zoom do not matter. Territories are embedded as an image (they are a raster field), everything
   * else is vector. Needs a core with a style engine; overlays need a DOM.
   */
  exportSvg(options: ExportOptions = {}): string {
    this.assertAlive();
    return buildSvg(this.cy, this.exportScene(), options).svg;
  }

  /** Same scene as `exportSvg`, rasterised to PNG (`options.scale` pixels per model unit, default 2). Browser only. */
  async exportPng(options: ExportOptions = {}): Promise<Blob> {
    this.assertAlive();
    const { svg, width, height } = buildSvg(this.cy, this.exportScene(), options);
    return svgToPng(svg, width, height, options.scale ?? 2);
  }

  private exportScene(): SceneOverlays {
    const titleOf = (id: string) => this.info(id)?.summary;
    return {
      ...this.overlays.exportScene(),
      nodeTitle: (n) => titleOf(n.id()) ?? (n.data('label') as string | undefined) ?? n.id(),
      edgeTitle: (e) => titleOf(e.id()) ?? '',
      description: this.describe().text,
    };
  }

  /* ------------------------------------------------------------ layout */

  /**
   * Run (or restore from cache) a layout. Resolves once positions are applied.
   * The anchored layout runs in time slices so large networks do not freeze the page; it emits
   * `layoutprogress` (fraction 0..1) on the core while running. Starting another layout abandons
   * a running anchored layout (its promise resolves without changing positions).
   */
  async layout(options: LayoutOptions = {}): Promise<void> {
    this.assertAlive();
    const t0 = Date.now();
    const done = await this.layouts.layout(options);
    if (done) this.emit('layout', { ...done, mode: this.s.mode, milliseconds: Date.now() - t0 });
  }

  clearLayoutCache(): void {
    this.layouts.clearCache();
  }

  /**
   * How well the anchored layout's 2D term map represents the term relations, for the given features.
   * `anchorPurity` below about 0.9, or `stress` above about 0.35, means anchors may land nearest a term the
   * protein does not carry; consider fewer or coarser terms.
   */
  anchorDiagnostics(opts: AnchoredOptions = {}): AnchorDiagnostics {
    this.assertAlive();
    const space = buildFeatureSpace(this.s.net, opts);
    const p = anchorPurity(space);
    return {
      terms: [...space.coords].map(([term, [x, y]]) => ({ term, x, y })),
      stress: space.mapStress,
      anchorPurity: p.purity,
      proteins: p.proteins,
      offTerm: p.offTerm,
    };
  }

  /* ------------------------------------------------------------ semantic zoom */

  /** Orthogroup node ids currently shown expanded into their member proteins. */
  get expandedOrthogroups(): string[] {
    return [...this.s.expanded];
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
    return this.setExpanded(pickSmallestFirst(this.s, options.maxMembers ?? 150), true, false);
  }

  collapseAll(): string[] {
    return this.setExpanded([...this.s.expanded], false, false);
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
      if (this.s.autoExpanded.size) this.setExpanded([...this.s.autoExpanded], false, true);
      return;
    }
    const o = typeof options === 'object' ? options : {};
    this.zoomOptions = { zoom: o.zoom ?? 1.5, maxMembers: o.maxMembers ?? 150 };
    this.cy.on('viewport', this.onViewport);
    this.updateSemanticZoom();
  }

  private updateSemanticZoom(): void {
    if (!this.zoomOptions || this.s.mode !== 'orthogroup-nodes') return;
    const { collapse, expand } = planSemanticZoom(this.s, this.zoomOptions);
    if (collapse.length) this.setExpanded(collapse, false, true);
    if (expand.length) this.setExpanded(expand, true, true);
  }

  private setExpanded(ids: string | string[], open: boolean, auto: boolean): string[] {
    this.assertGrouped(open ? 'expandOrthogroup' : 'collapseOrthogroup');
    const { s } = this;
    const changed: string[] = [];
    for (const raw of Array.isArray(ids) ? ids : [ids]) {
      const id = resolveGroup(s, raw);
      if (!id) continue;
      if (open) {
        const members = this.cy.getElementById(id).data('members') as string[];
        if (members.length < 2 || s.expanded.has(id)) continue;
        s.expanded.add(id);
        if (auto) s.autoExpanded.add(id);
        else s.autoExpanded.delete(id);
      } else {
        if (!s.expanded.delete(id)) continue;
        s.autoExpanded.delete(id);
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

  private resetExpansion(): void {
    this.s.expanded.clear();
    this.s.autoExpanded.clear();
    this.s.memberPos.clear();
  }

  /* ------------------------------------------------------------ inspection, selection, search */

  /**
   * What the element at `id` stands for, for tooltips and screen readers: a node (protein or orthogroup) or an
   * interaction (with its evidence), or null for helper elements.
   */
  info(id: string): NodeInfo | EdgeInfo | null {
    this.assertAlive();
    return inspect.info(this.s, id);
  }

  /** Visible proteins and orthogroups whose id, label or annotation value contains `query` (case-insensitive), best match first. */
  search(query: string, options: { limit?: number } = {}): SearchHit[] {
    this.assertAlive();
    return inspect.search(this.s, query, options.limit ?? 20);
  }

  /** Current selection as protein ids and Cytoscape node ids. */
  getSelection(): { proteins: string[]; nodeIds: string[] } {
    this.assertAlive();
    const nodes = this.cy.nodes(':selected');
    const proteins = new Set<string>();
    nodes.forEach((n) => {
      if (n.hasClass('ogroup') || n.data('protein')) for (const m of this.s.membersOfNode(n)) proteins.add(m);
    });
    return { proteins: [...proteins], nodeIds: nodes.map((n) => n.id()) };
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
    for (const pid of t.proteins ?? []) for (const id of this.s.proteinNodes.get(pid) ?? []) ids.add(id);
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

  /** Select the best search match and bring it into view. Returns the hit, or null. */
  focus(query: string): SearchHit | null {
    const hit = this.search(query, { limit: 1 })[0] ?? null;
    if (!hit) return null;
    this.select({ nodeIds: [hit.nodeId] }, 'search');
    const n = this.cy.getElementById(hit.nodeId);
    if (this.cy.container()) this.cy.animate({ center: { eles: n }, zoom: Math.max(this.cy.zoom(), 1.2) }, { duration: 250 });
    return hit;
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
        if (this.s.mode !== 'orthogroup-nodes') return;
        const n = this.cy.getElementById(id);
        const g = n.hasClass('member') ? (n.data('parent') as string) : id;
        if (this.s.expanded.has(g)) this.collapseOrthogroup(g);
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
    return inspect.describe(this.s, this.overlays, options);
  }

  /**
   * Rank what is shown by how notable it is, with the reasons. Nodes: connectivity, expression change, species
   * coverage (orthogroups) and multi-compartment localisation. Interactions ('orthogroup-nodes' mode): conservation
   * across the analysis units and the amount of underlying evidence. Scores are a reading aid, not statistics.
   */
  findCandidates(options: { limit?: number } = {}): { nodes: Candidate[]; interactions: Candidate[] } {
    this.assertAlive();
    return inspect.findCandidates(this.s, options.limit ?? 10);
  }

  /* ------------------------------------------------------------ metrics and statistics */

  /**
   * Hairball metrics of what is currently shown (call after `layout()` for meaningful crossings).
   * Intended for before/after comparisons of contextualisation.
   */
  metrics(): HairballMetrics {
    this.assertAlive();
    return analysis.metrics(this.s);
  }

  /** Counts per category (recorded in all / some / one, not comparable, cross-species only) of the orthogroup pairs shown. */
  edgeAnalysis(): EdgeAnalysis {
    this.assertGrouped('edgeAnalysis');
    return analysis.edgeAnalysis(this.s);
  }

  /**
   * Is the overlap of the interaction networks of the analysis units larger than chance? A permutation test on the
   * orthogroup pairs with a within-species interaction, using degree-preserving edge swaps (see
   * `ConservationTestResult`). Respects the active expression context. Needs at least two units (species or groups).
   */
  conservationTest(options: ConservationTestOptions = {}): ConservationTestResult {
    this.assertAlive();
    return analysis.conservationTest(this.s, options);
  }

  /**
   * Over-representation of the values of an annotation key (or of 'compartment') in a set of proteins, by the
   * hypergeometric test with Benjamini-Hochberg adjustment. Proteins without any value of the key are excluded from
   * both the set and the background, so annotation coverage does not drive the result.
   */
  enrichment(options: EnrichmentOptions): EnrichmentRow[] {
    this.assertAlive();
    return analysis.enrichment(this.s, options);
  }

  /* ------------------------------------------------------------ lifecycle */

  destroy(): void {
    if (this.s.destroyed) return;
    this.cy.off('viewport', this.onViewport);
    this.cy.off('select unselect', 'node', this.onNativeSelect);
    this.overlays.destroy();
    this.cy.elements().remove();
    this.layouts.clearCache();
    this.s.destroyed = true;
  }

  private assertAlive(): void {
    if (this.s.destroyed) throw new Error('ContextNet was destroyed.');
  }

  private assertGrouped(what: string): void {
    this.assertAlive();
    if (this.s.mode !== 'orthogroup-nodes') throw new Error(`${what}() needs the 'orthogroup-nodes' mode.`);
  }

  /** Rebuild all elements (data, mode, layers or edge style changed); the layout cache no longer applies. */
  private rebuild(): void {
    this.overlays.clear();
    this.layouts.clearCache();
    buildScene(this.s);
    if (this.s.ctx || this.s.mode === 'orthogroup-nodes') this.applyContext();
    else this.overlays.refresh();
  }

  private applyContext(): void {
    applyContext(this.s);
    this.overlays.refresh();
  }
}
