import type { ElementDefinition } from 'cytoscape';
import type { CompartmentMode, EdgeViewOptions, NormalizedNetwork } from './types';

export const MAX_PIE_SLICES = 16;
export const OTHER_COLOR = '#cccccc';

/*
 * id helpers – kept in one place so other modules never string-concatenate ids.
 * Every generated id starts with one of RESERVED_ID_PREFIXES; protein ids may not, so a protein
 * node (whose Cytoscape id is the protein id) can never collide with a generated element.
 */
export const RESERVED_ID_PREFIXES = ['cmp:', 'og:', 'hub:', 'solo:', 'clone:', 'edge:', 'oge:', 'mx:', 'hubedge:', 'identity:'] as const;
export const compartmentNodeId = (cid: string) => `cmp:${cid}`;
export const orthogroupNodeId = (oid: string) => `og:${oid}`;
export const orthogroupSoloId = (pid: string) => `solo:${pid}`;
export const hubNodeId = (cid: string) => `hub:${cid}`;
export const cloneNodeId = (pid: string, cid: string) => `clone:${pid}@${cid}`;
export const edgeId = (index: number, suffix = '') => `edge:${index}${suffix}`;
/** Member-level edge drawn inside an expanded orthogroup (one per underlying interaction). */
export const memberEdgeId = (index: number) => `mx:${index}`;

/** Diameter of an orthogroup node with `members` (shown) members. */
export const groupNodeSize = (members: number) => 22 + 7 * Math.sqrt(members);
/** Width of an aggregated orthogroup edge standing for `count` interactions. */
export const edgeWidth = (count: number) => 1.5 + 1.2 * Math.log2(1 + count);

export interface PieSlice {
  color: string;
  pct: number;
}

/** pc1..pcN / pf1..pfN data fields for the pie style; extra slices are merged into "other". */
export function pieData(input: PieSlice[]): Record<string, unknown> {
  let slices = input;
  if (slices.length > MAX_PIE_SLICES) {
    const head = slices.slice(0, MAX_PIE_SLICES - 1);
    const rest = slices.slice(MAX_PIE_SLICES - 1).reduce((s, x) => s + x.pct, 0);
    slices = [...head, { color: OTHER_COLOR, pct: rest }];
  }
  const data: Record<string, unknown> = {};
  for (let i = 0; i < MAX_PIE_SLICES; i++) {
    data[`pc${i + 1}`] = slices[i]?.color ?? '#ffffff';
    data[`pf${i + 1}`] = slices[i]?.pct ?? 0;
  }
  return data;
}

/** Species composition of a set of proteins as pie slices (largest first). */
export function speciesSlices(net: NormalizedNetwork, pids: string[]): PieSlice[] {
  const counts = new Map<string, number>();
  for (const pid of pids) {
    const sp = net.nodeIndex.get(pid)?.species ?? '';
    counts.set(sp, (counts.get(sp) ?? 0) + 1);
  }
  const total = pids.length || 1;
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([sp, n]) => ({ color: net.species.get(sp)?.color ?? OTHER_COLOR, pct: (n / total) * 100 }));
}

/**
 * Collapsed multispecies graph: one node per orthogroup (ungrouped proteins become singleton nodes).
 *  node data: members, nMembers, size, pc1..16 and pf1..16 (species pie)
 *  edge data: species ('' = mixed/unknown, or all species when merged), indices (underlying interaction indices), count, weight, color, width
 */
