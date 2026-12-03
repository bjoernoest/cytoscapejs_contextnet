/**
 * Builds a real-data case-study network (NetworkData JSON) from public sources.
 *
 *   npx tsx scripts/datasets/build.ts <dataset|all> [--assemble-only | --string-only | --expression-only | --uniprot-only]
 *
 * Phase 1 (fetch, needs network + blastp): resolves the curated Arabidopsis seed genes in UniProt, builds
 *   seed-anchored orthogroups with BLAST against the UniProt reference proteomes of Ath/Osa/Zma, and downloads
 *   UniProt annotations, STRING interactions and Expression Atlas fold changes. Everything the network is built
 *   from is written to datasets/raw/<dataset>/ (small, committed).
 * Phase 2 (assemble, offline and deterministic): raw files -> datasets/<dataset>.json + manifest.
 *
 * Large downloads (proteomes, BLAST databases) go to datasets/.cache/ (not committed).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DATASETS, SPECIES, type DatasetCfg } from './config';
import type { NetworkData, NodeInput, EdgeInput, OrthogroupInput } from '../../src/types';

import { COMPARTMENTS, CACHE, ROOT, UA, UnionFind, http, ownCompartments, readFasta, readTsv, text, uniprotByAccession, writeFasta, writeTsv } from './lib';

/* ---------- phase 1: fetch ---------- */

/** Gene id(s) used by Expression Atlas for a protein: the seed AGI for Arabidopsis, the Ensembl Plants cross-reference otherwise. */
const atlasGene = (x: string) => x.replace(/^(Os\d\d)t(\d+)-\d+$/, '$1g$2').replace(/\.\d+$/, '').replace(/_T\d+$/, '');
function atlasIds(u: Record<string, string>, seedAgi: Map<string, string>): string[] {
  const agi = seedAgi.get(u.Entry);
  return agi ? [agi] : u.EnsemblPlants.split(';').filter(Boolean).map(atlasGene);
}

async function fetchExpression(cfg: DatasetCfg, raw: string): Promise<unknown[]> {
  const up = readTsv(`${raw}/uniprot.tsv`);
  const seedAgi = new Map(readTsv(`${raw}/seeds_resolved.tsv`).map((r) => [r.acc, r.agi]));
  const result: unknown[] = [];
  for (const ex of cfg.expression ?? []) {
    const sp = SPECIES.find((s) => s.id === ex.species)!;
    const file = `${CACHE}/${ex.accession}-analytics.tsv`;
    mkdirSync(CACHE, { recursive: true });
    if (!existsSync(file)) writeFileSync(file, await text(`https://ftp.ebi.ac.uk/pub/databases/microarray/data/atlas/experiments/${ex.accession}/${ex.accession}-analytics.tsv`));
    const wanted = new Set(up.filter((u) => u['Organism (ID)'] === String(sp.taxid)).flatMap((u) => atlasIds(u, seedAgi)));
    const [head, ...rows] = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const cols = head.split('\t');
    const keep = ['Gene ID', ...ex.contrasts.flatMap((c) => [`${c.id}.p-value`, `${c.id}.log2foldchange`])];
    const idx = keep.map((k) => {
      const i = cols.indexOf(k);
      if (i < 0) throw new Error(`${ex.accession}: column ${k} not found`);
      return i;
    });
    const out = rows.map((r) => r.split('\t')).filter((r) => wanted.has(r[0])).map((r) => idx.map((i) => r[i]).join('\t'));
    writeFileSync(`${raw}/expression_${ex.accession}.tsv`, [keep.join('\t'), ...out].join('\n') + '\n');
    const meta = JSON.parse(await text(`https://www.ebi.ac.uk/gxa/json/experiments/${ex.accession}`));
    const contrasts = ex.contrasts.map((c) => ({ ...c, description: meta.columnHeaders.find((h: { id: string }) => h.id === c.id)?.displayName, source: meta.experiment?.description }));
    result.push({ accession: ex.accession, species: ex.species, contrasts });
  }
  return result;
}

