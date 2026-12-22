import type { Collection, EdgeCollection, LayoutOptions as CyLayoutOptions, NodeCollection, NodeSingular } from 'cytoscape';
import { buildFeatureSpace, pooledVector, runAnchoredAsync, type SimEdge, type SimNode } from './anchored';
import { contextKey } from './context';
import { countCrossings, type Segment } from './metrics';
import { removeOverlaps } from './overlap';
import { mulberry32 } from './random';
import { EXPANDED_OFF, OFF_SELECTOR, type Pos, type Scene } from './scene';
import type { AnchoredOptions, LayoutOptions } from './types';

/** What a finished layout reports in the `layout` event (without the timing). */
export interface LayoutDone {
  algorithm: 'fcose' | 'anchored';
  nodes: number;
  cached: boolean;
}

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

/** Positions of the non-compound nodes, for the layout cache. */
function snapshotPositions(nodes: NodeCollection): Map<string, Pos> {
  const snap = new Map<string, Pos>();
  nodes.forEach((n) => {
    if (!n.isParent()) snap.set(n.id(), { ...n.position() });
  });
  return snap;
}

/** Space kept between nodes (labels included) and between boxes, in model units. */
const NODE_GAP = 4;
const BOX_GAP = 24;

/** fCoSE runs per layout when `LayoutOptions.tries` is not given: several only where they stay unnoticed. */
const defaultTries = (nodes: number, edges: number) => (nodes <= 150 && edges <= 600 ? 5 : 1);

/** Runs `fn` with Math.random replaced by a seeded generator: fCoSE has no seed option and draws from Math.random. */
function withSeed(seed: number | null, fn: () => void): void {
  if (seed === null) return fn();
  const original = Math.random;
  Math.random = mulberry32(seed);
  try {
    fn();
  } finally {
    Math.random = original;
  }
}

/** Straight segments of the drawn interactions, for counting crossings. */
function segmentsOf(edges: EdgeCollection): Segment[] {
  return edges.map((e) => {
    const [a, b] = [e.source(), e.target()];
    return { a: { ...a.position() }, b: { ...b.position() }, u: a.id(), v: b.id() };
  });
}

/**
 * Runs fCoSE and the anchored layout on the scene and caches their positions per view (mode, scope, context, edge
 * view, layers, expanded orthogroups and layout options).
 */
export class Layouts {
  private cache = new Map<string, Map<string, Pos>>();
  /** Incremented by every run; a running anchored layout stops when a newer one starts. */
  private run = 0;
  private warnedMapStress = false;

  /** `placed` is called whenever positions were applied (to redraw the overlays). */
  constructor(
    private readonly s: Scene,
    private readonly placed: () => void,
  ) {}

  clearCache(): void {
    this.cache.clear();
  }

  /** Run (or restore from cache) a layout. Resolves null when nothing was laid out or the run was abandoned. */
  layout(options: LayoutOptions): Promise<LayoutDone | null> {
    const { s } = this;
    const { cy } = s;
    const run = ++this.run;
    const scope = options.scope ?? 'visible';
    const incremental = options.incremental ?? false;
    const useCache = (options.cache ?? true) && !incremental;
    const fit = options.fit ?? true;
    const algorithm = options.algorithm ?? 'fcose';
    const anchored = algorithm === 'anchored';
    const avoidOverlap = options.avoidOverlap ?? true;
    // Anchored layouts do not keep the members of a compartment box together, so those boxes would only mislead;
    // orthogroup boxes stay (the layout pulls their members together).
    cy.nodes('.compartment').not('.orthogroup').toggleClass('box-off', anchored);
    const key = [
      s.mode,
      scope,
      contextKey(s.ctx?.options ?? null),
      stableKey(s.edgeView), // edge filters change which elements a 'visible' layout sees
      s.shownLayers ? s.shownLayers.join(',') : '*', // so do edge layers
      [...s.expanded].sort().join(','), // expanded orthogroups add nodes
      anchored ? `anchored${stableKey(options.anchored ?? {})}` : `fcose${stableKey(options.fcose ?? {})}`,
      stableKey([options.seed, options.tries, avoidOverlap]),
    ].join('#');

    const eles = (scope === 'visible' ? cy.elements().not(OFF_SELECTOR) : cy.elements()).not(EXPANDED_OFF);
    if (eles.nodes().empty()) return Promise.resolve(null);
    const info = (cached: boolean): LayoutDone => ({ algorithm, nodes: eles.nodes().length, cached });

    const cached = useCache ? this.cache.get(key) : undefined;
    if (cached) {
      cy.batch(() => {
        eles.nodes().forEach((n) => {
          const p = cached.get(n.id());
          if (p && !n.isParent()) n.position({ ...p });
        });
      });
      if (fit) cy.fit(eles, 30);
      this.placed();
      return Promise.resolve(info(true));
    }

    if (anchored) {
      const opts = { ...(typeof options.seed === 'number' ? { seed: options.seed } : {}), ...options.anchored };
      return this.runAnchored(eles, opts, run, incremental).then((applied) => {
        if (!applied) return null;
        if (avoidOverlap) this.separate(eles);
        if (useCache) this.cache.set(key, snapshotPositions(eles.nodes()));
        if (fit) cy.fit(eles, 30);
        this.placed();
        return info(false);
      });
    }

    return this.runFcose(eles, options, run, incremental).then((applied) => {
      if (!applied) return null;
      if (useCache) this.cache.set(key, snapshotPositions(eles.nodes()));
      if (fit) cy.fit(eles, 30);
      this.placed();
      return info(false);
    });
  }

