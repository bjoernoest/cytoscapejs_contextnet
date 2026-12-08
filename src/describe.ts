import type { EdgeSingular, NodeSingular } from 'cytoscape';
import { edgeAnalysis } from './analysis';
import { CATEGORY_LABELS, CATEGORY_NOTE, pairKey } from './edges';
import { orthogroupNodeId } from './elements';
import { keyName, type Overlays } from './overlays';
import { MIN_SHARE, OFF_SELECTOR, type Scene } from './scene';
import type { Candidate, CompartmentMode, EdgeInfo, NetworkDescription, NodeInfo, SearchHit } from './types';
import { MAX_ANALYSIS_UNITS } from './types';

/* Plain-language access to what is shown: tooltips (`info`), search, the network description and candidate ranking. */

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What the element at `id` stands for, or null for helper elements. */
export function info(s: Scene, id: string): NodeInfo | EdgeInfo | null {
  const el = s.cy.getElementById(id);
  if (el.empty()) return null;
  return el.isEdge() ? edgeInfo(s, el as unknown as EdgeSingular) : nodeInfo(s, el as unknown as NodeSingular);
}

function nodeInfo(s: Scene, n: NodeSingular): NodeInfo | null {
  const { net, ctx } = s;
  const isGroup = n.hasClass('ogroup');
  const pid = n.data('protein') as string | undefined;
  if (!isGroup && !pid) return null;
  const all = isGroup ? (n.data('members') as string[]) : [pid!];
  const shown = s.membersOfNode(n);
  const shares = [...s.compartmentSharesOfNode(n)].sort((a, b) => b[1] - a[1]);
  const compartments = shares.map(([cid, fraction]) => ({ id: cid, label: net.compartments.get(cid)?.label ?? cid, fraction }));
  const annotations: Record<string, string[]> = {};
  for (const m of shown) {
    for (const [k, vals] of Object.entries(net.nodeIndex.get(m)?.annotations ?? {})) {
      const list = (annotations[k] ??= []);
      for (const v of vals) if (!list.includes(v)) list.push(v);
    }
  }
  const expr = n.data('expr') as number | undefined;
  const expression = ctx && expr !== undefined ? { condition: ctx.options.condition, metric: ctx.metric, value: expr } : null;
  const state = n.hasClass('active') ? 'active' : n.hasClass('linker') ? 'linker' : n.hasClass('unmeasured') ? 'unmeasured' : 'plain';
  const degree = s.degreeOf(n);
  const label = (n.data('label') as string | undefined) ?? n.id();
  const sp = isGroup ? undefined : net.nodeIndex.get(pid!)?.species;
  const comp = compartments
    .slice(0, 3)
    .map((c) => `${c.label} ${Math.round(c.fraction * 100)}%`)
    .join(', ');
  const parts: string[] = [];
  if (isGroup) {
    const counts = new Map<string, number>();
    for (const m of shown) {
      const sid = net.nodeIndex.get(m)?.species ?? 'unknown';
      counts.set(sid, (counts.get(sid) ?? 0) + 1);
    }
    const spText = [...counts].map(([sid, k]) => `${k} ${net.species.get(sid)?.label ?? sid}`).join(', ');
    parts.push(`Orthogroup ${label}: ${plural(shown.length, 'protein')}${spText ? ` (${spText})` : ''}`);
  } else {
    parts.push(`Protein ${label}${sp ? ` (${net.species.get(sp)?.label ?? sp})` : ''}`);
  }
  if (comp) parts.push(`compartments: ${comp}`);
  parts.push(plural(degree, 'visible interaction'));
  if (expression)
    parts.push(`${expression.metric === 'log2fc' ? 'log2FC' : 'abundance'} ${expression.value.toFixed(2)} in ${expression.condition}`);
  if (state === 'linker') parts.push('shown as a linker');
  if (state === 'unmeasured') parts.push(`not measured in ${ctx?.options.condition ?? 'this condition'}`);
  const ann = Object.entries(annotations)
    .map(([k, v]) => `${k}: ${v.slice(0, 3).join(', ')}${v.length > 3 ? ', ...' : ''}`)
    .join('; ');
  if (ann) parts.push(ann);
  const og = isGroup ? undefined : net.orthogroupOf.get(pid!);
  return {
    kind: isGroup ? 'orthogroup' : 'protein',
    id: n.id(),
    label,
    species: sp,
    compartments,
    annotations,
    expression,
    degree,
    orthogroup: og ? (net.orthogroups.find((x) => x.id === og)?.label ?? og) : undefined,
    members: isGroup
      ? all.map((m) => ({
          id: m,
          label: s.labelOfProtein(m),
          species: net.nodeIndex.get(m)?.species,
          visible: shown.includes(m),
        }))
      : undefined,
    state,
    summary: `${parts.join('; ')}.`,
  };
}