async function fetchString(raw: string): Promise<string | null> {
  const up = readTsv(`${raw}/uniprot.tsv`);
  for (const sp of SPECIES) {
    const ids = up.filter((u) => u['Organism (ID)'] === String(sp.taxid) && u.STRING).map((u) => u.STRING.split(';')[0]);
    if (!ids.length) continue;
    const body = new URLSearchParams({ identifiers: ids.join('\r'), species: String(sp.taxid), required_score: '300', network_type: 'functional', caller_identity: UA });
    writeFileSync(`${raw}/string_${sp.taxid}.tsv`, await text('https://string-db.org/api/tsv/network', { method: 'POST', body }));
  }
  return (await text('https://string-db.org/api/tsv/version')).split('\n')[1]?.split('\t')[0] ?? null;
}

async function fetchUniprot(raw: string): Promise<number> {
  const accs = [...new Set([...readTsv(`${raw}/seeds_resolved.tsv`).map((r) => r.acc), ...readTsv(`${raw}/orthologs.tsv`).map((r) => r.hit)])];
  const lines = await uniprotByAccession(accs);
  writeFileSync(`${raw}/uniprot.tsv`, ['Entry\tReviewed\tGene Names\tProtein names\tOrganism (ID)\tSubcellular location [CC]\tGene Ontology (cellular component)\tEnsemblPlants\tSTRING\tGene Ontology IDs', ...lines].join('\n') + '\n');
  return accs.length;
}