  /**
   * fCoSE on the given elements. Its random start decides much of the result (crossings differ up to twofold between
   * starts), so it is seeded, and small networks are laid out several times and keep the start with the fewest
   * crossings. All tries run before the browser can paint, so only the kept one is seen.
   */
  private async runFcose(eles: Collection, options: LayoutOptions, run: number, incremental: boolean): Promise<boolean> {
    const seed = options.seed === undefined ? 1 : options.seed;
    const animated = !!options.fcose?.animate;
    const edges = eles.edges('.interaction');
    const tries = incremental || animated ? 1 : Math.max(1, Math.round(options.tries ?? defaultTries(eles.nodes().length, edges.length)));
    let best: { crossings: number; positions: Map<string, Pos> } | null = null;
    for (let k = 0; k < tries; k++) {
      await this.fcoseOnce(eles, options, incremental, seed === null ? null : seed + k * 7919);
      if (run !== this.run || this.s.destroyed) return false;
      if (options.avoidOverlap ?? true) this.separate(eles); // before scoring: moving boxes changes the crossings
      if (tries === 1) return true;
      const crossings = countCrossings(segmentsOf(edges));
      if (!best || crossings < best.crossings) best = { crossings, positions: snapshotPositions(eles.nodes()) };
    }
    const { positions } = best!;
    this.s.cy.batch(() => {
      eles.nodes().forEach((n) => {
        const p = positions.get(n.id());
        if (p) n.position(p);
      });
    });
    return true;
  }

