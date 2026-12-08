import type { ElementDefinition } from 'cytoscape';
import { divergingColor, sequentialColor } from './colors';
import { categoryOf, CATEGORY_COLORS, computePairStats, conservationOf, pairKey, passesFilter } from './edges';
import { buildElements, edgeWidth, groupNodeSize, pieData, speciesSlices } from './elements';
import { addMembers, dropMembers } from './expansion';
import { OFF_SELECTOR, offClass, setExpression, stateClass, type Scene } from './scene';

/*
 * Turning the scene state into Cytoscape elements and classes: `buildScene` replaces all elements for the current
 * data and mode, `applyContext` marks what the expression context and the edge filter show, hide or dim.
 */

/** Replace all elements of the core by those of the current data and compartment mode. */
export function buildScene(s: Scene): void {
  const { elements, proteinNodes } = buildElements(s.net, s.mode, s.edgeView);
  s.baseProteinNodes = proteinNodes;
  s.proteinNodes = new Map(proteinNodes);
  s.groupOf = new Map();
  if (s.mode === 'orthogroup-nodes') for (const [pid, ids] of proteinNodes) s.groupOf.set(pid, ids[0]);
  s.cy.batch(() => {
    s.cy.elements().remove();
    s.cy.add(elements as ElementDefinition[]);
  });
}

/** Apply the active context (or none) to the elements and emit `contextualize` on the core. */
export function applyContext(s: Scene): void {
  if (s.mode === 'orthogroup-nodes') applyContextGrouped(s);
  else applyContextPlain(s);
  s.cy.emit('contextualize', [s.ctx] as never);
}

function applyContextPlain(s: Scene): void {
  const { cy, ctx } = s;
  cy.batch(() => {
    cy.elements().removeClass('ctx-hidden ctx-dim active linker unmeasured');
    cy.nodes('.protein').removeData('expr ctxColor ctxSize');
    if (!ctx) return;

    const off = offClass(ctx);
    const isVisibleProtein = (pid: string) => ctx.visibleNodes.has(pid);

    for (const [pid, cyIds] of s.proteinNodes) {
      const cls = isVisibleProtein(pid) ? stateClass(ctx, pid) : off;
      const v = ctx.values.get(pid);
      for (const id of cyIds) {
        const node = cy.getElementById(id);
        node.addClass(cls);
        if (v !== undefined) setExpression(node, ctx, v);
      }
    }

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
}

/** Context for the collapsed orthogroup graph: a group is shown when any member is. Also applies the edge view. */
function applyContextGrouped(s: Scene): void {
  const { cy, ctx, net } = s;
  const open = dropMembers(s);
  cy.batch(() => {
    cy.elements().removeClass('ctx-hidden ctx-dim active linker unmeasured');
    cy.nodes('.ogroup').removeData('ctxColor expr exprMixed');
    const off = ctx ? offClass(ctx) : '';
    cy.nodes('.ogroup').forEach((n) => {
      const members = n.data('members') as string[];
      const shown = ctx ? members.filter((m) => ctx.visibleNodes.has(m)) : members;
      n.data('nShown', shown.length);
      Object.assign(n.data(), pieData(speciesSlices(net, shown.length ? shown : members)));
      n.data('size', groupNodeSize(shown.length || members.length));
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
      net,
      s.groupOf,
      (i) => !ctx || ctx.visibleEdges.has(i),
      (pid) => !ctx || ctx.visibleNodes.has(pid),
    );
    const merged = s.edgeView.style === 'merged';
    const units = new Map(net.units.map((u) => [u.id, u]));
    cy.edges('.ogedge').forEach((e) => {
      const all = e.data('indices') as number[];
      const kept = ctx ? all.filter((i) => ctx.visibleEdges.has(i)) : all;
      e.data('count', kept.length);
      e.data('width', edgeWidth(kept.length || all.length));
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
        e.data('width', edgeWidth(st.indices.length));
        e.data('color', cat === 'specific' ? units.get([...st.present][0])!.color : CATEGORY_COLORS[cat]);
      }
      if (!passesFilter(st, s.edgeView.filter)) e.addClass('ef-off');
    });
  });
  addMembers(s, open);
}