async function fetchDataset(cfg: DatasetCfg) {
  const raw = `${ROOT}/raw/${cfg.name}`;
  mkdirSync(raw, { recursive: true });
  mkdirSync(CACHE, { recursive: true });
  const seeds = readTsv(`${ROOT}/seeds/${cfg.name}.tsv`);
  const info: Record<string, unknown> = { dataset: cfg.name, fetched: new Date().toISOString().slice(0, 10), config: { minStringScore: cfg.minStringScore, maxPerSpecies: cfg.maxPerSpecies } };

  // 1. seed AGI -> UniProt accession (reviewed entries preferred)
  const seedRows: Record<string, string>[] = [];
  for (const reviewed of [true, false]) {
    const todo = seeds.filter((s) => !seedRows.some((r) => r.agi === s.agi));
    if (!todo.length) break;
    const q = `(${todo.map((s) => `(gene:${s.agi})`).join(' OR ')}) AND organism_id:3702 AND reviewed:${reviewed}`;
    const r = await http(`https://rest.uniprot.org/uniprotkb/search?format=tsv&size=500&fields=accession,gene_names&query=${encodeURIComponent(q)}`);
    info.uniprotRelease = r.headers.get('x-uniprot-release');
    for (const l of (await r.text()).split('\n').slice(1).filter(Boolean)) {
      const [acc, genes] = l.split('\t');
      const s = todo.find((x) => genes.toLowerCase().split(/[\s/]+/).includes(x.agi.toLowerCase()));
      if (s && !seedRows.some((x) => x.agi === s.agi)) seedRows.push({ agi: s.agi, acc, symbol: s.symbol, role: s.role });
    }
  }
  const missing = seeds.filter((s) => !seedRows.some((r) => r.agi === s.agi)).map((s) => s.agi);
  if (missing.length) console.warn(`  unresolved seeds (dropped): ${missing.join(', ')}`);
  info.unresolvedSeeds = missing;
  writeTsv(`${raw}/seeds_resolved.tsv`, ['agi', 'acc', 'symbol', 'role'], seedRows);
  const seedAccs = new Set(seedRows.map((r) => r.acc));

  // 2. proteomes + BLAST databases (cached)
  for (const sp of SPECIES) {
    const fa = `${CACHE}/${sp.proteome}.fasta`;
    if (!existsSync(fa)) {
      console.log(`  downloading proteome ${sp.proteome} (${sp.id})`);
      writeFileSync(fa, await text(`https://rest.uniprot.org/uniprotkb/stream?format=fasta&query=${encodeURIComponent(`proteome:${sp.proteome}`)}`));
    }
    if (!existsSync(`${fa}.pdb`)) execFileSync('makeblastdb', ['-in', fa, '-dbtype', 'prot', '-parse_seqids', '-out', fa], { stdio: 'ignore' });
  }
  const proteome = (id: string) => `${CACHE}/${SPECIES.find((s) => s.id === id)!.proteome}.fasta`;
  const athSeqs = readFasta(proteome('Ath'));
  const blast = (queryFa: string, db: string, maxTargets: number) =>
    execFileSync('blastp', ['-query', queryFa, '-db', db, '-evalue', '1e-10', '-max_target_seqs', String(maxTargets), '-num_threads', '4', '-outfmt', '6 qseqid sseqid pident bitscore evalue'], { maxBuffer: 1 << 28 })
      .toString()
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [q, s, pid, bit, ev] = l.split('\t');
        const id = (x: string) => x.split('|')[1] ?? x;
        return { q: id(q), s: id(s), pident: +pid, bit: +bit, evalue: +ev };
      });

  // 3. seed-anchored orthogroups
  writeFasta(`${CACHE}/${cfg.name}_seeds.fasta`, seedRows.map((r) => [r.acc, athSeqs.get(r.acc) ?? ''] as [string, string]).filter(([, s]) => s));
  const orthoRows: Record<string, string | number>[] = [];
  for (const sp of SPECIES.filter((s) => s.id !== 'Ath')) {
    const fwd = blast(`${CACHE}/${cfg.name}_seeds.fasta`, proteome(sp.id), 20);
    const seqs = readFasta(proteome(sp.id));
    const cands = [...new Set(fwd.map((r) => r.s))];
    writeFasta(`${CACHE}/${cfg.name}_${sp.id}_cands.fasta`, cands.map((c) => [c, seqs.get(c) ?? ''] as [string, string]));
    const rev = blast(`${CACHE}/${cfg.name}_${sp.id}_cands.fasta`, proteome('Ath'), 5);
    const best = new Map<string, (typeof rev)[number]>();
    for (const r of rev) if (!best.has(r.q) || r.bit > best.get(r.q)!.bit) best.set(r.q, r);
    const fwdScore = new Map(fwd.map((r) => [`${r.q}|${r.s}`, r.bit]));
    // a candidate is a seed ortholog if its best Arabidopsis hit is a seed (reciprocal best hit)
    const perSeed = new Map<string, { h: string; bit: number; pident: number; evalue: number }[]>();
    for (const [h, b] of best) {
      if (!seedAccs.has(b.s) || b.pident < 35) continue;
      (perSeed.get(b.s) ?? perSeed.set(b.s, []).get(b.s)!).push({ h, bit: b.bit, pident: b.pident, evalue: b.evalue });
    }
    for (const [seed, hits] of perSeed) {
      hits.sort((a, b) => b.bit - a.bit || a.h.localeCompare(b.h));
      hits.slice(0, cfg.maxPerSpecies).forEach((x, rank) => {
        orthoRows.push({ species: sp.id, seed, hit: x.h, pident: x.pident, bitscore: x.bit, evalue: x.evalue, rank: rank + 1, kind: 'primary' });
        // recent seed paralogs scoring within 10 % of the primary seed are linked to the same hit
        for (const other of seedAccs) {
          const f = fwdScore.get(`${other}|${x.h}`);
          if (other !== seed && f !== undefined && f >= 0.9 * x.bit) orthoRows.push({ species: sp.id, seed: other, hit: x.h, pident: '', bitscore: f, evalue: '', rank: rank + 1, kind: 'paralog-link' });
        }
      });
    }
  }
  writeTsv(`${raw}/orthologs.tsv`, ['species', 'seed', 'hit', 'pident', 'bitscore', 'evalue', 'rank', 'kind'], orthoRows);

  // 4. UniProt annotations for every node
  const nNodes = await fetchUniprot(raw);
  info.stringVersion = await fetchString(raw);

  info.expression = await fetchExpression(cfg, raw);

  info.blast = execFileSync('blastp', ['-version']).toString().split('\n')[0];
  info.proteomes = SPECIES.map((s) => `${s.id}: ${s.proteome}`);
  writeFileSync(`${raw}/sources.json`, JSON.stringify(info, null, 2) + '\n');
  console.log(`  fetched ${nNodes} proteins, ${orthoRows.length} orthology rows`);
}

