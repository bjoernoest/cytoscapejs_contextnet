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
import { buildFeatureSpace, pooledVector, runAnchoredAsync, type SimEdge, type SimNode } from './anchored';
import { buildElements, hubNodeId, pieData, speciesSlices } from './elements';
import { CATEGORY_COLORS, type PairStat, categoryOf, computePairStats, conservationOf, pairKey, passesFilter, summarise } from './edges';
import { countCrossings, type HairballMetrics, type Segment } from './metrics';
import { normalizeNetwork } from './normalize';
import { defaultStylesheet } from './style';
import { buildSvg, svgToPng, type ExportOptions, type LegendSection, type SceneOverlays } from './export';
import { computeTerritoryField, TerritoryLayer, type TerritoryField, type TerritoryPoint } from './territories';
import type {
  CompartmentHintOptions,
  EdgeAnalysis,
  EdgeViewOptions,
  AnnotationGroup,
  CompartmentMode,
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

interface BubblePathLike {
  remove(): boolean;
}
interface BubblePluginLike {
  addPath(nodes: unknown, edges?: unknown, avoid?: unknown, options?: Record<string, unknown>): BubblePathLike;
  destroy?(): void;
}

const OFF_SELECTOR = '.ctx-hidden, .ctx-dim, .ef-off';

/**
 * Order-independent serialisation for cache keys. Object keys are sorted, functions are keyed by
 * their source text (JSON.stringify would drop them), so equal option objects give equal keys.
 */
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
  private mode: CompartmentMode;
  private ctx: ContextResult | null = null;
  private proteinNodes = new Map<string, string[]>();
  private positionCache = new Map<string, Map<string, Pos>>();
  private bubblePlugin: BubblePluginLike | null = null;
  private bubblePaths: BubblePathLike[] = [];
  private bubbleKey: string | null = null;
  private bubbleMinSpecies = 1;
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

  /* ------------------------------------------------------------ mutation */

  /** Replace the data. Keeps the current compartment mode, clears context and layout cache. */
  setData(data: NetworkData): void {
    this.assertAlive();
    this.net = normalizeNetwork(data);
    this.ctx = null;
    if (this.bubbleKey !== null && !this.net.annotationKeys.includes(this.bubbleKey)) this.bubbleKey = null;
    this.rebuild();
  }

  setCompartmentMode(mode: CompartmentMode): void {
    this.assertAlive();
    if (mode === this.mode) return;
    this.mode = mode;
    this.rebuild();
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
    if (this.mode !== 'orthogroup-nodes') return;
    if (restyle) this.rebuild();
    else this.applyContext();
  }

  /** Analysis units: user-defined species groups plus ungrouped species. */
  get units() {
    return this.net.units;
  }

  /** Conserved / lineage-specific / untestable counts of the orthogroup pairs currently shown. */
  edgeAnalysis(): EdgeAnalysis {
    this.assertAlive();
    if (this.mode !== 'orthogroup-nodes') throw new Error("edgeAnalysis() needs the 'orthogroup-nodes' mode.");
    const seen = new Set<string>();
    const shown: PairStat[] = [];
    const groupOf = new Map<string, string>();
    for (const [pid, ids] of this.proteinNodes) groupOf.set(pid, ids[0]);
    const ctx = this.ctx;
    const stats = computePairStats(
      this.net,
      groupOf,
      (i) => !ctx || ctx.visibleEdges.has(i),
      (pid) => !ctx || ctx.visibleNodes.has(pid),
    );
    this.cy
      .edges('.ogedge')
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
    this.applyContext();
    return this.ctx;
  }

  /**
   * Overlay a bubble path on all visible nodes sharing a value of the annotation `key`
   * (e.g. a GO term or pathway), or sharing a compartment when `key` is 'compartment'. `null` removes the
   * overlays. Needs cytoscape-bubblesets.
   * Independent of the compartment mode. `minSpecies: 2` keeps only values shared across species
   * (cross-crop clusters).
   */
  setBubbleBy(key: string | null, options: { minSpecies?: number } = {}): void {
    this.assertAlive();
    if (key !== null) this.assertOverlayKey(key);
    this.bubbleKey = key;
    this.bubbleMinSpecies = Math.max(1, options.minSpecies ?? 1);
    this.refreshBubbles();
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
          .filter((g) => g.nodeIds.length >= 2 && g.species.length >= this.bubbleMinSpecies)
          .map((g) => ({ color: g.color, label: `${g.value} (${g.proteins.length})` })),
      });
    }
    return { territory, bubbles, legend };
  }

  /** Show the full network again. */
  clearContext(): void {
    this.assertAlive();
    this.ctx = null;
    this.applyContext();
  }

  /**
   * Run (or restore from cache) a layout. Resolves once positions are applied.
   * The anchored layout runs in time slices so large networks do not freeze the page; it emits
   * `layoutprogress` (fraction 0..1) on the core while running. Starting another layout abandons
   * a running anchored layout (its promise resolves without changing positions).
   */
  layout(options: LayoutOptions = {}): Promise<void> {
    this.assertAlive();
    const run = ++this.layoutRun;
    const scope = options.scope ?? 'visible';
    const useCache = options.cache ?? true;
    const fit = options.fit ?? true;
    let algorithm = options.algorithm ?? 'fcose';
    if (algorithm === 'anchored' && (this.mode === 'clones' || this.mode === 'orthogroups')) {
      console.warn(`[ContextNet] anchored layout does not support compound mode "${this.mode}"; using fcose.`);
      algorithm = 'fcose';
    }
    const anchored = algorithm === 'anchored';
    this.cy.nodes('.compartment').toggleClass('box-off', anchored);
    const key = [
      this.mode,
      scope,
      contextKey(this.ctx?.options ?? null),
      stableKey(this.edgeView), // edge filters change which elements a 'visible' layout sees
      anchored ? `anchored${stableKey(options.anchored ?? {})}` : `fcose${stableKey(options.fcose ?? {})}`,
    ].join('#');

    const eles = scope === 'visible' ? this.cy.elements().not(OFF_SELECTOR) : this.cy.elements();
    if (eles.nodes().empty()) return Promise.resolve();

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
      return Promise.resolve();
    }

    if (anchored) {
      return this.runAnchoredLayout(eles, options.anchored ?? {}, run).then((applied) => {
        if (!applied) return;
        if (useCache) {
          const snap = new Map<string, Pos>();
          eles.nodes().forEach((n) => {
            snap.set(n.id(), { ...n.position() });
          });
          this.positionCache.set(key, snap);
        }
        if (fit) this.cy.fit(eles, 30);
        this.refreshBubbles();
      });
    }

    return new Promise<void>((resolve, reject) => {
      let layout: ReturnType<typeof eles.layout>;
      try {
        layout = eles.layout({
          name: 'fcose',
          animate: false,
          randomize: true,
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
        resolve();
      });
      layout.run();
    });
  }

  /** Annotation-anchored force layout (see anchored.ts). Resolves false when abandoned. */
  private async runAnchoredLayout(eles: ReturnType<Core['elements']>, opts: AnchoredOptions, run: number): Promise<boolean> {
    const space = buildFeatureSpace(this.net, opts);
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
      const vec = members ? pooledVector(space, members, speciesOf) : pid ? space.vectors.get(pid) : undefined;
      simNodes.push({ id: n.id(), radius: this.styleEnabled ? Math.max(n.outerWidth(), 10) / 2 : 15, vec });
    });
    const ids = new Set(simNodes.map((x) => x.id));
    const simEdges: SimEdge[] = [];
    const L = opts.idealEdgeLength ?? 75;
    eles.edges().forEach((e) => {
      if (e.hasClass('hubedge') || !ids.has(e.source().id()) || !ids.has(e.target().id())) return;
      simEdges.push({ source: e.source().id(), target: e.target().id(), length: L, elasticity: 0.45 });
    });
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
    const shown = this.cy.elements().not(OFF_SELECTOR);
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
    };
  }

  clearLayoutCache(): void {
    this.positionCache.clear();
  }

  destroy(): void {
    if (this.destroyed) return;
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
    this.proteinNodes = proteinNodes;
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
    cy.batch(() => {
      cy.elements().removeClass('ctx-hidden ctx-dim active linker');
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
        n.addClass(shown.some((m) => ctx.active.has(m)) ? 'active' : 'linker');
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
      const groupOf = new Map<string, string>();
      for (const [pid, ids] of this.proteinNodes) groupOf.set(pid, ids[0]);
      const stats = computePairStats(
        this.net,
        groupOf,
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
    cy.emit('contextualize', [ctx] as never);
    this.refreshBubbles();
  }

  private applyContext(): void {
    if (this.mode === 'orthogroup-nodes') return this.applyContextGrouped();
    const { cy } = this;
    const ctx = this.ctx;
    cy.batch(() => {
      cy.elements().removeClass('ctx-hidden ctx-dim active linker');
      cy.nodes('.protein').removeData('expr ctxColor ctxSize');
      if (!ctx) return;

      const off = ctx.options.display === 'hide' ? 'ctx-hidden' : 'ctx-dim';
      const isVisibleProtein = (pid: string) => ctx.visibleNodes.has(pid);

      for (const [pid, cyIds] of this.proteinNodes) {
        const visible = isVisibleProtein(pid);
        const cls = visible ? (ctx.active.has(pid) ? 'active' : 'linker') : off;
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
  }

  private get wantsTerritories(): boolean {
    return this.hints?.style === 'territories' && this.mode !== 'bubbles';
  }

  private dropTerritories(): void {
    if (!this.territoryLayer) return;
    this.cy.off('position', 'node', this.onNodeMoved);
    this.territoryLayer.destroy();
    this.territoryLayer = null;
  }

  /** Points the territory map is built from: visible nodes with their (pooled) shares over the values of `key`. */
  private territoryPoints(key: string, minFraction: number): TerritoryPoint[] {
    const points: TerritoryPoint[] = [];
    this.cy
      .nodes('.protein, .ogroup')
      .not(OFF_SELECTOR)
      .forEach((n: NodeSingular) => {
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
    this.cy
      .nodes('.protein, .ogroup')
      .not(OFF_SELECTOR)
      .forEach((n: NodeSingular) => {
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
    const draw = (members: NodeCollection, color: string, faint = false) => {
      if (members.empty()) return;
      this.bubblePaths.push(
        plugin.addPath(members, null, null, {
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
      this.cy
        .nodes('.protein, .ogroup')
        .not(OFF_SELECTOR)
        .forEach((n: NodeSingular) => {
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
        );
      }
    }
    if (this.bubbleKey !== null) {
      for (const g of this.getAnnotationGroups(this.bubbleKey)) {
        if (g.nodeIds.length < 2) continue; // a bubble around one node says nothing
        if (g.species.length < this.bubbleMinSpecies) continue;
        const ids = new Set(g.nodeIds);
        draw(
          this.cy.nodes().filter((n) => ids.has(n.id())),
          g.color,
        );
      }
    }
  }
}
