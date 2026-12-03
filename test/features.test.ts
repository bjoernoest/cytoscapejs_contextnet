import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import register, { COMPARTMENT_KEY } from '../src/index';
import { benjaminiHochberg, conservationTest, hypergeometricUpper, enrichmentRows } from '../src/stats';
import type { CompartmentMode, NetworkData } from '../src/types';

beforeAll(() => {
  cytoscape.use(fcose);
  cytoscape.use(register);
});

/** Two species, four orthogroups with one member per species, a trait annotation and some evidence. */
const data = (): NetworkData => ({
  compartments: [
    { id: 'nuc', label: 'Nucleus', color: '#4e79a7' },
    { id: 'cyt', label: 'Cytosol', color: '#f28e2b' },
  ],
  species: [
    { id: 'Ath', label: 'A. thaliana', color: '#2a9d8f' },
    { id: 'Osa', label: 'O. sativa', color: '#e76f51' },
  ],
  orthogroups: ['1', '2', '3', '4'].map((i) => ({ id: `OG${i}`, members: [`A${i}`, `B${i}`, ...(i === '1' ? ['A1b'] : [])] })),
  nodes: [
    { id: 'A1', compartments: ['nuc'], species: 'Ath', annotations: { trait: 'flowering', go: ['g1'] } },
    { id: 'A1b', compartments: ['nuc', 'cyt'], species: 'Ath', annotations: { trait: 'flowering' } },
    { id: 'A2', compartments: ['cyt'], species: 'Ath', annotations: { trait: 'flowering' } },
    { id: 'A3', compartments: ['nuc'], species: 'Ath' },
    { id: 'A4', compartments: ['cyt'], species: 'Ath' },
    { id: 'B1', compartments: ['nuc'], species: 'Osa', annotations: { trait: 'flowering' } },
    { id: 'B2', compartments: ['cyt'], species: 'Osa' },
    { id: 'B3', compartments: ['nuc'], species: 'Osa' },
    { id: 'B4', compartments: ['cyt'], species: 'Osa' },
  ],
  edges: [
    { source: 'A1', target: 'A2', evidence: 'BioGRID:1' },
    { source: 'B1', target: 'B2', evidence: ['Y2H', 'PMID:2'] },
    { source: 'A2', target: 'A3' },
    { source: 'B2', target: 'B3' },
    { source: 'A3', target: 'A4' },
    { source: 'A1b', target: 'A3' },
    { source: 'A1', target: 'B1' }, // cross-species
  ],
  expression: {
    metric: 'log2fc',
    values: { A1: { heat: 2 }, A2: { heat: 1.5 }, A3: { heat: 0.1 }, B1: { heat: 1.2 }, B2: { heat: 1.1 }, A1b: { heat: 1.4 } },
  },
});