/* ---------- phase 2: assemble ---------- */

const cleanName = (n: string) => n.replace(/\s*\{[^}]*\}/g, '').replace(/\s*\([^)]*\)\s*$/g, '').trim();

function assembleDataset(cfg: DatasetCfg) {
  const raw = `${ROOT}/raw/${cfg.name}`;
  const seeds = readTsv(`${raw}/seeds_resolved.tsv`);
  const ortho = readTsv(`${raw}/orthologs.tsv`);
  const up = new Map(readTsv(`${raw}/uniprot.tsv`).map((u) => [u.Entry, u]));
  const sources = JSON.parse(readFileSync(`${raw}/sources.json`, 'utf8'));
  const speciesOf = (taxid: string) => SPECIES.find((s) => String(s.taxid) === taxid)!;

  const seedOf = new Map(seeds.map((s) => [s.acc, s]));
  const nodeIds = new Set([...seeds.map((s) => s.acc), ...ortho.map((o) => o.hit)]);

  // role / orthogroup: union seeds with the monocot hits they share
  const uf = new UnionFind();
  for (const o of ortho) uf.union(o.seed, o.hit);
  const roleOf = new Map<string, string>();
  for (const s of seeds) roleOf.set(s.acc, s.role);
  for (const o of ortho.filter((x) => x.kind === 'primary')) roleOf.set(o.hit, seedOf.get(o.seed)!.role);

  // compartments (UniProt curated text first, then GO cellular component, then inherited from the seed)
  const seedForHit = new Map(ortho.filter((o) => o.kind === 'primary').map((o) => [o.hit, o.seed]));
  const locSource: Record<string, number> = { curated: 0, go: 0, inherited: 0, none: 0 };
  const compOf = new Map<string, string[]>();
  const sourceOf = new Map<string, string>();
  const own = (acc: string) => ownCompartments(up.get(acc)!);
  for (const acc of nodeIds) {
    const r = own(acc);
    compOf.set(acc, r.comps);
    sourceOf.set(acc, r.src);
  }
  for (const acc of nodeIds) {
    if (!compOf.get(acc)!.length && seedForHit.has(acc)) {
      const seed = seedForHit.get(acc)!;
      if (compOf.get(seed)!.length) {
        compOf.set(acc, compOf.get(seed)!);
        sourceOf.set(acc, 'inherited');
      }
    }
    locSource[sourceOf.get(acc)!]++;
  }

  const label = (acc: string) => {
    const seed = seedOf.get(acc);
    if (seed) return seed.symbol;
    const u = up.get(acc)!;
    const sp = speciesOf(u['Organism (ID)']);
    const prefix = sp.id === 'Osa' ? 'Os' : 'Zm';
    const tok = u['Gene Names'].split(' ').find((t) => t && !/^(ZEAMMB|GRMZM|LOC_|Os\d\d[gt]|OSJ|OJ|P0|B\d)/.test(t) && !/^Zm\d/.test(t));
    const inferred = !tok || /^(LOC\d|OSNPB|A0A)/.test(tok);
    const seedSym = seedOf.get(seedForHit.get(acc) ?? '')?.symbol;
    if (inferred) return seedSym ? `${prefix}${seedSym}` : `${prefix}:${acc}`;
    return tok!.startsWith(prefix) ? tok! : `${prefix}${tok}`;
  };

  const nodes: NodeInput[] = [...nodeIds].sort().map((acc) => {
    const u = up.get(acc);
    if (!u) throw new Error(`${acc} missing from uniprot.tsv`);
    const sp = speciesOf(u['Organism (ID)']);
    const comps = compOf.get(acc)!;
    const annotations: Record<string, string | string[]> = { name: cleanName(u['Protein names']) };
    if (roleOf.has(acc)) annotations.role = roleOf.get(acc)!;
    const goIds = (u['Gene Ontology IDs'] ?? '').split(/;\s*/);
    const process = Object.entries(cfg.processTerms ?? {}).filter(([id]) => goIds.includes(id)).map(([, name]) => name);
    if (process.length) annotations.process = process;
    annotations.localisation_source = sourceOf.get(acc)!;
    return { id: acc, label: label(acc), species: sp.id, compartments: comps.length ? comps : undefined, annotations };
  });

  // orthogroups = connected components containing at least two proteins
  const comps = new Map<string, string[]>();
  for (const acc of nodeIds) (comps.get(uf.find(acc)) ?? comps.set(uf.find(acc), []).get(uf.find(acc))!).push(acc);
  const groups = [...comps.values()].filter((m) => m.length > 1).sort((a, b) => (label(a.find((x) => seedOf.has(x)) ?? a[0]) < label(b.find((x) => seedOf.has(x)) ?? b[0]) ? -1 : 1));
  const orthogroups: OrthogroupInput[] = groups.map((members, i) => {
    const sy = members.filter((m) => seedOf.has(m)).map((m) => seedOf.get(m)!.symbol);
    return { id: `OG${String(i + 1).padStart(3, '0')}`, label: sy.slice(0, 3).join('/') + (sy.length > 3 ? '…' : ''), members: members.sort() };
  });

  // interactions (STRING, within species)
  const edges: EdgeInput[] = [];
  const seen = new Set<string>();
  for (const sp of SPECIES) {
    const f = `${raw}/string_${sp.taxid}.tsv`;
    if (!existsSync(f)) continue;
    for (const r of readTsv(f)) {
      if (!r.stringId_A) continue;
      if (Number(r.score) < cfg.minStringScore[speciesOf(r.ncbiTaxonId).id]) continue;
      const a = r.stringId_A.split('.')[1], b = r.stringId_B.split('.')[1];
      if (!nodeIds.has(a) || !nodeIds.has(b) || a === b) continue;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: a, target: b, weight: Number(r.score) });
    }
  }
  edges.sort((x, y) => (x.source + x.target < y.source + y.target ? -1 : 1));

  // expression (log2 fold change vs the experiment's control)
  const conditions: string[] = [];
  const values: Record<string, Record<string, number | null>> = {};
  const pValues: Record<string, Record<string, number | null>> = {};
  for (const ex of cfg.expression ?? []) {
    const rows = readTsv(`${raw}/expression_${ex.accession}.tsv`);
    const byGene = new Map(rows.map((r) => [r['Gene ID'], r]));
    for (const c of ex.contrasts) {
      conditions.push(c.condition);
      for (const acc of nodeIds) {
        const u = up.get(acc)!;
        if (speciesOf(u['Organism (ID)']).id !== ex.species) continue;
        const ids = atlasIds(u, new Map(seeds.map((x) => [x.acc, x.agi])));
        const row = ids.map((g) => byGene.get(g)).find(Boolean);
        const v = row ? Number(row[`${c.id}.log2foldchange`]) : NaN;
        (values[acc] ??= {})[c.condition] = Number.isFinite(v) ? v : null;
        const p = row ? Number(row[`${c.id}.p-value`]) : NaN;
        (pValues[acc] ??= {})[c.condition] = Number.isFinite(p) ? p : null;
      }
    }
  }

  const used = new Set(nodes.flatMap((n) => (n.compartments as string[] | undefined) ?? []));
  const data: NetworkData = {
    compartments: COMPARTMENTS.filter((c) => used.has(c.id)),
    species: SPECIES.map(({ id, label, color }) => ({ id, label, color })),
    speciesGroups: [{ id: 'monocots', label: 'Monocots', color: '#c2255c', species: ['Osa', 'Zma'] }],
    orthogroups,
    nodes,
    edges,
    ...(conditions.length ? { expression: { metric: 'log2fc' as const, conditions, values, pValues } } : {}),
  };
  writeFileSync(`${ROOT}/${cfg.name}.json`, JSON.stringify(data, null, 1) + '\n');

  const perSp = Object.fromEntries(SPECIES.map((s) => [s.id, nodes.filter((n) => n.species === s.id).length]));
  const spOf = new Map(nodes.map((n) => [n.id, n.species]));
  const edgesPerSp = Object.fromEntries(SPECIES.map((s) => [s.id, edges.filter((e) => spOf.get(e.source) === s.id).length]));
  const manifest = {
    title: cfg.title,
    ...sources,
    // the configuration this JSON was assembled with (sources.json may hold an older one from fetch time;
    // the raw STRING files keep every score >= 0.3, so the cut-off is applied here)
    config: { minStringScore: cfg.minStringScore, maxPerSpecies: cfg.maxPerSpecies },
    counts: { nodes: nodes.length, perSpecies: perSp, edges: edges.length, edgesPerSpecies: edgesPerSp, orthogroups: orthogroups.length, conditions: conditions.length, withoutCompartment: nodes.filter((n) => !n.compartments).length, multiLocalised: nodes.filter((n) => (n.compartments?.length ?? 0) > 1).length },
    localisationSource: locSource,
    method: {
      seeds: `datasets/seeds/${cfg.name}.tsv (curated Arabidopsis AGI identifiers)`,
      orthology: 'blastp (e<=1e-10) of seeds against the Osa/Zma reference proteomes; a hit is kept if its best Arabidopsis hit is a seed (reciprocal best hit, identity >= 35 %); seed paralogs scoring >= 90 % of the primary seed are linked to the same hit; orthogroups = connected components',
      localisation: 'UniProt curated subcellular location; else GO cellular component; else inherited from the orthologous seed. Provenance in annotations.localisation_source',
      interactions: `STRING functional network within each species, combined score >= ${JSON.stringify(cfg.minStringScore)} (per species)`,
      expression: 'Expression Atlas differential analytics, log2 fold change vs the experiment control and the p-value column of the same contrast (conditions are species-specific, see sources.json)',
    },
  };
  writeFileSync(`${ROOT}/${cfg.name}.manifest.json`, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`  ${cfg.name}: ${nodes.length} nodes ${JSON.stringify(perSp)}, ${edges.length} edges, ${orthogroups.length} orthogroups, localisation ${JSON.stringify(locSource)}`);
}

