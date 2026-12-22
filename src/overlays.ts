import type { EdgeSingular, NodeCollection, NodeSingular } from 'cytoscape';
import { withAlpha } from './colors';
import { hubNodeId } from './elements';
import type { LegendSection, SceneOverlays } from './export';
import { MIN_SHARE, OFF_SELECTOR, type Scene } from './scene';
import { type Obstacle, computeTerritoryField, TerritoryLayer, type TerritoryField, type TerritoryPoint } from './territories';
import type { AnnotationGroup, CompartmentHintOptions, OverlayHit } from './types';
import { COMPARTMENT_KEY } from './types';

/*
 * Overlays drawn over the network: Bubble Sets outlines (cytoscape-bubblesets, an optional peer dependency) for the
 * 'bubbles' mode, for `setBubbleBy` and for bubble-style hints, and the territory map for territory-style hints.
 */

type BubbleMeta = { key: string; value: string; color: string; nodeIds: string[] };

interface BubblePathLike {
  remove(): boolean;
}
interface BubblePluginLike {
  addPath(nodes: unknown, edges?: unknown, avoid?: unknown, options?: Record<string, unknown>): BubblePathLike;
  destroy?(): void;
}

/**
 * `setBubbleBy({ avoid: 'auto' })` routes bubbles around non-members up to this many shown nodes. Routing removes
 * almost all enclosed non-members but costs drawing time (about 1 s at 80 nodes and 10 s at 350 nodes, Chromium).
 */
const AVOID_AUTO_MAX = 200;

/** How an overlay key reads in text. */
export const keyName = (key: string) => (key === COMPARTMENT_KEY ? 'compartment' : key);

/** Groups of currently visible nodes per value of an overlay key. */
export function annotationGroups(s: Scene, key: string): AnnotationGroup[] {
  if (key === COMPARTMENT_KEY) return compartmentGroups(s);
  const { cy, net, ctx } = s;
  const groups = new Map<string, AnnotationGroup>(
    [...s.overlayDefs(key)].map(([value, d]) => [value, { value, color: d.color, proteins: [], nodeIds: [], species: [] }]),
  );
  for (const [pid, cyIds] of s.proteinNodes) {
    const vals = net.nodeIndex.get(pid)?.annotations[key];
    if (!vals) continue;
    if (ctx && !ctx.visibleNodes.has(pid)) continue;
    const shown = cyIds.filter((id) => !cy.getElementById(id).is(OFF_SELECTOR));
    if (shown.length === 0) continue;
    const sp = net.nodeIndex.get(pid)?.species;
    for (const v of vals) {
      const g = groups.get(v)!;
      g.proteins.push(pid);
      for (const id of shown) if (!g.nodeIds.includes(id)) g.nodeIds.push(id);
      if (sp && !g.species.includes(sp)) g.species.push(sp);
    }
  }
  return [...groups.values()].filter((g) => g.proteins.length > 0);
}

/** Bubble groups by compartment: one per compartment, over the displayed nodes that carry it (share >= MIN_SHARE). */
function compartmentGroups(s: Scene): AnnotationGroup[] {
  const groups = new Map<string, AnnotationGroup>(
    [...s.overlayDefs(COMPARTMENT_KEY)].map(([id, d]) => [id, { value: d.label, color: d.color, proteins: [], nodeIds: [], species: [] }]),
  );
  s.shownNodes().forEach((n: NodeSingular) => {
    const members = s.membersOfNode(n);
    for (const cid of s.compartmentsOfNode(n, MIN_SHARE)) {
      const g = groups.get(cid);
      if (!g) continue;
      g.nodeIds.push(n.id());
      for (const m of members) {
        if (!g.proteins.includes(m)) g.proteins.push(m);
        const sp = s.net.nodeIndex.get(m)?.species;
        if (sp && !g.species.includes(sp)) g.species.push(sp);
      }
    }
  });
  return [...groups.values()].filter((g) => g.proteins.length > 0);
}

/** Points the territory map is built from: visible nodes with their (pooled) shares over the values of `key`. */
export function territoryPoints(s: Scene, key: string, minFraction: number): TerritoryPoint[] {
  const points: TerritoryPoint[] = [];
  s.shownNodes().forEach((n: NodeSingular) => {
    const shares = s.sharesOfNode(key, n);
    const kept = new Map([...shares].filter(([, f]) => f >= minFraction));
    const { x, y } = n.position();
    points.push({ x, y, shares: kept.size ? kept : shares });
  });
  return points;
}