function edgeInfo(s: Scene, e: EdgeSingular): EdgeInfo | null {
  if (!e.hasClass('interaction')) return null;
  const { net } = s;
  const ogEdge = e.hasClass('ogedge');
  const indices: number[] = ogEdge ? (e.data('indices') as number[]) : [e.data('index') as number];
  const interactions = indices.map((i) => {
    const ne = net.edges[i];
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
  const name = (id: string) => (ogEdge ? ((e.cy().getElementById(id).data('label') as string | undefined) ?? id) : s.labelOfProtein(id));
  const a = name(e.data('source') as string);
  const b = name(e.data('target') as string);
  const category = e.data('category') as string | undefined;
  const present = e.data('present') as string[] | undefined;
  const testable = e.data('testable') as string[] | undefined;
  const conservation = e.data('conservation') as number | null | undefined;
  const parts = [`Interaction ${a} – ${b}`];
  if (ogEdge) parts.push(plural(interactions.length, 'underlying interaction'));
  else parts.push(`weight ${interactions[0].weight}`);
  if (species) parts.push(net.species.get(species)?.label ?? species);
  if (category && s.edgeView.style === 'merged') {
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
  if (s.fullNet.layers.length > 1) parts.push(`layer ${layers.join(', ')}`);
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
export function search(s: Scene, query: string, limit: number): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const rank = (text: string) => (text === q ? 0 : text.startsWith(q) ? 1 : text.includes(q) ? 2 : -1);
  const found: Array<SearchHit & { r: number }> = [];
  const visible = (id: string) => {
    const n = s.cy.getElementById(id);
    return n.nonempty() && !n.is(OFF_SELECTOR);
  };
  for (const p of s.net.nodes) {
    const nodeId = s.proteinNodes.get(p.id)?.find(visible);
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
  for (const og of s.net.orthogroups) {
    const nodeId = s.mode === 'orthogroup-nodes' || s.mode === 'orthogroups' ? orthogroupNodeId(og.id) : null;
    if (!nodeId || !visible(nodeId)) continue;
    const r = Math.min(...[rank(og.id.toLowerCase()), rank(og.label.toLowerCase())].map((x) => (x < 0 ? 9 : x)));
    if (r < 9) found.push({ kind: 'orthogroup', nodeId, id: og.id, label: og.label, matched: 'label', r });
  }
  return found
    .sort((a, b) => a.r - b.r || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map(({ r: _r, ...hit }) => hit);
}

/** Shown nodes and interactions ranked by how notable they are, with the reasons. */
export function findCandidates(s: Scene, limit: number): { nodes: Candidate[]; interactions: Candidate[] } {
  const { net, ctx } = s;
  const nodes = s.shownNodes().filter((n: NodeSingular) => !n.hasClass('clone') || n.hasClass('primary'));
  const degrees = nodes.map((n: NodeSingular) => s.degreeOf(n));
  const maxDeg = Math.max(1, ...degrees);
  const nSpecies = net.species.size;
  const scored: Candidate[] = [];
  nodes.forEach((n: NodeSingular, i: number) => {
    const isGroup = n.hasClass('ogroup');
    const members = s.membersOfNode(n);
    const label = (n.data('label') as string | undefined) ?? n.id();
    const reasons: string[] = [];
    const deg = degrees[i];
    let score = 0.4 * (deg / maxDeg);
    if (deg > 0) reasons.push(plural(deg, 'visible interaction'));
    const expr = n.data('expr') as number | undefined;
    if (ctx && expr !== undefined && ctx.scaleMax > 0) {
      score += 0.3 * Math.min(1, Math.abs(expr) / ctx.scaleMax);
      reasons.push(`${ctx.metric === 'log2fc' ? 'log2FC' : 'abundance'} ${expr.toFixed(2)} in ${ctx.options.condition}`);
    }
    if (isGroup && nSpecies > 1) {
      const sp = new Set(members.map((m) => net.nodeIndex.get(m)?.species).filter(Boolean));
      score += 0.2 * (sp.size / nSpecies);
      if (sp.size > 1) reasons.push(`members in ${sp.size} of ${nSpecies} species`);
    }
    const nComp = [...s.compartmentSharesOfNode(n)].filter(([, f]) => f >= MIN_SHARE).length;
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
  if (s.mode === 'orthogroup-nodes' && net.units.length >= 2) {
    const seen = new Set<string>();
    const label = (id: string) => (s.cy.getElementById(id).data('label') as string | undefined) ?? id;
    const weight: Record<string, number> = { conserved: 1, specific: 0.7, partial: 0.6, cross: 0.3, untestable: 0.2 };
    s.cy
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
        else if (cat === 'specific') reasons.push(`recorded only in ${present.join(', ')} although comparable in ${testable.length} units`);
        else if (cat === 'partial') reasons.push(`recorded in ${present.length} of ${testable.length} comparable units`);
        else if (cat === 'untestable') reasons.push(`${CATEGORY_LABELS.untestable} (fewer than two comparable units)`);
        else reasons.push(CATEGORY_LABELS.cross);
        reasons.push(plural(count, 'underlying interaction'));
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

const MODE_TEXT: Record<CompartmentMode, string> = {
  pie: 'pie view (one node per protein, compartments as pie slices)',
  clones: 'clone view (one node per protein and compartment)',
  bubbles: 'bubble view (compartments as overlays)',
  orthogroups: 'orthogroup box view',
  'orthogroup-nodes': 'collapsed orthogroup view (one node per orthogroup, pie = species)',
};

/** A plain-language summary of what is shown, as text and as data. */
export function describe(s: Scene, overlays: Overlays, options: { maxGroups?: number; maxCandidates?: number }): NetworkDescription {
  const { net, ctx } = s;
  const shownPids = net.nodes.map((n) => n.id).filter((id) => !ctx || ctx.visibleNodes.has(id));
  const countBy = (pick: (pid: string) => string[]) => {
    const m = new Map<string, number>();
    for (const pid of shownPids) for (const k of pick(pid)) m.set(k, (m.get(k) ?? 0) + 1);
    return m;
  };
  const species = [...countBy((pid) => [net.nodeIndex.get(pid)?.species ?? '']).entries()]
    .filter(([id]) => id)
    .map(([id, proteins]) => ({ id, label: net.species.get(id)?.label ?? id, proteins }));
  const comp = countBy((pid) => {
    const p = net.nodeIndex.get(pid)!;
    return p.compartments.filter((c) => c.fraction >= MIN_SHARE || c.id === p.primary).map((c) => c.id);
  });
  const compartments = [...comp]
    .map(([id, proteins]) => ({ id, label: net.compartments.get(id)?.label ?? id, proteins }))
    .sort((a, b) => b.proteins - a.proteins);
  const interactionsShown = ctx ? ctx.visibleEdges.size : net.edges.length;
  const { bubbleKey, hintsText } = overlays;
  const groups = overlays
    .drawnGroups()
    .sort((a, b) => b.proteins.length - a.proteins.length)
    .slice(0, options.maxGroups ?? 6)
    .map((g) => ({ value: g.value, proteins: g.proteins.length, species: g.species.length }));
  const edges = s.mode === 'orthogroup-nodes' && net.units.length <= MAX_ANALYSIS_UNITS ? edgeAnalysis(s) : null;
  const candidates = findCandidates(s, options.maxCandidates ?? 5);

  const text: string[] = [];
  text.push(
    `Protein interaction network in ${MODE_TEXT[s.mode]}: ${shownPids.length} of ${net.nodes.length} proteins and ${interactionsShown} of ${net.edges.length} interactions are shown.`,
  );
  if (species.length) text.push(`Species: ${species.map((x) => `${x.label} (${x.proteins})`).join(', ')}.`);
  if (compartments.length)
    text.push(
      `Compartments (proteins with at least ${MIN_SHARE * 100}% share): ${compartments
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
  if (bubbleKey)
    text.push(
      groups.length
        ? `Bubbles group proteins by ${keyName(bubbleKey)}: ${groups.map((g) => `${g.value} (${g.proteins} proteins, ${g.species} species)`).join('; ')}.`
        : `Bubbles by ${keyName(bubbleKey)}: no group with two or more visible nodes.`,
    );
  if (hintsText) text.push(`The background shows ${hintsText}.`);
  if (edges)
    text.push(
      `Orthogroup pairs: ${edges.pairs}; ${CATEGORY_LABELS.conserved} comparable units ${edges.conserved}, ${CATEGORY_LABELS.partial} ${edges.partial}, ${CATEGORY_LABELS.specific} ${edges.specific}, ${CATEGORY_LABELS.untestable} ${edges.untestable}, ${CATEGORY_LABELS.cross} ${edges.crossOnly} (${CATEGORY_NOTE}).`,
    );
  if (s.expanded.size)
    text.push(`Expanded orthogroups: ${[...s.expanded].map((id) => (s.cy.getElementById(id).data('label') as string) ?? id).join(', ')}.`);
  if (candidates.nodes.length)
    text.push(
      `Most notable ${candidates.nodes[0].kind}s: ${candidates.nodes.map((c) => `${c.label} (${c.reasons.slice(0, 2).join('; ')})`).join('; ')}.`,
    );
  if (candidates.interactions.length)
    text.push(
      `Most notable interactions: ${candidates.interactions.map((c) => `${c.label} (${c.reasons.slice(0, 2).join('; ')})`).join('; ')}.`,
    );
  if (net.warnings.length) text.push(`${plural(net.warnings.length, 'data warning')}.`);

  return {
    text: text.join(' '),
    mode: s.mode,
    proteins: { total: net.nodes.length, shown: shownPids.length },
    interactions: { total: net.edges.length, shown: interactionsShown },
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
    overlays: { bubbleBy: bubbleKey, hints: hintsText, groups },
    edgeAnalysis: edges,
    expanded: [...s.expanded],
    candidates,
    warnings: [...net.warnings],
  };
}