/* ---------- main ---------- */

const [which = 'all', ...flags] = process.argv.slice(2);
const names = which === 'all' ? Object.keys(DATASETS) : [which];
for (const n of names) {
  const cfg = DATASETS[n];
  if (!cfg) throw new Error(`unknown dataset ${n}; choose from ${Object.keys(DATASETS).join(', ')}`);
  console.log(n);
  if (flags.includes('--string-only') || flags.includes('--expression-only') || flags.includes('--uniprot-only')) {
    const info = JSON.parse(readFileSync(`${ROOT}/raw/${cfg.name}/sources.json`, 'utf8'));
    if (flags.includes('--string-only')) {
      info.stringVersion = await fetchString(`${ROOT}/raw/${cfg.name}`);
      info.config.minStringScore = cfg.minStringScore;
    } else if (flags.includes('--uniprot-only')) await fetchUniprot(`${ROOT}/raw/${cfg.name}`);
    else info.expression = await fetchExpression(cfg, `${ROOT}/raw/${cfg.name}`);
    writeFileSync(`${ROOT}/raw/${cfg.name}/sources.json`, JSON.stringify(info, null, 2) + '\n');
  } else if (!flags.includes('--assemble-only')) await fetchDataset(cfg);
  assembleDataset(cfg);
}
