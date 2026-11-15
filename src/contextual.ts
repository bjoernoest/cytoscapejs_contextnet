import type { Core, ElementDefinition, NodeCollection, LayoutOptions as CyLayoutOptions, NodeSingular, StylesheetJson } from 'cytoscape';
import { divergingColor, sequentialColor, sizeFor, withAlpha } from './colors';
import { computeContext, contextKey } from './context';
import { buildFeatureSpace, pooledVector, runAnchored, type SimEdge, type SimNode } from './anchored';
import { buildElements, pieData, speciesSlices } from './elements';
import { CATEGORY_COLORS, type PairStat, categoryOf, computePairStats, conservationOf, pairKey, passesFilter, summarise } from './edges';
import { countCrossings, type HairballMetrics, type Segment } from './metrics';
import { DEFAULT_PALETTE, normalizeNetwork } from './normalize';
import { defaultStylesheet } from './style';
import type {
  CompartmentHintOptions,
  EdgeAnalysis,
  EdgeViewOptions,
  AnnotationGroup,
  CompartmentMode,
  ContextOptions,
  ContextResult,
  AnchoredOptions,
  ContextualOptions,
  LayoutOptions,
  NetworkData,
  NormalizedNetwork,
} from './types';
import { MAX_ANALYSIS_UNITS } from './types';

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
 * Binds a normalised network, a compartment rendering mode and an expression
 * context to one Cytoscape instance. The instance owns *all* elements of `cy`.
 */
export class ContextualNetwork {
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
  private edgeView: EdgeViewOptions = {};
  private destroyed = false;