/** Territory labels avoid the edges in views with at most this many. */
const LABEL_EDGE_MAX = 150;

export class Overlays {
  /** Annotation key drawn as bubbles (`setBubbleBy`), or null. */
  bubbleKey: string | null = null;
  private bubbleMinSpecies = 1;
  private bubbleAvoid: boolean | 'auto' = 'auto';
  /** Background hints (`setCompartmentHints`), or null. */
  private hints: Required<CompartmentHintOptions> | null = null;

  private plugin: BubblePluginLike | null = null;
  private paths: BubblePathLike[] = [];
  /** What each drawn bubble path stands for (parallel to `paths`). */
  private meta: BubbleMeta[] = [];
  private territoryLayer: TerritoryLayer | null = null;
  private lastField: { field: TerritoryField; by: string } | null = null;
  private territoryFrame = 0;
  /** Recompute the territories once per frame while nodes move (drag, running layout). */
  private readonly onNodeMoved = () => {
    if (this.territoryFrame || typeof requestAnimationFrame !== 'function') return;
    this.territoryFrame = requestAnimationFrame(() => {
      this.territoryFrame = 0;
      if (!this.s.destroyed) this.refreshTerritories();
    });
  };

  constructor(private readonly s: Scene) {}

  setBubbleBy(key: string | null, options: { minSpecies?: number; avoid?: boolean | 'auto' }): void {
    if (key !== null) this.s.assertOverlayKey(key);
    this.bubbleKey = key;
    this.bubbleMinSpecies = Math.max(1, options.minSpecies ?? 1);
    this.bubbleAvoid = options.avoid ?? 'auto';
  }

  setHints(options: CompartmentHintOptions | boolean | null): void {
    const o = typeof options === 'object' && options !== null ? options : {};
    const style = o.style ?? 'bubbles';
    if (o.by !== undefined) this.s.assertOverlayKey(o.by);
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
  }

  /** The bubble key and the hints, as reported by the `overlay` event. */
  get state() {
    return { bubbleBy: this.bubbleKey, hints: this.hints ? { style: this.hints.style, by: this.hints.by } : null };
  }

  /** The hints as one phrase ("territories by compartment"), or null. */
  get hintsText(): string | null {
    return this.hints ? `${this.hints.style} by ${keyName(this.hints.by)}` : null;
  }

  /**
   * Groups of the bubble key that are drawn: a bubble around one node says nothing, and `minSpecies` keeps only groups
   * spanning that many species (data without species is not filtered by it).
   */
  drawnGroups(): AnnotationGroup[] {
    if (this.bubbleKey === null) return [];
    const min = this.bubbleMinSpecies;
    return annotationGroups(this.s, this.bubbleKey).filter((g) => g.nodeIds.length >= 2 && (min <= 1 || g.species.length >= min));
  }

  private get wantsTerritories(): boolean {
    return this.hints?.style === 'territories' && this.s.mode !== 'bubbles';
  }

  /** Remove the drawn bubbles (they are redrawn by `refresh`). */
  clear(): void {
    for (const p of this.paths) {
      try {
        p.remove();
      } catch {
        /* path already gone */
      }
    }
    this.paths = [];
    this.meta = [];
  }

  destroy(): void {
    this.clear();
    this.dropTerritories();
    this.plugin?.destroy?.();
    this.plugin = null;
  }

  private dropTerritories(): void {
    this.lastField = null;
    if (!this.territoryLayer) return;
    this.s.cy.off('position', 'node', this.onNodeMoved);
    this.territoryLayer.destroy();
    this.territoryLayer = null;
  }