  private fcoseOnce(eles: Collection, options: LayoutOptions, incremental: boolean, seed: number | null): Promise<void> {
    const { s } = this;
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
          tile: s.styleEnabled,
          nodeSeparation: 80,
          nodeRepulsion: () => 9000,
          idealEdgeLength: (edge: { hasClass(c: string): boolean }) =>
            edge.hasClass('hubedge') ? 45 : edge.hasClass('identity') ? 220 : 75,
          edgeElasticity: (edge: { hasClass(c: string): boolean }) =>
            edge.hasClass('hubedge') ? 0.9 : edge.hasClass('identity') ? 0.05 : 0.45,
          gravityRangeCompound: 1.5,
          gravityCompound: 1.0,
          padding: 30,
          ...(options.fcose ?? {}),
          fit: false, // done once the final positions are known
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
      layout.one('layoutstop', () => resolve());
      withSeed(seed, () => layout.run());
    });
  }

  /**
   * Moves apart what a layout left on top of each other: first nodes with their labels, then the boxes around them,
   * innermost first. A box moves as a whole, so its inside keeps its arrangement. Overlapping boxes would show a
   * protein in a compartment it does not belong to. Needs node dimensions, so headless cores without styles skip it.
   */
  private separate(eles: Collection): void {
    const { s } = this;
    if (!s.styleEnabled) return;
    const { cy } = s;
    const boxOf = (n: NodeSingular): string => {
      const p = n.parent().first();
      return p.nonempty() && !(p as NodeSingular).hasClass('box-off') ? p.id() : '';
    };
    const siblings = new Map<string, NodeSingular[]>();
    const boxes = new Map<string, number>(); // box id -> nesting depth
    eles.nodes().forEach((n) => {
      if (n.isParent() || n.hasClass('hub')) return;
      const box = boxOf(n);
      const list = siblings.get(box);
      if (list) list.push(n);
      else siblings.set(box, [n]);
      for (let id = box, chain: string[] = [box]; id; chain = [...chain, id]) {
        id = boxOf(cy.getElementById(id));
        chain.forEach((c, i) => boxes.set(c, Math.max(boxes.get(c) ?? 0, chain.length - i)));
      }
    });
    const settle = (nodes: NodeSingular[], gap: number) => {
      if (nodes.length < 2) return;
      const rects = nodes.map((n) => {
        const bb = n.boundingBox({ includeLabels: true, includeOverlays: false, includeUnderlays: false } as never);
        return { x: (bb.x1 + bb.x2) / 2, y: (bb.y1 + bb.y2) / 2, w: bb.w, h: bb.h };
      });
      const before = rects.map((r) => ({ x: r.x, y: r.y }));
      if (!removeOverlaps(rects, gap)) return;
      cy.batch(() => {
        nodes.forEach((n, i) => {
          const dx = rects[i].x - before[i].x;
          const dy = rects[i].y - before[i].y;
          if (dx === 0 && dy === 0) return;
          const moving = n.isParent() ? n.descendants().filter((d) => !(d as NodeSingular).isParent()) : n;
          moving.nodes().positions((m) => ({ x: m.position('x') + dx, y: m.position('y') + dy }));
        });
      });
    };
    for (const nodes of siblings.values()) settle(nodes, NODE_GAP);
    // boxes with the nodes beside them, from the innermost level outwards
    const byLevel = new Map<string, NodeSingular[]>();
    for (const id of [...boxes.keys()].filter(Boolean)) {
      const box = cy.getElementById(id);
      const outer = boxOf(box);
      const list = byLevel.get(outer) ?? [...(siblings.get(outer) ?? [])];
      list.push(box);
      byLevel.set(outer, list);
    }
    const depth = (id: string) => (id ? (boxes.get(id) ?? 0) : -1);
    for (const [, nodes] of [...byLevel].sort((a, b) => depth(b[0]) - depth(a[0]))) settle(nodes, BOX_GAP);
  }

  /** Annotation-anchored force layout (see anchored.ts). Resolves false when abandoned. */
  private async runAnchored(eles: Collection, opts: AnchoredOptions, run: number, incremental: boolean): Promise<boolean> {
    const { s } = this;
    const { cy, net, ctx } = s;
    const space = buildFeatureSpace(net, opts);
    if (space.mapStress > 0.35 && !this.warnedMapStress) {
      this.warnedMapStress = true;
      console.warn(
        `[ContextNet] the anchored layout's term map fits the term relations poorly (stress ${space.mapStress.toFixed(2)}); ` +
          'anchors may land near terms a protein does not carry. See anchorDiagnostics().',
      );
    }
    const simNodes: SimNode[] = [];
    const speciesOf = opts.orthogroupPooling === 'species' ? (pid: string) => net.nodeIndex.get(pid)?.species : undefined;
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
        radius: s.styleEnabled ? Math.max(n.outerWidth(), 10) / 2 : 15,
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
    if (s.mode === 'orthogroups') {
      const first = new Map<string, string>();
      for (const sn of simNodes) {
        const og = cy.getElementById(sn.id).data('orthogroup') as string | undefined;
        if (!og) continue;
        const head = first.get(og);
        if (head === undefined) first.set(og, sn.id);
        else simEdges.push({ source: head, target: sn.id, length: 0.8 * L, elasticity: 0.7 });
      }
    }
    const abandoned = () => s.destroyed || run !== this.run;
    const res = await runAnchoredAsync(simNodes, simEdges, space, opts, {
      cancelled: abandoned,
      onProgress: (f) => cy.emit('layoutprogress', [f] as never),
    });
    if (!res || abandoned()) return false;
    cy.batch(() => {
      for (const [id, p] of res.positions) cy.getElementById(id).position({ ...p });
      eles.nodes('.hub').forEach((hub) => {
        const c = res.termCentres.get(`compartments:${hub.data('compartment') as string}`);
        if (c) hub.position({ ...c });
      });
    });
    return true;
  }
}