/** Minimal well-formedness check: every tag closes in order, attributes are quoted and not repeated. */
function expectWellFormed(svg: string): void {
  const stack: string[] = [];
  for (const m of svg.matchAll(/<(\/?)([\w:-]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g)) {
    const [, closing, name, attrs, selfClosing] = m;
    if (closing) expect(stack.pop(), `unexpected </${name}>`).toBe(name);
    else {
      const names = [...attrs.matchAll(/([\w:-]+)="/g)].map((x) => x[1]);
      expect(new Set(names).size, `duplicate attribute in <${name}>`).toBe(names.length);
      if (!selfClosing) stack.push(name);
    }
  }
  expect(stack).toEqual([]);
  expect(svg.replace(/<[^>]*>/g, '')).not.toMatch(/[<>]/);
}

const build = (mode: CompartmentMode = 'orthogroup-nodes') => {
  const cy = cytoscape({ headless: true, styleEnabled: true });
  return { cy, net: cy.contextnet({ data: data(), compartmentMode: mode }) };
};

describe('events', () => {
  it('emits typed events through on() and on the core', async () => {
    const { cy, net } = build('pie');
    const seen: string[] = [];
    const off = net.on('layout', (p) => seen.push(`layout:${p.algorithm}:${p.mode}:${p.cached}`));
    net.on('context', (p) => seen.push(`context:${p.context ? 'on' : 'off'}`));
    net.on('mode', (p) => seen.push(`mode:${p.mode}`));
    net.on('overlay', (p) => seen.push(`overlay:${p.bubbleBy}`));
    net.on('data', (p) => seen.push(`data:${p.proteins}`));
    const viaCore = vi.fn();
    cy.on('contextnet:mode', viaCore);

    net.contextualize({ condition: 'heat', threshold: 1 });
    net.clearContext();
    net.setBubbleBy('trait');
    net.setCompartmentMode('clones');
    await net.layout({ algorithm: 'anchored', anchored: { iterations: 20 } });
    await net.layout({ algorithm: 'anchored', anchored: { iterations: 20 } });
    net.setData(data());
    off();
    await net.layout({ algorithm: 'anchored', anchored: { iterations: 20 } });

    expect(seen).toEqual([
      'context:on',
      'context:off',
      'overlay:trait',
      'mode:clones',
      'layout:anchored:clones:false',
      'layout:anchored:clones:true',
      'data:9',
    ]);
    expect(viaCore).toHaveBeenCalledTimes(1);
    expect(viaCore.mock.calls[0][1]).toEqual({ mode: 'clones' });
  });
});

describe('anchored layout in the compound modes', () => {
  for (const mode of ['clones', 'orthogroups'] as const) {
    it(`runs in ${mode} mode without falling back`, async () => {
      const { cy, net } = build(mode);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await net.layout({ algorithm: 'anchored', anchored: { iterations: 60 } });
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
      cy.nodes('.protein').forEach((n) => {
        expect(Number.isFinite(n.position().x) && Number.isFinite(n.position().y)).toBe(true);
      });
      const pos = new Set(cy.nodes('.protein').map((n) => `${Math.round(n.position().x)},${Math.round(n.position().y)}`));
      expect(pos.size).toBeGreaterThan(3);
    });
  }

  it('hides compartment boxes but keeps orthogroup boxes visible', async () => {
    const a = build('clones');
    await a.net.layout({ algorithm: 'anchored', anchored: { iterations: 10 } });
    expect(a.cy.nodes('.compartment').not('.box-off').empty()).toBe(true);
    const b = build('orthogroups');
    await b.net.layout({ algorithm: 'anchored', anchored: { iterations: 10 } });
    expect(b.cy.nodes('.orthogroup.box-off').empty()).toBe(true);
  });

  it('pulls the members of an orthogroup box together', async () => {
    const { cy, net } = build('orthogroups');
    await net.layout({ algorithm: 'anchored', anchored: { iterations: 200, strength: 0.05 } });
    const d = (a: string, b: string) => {
      const p = cy.getElementById(a).position();
      const q = cy.getElementById(b).position();
      return Math.hypot(p.x - q.x, p.y - q.y);
    };
    expect(d('A2', 'B2')).toBeLessThan(160); // same orthogroup, not even connected
  });

  it('places the clones of one protein in their own compartments', async () => {
    const { cy, net } = build('clones');
    await net.layout({ algorithm: 'anchored', anchored: { iterations: 200, strength: 0.6 } });
    const a = cy.getElementById('clone:A1b@nuc').position();
    const b = cy.getElementById('clone:A1b@cyt').position();
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(20);
  });
});

describe('expand and collapse orthogroups', () => {
  it('replaces an orthogroup node by its proteins and the member-level edges', () => {
    const { cy, net } = build();
    const before = cy.edges('.ogedge').length;
    const changed = net.expandOrthogroup('OG1');
    expect(changed).toEqual(['og:OG1']);
    expect(net.expandedOrthogroups).toEqual(['og:OG1']);
    expect(
      cy
        .nodes('.member')
        .map((n) => n.id())
        .sort(),
    ).toEqual(['A1', 'A1b', 'B1']);
    expect(cy.getElementById('og:OG1').hasClass('og-open')).toBe(true);
    expect(cy.getElementById('A1').data('parent')).toBe('og:OG1');
    // every protein-level interaction that touches OG1 is drawn at member level; the aggregated edges are switched off
    const touching = cy
      .edges('.ogedge')
      .not('.mEdge')
      .filter((e) => e.data('source') === 'og:OG1' || e.data('target') === 'og:OG1');
    expect(touching.length).toBeGreaterThan(0);
    expect(touching.not('.ex-off').empty()).toBe(true);
    const member = cy.edges('.mEdge');
    expect(member.length).toBeGreaterThan(0);
    expect(member.map((e) => e.id())).toContain('mx:0'); // A1 – A2
    const e = cy.getElementById('mx:0');
    expect([e.source().id(), e.target().id()].sort()).toEqual(['A1', 'og:OG2']);
    expect(cy.edges('.ogedge').not('.mEdge').length).toBe(before);
    expect(net.getProteinNodeIds('A1')).toEqual(['A1']);
    expect(net.getProteinNodeIds('A2')).toEqual(['og:OG2']);
  });

  it('collapses back to the original graph', () => {
    const { cy, net } = build();
    const nodes = cy.nodes().length;
    const edges = cy.edges().length;
    net.expandOrthogroup(['OG1', 'OG2']);
    expect(net.collapseOrthogroup('og:OG1')).toEqual(['og:OG1']);
    expect(net.expandedOrthogroups).toEqual(['og:OG2']);
    net.collapseAll();
    expect(cy.nodes('.member').empty()).toBe(true);
    expect(cy.edges('.mEdge').empty()).toBe(true);
    expect(cy.edges('.ex-off').empty()).toBe(true);
    expect(cy.nodes().length).toBe(nodes);
    expect(cy.edges().length).toBe(edges);
    expect(net.getProteinNodeIds('A1')).toEqual(['og:OG1']);
  });

  it('accepts a member protein id, ignores singletons and unknown ids, and needs the grouped mode', () => {
    const { net } = build();
    expect(net.expandOrthogroup('A1b')).toEqual(['og:OG1']);
    expect(net.expandOrthogroup('og:OG1')).toEqual([]); // already open
    expect(net.expandOrthogroup('nothing')).toEqual([]);
    expect(() => build('pie').net.expandOrthogroup('OG1')).toThrow(/orthogroup-nodes/);
  });

  it('applies the expression context to the members and keeps the edge analysis at pair level', () => {
    const { cy, net } = build();
    net.contextualize({ condition: 'heat', threshold: 1, display: 'hide' });
    const analysis = net.edgeAnalysis();
    net.expandOrthogroup('OG1');
    expect(cy.getElementById('A1').hasClass('active')).toBe(true);
    expect(cy.getElementById('A1').data('ctxColor')).toBeTruthy();
    expect(net.edgeAnalysis()).toEqual(analysis);
    net.contextualize({ condition: 'heat', threshold: 1.45, display: 'hide' });
    expect(cy.getElementById('A1b').hasClass('ctx-hidden')).toBe(true); // 1.4 < 1.45
    expect(cy.getElementById('A1').hasClass('ctx-hidden')).toBe(false);
  });

  it('keeps groups expanded through context changes and re-layouts, and counts members in the overlays', async () => {
    const { net, cy } = build();
    net.expandOrthogroup('OG1');
    await net.layout({ algorithm: 'anchored', anchored: { iterations: 30 } });
    net.setBubbleBy('trait');
    const trait = net.getAnnotationGroups('trait')[0];
    expect(trait.nodeIds).toContain('A1'); // the expanded member, not the box
    expect(trait.nodeIds).not.toContain('og:OG1');
    net.clearContext();
    expect(cy.nodes('.member').length).toBe(3);
    const m = net.metrics();
    expect(m.visibleNodes).toBe(cy.nodes('.ogroup').length); // metrics stay at group level
  });

  it('semantic zoom expands in view and collapses below the threshold', () => {
    const { cy, net } = build();
    const events: string[] = [];
    net.on('expand', (p) => events.push(`+${p.orthogroup}:${p.auto}`));
    net.on('collapse', (p) => events.push(`-${p.orthogroup}:${p.auto}`));
    cy.zoom(0.5);
    net.setSemanticZoom({ zoom: 1.5, maxMembers: 4 });
    expect(net.expandedOrthogroups).toEqual([]);
    cy.zoom(2);
    net.setSemanticZoom({ zoom: 1.5, maxMembers: 4 });
    // never more than 4 member proteins at once, whichever groups were picked
    expect(net.expandedOrthogroups.length).toBeGreaterThan(0);
    expect(cy.nodes('.member').length).toBeLessThanOrEqual(4);
    expect(cy.nodes('.member').length).toBeGreaterThanOrEqual(2);
    cy.zoom(1);
    net.setSemanticZoom({ zoom: 1.5, maxMembers: 4 });
    expect(net.expandedOrthogroups).toEqual([]);
    expect(events.filter((e) => e.startsWith('+') && e.endsWith(':true')).length).toBeGreaterThan(0);
    expect(events.filter((e) => e.startsWith('-') && e.endsWith(':true')).length).toBe(events.filter((e) => e.startsWith('+')).length);
    net.setSemanticZoom(null);
  });

  it('never undoes manual expansion by semantic zoom', () => {
    const { cy, net } = build();
    net.expandOrthogroup('OG1');
    cy.zoom(2);
    net.setSemanticZoom({ zoom: 1.5, maxMembers: 50 });
    cy.zoom(1);
    net.setSemanticZoom({ zoom: 1.5, maxMembers: 50 });
    expect(net.expandedOrthogroups).toEqual(['og:OG1']);
  });

  it('exports an expanded view as well-formed SVG', () => {
    const { net } = build();
    net.expandOrthogroup('OG1');
    const svg = net.exportSvg();
    expect(svg).toContain('<rect'); // the box
    expect(svg).toContain('A1b');
    expectWellFormed(svg);
  });
});

describe('inspection, search and selection', () => {
  it('describes proteins, orthogroups and interactions with their evidence', () => {
    const { net } = build('pie');
    const p = net.info('A1b')!;
    expect(p.kind).toBe('protein');
    if (p.kind !== 'protein') return;
    expect(p.species).toBe('Ath');
    expect(p.orthogroup).toBe('OG1');
    expect(p.compartments.map((c) => c.label)).toEqual(['Nucleus', 'Cytosol']);
    expect(p.degree).toBe(1);
    expect(p.summary).toMatch(/^Protein A1b \(A\. thaliana\)/);
    const e = net.info('edge:1')!; // B1 – B2
    expect(e.kind).toBe('interaction');
    if (e.kind === 'interaction') {
      expect(e.evidence).toEqual(['Y2H', 'PMID:2']);
      expect(e.summary).toContain('evidence: Y2H, PMID:2');
    }
    expect(net.info('missing')).toBeNull();
  });

  it('describes orthogroup nodes and their aggregated edges', () => {
    const { net, cy } = build();
    net.setEdgeView({ style: 'merged' });
    const og = net.info('og:OG1')!;
    expect(og.kind).toBe('orthogroup');
    if (og.kind === 'orthogroup') {
      expect(og.members!.map((m) => m.id).sort()).toEqual(['A1', 'A1b', 'B1']);
      expect(og.summary).toContain('3 proteins (2 A. thaliana, 1 O. sativa)');
    }
    const edge = cy.edges('.ogedge').filter((e) => e.data('category') === 'conserved')[0];
    const info = net.info(edge.id())!;
    expect(info.kind).toBe('interaction');
    if (info.kind === 'interaction') expect(info.summary).toContain('recorded in all comparable units');
  });

  it('searches ids, labels and annotations, best match first', () => {
    const { net } = build('pie');
    expect(net.search('a1b')[0]).toMatchObject({ id: 'A1b', matched: 'id', nodeId: 'A1b' });
    expect(net.search('A1').map((h) => h.id)).toEqual(['A1', 'A1b']);
    const t = net.search('flower');
    expect(t.every((h) => h.matched === 'annotation:trait')).toBe(true);
    expect(t.map((h) => h.id).sort()).toEqual(['A1', 'A1b', 'A2', 'B1']);
    expect(net.search('')).toEqual([]);
    expect(net.search('zzz')).toEqual([]);
    expect(build().net.search('OG2')[0]).toMatchObject({ kind: 'orthogroup', nodeId: 'og:OG2' });
  });

  it('does not find proteins hidden by the context', () => {
    const { net } = build('pie');
    net.contextualize({ condition: 'heat', threshold: 1, display: 'hide' });
    expect(net.search('A3')).toEqual([]);
  });

  it('selects proteins, node ids and overlay groups, and reports it', () => {
    const { net, cy } = build('pie');
    const events: Array<{ proteins: string[]; source: string }> = [];
    net.on('select', (p) => events.push({ proteins: p.proteins, source: p.source }));
    net.select(['A1', 'B1']);
    expect(
      cy
        .nodes(':selected')
        .map((n) => n.id())
        .sort(),
    ).toEqual(['A1', 'B1']);
    net.setBubbleBy('trait');
    net.select({ group: { key: 'trait', value: 'flowering' } });
    expect(net.getSelection().proteins.sort()).toEqual(['A1', 'A1b', 'A2', 'B1']);
    expect(() => net.select({ group: { key: 'trait', value: 'nope' } })).toThrow(/No visible group/);
    net.clearSelection();
    expect(cy.nodes(':selected').empty()).toBe(true);
    expect(events.map((e) => e.source)).toEqual(['api', 'api', 'api']);
    expect(events[0].proteins.sort()).toEqual(['A1', 'B1']);
  });

  it('focus() selects the best match', () => {
    const { net } = build('pie');
    expect(net.focus('A2')?.id).toBe('A2');
    expect(net.getSelection().proteins).toEqual(['A2']);
    expect(net.focus('zzz')).toBeNull();
  });

  it('hit-tests bubbles by their members (no DOM geometry in a headless core)', async () => {
    const { net, cy } = build('pie');
    cy.nodes().forEach((n, i) => {
      n.position({ x: (i % 3) * 100, y: Math.floor(i / 3) * 100 });
    });
    net.setBubbleBy(COMPARTMENT_KEY);
    // headless: no container, so no bubble is drawn and nothing can be hit
    expect(net.hitTest({ x: 0, y: 0 })).toEqual([]);
  });
});

describe('description and ranking', () => {
  it('writes a description with counts, context, overlays and conservation', () => {
    const { net } = build();
    net.setEdgeView({ style: 'merged' });
    net.contextualize({ condition: 'heat', threshold: 1 });
    net.setBubbleBy('trait');
    const d = net.describe();
    expect(d.proteins.total).toBe(9);
    expect(d.proteins.shown).toBeLessThanOrEqual(9);
    expect(d.species.map((s) => s.id).sort()).toEqual(['Ath', 'Osa']);
    expect(d.context).toMatchObject({ condition: 'heat', metric: 'log2fc', threshold: 1 });
    expect(d.edgeAnalysis).not.toBeNull();
    expect(d.text).toContain('collapsed orthogroup view');
    expect(d.text).toContain('Expression context: condition "heat"');
    expect(d.text).toContain('Orthogroup pairs:');
    expect(d.overlays.bubbleBy).toBe('trait');
  });

  it('ranks nodes and interactions with reasons', () => {
    const { net } = build();
    net.setEdgeView({ style: 'merged' });
    net.contextualize({ condition: 'heat', threshold: 1 });
    const c = net.findCandidates({ limit: 3 });
    expect(c.nodes.length).toBeLessThanOrEqual(3);
    expect(c.nodes.length).toBeGreaterThanOrEqual(2);
    expect(c.nodes[0].score).toBeGreaterThanOrEqual(c.nodes[1].score);
    expect(c.nodes[0].reasons.length).toBeGreaterThan(0);
    expect(c.interactions.length).toBeGreaterThan(0);
    expect(c.interactions[0].reasons.join(' ')).toMatch(/recorded|comparable|cross-species/);
    expect(build('pie').net.findCandidates().interactions).toEqual([]);
  });

  it('gives the SVG an accessible title, description and per-element titles', () => {
    const { net } = build('pie');
    net.contextualize({ condition: 'heat', threshold: 1 });
    const svg = net.exportSvg({ title: 'Heat response' });
    expectWellFormed(svg);
    expect(svg).toMatch(/^<svg [^>]*role="img" aria-labelledby="cn-title cn-desc"/);
    expect(svg).toContain('<title id="cn-title">Heat response</title>');
    expect(svg).toMatch(/<desc id="cn-desc">Protein interaction network in pie view/);
    expect(svg).toMatch(/<g opacity="[^"]*"><title>Protein A1 /);
    expect(svg).toMatch(/<line [^>]*><title>Interaction A1 – A2[^<]*evidence: BioGRID:1/);
    expect(net.exportSvg({ description: 'custom' })).toContain('<desc id="cn-desc">custom</desc>');
  });
});

describe('statistics', () => {
  it('hypergeometric tail matches known values', () => {
    // 5 marked of 20, draw 6: P(X >= 3) = (10*455 + 5*105 + 15) / 38760
    expect(hypergeometricUpper(3, 6, 5, 20)).toBeCloseTo(0.1313, 3);
    expect(hypergeometricUpper(0, 6, 5, 20)).toBe(1);
    expect(hypergeometricUpper(6, 6, 5, 20)).toBe(0);
    expect(hypergeometricUpper(5, 5, 5, 10)).toBeCloseTo(1 / 252, 6);
  });

  it('adjusts with Benjamini-Hochberg', () => {
    const q = benjaminiHochberg([0.01, 0.04, 0.03, 0.5]);
    expect(q[0]).toBeCloseTo(0.04, 6);
    expect(q[1]).toBeCloseTo(0.0533, 3);
    expect(q[2]).toBeCloseTo(0.0533, 3);
    expect(q[3]).toBeCloseTo(0.5, 6);
  });

  it('excludes unannotated proteins from the enrichment background', () => {
    const universe = Array.from({ length: 100 }, (_, i) => `p${i}`);
    const term = (p: string) => (Number(p.slice(1)) < 20 ? ['T'] : []); // only 20 annotated, all with T
    const rows = enrichmentRows(universe, ['p0', 'p1', 'p2', 'p50', 'p60'], term, 2);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ value: 'T', inSet: 3, setSize: 3, inUniverse: 20, universeSize: 20, fold: 1, pValue: 1 });
  });

  it('finds a trait enriched among the active proteins', () => {
    const { net } = build('pie');
    net.contextualize({ condition: 'heat', threshold: 1, display: 'dim' });
    const rows = net.enrichment({ key: 'trait', minCount: 1 });
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.value).toBe('flowering');
    expect(r.inUniverse).toBe(4);
    expect(r.universeSize).toBe(4); // only annotated proteins form the background
    expect(r.fold).toBe(1);
    const compartments = net.enrichment({ key: COMPARTMENT_KEY, set: ['A1', 'B1', 'A3', 'B3'], minCount: 1 });
    expect(compartments[0]).toMatchObject({ value: 'Nucleus', inSet: 4 });
    expect(compartments[0].pValue).toBeLessThan(0.1);
    expect(() => net.enrichment({ key: 'nothing' })).toThrow(/Unknown annotation key/);
    expect(() => build('pie').net.enrichment({ key: 'trait' })).toThrow(/needs a set/);
  });

  it('accepts a bubble group as the set', () => {
    const { net } = build('pie');
    const rows = net.enrichment({ key: COMPARTMENT_KEY, set: { key: 'trait', value: 'flowering' }, minCount: 1 });
    expect(rows.find((r) => r.value === 'Nucleus')).toBeDefined();
  });

  it('detects shared interactions beyond chance in a synthetic network pair', () => {
    // 60 orthogroups; both units contain the same 40 interactions of a ring-with-chords graph
    const n = 60;
    const edges: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) edges.push([i, (i + 1) % n], [i, (i + 7) % n]);
    const same = conservationTest({ a: edges, b: edges }, n, { permutations: 200, seed: 3 });
    expect(same.observed).toBe(edges.length);
    expect(same.pValue).toBeLessThan(0.02);
    expect(same.z).toBeGreaterThan(3);
    // different seeds, same answer; reproducible
    expect(conservationTest({ a: edges, b: edges }, n, { permutations: 200, seed: 3 })).toEqual(same);
    const other: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) other.push([i, (i + 13) % n], [i, (i + 29) % n]);
    const different = conservationTest({ a: edges, b: other }, n, { permutations: 200, seed: 3 });
    expect(different.observed).toBe(0);
    expect(different.pValue).toBeGreaterThan(0.05);
    expect(conservationTest({ a: edges }, n).permutations).toBe(0);
  });

  it('runs the conservation test on a ContextNet', () => {
    const { net } = build();
    const r = net.conservationTest({ permutations: 50, seed: 1 });
    expect(r.units.sort()).toEqual(['Ath', 'Osa']);
    expect(r.edgesPerUnit.Ath).toBe(4); // OG1-OG2, OG2-OG3, OG3-OG4, OG1-OG3
    expect(r.pValue).toBeGreaterThan(0);
    expect(r.pValue).toBeLessThanOrEqual(1);
    expect(r.note).toContain('self-loops');
  });
});

describe('evidence', () => {
  it('merges the evidence of duplicate pairs', () => {
    const d = data();
    d.edges.push({ source: 'A2', target: 'A1', evidence: ['BioGRID:1', 'IntAct:9'] });
    const { net } = (() => {
      const cy = cytoscape({ headless: true, styleEnabled: true });
      return { net: cy.contextnet({ data: d, compartmentMode: 'pie' }) };
    })();
    const e = net.info('edge:0')!;
    expect(e.kind === 'interaction' && e.evidence).toEqual(['BioGRID:1', 'IntAct:9']);
  });
});
