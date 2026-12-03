/**
 * Two-organism network with a trait overlay: flowering time in Arabidopsis thaliana (Ath) and rice (Osa).
 *
 *   npx tsx scripts/datasets/build-trait.ts [--assemble-only]
 *
 * Trait genes
 *   Ath: genes carrying a GWAS hit (score >= the study's Bonferroni threshold) in at least ANNOT_MIN_STUDIES of the
 *        AraGWAS Catalog (1001 Genomes) flowering-time studies; gene = the gene a SNP is annotated to.
 *   Osa: genes with the funRiceGenes keywords "flowering time", "heading date" or "flowering" (literature curated).
 * Network
 *   STRING functional network of the trait genes plus their best-connected STRING partners (ADD_NODES per species),
 *   then the reciprocal-best-hit ortholog of every node is pulled into the other species, and the STRING edges
 *   among all nodes are fetched. Partners are not annotated with the trait unless the sources say so, so closely
 *   connected un-annotated proteins (candidates) are visible next to annotated ones.
 * Phase 1 (fetch) writes datasets/raw/flowering_time/; phase 2 (assemble, offline) writes datasets/flowering_time.json.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { COMPARTMENTS, CACHE, ROOT, UA, UnionFind, chunk, http, ownCompartments, readFasta, readTsv, text, uniprotByAccession, writeFasta, writeTsv } from './lib';
import { SPECIES } from './config';
import type { EdgeInput, NetworkData, NodeInput, OrthogroupInput } from '../../src/types';

const NAME = 'flowering_time';
const RAW = `${ROOT}/raw/${NAME}`;
const TRAIT = 'flowering time';
// Seeds (expand the network) use stronger evidence than annotation (shown as the trait), so that annotated proteins stay a minority.
const SEED_MIN_STUDIES = 5; // Ath: GWAS hit in >= 5 flowering studies
const SEED_MIN_PAPERS = 2; // Osa: >= 2 papers
const ANNOT_MIN_STUDIES = 3;
const ANNOT_MIN_PAPERS = 1;
const ADD_NODES = 30;
const SCORE = { Ath: 0.9, Osa: 0.7 } as Record<string, number>; // minimum STRING combined score per species
const FLOWER_PHENOTYPES = ['days to flowering trait', 'flowering time trait'];
const EXCLUDE_PHENOTYPES = ['FLC', 'FRI']; // transcript levels of single genes, not flowering-time phenotypes
const RICE_KEYWORDS = ['flowering time', 'heading date', 'flowering'];
const SP = SPECIES.filter((s) => s.id === 'Ath' || s.id === 'Osa');

const getJson = async (url: string) => JSON.parse(await text(url));

/* ---------- phase 1 ---------- */

async function fetchGwas(info: Record<string, unknown>) {
  const studies: Record<string, any>[] = [];
  for (let url: string | null = 'https://aragwas.1001genomes.org/api/studies/?format=json&page=1'; url; ) {
    const d = await getJson(url);
    studies.push(...d.results);
    url = d.links.next;
  }
  const flowering = studies.filter((s) => FLOWER_PHENOTYPES.includes(s.phenotypeToName ?? '') && !EXCLUDE_PHENOTYPES.includes(s.phenotype));
  const genes = new Map<string, { studies: Set<number>; snps: Set<string> }>();
  for (const s of flowering) {
    let url: string | null = `https://aragwas.1001genomes.org/api/associations/?format=json&study_id=${s.pk}&significant=true&limit=100`;
    for (let page = 0, done = false; url && !done && page < 15; page++) {
      const d = await getJson(url);
      for (const r of d.results) {
        if (!r.snp) continue;
        if (r.score < s.bonferroniThreshold) { done = true; break; } // results come in decreasing score order
        for (const a of r.snp.annotations ?? []) {
          if (typeof a.geneName !== 'string' || !/^AT[1-5CM]G\d{5}$/.test(a.geneName)) continue;
          const g = genes.get(a.geneName) ?? genes.set(a.geneName, { studies: new Set(), snps: new Set() }).get(a.geneName)!;
          g.studies.add(s.pk);
          g.snps.add(`${r.snp.chr}:${r.snp.position}`);
        }
      }
      url = d.links.next;
    }
  }
  info.gwas = { catalog: 'AraGWAS Catalog (aragwas.1001genomes.org)', studiesUsed: flowering.length, studyIds: flowering.map((s) => s.pk), genesWithHit: genes.size, minStudies: ANNOT_MIN_STUDIES };
  const rows = [...genes].map(([agi, g]) => ({ agi, nStudies: g.studies.size, nSnps: g.snps.size })).sort((a, b) => b.nStudies - a.nStudies || a.agi.localeCompare(b.agi));
  writeTsv(`${RAW}/gwas_genes.tsv`, ['agi', 'nStudies', 'nSnps'], rows);
}

