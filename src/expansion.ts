import type { ElementDefinition, NodeSingular } from 'cytoscape';
import { memberEdgeId, orthogroupNodeId, pieData } from './elements';
import { EXPANDED_OFF, OFF_SELECTOR, offClass, setExpression, stateClass, type Pos, type Scene } from './scene';
import type { SemanticZoomOptions } from './types';

/*
 * Semantic zoom in the 'orthogroup-nodes' mode: an expanded orthogroup is drawn as a box around its member proteins,
 * with the member-level interactions instead of the aggregated edges. `Scene.expanded` says which; the functions here
 * pick candidates and add or remove the member elements.
 */

/** Members of an orthogroup node that a context leaves visible. */
function shownMembers(n: NodeSingular): number {
  return (n.data('nShown') as number | undefined) ?? (n.data('members') as string[]).length;
}

/** Collapsed node id for an orthogroup node id, an orthogroup id or a member protein id. */
export function resolveGroup(s: Scene, id: string): string | null {
  for (const cand of [id, orthogroupNodeId(id)]) {
    const n = s.cy.getElementById(cand);
    if (n.nonempty() && n.hasClass('ogroup')) return cand;
  }
  return s.groupOf.get(id) ?? null;
}

/** Collapsed, visible orthogroups with at least two shown members that pass `keep`, in the order of `order`. */
function expandable(s: Scene, keep: (n: NodeSingular) => boolean, order: (a: NodeSingular, b: NodeSingular) => number) {
  return s.cy
    .nodes('.ogroup')
    .not(OFF_SELECTOR)
    .filter((n: NodeSingular) => !s.expanded.has(n.id()) && shownMembers(n) >= 2 && keep(n))
    .sort(order);
}

/** Orthogroups to expand, smallest first, until `budget` member proteins are shown. */
export function pickSmallestFirst(s: Scene, budget: number): string[] {
  const pick: string[] = [];
  expandable(
    s,
    () => true,
    (a, b) => shownMembers(a) - shownMembers(b),
  ).forEach((n: NodeSingular) => {
    const k = shownMembers(n);
    if (k > budget) return;
    budget -= k;
    pick.push(n.id());
  });
  return pick;
}

/**
 * What semantic zoom changes at the current zoom level: below `zoom` every automatic expansion is undone; above it the
 * automatic expansions that left the view are undone and the orthogroups in view are expanded, nearest to the centre
 * first, while at most `maxMembers` member proteins are shown.
 */
export function planSemanticZoom(s: Scene, z: Required<SemanticZoomOptions>): { collapse: string[]; expand: string[] } {
  const { cy } = s;
  if (cy.zoom() < z.zoom) return { collapse: [...s.autoExpanded], expand: [] };
  const ext = cy.extent();
  const everything = !(ext.w > 0 && ext.h > 0); // no viewport (headless): everything counts as in view
  const inView = (p: Pos) => everything || (p.x >= ext.x1 && p.x <= ext.x2 && p.y >= ext.y1 && p.y <= ext.y2);
  const collapse = [...s.autoExpanded].filter((id) => {
    const n = cy.getElementById(id);
    return n.empty() || !inView(n.position());
  });
  let used = 0;
  for (const id of s.expanded) if (!collapse.includes(id)) used += shownMembers(cy.getElementById(id));
  const cx = everything ? 0 : (ext.x1 + ext.x2) / 2;
  const cyy = everything ? 0 : (ext.y1 + ext.y2) / 2;
  const dist = (n: NodeSingular) => Math.hypot(n.position().x - cx, n.position().y - cyy);
  const expand: string[] = [];
  expandable(
    s,
    (n) => inView(n.position()),
    (a, b) => dist(a) - dist(b),
  ).forEach((n: NodeSingular) => {
    const k = shownMembers(n);
    if (used + k > z.maxMembers) return;
    used += k;
    expand.push(n.id());
  });
  return { collapse, expand };
}

/** Remove the member nodes and edges of expanded orthogroups, remembering where they were. Returns the box centres. */
export function dropMembers(s: Scene): Map<string, Pos> {
  const open = new Map<string, Pos>();
  const { cy } = s;
  if (cy.nodes('.member').empty() && cy.nodes('.og-open').empty()) return open;
  cy.nodes('.og-open').forEach((n) => {
    open.set(n.id(), { ...n.position() });
  });
  cy.nodes('.member').forEach((n) => {
    s.memberPos.set(n.id(), { ...n.position() });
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
export function addMembers(s: Scene, prev: Map<string, Pos>): void {
  const { cy, net, ctx } = s;
  s.proteinNodes = new Map(s.baseProteinNodes);
  const open = [...s.expanded]
    .map((id) => cy.getElementById(id))
    .filter((n) => n.nonempty() && n.hasClass('ogroup') && !n.is('.ctx-hidden, .ctx-dim'));
  const openIds = new Set(open.map((n) => n.id()));
  for (const [id, p] of prev) if (!openIds.has(id)) cy.getElementById(id).position(p);
  if (!open.length) return;

  const off = ctx ? offClass(ctx) : '';
  const GOLDEN = 2.399963229728653;
  const color = (cid: string) => net.compartments.get(cid)!.color;
  cy.batch(() => {
    for (const og of open) {
      const members = og.data('members') as string[];
      const centre = prev.get(og.id()) ?? { ...og.position() };
      og.addClass('og-open');
      members.forEach((pid, k) => {
        const p = net.nodeIndex.get(pid)!;
        const sp = p.species ? net.species.get(p.species) : undefined;
        const r = 22 * Math.sqrt(k + 0.5);
        const at = s.memberPos.get(pid) ?? { x: centre.x + r * Math.cos(k * GOLDEN), y: centre.y + r * Math.sin(k * GOLDEN) };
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
        s.proteinNodes.set(pid, [pid]);
        if (!ctx) return;
        node.addClass(ctx.visibleNodes.has(pid) ? stateClass(ctx, pid) : off);
        const v = ctx.values.get(pid);
        if (v !== undefined) setExpression(node, ctx, v);
      });
    }
    const endpoint = (pid: string) => (openIds.has(s.groupOf.get(pid) ?? '') ? pid : s.groupOf.get(pid)!);
    const parents = cy.edges('.ogedge').filter((e) => openIds.has(e.data('source') as string) || openIds.has(e.data('target') as string));
    parents.forEach((e) => {
      e.addClass('ex-off');
      const forward = (ne: { source: string }) => s.groupOf.get(ne.source) === e.data('source');
      for (const idx of e.data('indices') as number[]) {
        const ne = net.edges[idx];
        const [a, b] = forward(ne) ? [ne.source, ne.target] : [ne.target, ne.source];
        const classes = ['interaction', 'ogedge', 'mEdge'];
        if (e.hasClass('ogmerged')) classes.push('ogmerged');
        if (e.hasClass('ef-off')) classes.push('ef-off');
        if (ctx && !ctx.visibleEdges.has(idx)) classes.push(off);
        cy.add({
          group: 'edges',
          data: {
            ...e.data(),
            id: memberEdgeId(idx),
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
