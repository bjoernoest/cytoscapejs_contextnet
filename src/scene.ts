import type { Core, NodeCollection, NodeSingular } from 'cytoscape';
import { categoricalColor, divergingColor, sequentialColor, sizeFor } from './colors';
import type { CompartmentMode, ContextResult, EdgeViewOptions, NormalizedNetwork } from './types';
import { COMPARTMENT_KEY, MAX_ANALYSIS_UNITS } from './types';

export type Pos = { x: number; y: number };

/** Elements a context or an edge filter leaves out. */
export const OFF_SELECTOR = '.ctx-hidden, .ctx-dim, .ef-off';
/** Collapsed-view edges replaced by the member-level edges of an expanded orthogroup (kept out of layouts and exports). */
export const EXPANDED_OFF = '.ex-off';
/** A compartment counts for a protein (in summaries, enrichment, candidates and metrics) from this share on. */
export const MIN_SHARE = 0.2;

/**
 * Edge view used until the caller sets one: one edge per orthogroup pair, coloured by which units have it, where there
 * are units to compare; paralog self-loops are left out. With more units than can be analysed, plain split edges.
 */
export function defaultEdgeView(net: NormalizedNetwork): EdgeViewOptions {
  if (net.units.length > MAX_ANALYSIS_UNITS) return { style: 'split', filter: null };
  return { style: net.units.length > 1 ? 'merged' : 'split', filter: { selfLoops: false } };
}

/** Class of a visible protein under a context. */
export const stateClass = (ctx: ContextResult, pid: string) =>
  ctx.active.has(pid) ? 'active' : ctx.unmeasured.has(pid) ? 'unmeasured' : 'linker';

/** Class of what a context leaves out: hidden or dimmed. */
export const offClass = (ctx: ContextResult) => (ctx.options.display === 'hide' ? 'ctx-hidden' : 'ctx-dim');

/** Colour and size of a node by its expression value under a context. */
export function setExpression(node: NodeSingular, ctx: ContextResult, v: number): void {
  node.data('expr', v);
  node.data('ctxColor', ctx.metric === 'log2fc' ? divergingColor(v, ctx.scaleMax) : sequentialColor(v, ctx.scaleMax));
  node.data('ctxSize', sizeFor(v, ctx.scaleMax));
}

/**
 * What is shown on one Cytoscape core: the data, the compartment mode, the active context and the bookkeeping that
 * maps proteins to drawn nodes. Shared by the modules behind `ContextNet`; it also answers the questions they all
 * ask about a drawn node (its members, its compartment shares, its degree).
 */
export class Scene {
  net!: NormalizedNetwork;
  /** All edges; `net` holds only the shown layers. */
  fullNet!: NormalizedNetwork;
  shownLayers: string[] | null = null;
  ctx: ContextResult | null = null;
  edgeView: EdgeViewOptions = {};
  /** True once the caller chose an edge view; until then it follows the data (`defaultEdgeView`). */
  edgeViewSet = false;
  /** Cytoscape node ids that represent a protein, including the members of expanded orthogroups. */
  proteinNodes = new Map<string, string[]>();
  /** `proteinNodes` as built, without expanded members. */
  baseProteinNodes = new Map<string, string[]>();
  /** protein id -> collapsed node id ('orthogroup-nodes' mode). */
  groupOf = new Map<string, string>();
  /** Orthogroup node ids shown expanded into their member proteins, and the subset expanded by semantic zoom. */
  expanded = new Set<string>();
  autoExpanded = new Set<string>();
  /** Where members of collapsed orthogroups were, so they come back there. */
  memberPos = new Map<string, Pos>();
  destroyed = false;

  constructor(
    readonly cy: Core,
    public mode: CompartmentMode,
  ) {}

  /** False for headless cores, which have no style engine / node dimensions. */
  get styleEnabled(): boolean {
    return (this.cy as unknown as { styleEnabled(): boolean }).styleEnabled();
  }

  /** Keys accepted by overlays: 'compartment' (when the data has compartments) plus the annotation keys. */
  get overlayKeys(): readonly string[] {
    return this.net.compartments.size ? [COMPARTMENT_KEY, ...this.net.annotationKeys] : this.net.annotationKeys;
  }