async function fetchRice(info: Record<string, unknown>) {
  const buf = await (await http('https://funricegenes.github.io/geneKeyword.table.txt')).arrayBuffer();
  const lines = new TextDecoder('latin1').decode(buf).split('\n').filter(Boolean).slice(1);
  const genes = new Map<string, { symbol: string; titles: Set<string> }>();
  for (const l of lines) {
    const [symbol, rap, , keyword, title] = l.split('\t');
    if (!rap?.startsWith('Os') || !RICE_KEYWORDS.includes(keyword)) continue;
    (genes.get(rap) ?? genes.set(rap, { symbol, titles: new Set() }).get(rap)!).titles.add(title);
  }
  info.rice = { catalog: 'funRiceGenes (funricegenes.github.io), geneKeyword table', keywords: RICE_KEYWORDS, genes: genes.size };
  writeTsv(`${RAW}/rice_genes.tsv`, ['rap', 'symbol', 'nPapers'], [...genes].map(([rap, g]) => ({ rap, symbol: g.symbol.split('|')[0], nPapers: g.titles.size })));
}

/** STRING POST helper. */
const stringPost = (path: string, params: Record<string, string>) =>
  text(`https://string-db.org/api/tsv/${path}`, { method: 'POST', body: new URLSearchParams({ ...params, caller_identity: UA }) });

async function resolveIds(ids: string[], taxid: number): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of chunk(ids, 100)) {
    const t = await stringPost('get_string_ids', { identifiers: part.join('\r'), species: String(taxid), limit: '1', echo_query: '1' });
    for (const l of t.split('\n').slice(1).filter(Boolean)) {
      const f = l.split('\t');
      if (f[2]?.startsWith(`${taxid}.`)) out.set(f[0], f[2].split('.')[1]); // columns: queryItem, queryIndex, stringId
    }
  }
  return out;
}

const accOf = (stringId: string) => stringId.split('.')[1];