  constructor(
    private readonly cy: Core,
    options: ContextualOptions & { style?: StylesheetJson; applyDefaultStyle?: boolean },
  ) {
    this.mode = options.compartmentMode ?? 'pie';
    if (options.applyDefaultStyle !== false && this.styleEnabled) {
      this.cy.style().fromJson([...defaultStylesheet(), ...(options.style ?? [])] as never).update();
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
    return summarise(shown, this.net.units.map((u) => u.id));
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
   * (e.g. a GO term or pathway). `null` removes the overlays. Needs cytoscape-bubblesets.
   * Independent of the compartment mode. `minSpecies: 2` keeps only values shared across species
   * (cross-crop clusters).
   */
  setBubbleBy(key: string | null, options: { minSpecies?: number } = {}): void {
    this.assertAlive();
    if (key !== null && !this.net.annotationKeys.includes(key)) {
      throw new Error(
        `Unknown annotation key "${key}". Available: ${this.net.annotationKeys.join(', ') || '(none)'}.`,
      );
    }
    this.bubbleKey = key;
    this.bubbleMinSpecies = Math.max(1, options.minSpecies ?? 1);
    this.refreshBubbles();
  }

  /**
   * Faint background territories that hint which compartments are involved, without boxes or clones:
   * one soft bubble per compartment around the visible nodes that carry it (a node in two compartments
   * sits in the overlap). Combine freely with `setBubbleBy`. `null` removes them. Needs cytoscape-bubblesets.
   * Not drawn in 'bubbles' mode (it already draws compartment bubbles).
   */
  setCompartmentHints(options: CompartmentHintOptions | boolean | null = true): void {
    this.assertAlive();
    this.hints =
      options === null || options === false
        ? null
        : {
            minFraction: Math.max(0, (typeof options === 'object' && options.minFraction) || 0.2),
            opacity: Math.min(1, Math.max(0, (typeof options === 'object' && options.opacity) || 0.09)),
          };
    this.refreshBubbles();
  }

  /** Groups of currently visible nodes per value of an annotation key (default: the active bubble key). */
  getAnnotationGroups(key: string | null = this.bubbleKey): AnnotationGroup[] {
    this.assertAlive();
    if (key === null) return [];
    if (!this.net.annotationKeys.includes(key)) throw new Error(`Unknown annotation key "${key}".`);
    const values = new Set<string>();
    for (const n of this.net.nodes) for (const v of n.annotations[key] ?? []) values.add(v);
    const sorted = [...values].sort();
    const groups = new Map<string, AnnotationGroup>(
      sorted.map((value, i) => [
        value,
        { value, color: DEFAULT_PALETTE[i % DEFAULT_PALETTE.length], proteins: [], nodeIds: [], species: [] },
      ]),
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

  /** Show the full network again. */
  clearContext(): void {
    this.assertAlive();
    this.ctx = null;
    this.applyContext();
  }

  /**
   * Run (or restore from cache) an fcose layout.
   * Resolves once positions are applied.
   */
  layout(options: LayoutOptions = {}): Promise<void> {
    this.assertAlive();
    const scope = options.scope ?? 'visible';
    const useCache = options.cache ?? true;
    const fit = options.fit ?? true;
    let algorithm = options.algorithm ?? 'fcose';
    if (algorithm === 'anchored' && (this.mode === 'clones' || this.mode === 'orthogroups')) {
      console.warn(
        `[cytoscape-compartments] anchored layout does not support compound mode "${this.mode}"; using fcose.`,
      );
      algorithm = 'fcose';
    }
    const anchored = algorithm === 'anchored';
    this.cy.nodes('.compartment').toggleClass('box-off', anchored);
    const key = `${this.mode}#${scope}#${contextKey(this.ctx?.options ?? null)}#${anchored ? `anchored${JSON.stringify(options.anchored ?? {})}` : 'fcose'}`;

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
      this.runAnchoredLayout(eles, options.anchored ?? {});
      if (useCache) {
        const snap = new Map<string, Pos>();
        eles.nodes().forEach((n) => {
          snap.set(n.id(), { ...n.position() });
        });
        this.positionCache.set(key, snap);
      }
      if (fit) this.cy.fit(eles, 30);
      this.refreshBubbles();
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      const layout = eles.layout({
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
      layout.one('layoutstop', () => {
        if (useCache) {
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

  /** Annotation-anchored force layout (see anchored.ts). Positions are applied synchronously. */
  private runAnchoredLayout(eles: ReturnType<Core['elements']>, opts: AnchoredOptions): void {
    const space = buildFeatureSpace(this.net, opts);
    const simNodes: SimNode[] = [];
    eles.nodes().forEach((n) => {
      if (n.hasClass('hub') || n.isParent()) return;
      const members: string[] | undefined = n.hasClass('ogroup') ? (n.data('members') as string[]) : undefined;
      const pid = n.data('protein') as string | undefined;
      const vec = members ? pooledVector(space, members) : pid ? space.vectors.get(pid) : undefined;
      simNodes.push({ id: n.id(), radius: this.styleEnabled ? Math.max(n.outerWidth(), 10) / 2 : 15, vec });
    });
    const ids = new Set(simNodes.map((x) => x.id));
    const simEdges: SimEdge[] = [];
    const L = opts.idealEdgeLength ?? 75;
    eles.edges().forEach((e) => {
      if (e.hasClass('hubedge') || !ids.has(e.source().id()) || !ids.has(e.target().id())) return;
      simEdges.push({ source: e.source().id(), target: e.target().id(), length: L, elasticity: 0.45 });
    });
    const res = runAnchored(simNodes, simEdges, space, opts);
    this.cy.batch(() => {
      for (const [id, p] of res.positions) this.cy.getElementById(id).position({ ...p });
      eles.nodes('.hub').forEach((hub) => {
        const c = res.termCentres.get(`compartments:${hub.data('compartment') as string}`);
        if (c) hub.position({ ...c });
      });
    });
  }

  /**
   * Hairball metrics of what is currently shown (call after `layout()` for meaningful crossings).
   * Intended for before/after comparisons of contextualisation.
   */
  metrics(): HairballMetrics {
    this.assertAlive();
    const shown = this.cy.elements().not(OFF_SELECTOR);
    if (this.mode === 'orthogroup-nodes') {
      const segs: Segment[] = [];
      shown.edges('.ogedge').forEach((e) => {
        segs.push({
          a: { ...e.source().position() },
          b: { ...e.target().position() },
          u: e.source().id(),
          v: e.target().id(),
        });
      });
      return {
        visibleNodes: shown.nodes('.ogroup').length,
        visibleEdges: shown.edges('.ogedge').length,
        edgeCrossings: countCrossings(segs),
        nodesPerCompartment: {},
        maxNodesPerCompartment: 0,
      };
    }
    const proteins = shown.nodes('.protein');
    const perCompartment = new Map<string, Set<string>>();
    const add = (cid: string, pid: string) => {
      const set = perCompartment.get(cid);
      if (set) set.add(pid);
      else perCompartment.set(cid, new Set([pid]));
    };
    proteins.forEach((n) => {
      const pid = n.data('protein') as string;
      if (this.mode === 'clones') add(n.data('compartment') as string, pid);
      else if (this.mode === 'pie' || this.mode === 'orthogroups') add(n.data('primary') as string, pid);
      else for (const c of this.net.nodeIndex.get(pid)?.compartments ?? []) add(c.id, pid);
    });

    const segments: Segment[] = [];
    const edgeIds = new Set<number>();
    shown.edges('.interaction').forEach((e) => {
      edgeIds.add(e.data('index') as number);
      segments.push({
        a: { ...e.source().position() },
        b: { ...e.target().position() },
        u: e.source().id(),
        v: e.target().id(),
      });
    });

    const nodesPerCompartment: Record<string, number> = {};
    let max = 0;
    for (const [cid, set] of perCompartment) {
      nodesPerCompartment[cid] = set.size;
      max = Math.max(max, set.size);
    }
    return {
      visibleNodes: new Set(proteins.map((n) => n.data('protein') as string)).size,
      visibleEdges: edgeIds.size,
      edgeCrossings: countCrossings(segments),
      nodesPerCompartment,
      maxNodesPerCompartment: max,
    };
  }

  clearLayoutCache(): void {
    this.positionCache.clear();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.clearBubbles();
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
    if (this.destroyed) throw new Error('ContextualNetwork was destroyed.');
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
      cy.nodes('.ogroup').removeData('ctxColor');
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
          const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
          n.data('ctxColor', ctx.metric === 'log2fc' ? divergingColor(mean, ctx.scaleMax) : sequentialColor(mean, ctx.scaleMax));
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
        if (merged) {
          e.data('count', st.indices.length);
          e.data('width', 1.5 + 1.2 * Math.log2(1 + st.indices.length));
          e.data(
            'color',
            cat === 'specific' ? units.get([...st.present][0])!.color : CATEGORY_COLORS[cat],
          );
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
            node.data(
              'ctxColor',
              ctx.metric === 'log2fc'
                ? divergingColor(v, ctx.scaleMax)
                : sequentialColor(v, ctx.scaleMax),
            );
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

  /** Compartments a displayed node belongs to with at least `minFraction` (pooled over members for orthogroup nodes). */
  private compartmentsOfNode(n: NodeSingular, minFraction: number): string[] {
    if (n.hasClass('clone')) return [n.data('compartment') as string];
    const members: string[] = n.hasClass('ogroup') ? (n.data('members') as string[]) : [n.data('protein') as string];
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
    const wantsCompartments = this.mode === 'bubbles';
    const wantsHints = this.hints !== null && !wantsCompartments;
    if ((!wantsCompartments && !wantsHints && this.bubbleKey === null) || !this.cy.container()) return;
    const anyCy = this.cy as unknown as { bubbleSets?: () => BubblePluginLike };
    if (typeof anyCy.bubbleSets !== 'function') {
      console.warn(
        '[cytoscape-compartments] bubble overlays need cytoscape-bubblesets: cytoscape.use(bubbleSets).',
      );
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
      const { minFraction } = this.hints!;
      const byCompartment = new Map<string, Set<string>>();
      this.cy
        .nodes('.protein, .ogroup')
        .not(OFF_SELECTOR)
        .forEach((n: NodeSingular) => {
          for (const cid of this.compartmentsOfNode(n, minFraction)) {
            const set = byCompartment.get(cid);
            if (set) set.add(n.id());
            else byCompartment.set(cid, new Set([n.id()]));
          }
        });
      for (const def of this.net.compartments.values()) {
        const ids = byCompartment.get(def.id);
        if (ids && ids.size > 1) draw(this.cy.nodes().filter((n: NodeSingular) => ids.has(n.id())), def.color, true);
      }
    }

    if (wantsCompartments) {
      for (const def of this.net.compartments.values()) {
        const hub = this.cy.getElementById(`hub:${def.id}`);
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
        draw(this.cy.nodes().filter((n) => ids.has(n.id())), g.color);
      }
    }
  }
}