  assertOverlayKey(key: string): void {
    if (key === COMPARTMENT_KEY ? this.net.compartments.size > 0 : this.net.annotationKeys.includes(key)) return;
    throw new Error(`Unknown annotation key "${key}". Available: ${this.overlayKeys.join(', ') || '(none)'}.`);
  }

  /** Values of an overlay key with their colour and label, in a fixed order (same colours as `getAnnotationGroups`). */
  overlayDefs(key: string): Map<string, { color: string; label: string }> {
    if (key === COMPARTMENT_KEY) {
      return new Map([...this.net.compartments].map(([id, d]) => [id, { color: d.color, label: d.label }]));
    }
    const values = new Set<string>();
    for (const n of this.net.nodes) for (const v of n.annotations[key] ?? []) values.add(v);
    return new Map([...values].sort().map((v, i) => [v, { color: categoricalColor(i), label: v }]));
  }

  labelOfProtein(pid: string): string {
    return this.net.nodeIndex.get(pid)?.label ?? pid;
  }

  /** Displayed protein and orthogroup nodes that are not hidden (an expanded orthogroup's box is not one). */
  shownNodes(): NodeCollection {
    return this.cy.nodes('.protein, .ogroup').not(OFF_SELECTOR).not('.og-open');
  }

  degreeOf(n: NodeSingular): number {
    return n.connectedEdges('.interaction').not(OFF_SELECTOR).not(EXPANDED_OFF).length;
  }

  /**
   * Members of a displayed node that count for it: for orthogroup nodes under a context only the visible ones (as for
   * the pie, the size and the layout anchor), unless none is visible.
   */
  membersOfNode(n: NodeSingular): string[] {
    let members: string[] = n.hasClass('ogroup') ? (n.data('members') as string[]) : [n.data('protein') as string];
    const ctx = this.ctx;
    if (ctx && members.length > 1) {
      const shown = members.filter((m) => ctx.visibleNodes.has(m));
      if (shown.length) members = shown;
    }
    return members;
  }

  /** Shares of a displayed node over the values of an overlay key (summing to 1, or empty when it has none). */
  sharesOfNode(key: string, n: NodeSingular): Map<string, number> {
    if (key === COMPARTMENT_KEY) return this.compartmentSharesOfNode(n);
    const members = this.membersOfNode(n);
    const sum = new Map<string, number>();
    for (const m of members) {
      const vals = this.net.nodeIndex.get(m)?.annotations[key] ?? [];
      for (const v of vals) sum.set(v, (sum.get(v) ?? 0) + 1 / (members.length * vals.length));
    }
    return sum;
  }

  /** Compartment shares of a displayed node, summing to 1 (mean over the visible members for orthogroup nodes). */
  compartmentSharesOfNode(n: NodeSingular): Map<string, number> {
    if (n.hasClass('clone')) return new Map([[n.data('compartment') as string, 1]]);
    const members = this.membersOfNode(n);
    const sum = new Map<string, number>();
    for (const m of members) {
      for (const c of this.net.nodeIndex.get(m)?.compartments ?? []) {
        sum.set(c.id, (sum.get(c.id) ?? 0) + c.fraction / members.length);
      }
    }
    return sum;
  }

  /** Compartments a displayed node belongs to with at least `minFraction` (pooled over members for orthogroup nodes). */
  compartmentsOfNode(n: NodeSingular, minFraction: number): string[] {
    if (n.hasClass('clone')) return [n.data('compartment') as string];
    const members = this.membersOfNode(n);
    const sum = new Map<string, number>();
    for (const m of members) {
      for (const c of this.net.nodeIndex.get(m)?.compartments ?? []) sum.set(c.id, (sum.get(c.id) ?? 0) + c.fraction);
    }
    const out = [...sum].filter(([, f]) => f / members.length >= minFraction).map(([id]) => id);
    if (out.length) return out;
    const top = [...sum].sort((a, b) => b[1] - a[1])[0];
    return top ? [top[0]] : [];
  }
}