async function fetchNetwork(info: Record<string, unknown>) {
  const gwas = readTsv(`${RAW}/gwas_genes.tsv`).filter((r) => +r.nStudies >= SEED_MIN_STUDIES);
  const rice = readTsv(`${RAW}/rice_genes.tsv`).filter((r) => +r.nPapers >= SEED_MIN_PAPERS);
  const seedAcc = new Map<string, Map<string, string>>([
    ['Ath', await resolveIds(gwas.map((g) => g.agi), 3702)],
    ['Osa', await resolveIds(rice.map((g) => g.rap), 39947)],
  ]);
  info.seeds = { Ath: { genes: gwas.length, resolved: seedAcc.get('Ath')!.size }, Osa: { genes: rice.length, resolved: seedAcc.get('Osa')!.size } };

  // 1. trait genes + best-connected partners
  const universe = new Map<string, Set<string>>();
  for (const sp of SP) {
    const ids = [...new Set(seedAcc.get(sp.id)!.values())].map((a) => `${sp.taxid}.${a}`);
    const t = await stringPost('network', { identifiers: ids.join('\r'), species: String(sp.taxid), required_score: String(Math.round(SCORE[sp.id] * 1000)), add_nodes: String(ADD_NODES), network_type: 'functional' });
    writeFileSync(`${RAW}/string_seed_${sp.taxid}.tsv`, t);
    const nodes = new Set<string>();
    for (const l of t.split('\n').slice(1).filter(Boolean)) {
      const f = l.split('\t');
      nodes.add(accOf(f[0]));
      nodes.add(accOf(f[1]));
    }
    universe.set(sp.id, nodes);
  }

  // 2. reciprocal best hits, pulling the ortholog of every node into the other species
  mkdirSync(CACHE, { recursive: true });
  const prot = (id: string) => `${CACHE}/${SPECIES.find((s) => s.id === id)!.proteome}.fasta`;
  for (const sp of SP) {
    if (!existsSync(prot(sp.id))) writeFileSync(prot(sp.id), await text(`https://rest.uniprot.org/uniprotkb/stream?format=fasta&query=${encodeURIComponent(`proteome:${sp.proteome}`)}`));
    if (!existsSync(`${prot(sp.id)}.pdb`)) execFileSync('makeblastdb', ['-in', prot(sp.id), '-dbtype', 'prot', '-parse_seqids', '-out', prot(sp.id)], { stdio: 'ignore' });
  }
  const seqs = new Map(SP.map((s) => [s.id, readFasta(prot(s.id))]));
  const blast = (queryFa: string, db: string) =>
    execFileSync('blastp', ['-query', queryFa, '-db', db, '-evalue', '1e-10', '-max_target_seqs', '5', '-num_threads', '4', '-outfmt', '6 qseqid sseqid pident bitscore evalue'], { maxBuffer: 1 << 28 })
      .toString().split('\n').filter(Boolean)
      .map((l) => { const [q, s, p, b, e] = l.split('\t'); const id = (x: string) => x.split('|')[1] ?? x; return { q: id(q), s: id(s), pident: +p, bit: +b, evalue: +e }; });
  const best = (rows: ReturnType<typeof blast>) => {
    const m = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!m.has(r.q) || r.bit > m.get(r.q)!.bit) m.set(r.q, r);
    return m;
  };
  const orthoRows: Record<string, string | number>[] = [];
  const pulled = new Map<string, Set<string>>(SP.map((s) => [s.id, new Set<string>()]));
  for (const [from, to] of [[SP[0], SP[1]], [SP[1], SP[0]]]) {
    const q = [...universe.get(from.id)!].filter((a) => seqs.get(from.id)!.get(a));
    writeFasta(`${CACHE}/${NAME}_${from.id}_q.fasta`, q.map((a) => [a, seqs.get(from.id)!.get(a)!] as [string, string]));
    const fwd = best(blast(`${CACHE}/${NAME}_${from.id}_q.fasta`, prot(to.id)));
    const hits = [...new Set([...fwd.values()].map((r) => r.s))].filter((h) => seqs.get(to.id)!.get(h));
    writeFasta(`${CACHE}/${NAME}_${to.id}_h.fasta`, hits.map((h) => [h, seqs.get(to.id)!.get(h)!] as [string, string]));
    const rev = best(blast(`${CACHE}/${NAME}_${to.id}_h.fasta`, prot(from.id)));
    for (const [a, f] of fwd) {
      const r = rev.get(f.s);
      orthoRows.push({ from: from.id, query: a, to: to.id, hit: f.s, pident: f.pident, bitscore: f.bit, evalue: f.evalue, rbh: r?.s === a ? 1 : 0 });
      if (r?.s === a) pulled.get(to.id)!.add(f.s);
    }
  }
  writeTsv(`${RAW}/orthology.tsv`, ['from', 'query', 'to', 'hit', 'pident', 'bitscore', 'evalue', 'rbh'], orthoRows);
  for (const sp of SP) for (const a of pulled.get(sp.id)!) universe.get(sp.id)!.add(a);

  // 3. annotations and the final STRING edges among all nodes (floor 0.4, thresholds applied when assembling)
  const all = SP.flatMap((s) => [...universe.get(s.id)!]);
  writeFileSync(`${RAW}/uniprot.tsv`, ['Entry\tReviewed\tGene Names\tProtein names\tOrganism (ID)\tSubcellular location [CC]\tGene Ontology (cellular component)\tEnsemblPlants\tSTRING\tGene Ontology IDs', ...(await uniprotByAccession(all))].join('\n') + '\n');
  for (const sp of SP) {
    const ids = [...universe.get(sp.id)!].map((a) => `${sp.taxid}.${a}`);
    writeFileSync(`${RAW}/string_${sp.taxid}.tsv`, await stringPost('network', { identifiers: ids.join('\r'), species: String(sp.taxid), required_score: '400', network_type: 'functional' }));
  }
  info.stringVersion = (await text('https://string-db.org/api/tsv/version')).split('\n')[1]?.split('\t')[0] ?? null;
  info.nodes = Object.fromEntries(SP.map((s) => [s.id, universe.get(s.id)!.size]));
  info.pulledByOrthology = Object.fromEntries(SP.map((s) => [s.id, [...pulled.get(s.id)!].filter((a) => !readTsv(`${RAW}/string_seed_${s.taxid}.tsv`).some((r) => accOf(r.stringId_A) === a || accOf(r.stringId_B) === a)).length]));
}