export function buildOrthogroupGraph(net: NormalizedNetwork, view: Pick<EdgeViewOptions, 'style'> = {}): BuildResult {
  const merged = view.style === 'merged';
  const elements: ElementDefinition[] = [];
  const proteinNodes = new Map<string, string[]>();
  const groupOf = new Map<string, string>();

  const addGroup = (id: string, label: string, members: string[], cls: string) => {
    for (const m of members) {
      groupOf.set(m, id);
      proteinNodes.set(m, [id]);
    }
    elements.push({
      group: 'nodes',
      data: {
        id,
        label,
        members,
        nMembers: members.length,
        size: groupNodeSize(members.length),
        color: '#6b6f76',
        ...pieData(speciesSlices(net, members)),
      },
      classes: cls,
    });
  };
  for (const og of net.orthogroups) addGroup(orthogroupNodeId(og.id), og.label, og.members, 'ogroup pie');
  for (const n of net.nodes) {
    if (!groupOf.has(n.id)) addGroup(orthogroupSoloId(n.id), n.label, [n.id], 'ogroup pie singleton');
  }

  interface Agg {
    source: string;
    target: string;
    species: string;
    indices: number[];
    weight: number;
  }
  const agg = new Map<string, Agg>();
  for (const e of net.edges) {
    const a = net.nodeIndex.get(e.source)!;
    const b = net.nodeIndex.get(e.target)!;
    const ga = groupOf.get(a.id)!;
    const gb = groupOf.get(b.id)!;
    const sp = merged ? '' : a.species === b.species ? (a.species ?? '') : '';
    const [source, target] = ga <= gb ? [ga, gb] : [gb, ga];
    const key = `${source}|${target}|${sp}`;
    const cur = agg.get(key) ?? { source, target, species: sp, indices: [], weight: 0 };
    cur.indices.push(e.index);
    cur.weight += e.weight ?? 1;
    agg.set(key, cur);
  }
  let i = 0;
  for (const a of agg.values()) {
    const count = a.indices.length;
    elements.push({
      group: 'edges',
      data: {
        id: `oge:${i++}`,
        source: a.source,
        target: a.target,
        species: a.species,
        indices: a.indices,
        count,
        weight: a.weight / count,
        color: net.species.get(a.species)?.color ?? '#7a7f85',
        width: edgeWidth(count),
      },
      classes: merged ? 'interaction ogedge ogmerged' : 'interaction ogedge',
    });
  }
  return { elements, proteinNodes };
}

export interface BuildResult {
  elements: ElementDefinition[];
  /** Cytoscape ids of all protein-representing nodes, per protein id. */
  proteinNodes: Map<string, string[]>;
}

/**
 * Convert a normalised network into Cytoscape elements for a compartment mode.
 *
 * Node data fields written here (besides id/label):
 *  - protein      : original protein id (all modes)
 *  - primary      : primary compartment id
 *  - color        : fill colour (primary compartment or clone's compartment)
 *  - pc1..pc16 / pf1..pf16 : pie slice colours / percentages (pie mode)
 */