  private refreshTerritories(): void {
    const { cy } = this.s;
    if (!this.wantsTerritories || !cy.container()) {
      this.dropTerritories();
      return;
    }
    if (!this.territoryLayer) {
      this.territoryLayer = TerritoryLayer.create(cy as never);
      if (!this.territoryLayer) return;
      cy.on('position', 'node', this.onNodeMoved);
    }
    const { minFraction, opacity, bandwidth, labels, by } = this.hints!;
    const defs = this.s.overlayDefs(by);
    const field = computeTerritoryField(territoryPoints(this.s, by, minFraction), [...defs.keys()], { bandwidth });
    this.lastField = field ? { field, by } : null;
    this.territoryLayer.update(field, { defs, opacity, labels, obstacles: () => this.labelObstacles() });
  }

  /** The shown nodes, their labels and (in networks with few of them) edges, which territory labels keep clear of. */
  private labelObstacles(): Obstacle[] {
    const out: Obstacle[] = [];
    this.s.shownNodes().forEach((n: NodeSingular) => {
      const { x, y } = n.position();
      const [w, h] = [n.outerWidth() / 2, n.outerHeight() / 2];
      out.push({ x1: x - w, y1: y - h, x2: x + w, y2: y + h });
      const all = n.boundingBox({ includeLabels: true, includeOverlays: false, includeUnderlays: false } as never);
      if (all.y2 > y + h + 1) out.push({ x1: all.x1, y1: y + h, x2: all.x2, y2: all.y2 }); // labels sit below the node
    });
    const edges = this.s.cy.edges(':visible');
    if (edges.length > LABEL_EDGE_MAX) return out;
    edges.forEach((e: EdgeSingular) => {
      const [a, b] = [e.source().position(), e.target().position()];
      const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 10);
      for (let i = 1; i < steps; i++) {
        const [x, y] = [a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps];
        out.push({ x1: x - 5, y1: y - 5, x2: x + 5, y2: y + 5 });
      }
    });
    return out;
  }

  /** Redraw everything for the current elements and positions. */
  refresh(): void {
    const { s } = this;
    this.clear();
    this.refreshTerritories();
    const wantsCompartments = s.mode === 'bubbles';
    const wantsHints = this.hints !== null && !wantsCompartments && !this.wantsTerritories;
    if ((!wantsCompartments && !wantsHints && this.bubbleKey === null) || !s.cy.container()) return;
    const anyCy = s.cy as unknown as { bubbleSets?: () => BubblePluginLike };
    if (typeof anyCy.bubbleSets !== 'function') {
      console.warn('[ContextNet] bubble overlays need cytoscape-bubblesets: cytoscape.use(bubbleSets).');
      return;
    }
    this.plugin ??= anyCy.bubbleSets();
    const plugin = this.plugin;
    const draw = (
      members: NodeCollection,
      color: string,
      faint: boolean,
      meta: { key: string; value: string },
      avoid: NodeCollection | null = null,
    ) => {
      if (members.empty()) return;
      this.meta.push({ ...meta, color, nodeIds: members.map((n: NodeSingular) => n.id()) });
      this.paths.push(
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
      s.shownNodes().forEach((n: NodeSingular) => {
        const ids =
          by === COMPARTMENT_KEY
            ? s.compartmentsOfNode(n, minFraction)
            : [...s.sharesOfNode(by, n)].filter(([, f]) => f >= minFraction).map(([v]) => v);
        for (const v of ids) {
          const set = byValue.get(v);
          if (set) set.add(n.id());
          else byValue.set(v, new Set([n.id()]));
        }
      });
      for (const [v, def] of s.overlayDefs(by)) {
        const ids = byValue.get(v);
        if (ids && ids.size > 1)
          draw(
            s.cy.nodes().filter((n: NodeSingular) => ids.has(n.id())),
            def.color,
            true,
            { key: by, value: def.label },
          );
      }
    }

    if (wantsCompartments) {
      for (const def of s.net.compartments.values()) {
        const hub = s.cy.getElementById(hubNodeId(def.id));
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
      const shown = s.shownNodes();
      const avoiding = this.bubbleAvoid === true || (this.bubbleAvoid === 'auto' && shown.length <= AVOID_AUTO_MAX);
      for (const g of this.drawnGroups()) {
        const ids = new Set(g.nodeIds);
        const members = s.cy.nodes().filter((n) => ids.has(n.id()));
        // avoid: route the outline around shown non-members (Bubble Sets' avoid set). Only nodes near the group can
        // end up inside its outline, so the set is limited to its bounding box plus a margin, which keeps it fast.
        let avoid: NodeCollection | null = null;
        if (avoiding) {
          const bb = members.boundingBox({ includeLabels: false });
          const m = 40;
          avoid = shown.filter((n: NodeSingular) => {
            if (ids.has(n.id())) return false;
            const { x, y } = n.position();
            return x >= bb.x1 - m && x <= bb.x2 + m && y >= bb.y1 - m && y <= bb.y2 + m;
          });
        }
        draw(members, g.color, false, { key: this.bubbleKey, value: g.value }, avoid);
      }
    }
  }

  /** Bubbles and territory regions that contain a point in model coordinates (bubbles first, smallest first). */
  hitTest(point: { x: number; y: number }): OverlayHit[] {
    const { s } = this;
    const hits: OverlayHit[] = [];
    const members = (nodeIds: string[]) => {
      const set = new Set<string>();
      for (const id of nodeIds) {
        const n = s.cy.getElementById(id);
        if (n.nonempty()) for (const m of s.membersOfNode(n)) set.add(m);
      }
      return [...set];
    };
    const paths = s.cy.container()?.querySelectorAll('svg path');
    const exact = paths && paths.length === this.meta.length;
    const candidates: Array<{ meta: BubbleMeta; area: number }> = [];
    this.meta.forEach((meta, i) => {
      if (exact) {
        const el = paths[i] as unknown as SVGGeometryElement;
        if (typeof el.isPointInFill === 'function' && el.isPointInFill(new DOMPoint(point.x, point.y))) {
          const bb = el.getBBox();
          candidates.push({ meta, area: bb.width * bb.height });
        }
        return;
      }
      const bb = s.cy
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
          const def = s.overlayDefs(lf.by).get(f.ids[k]);
          const g = def ? annotationGroups(s, lf.by).find((x) => x.value === def.label) : undefined;
          if (def && g)
            hits.push({ overlay: 'territory', key: lf.by, value: def.label, color: def.color, proteins: g.proteins, nodeIds: g.nodeIds });
        }
      }
    }
    return hits;
  }

  /** The territory field again on a fine grid, so exports are sharp (the live layer uses a coarse one). */
  private fineTerritoryField(): TerritoryField | null {
    if (!this.wantsTerritories || !this.hints) return null;
    const { minFraction, bandwidth, by } = this.hints;
    return computeTerritoryField(territoryPoints(this.s, by, minFraction), [...this.s.overlayDefs(by).keys()], {
      bandwidth,
      maxCells: 250_000,
      minCellFraction: 0.08,
    });
  }

  /** The overlays and the legend of an export (see `buildSvg`). */
  exportScene(): Pick<SceneOverlays, 'territory' | 'bubbles' | 'legend'> {
    const { s } = this;
    const territory = this.territoryLayer?.snapshot(this.fineTerritoryField() ?? undefined) ?? null;
    const bubbles: SceneOverlays['bubbles'] = [];
    const container = s.cy.container();
    if (container && this.paths.length) {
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
    if (s.net.species.size)
      legend.push({ kind: 'dot', entries: [...s.net.species.values()].map((sp) => ({ color: sp.color, label: sp.label })) });
    if (s.mode !== 'orthogroup-nodes' && s.net.compartments.size && !(territory && this.hints?.by === COMPARTMENT_KEY)) {
      legend.push({
        kind: 'swatch',
        title: 'Compartment',
        entries: [...s.net.compartments.values()].map((c) => ({ color: c.color, label: c.label })),
      });
    }
    if (territory && this.hints) {
      const present = new Set(territory.labels.map((l) => l.text));
      legend.push({
        kind: 'swatch',
        title: `Background: ${keyName(this.hints.by)}`,
        entries: [...s.overlayDefs(this.hints.by).values()]
          .filter((d) => !present.size || present.has(d.label))
          .map((d) => ({ color: d.color, label: d.label })),
      });
    }
    if (this.bubbleKey !== null && bubbles.length) {
      legend.push({
        kind: 'swatch',
        title: `Bubbles: ${keyName(this.bubbleKey)}`,
        entries: this.drawnGroups().map((g) => ({ color: g.color, label: `${g.value} (${g.proteins.length})` })),
      });
    }
    return { territory, bubbles, legend };
  }
}