async function fetchAll() {
  mkdirSync(RAW, { recursive: true });
  const info: Record<string, unknown> = { dataset: NAME, fetched: new Date().toISOString().slice(0, 10), trait: TRAIT, config: { SEED_MIN_STUDIES, SEED_MIN_PAPERS, ANNOT_MIN_STUDIES, ANNOT_MIN_PAPERS, ADD_NODES, SCORE } };
  await fetchGwas(info);
  await fetchRice(info);
  await fetchNetwork(info);
  info.blast = execFileSync('blastp', ['-version']).toString().split('\n')[0];
  writeFileSync(`${RAW}/sources.json`, JSON.stringify(info, null, 2) + '\n');
}

/* ---------- phase 2 ---------- */

/** FLOR-ID (Bouché et al. 2016): 306 hand-curated Arabidopsis flowering-time genes. The site is offline; the gene
 * list is read from its last Internet Archive snapshot and written to raw/flowering_time/florid_genes.tsv. */
const FLORID_URL = 'http://web.archive.org/web/20250910143707/http://www.phytosystems.ulg.ac.be/florid/databases/gene_list/flowering';
async function fetchFlorid(): Promise<void> {
  const file = `${CACHE}/florid/flowering.html`;
  if (!existsSync(file)) {
    mkdirSync(`${CACHE}/florid`, { recursive: true });
    writeFileSync(file, await text(FLORID_URL));
  }
  const html = readFileSync(file, 'utf8');
  const strip = (x: string) => x.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const rows: Record<string, string>[] = [];
  for (const tr of html.split(/<tr>/).slice(1)) {
    const cells = tr.split(/<td[^>]*>/).slice(1);
    const agi = tr.match(/details\?gene=(AT[1-5CM]G\d{5})/i)?.[1]?.toUpperCase();
    if (!agi || cells.length < 8) continue;
    const pathways = [...cells[7].matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((m) => m[1].replace(/&amp;/g, '&').trim());
    rows.push({ agi, symbol: strip(cells[1]), name: strip(cells[0]), category: strip(cells[2]), pathways: pathways.join('; ') });
  }
  const unique = [...new Map(rows.map((r) => [r.agi, r])).values()].sort((a, b) => (a.agi < b.agi ? -1 : 1));
  writeTsv(`${RAW}/florid_genes.tsv`, ['agi', 'symbol', 'name', 'category', 'pathways'], unique);
  console.log(`FLOR-ID: ${unique.length} genes`);
}

function assemble() {
  const info = JSON.parse(readFileSync(`${RAW}/sources.json`, 'utf8'));
  const up = new Map(readTsv(`${RAW}/uniprot.tsv`).filter((u) => u['Organism (ID)']).map((u) => [u.Entry, u])); // obsolete (merged) accessions have no organism
  const gwas = new Map(readTsv(`${RAW}/gwas_genes.tsv`).map((r) => [r.agi, r]));
  const rice = new Map(readTsv(`${RAW}/rice_genes.tsv`).map((r) => [r.rap, r]));
  const florid = new Map(existsSync(`${RAW}/florid_genes.tsv`) ? readTsv(`${RAW}/florid_genes.tsv`).map((r) => [r.agi, r]) : []);
  const spOf = (taxid: string) => SP.find((s) => String(s.taxid) === taxid)!;

  // nodes: every protein that is in a STRING file (seed network or final network) or an RBH partner
  const ids = new Set<string>();
  for (const sp of SP) for (const r of readTsv(`${RAW}/string_${sp.taxid}.tsv`)) if (r.stringId_A) { ids.add(accOf(r.stringId_A)); ids.add(accOf(r.stringId_B)); }
  const ortho = readTsv(`${RAW}/orthology.tsv`);
  for (const o of ortho) if (o.rbh === '1') { ids.add(o.query); ids.add(o.hit); }

  // edges (STRING within species; per-species score threshold)
  const edges: EdgeInput[] = [];
  const seen = new Set<string>();
  for (const sp of SP) {
    for (const r of readTsv(`${RAW}/string_${sp.taxid}.tsv`)) {
      if (!r.stringId_A || Number(r.score) < SCORE[sp.id]) continue;
      const a = accOf(r.stringId_A), b = accOf(r.stringId_B), key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (a === b || seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: a, target: b, weight: Number(r.score) });
    }
  }
  // keep proteins that have an edge or an ortholog link; drop the rest
  const linked = new Set<string>(edges.flatMap((e) => [e.source, e.target]));
  const pairs = ortho.filter((o) => o.rbh === '1' && ids.has(o.query) && ids.has(o.hit));
  const orthoLinked = new Set(pairs.flatMap((o) => [o.query, o.hit]));
  const nodeIds = [...ids].filter((a) => up.has(a) && (linked.has(a) || orthoLinked.has(a))).sort();
  const keep = new Set(nodeIds);

  // orthogroups: RBH pairs, then one-sided best hits (co-orthologs) join the group of their hit
  const uf = new UnionFind();
  for (const o of pairs) if (keep.has(o.query) && keep.has(o.hit)) uf.union(o.query, o.hit);
  const inGroup = new Set(pairs.flatMap((o) => [o.query, o.hit]));
  for (const o of ortho.filter((x) => x.rbh !== '1' && +x.pident >= 40 && keep.has(x.query) && keep.has(x.hit) && inGroup.has(x.hit) && !inGroup.has(x.query))) { uf.union(o.query, o.hit); inGroup.add(o.query); }
  const comps = new Map<string, string[]>();
  for (const a of nodeIds) if (inGroup.has(a)) (comps.get(uf.find(a)) ?? comps.set(uf.find(a), []).get(uf.find(a))!).push(a);

  const agiOf = (u: Record<string, string>) => u['Gene Names'].split(/[\s/]+/).map((t) => t.toUpperCase()).find((t) => /^AT[1-5CM]G\d{5}$/.test(t));
  const rapOf = (u: Record<string, string>) =>
    u.EnsemblPlants.split(';').filter(Boolean).map((x) => x.replace(/^(Os\d\d)t(\d+)-\d+$/, '$1g$2'))[0] ?? u['Gene Names'].split(/[\s/]+/).find((t) => /^Os\d\dg\d{7}$/.test(t));
  const labelOf = (u: Record<string, string>, sp: string) => {
    if (sp === 'Osa') { const r = rice.get(rapOf(u) ?? ''); if (r) return r.symbol; }
    const tok = u['Gene Names'].split(' ').find((t) => t && !/^(At\dg|Os\d\d[gt]|LOC_|OSNPB|OsJ|OsI|OJ|P0|B\d|F\d|T\d|MJ|MD|K\d)/i.test(t));
    const prefix = sp === 'Osa' ? 'Os' : '';
    return tok ? (tok.startsWith(prefix) ? tok : `${prefix}${tok}`) : (agiOf(u) ?? rapOf(u) ?? u.Entry);
  };
  const cleanName = (n: string) => n.replace(/\s*\{[^}]*\}/g, '').replace(/\s*\([^)]*\)\s*$/g, '').trim();

  // compartments: curated UniProt location, else GO cellular component, else inherited from an orthogroup partner
  const own = new Map(nodeIds.map((a) => [a, ownCompartments(up.get(a)!)]));
  const comp = new Map<string, { comps: string[]; src: string }>(nodeIds.map((a) => [a, own.get(a)!]));
  for (const members of comps.values()) {
    for (const a of members) {
      if (comp.get(a)!.comps.length) continue;
      const donor = members.find((m) => m !== a && own.get(m)!.comps.length);
      if (donor) comp.set(a, { comps: own.get(donor)!.comps, src: 'inherited' });
    }
  }

  const nodes: NodeInput[] = nodeIds.map((acc) => {
    const u = up.get(acc)!, sp = spOf(u['Organism (ID)']).id;
    const annotations: Record<string, string | string[]> = { name: cleanName(u['Protein names']) };
    if (sp === 'Ath') {
      const g = gwas.get(agiOf(u) ?? '');
      if (g && +g.nStudies >= ANNOT_MIN_STUDIES) { annotations.trait = TRAIT; annotations.evidence = 'GWAS'; annotations.support = `${g.nStudies} studies`; }
      // curated layer: FLOR-ID (kept apart from the GWAS key, so curated can be compared with curated)
      const f = florid.get(agiOf(u) ?? '');
      if (f) { annotations.trait_curated = TRAIT; annotations.curated_source = 'FLOR-ID'; if (f.pathways) annotations.florid_pathway = f.pathways.split('; '); }
    } else {
      const r = rice.get(rapOf(u) ?? '');
      if (r && +r.nPapers >= ANNOT_MIN_PAPERS) { annotations.trait = TRAIT; annotations.evidence = 'literature'; annotations.support = `${r.nPapers} papers`; }
      if (r && +r.nPapers >= ANNOT_MIN_PAPERS) { annotations.trait_curated = TRAIT; annotations.curated_source = 'funRiceGenes'; }
    }
    annotations.localisation_source = comp.get(acc)!.src;
    annotations.origin = linked.has(acc) ? 'STRING network' : 'ortholog only';
    const cs = comp.get(acc)!.comps;
    return { id: acc, label: labelOf(u, sp), species: sp, compartments: cs.length ? cs : undefined, annotations };
  });
  const orthogroups: OrthogroupInput[] = [...comps.values()].filter((m) => m.length > 1)
    .map((m) => m.sort()).sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map((members, i) => ({ id: `OG${String(i + 1).padStart(3, '0')}`, label: nodes.filter((n) => members.includes(n.id)).map((n) => n.label).slice(0, 2).join('/'), members }));

  const usedComps = new Set(nodes.flatMap((n) => (n.compartments as string[] | undefined) ?? []));
  const data: NetworkData = { compartments: COMPARTMENTS.filter((c) => usedComps.has(c.id)), species: SP.map(({ id, label, color }) => ({ id, label, color })), orthogroups, nodes, edges: edges.filter((e) => keep.has(e.source) && keep.has(e.target)).sort((x, y) => (x.source + x.target < y.source + y.target ? -1 : 1)) };
  writeFileSync(`${ROOT}/${NAME}.json`, JSON.stringify(data, null, 1) + '\n');

  const per = (sp: string) => nodes.filter((n) => n.species === sp);
  const counts = {
    nodes: nodes.length,
    perSpecies: Object.fromEntries(SP.map((s) => [s.id, per(s.id).length])),
    annotatedWithTrait: Object.fromEntries(SP.map((s) => [s.id, per(s.id).filter((n) => n.annotations?.trait).length])),
    notAnnotated: Object.fromEntries(SP.map((s) => [s.id, per(s.id).filter((n) => !n.annotations?.trait).length])),
    annotatedCurated: Object.fromEntries(SP.map((s) => [s.id, per(s.id).filter((n) => n.annotations?.trait_curated).length])),
    edges: data.edges.length,
    edgesPerSpecies: Object.fromEntries(SP.map((s) => [s.id, data.edges.filter((e) => nodes.find((n) => n.id === e.source)!.species === s.id).length])),
    orthogroups: orthogroups.length,
    withoutCompartment: nodes.filter((n) => !n.compartments).length,
    multiLocalised: nodes.filter((n) => (n.compartments?.length ?? 0) > 1).length,
    localisationSource: nodes.reduce((m: Record<string, number>, n) => ((m[n.annotations!.localisation_source as string] = (m[n.annotations!.localisation_source as string] ?? 0) + 1), m), {}),
    orthogroupsWithBothSpecies: orthogroups.filter((g) => new Set(g.members.map((m) => nodes.find((n) => n.id === m)!.species)).size === 2).length,
  };
  writeFileSync(`${ROOT}/${NAME}.manifest.json`, JSON.stringify({ title: 'Flowering time in A. thaliana (GWAS) and rice (curated genes)', ...info, counts, method: {
    traitAth: `AraGWAS Catalog: genes annotated to SNPs with score >= the study Bonferroni threshold in >= ${ANNOT_MIN_STUDIES} flowering-time studies are annotated; the network is seeded from genes with >= ${SEED_MIN_STUDIES} studies (SNP-to-gene annotation is positional, so a hit does not prove the gene is causal)`,
    traitOsa: `funRiceGenes: genes with the keywords ${RICE_KEYWORDS.join(', ')} are annotated (>= ${ANNOT_MIN_PAPERS} paper); the network is seeded from genes with >= ${SEED_MIN_PAPERS} papers`,
    network: `STRING functional network of the trait genes plus up to ${ADD_NODES} best-connected partners per species (score >= ${JSON.stringify(SCORE)}); ortholog partners of all nodes are added, then edges among all nodes`,
    orthology: 'blastp reciprocal best hit between the node sets and the other species proteome (e <= 1e-10); one-sided best hits with identity >= 40 % join the group of their hit',
    trait: 'annotations.trait = "flowering time" only where the source supports it; un-annotated nodes are STRING partners or orthologs of annotated ones',
    traitCurated: 'annotations.trait_curated: FLOR-ID (306 hand-curated Arabidopsis flowering genes, Bouché et al. 2016; read from the last Internet Archive snapshot of the offline site) and funRiceGenes for rice, so both species have literature-curated evidence',
  } }, null, 2) + '\n');
  console.log(NAME, JSON.stringify(counts));
}

const flags = process.argv.slice(2);
if (flags.includes('--florid-only')) await fetchFlorid();
else if (!flags.includes('--assemble-only')) {
  await fetchAll();
  await fetchFlorid();
}
assemble();