export function buildElements(net: NormalizedNetwork, mode: CompartmentMode, view: Pick<EdgeViewOptions, 'style'> = {}): BuildResult {
  if (mode === 'orthogroup-nodes') return buildOrthogroupGraph(net, view);
  const elements: ElementDefinition[] = [];
  const proteinNodes = new Map<string, string[]>();
  const colorOf = (cid: string) => net.compartments.get(cid)!.color;
  const isOG = mode === 'orthogroups';
  const used = new Set<string>();
  for (const n of net.nodes) {
    if (isOG) continue;
    if (mode === 'pie')
      used.add(n.primary); // pie nodes only have their primary as parent
    else for (const c of n.compartments) used.add(c.id);
  }
  const hubIds = new Set<string>();
  if (mode === 'bubbles') {
    for (const n of net.nodes) for (const c of n.compartments) hubIds.add(c.id);
  }

  /* orthogroup boxes */
  if (isOG) {
    for (const og of net.orthogroups) {
      elements.push({
        group: 'nodes',
        data: { id: orthogroupNodeId(og.id), label: og.label, orthogroup: og.id, color: '#6b6f76' },
        classes: 'compartment orthogroup',
        selectable: false,
      });
    }
  }

  /* compartment containers (compound parents) or hubs */
  for (const cid of mode === 'bubbles' ? hubIds : used) {
    const def = net.compartments.get(cid)!;
    if (mode === 'bubbles') {
      elements.push({
        group: 'nodes',
        data: { id: hubNodeId(cid), compartment: cid, color: def.color },
        classes: 'hub',
        selectable: false,
        grabbable: false,
      });
    } else {
      elements.push({
        group: 'nodes',
        data: { id: compartmentNodeId(cid), label: def.label, compartment: cid, color: def.color },
        classes: 'compartment',
        selectable: false,
      });
    }
  }

  const register = (pid: string, cyId: string) => {
    const list = proteinNodes.get(pid);
    if (list) list.push(cyId);
    else proteinNodes.set(pid, [cyId]);
  };

  /* protein nodes */
  for (const n of net.nodes) {
    const sp = n.species ? net.species.get(n.species) : undefined;
    const base: Record<string, unknown> = { protein: n.id, label: n.label, primary: n.primary };
    if (sp) {
      base.species = sp.id;
      base.speciesColor = sp.color;
    }
    if (mode === 'clones') {
      for (const share of n.compartments) {
        const id = cloneNodeId(n.id, share.id);
        elements.push({
          group: 'nodes',
          data: {
            ...base,
            id,
            parent: compartmentNodeId(share.id),
            compartment: share.id,
            color: colorOf(share.id),
            fraction: share.fraction,
          },
          classes: share.id === n.primary ? 'protein clone primary' : 'protein clone',
        });
        register(n.id, id);
      }
    } else {
      const data: Record<string, unknown> = {
        ...base,
        id: n.id,
        color: colorOf(n.primary),
      };
      if (mode === 'pie' || isOG) {
        const og = net.orthogroupOf.get(n.id);
        if (isOG) {
          if (og) {
            data.parent = orthogroupNodeId(og);
            data.orthogroup = og;
          }
        } else {
          data.parent = compartmentNodeId(n.primary);
        }
        Object.assign(data, pieData(n.compartments.map((c) => ({ color: colorOf(c.id), pct: c.fraction * 100 }))));
      }
      elements.push({ group: 'nodes', data, classes: mode === 'pie' || isOG ? 'protein pie' : 'protein' });
      register(n.id, n.id);

      if (mode === 'bubbles') {
        for (const c of n.compartments) {
          elements.push({
            group: 'edges',
            data: {
              id: `hubedge:${n.id}:${c.id}`,
              source: hubNodeId(c.id),
              target: n.id,
              protein: n.id,
              compartment: c.id,
            },
            classes: 'hubedge',
            selectable: false,
          });
        }
      }
    }
  }

  /* identity edges between clones */
  if (mode === 'clones') {
    for (const n of net.nodes) {
      const [first, ...rest] = n.compartments;
      for (const other of rest) {
        elements.push({
          group: 'edges',
          data: {
            id: `identity:${n.id}:${other.id}`,
            source: cloneNodeId(n.id, first.id),
            target: cloneNodeId(n.id, other.id),
            protein: n.id,
          },
          classes: 'identity',
          selectable: false,
        });
      }
    }
  }

  /* interaction edges */
  for (const e of net.edges) {
    const a = net.nodeIndex.get(e.source)!;
    const b = net.nodeIndex.get(e.target)!;
    const data = { index: e.index, weight: e.weight, layer: e.layer, sourceProtein: a.id, targetProtein: b.id };
    if (mode !== 'clones') {
      elements.push({
        group: 'edges',
        data: { ...data, id: edgeId(e.index), source: a.id, target: b.id },
        classes: 'interaction',
      });
      continue;
    }
    // clones: connect inside every shared compartment, otherwise primary <-> primary
    const bSet = new Set(b.compartments.map((c) => c.id));
    const shared = a.compartments.map((c) => c.id).filter((id) => bSet.has(id));
    const pairs: Array<[string, string]> = shared.length ? shared.map((id) => [id, id]) : [[a.primary, b.primary]];
    for (const [ca, cb] of pairs) {
      elements.push({
        group: 'edges',
        data: {
          ...data,
          id: edgeId(e.index, `:${ca}:${cb}`),
          source: cloneNodeId(a.id, ca),
          target: cloneNodeId(b.id, cb),
        },
        classes: shared.length ? 'interaction' : 'interaction cross',
      });
    }
  }

  return { elements, proteinNodes };
}
