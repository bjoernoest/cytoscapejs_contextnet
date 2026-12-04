/**
 * aba_core: the core ABA signalling module in A. thaliana, rice and maize, built so that each layer comes from a
 * different kind of evidence and the cross-species comparison is not circular.
 *
 *   gene set      the 36 Arabidopsis seeds -> their PLAZA 5.0 (Monocots) OrthoFinder orthogroups -> every Ath / Osa /
 *                 Zma member. Membership depends on sequence only, never on the interactions analysed later.
 *                 Orthogroups with more than MAX_MEMBERS members (AP2/ERF, CPK, CYP707A, ABCG40) are dropped.
 *   edges         layer 'coexpression': ATTED-II v13 union co-expression (z), measured separately in each species;
 *                 layer 'string': STRING 12.5 direct (not transferred) experimental or curated-database evidence.
 *   compartments  UniProt curated subcellular location, else GO cellular component; never inherited from orthologs.
 *   expression    ABA against control in Arabidopsis (Expression Atlas E-GEOD-114379) and rice (GEO GSE39429,
 *                 ABA vs mock co-hybridised on each array, log2 ratio). Maize has no usable ABA data here.
 *
 * Phase 1 (fetch, network): npx tsx scripts/datasets/build-core.ts [aba_core|photo_core]  -> datasets/raw/<name>/
 * Phase 2 (assemble, offline, deterministic): ... --assemble-only                         -> datasets/<name>.json + manifest
 * photo_core uses the same pipeline on the photorespiration seeds (no expression data).
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { COMPARTMENTS, CACHE, ROOT, UA, http, ownCompartments, readTsv, uniprotByAccession, writeTsv } from './lib';
import type { EdgeInput, NetworkData, NodeInput, OrthogroupInput } from '../../src/types';

/** The datasets this builder makes: same pipeline, different seeds; only aba_core has expression data. */
const CONFIGS: Record<string, { seeds: string; title: string; expression: boolean }> = {
  aba_core: {
    seeds: 'aba_drought.tsv',
    title: 'Core ABA signalling module in A. thaliana, rice and maize (PLAZA orthogroups, ATTED-II co-expression)',
    expression: true,
  },
  photo_core: {
    seeds: 'photorespiration.tsv',
    title: 'Photorespiration in A. thaliana, rice and maize (PLAZA orthogroups, ATTED-II co-expression)',
    expression: false,
  },
};
const NAME = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'aba_core';
if (!CONFIGS[NAME]) throw new Error(`unknown dataset ${NAME}; choose from ${Object.keys(CONFIGS).join(', ')}`);
const CFG = CONFIGS[NAME];
const RAW = `${ROOT}/raw/${NAME}`;
const SEEDS = `${ROOT}/seeds/${CFG.seeds}`;
const MAX_MEMBERS = 60;
/** Co-expression edge rule, the same for every species: ATTED-II union z-score >= COEX_Z. */
const COEX_Z = 2;
/** STRING context edge rule: direct (not transferred) experiments or database subscore >= STRING_DIRECT (0-1000). */
const STRING_DIRECT = 400;

const SP = [
  { id: 'Ath', plaza: 'ath', taxid: 3702, label: 'A. thaliana', color: '#2b8a3e', atted: 'Ath-u.v26-01.G19674-S32360.combat_pca.subagging.z.d.zip', xref: 'Ath-u.c5-0' },
  { id: 'Osa', plaza: 'osa', taxid: 39947, label: 'O. sativa', color: '#e8590c', atted: 'Osa-u.v25-12.G24003-S3295.combat_pca.subagging.z.d.zip', xref: 'Osa-u.c5-0' },
  { id: 'Zma', plaza: 'zma', taxid: 4577, label: 'Z. mays', color: '#1971c2', atted: 'Zma-u.v26-01.G30743-S6325.combat_pca.subagging.z.d.zip', xref: 'Zma-u.c5-0' },
] as const;

const PLAZA = 'https://ftp.psb.ugent.be/pub/plaza/plaza_public_monocots_05';
const STRING_V = 'v12.5';
const STRING_DL = 'https://stringdb-downloads.org/download';
const ATTED_ZENODO = 'https://zenodo.org/records/18688599/files/';
const ATTED_XREF = 'https://atted.jp/download';
const ATLAS = { accession: 'E-GEOD-114379', contrast: 'g6_g2', condition: 'ABA_Ath' };
const RICE = { accession: 'GSE39429', conditions: [
  { condition: 'ABA_Osa_root_3h', title: /^Root_ABA_3 hr_rep\d$/ },
  { condition: 'ABA_Osa_shoot_3h', title: /^Shoot_ABA_3 hr_rep\d$/ },
] };

/* ------------------------------------------------------------------ small helpers */

async function cached(url: string, file: string): Promise<string> {
  if (!existsSync(file)) {
    mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
    console.log('  download', url);
    writeFileSync(file, Buffer.from(await (await http(url)).arrayBuffer()));
  }
  return file;
}
const gzLines = (file: string) => gunzipSync(readFileSync(file)).toString('utf8').split('\n');
const plainId = (sid: string) => sid.slice(sid.indexOf('.') + 1);

/** Read single members of a remote zip with HTTP range requests (central directory, then each local entry). */
class RemoteZip {
  private entries = new Map<string, { offset: number; csize: number; method: number }>();
  constructor(private url: string) {}
  private async range(start: number, end: number): Promise<Buffer> {
    for (let i = 0; i < 8; i++) {
      try {
        const r = await fetch(this.url, { headers: { Range: `bytes=${start}-${end}`, 'user-agent': UA } });
        if (r.status === 206) return Buffer.from(await r.arrayBuffer());
        console.log(`  range ${r.status}, retrying`);
      } catch (e) {
        console.log(`  range error ${(e as Error).message}, retrying`);
      }
      await new Promise((res) => setTimeout(res, 5000 * 2 ** i));
    }
    throw new Error(`range requests to ${this.url} keep failing`);
  }
  async open(): Promise<void> {
    const head = await fetch(this.url, { method: 'HEAD', redirect: 'follow', headers: { 'user-agent': UA } });
    const size = Number(head.headers.get('content-length'));
    this.url = head.url;
    const tail = await this.range(Math.max(0, size - 65_557), size - 1);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error('zip: no end of central directory');
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      const loc = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]));
      const z64 = Number(tail.readBigUInt64LE(loc + 8));
      const rec = await this.range(z64, z64 + 55);
      cdSize = Number(rec.readBigUInt64LE(40));
      cdOffset = Number(rec.readBigUInt64LE(48));
    }
    const cd = await this.range(cdOffset, cdOffset + cdSize - 1);
    for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50; ) {
      const method = cd.readUInt16LE(p + 10);
      let csize = cd.readUInt32LE(p + 20);
      const nlen = cd.readUInt16LE(p + 28);
      const xlen = cd.readUInt16LE(p + 30);
      const clen = cd.readUInt16LE(p + 32);
      let offset = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nlen);
      // zip64 extra field for large offsets / sizes
      for (let x = p + 46 + nlen; x < p + 46 + nlen + xlen; ) {
        const id = cd.readUInt16LE(x);
        const len = cd.readUInt16LE(x + 2);
        if (id === 0x0001) {
          let q = x + 4;
          if (cd.readUInt32LE(p + 24) === 0xffffffff) q += 8;
          if (csize === 0xffffffff) {
            csize = Number(cd.readBigUInt64LE(q));
            q += 8;
          }
          if (offset === 0xffffffff) offset = Number(cd.readBigUInt64LE(q));
        }
        x += 4 + len;
      }
      this.entries.set(name.slice(name.lastIndexOf('/') + 1), { offset, csize, method });
      p += 46 + nlen + xlen + clen;
    }
  }
  has(name: string) {
    return this.entries.has(name);
  }
  async read(name: string): Promise<string> {
    const e = this.entries.get(name);
    if (!e) throw new Error(`zip: no member ${name}`);
    const lh = await this.range(e.offset, e.offset + 29);
    const start = e.offset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    const data = e.csize ? await this.range(start, start + e.csize - 1) : Buffer.alloc(0);
    return (e.method === 8 ? inflateRawSync(data) : data).toString('utf8');
  }
}

/* ------------------------------------------------------------------ phase 1: fetch */

/** Experimental evidence codes (GO): direct experiments and high-throughput experiments. */
const GO_EXPERIMENTAL = new Set(['EXP', 'IDA', 'IPI', 'IMP', 'IGI', 'IEP', 'HTP', 'HDA', 'HMP', 'HGI', 'HEP']);

/** GO biological process with experimental evidence only, from PLAZA (primary annotations, not propagated, not
 * transferred from orthologs), for the genes of the network. Writes raw/aba_core/go_experimental.tsv. */
async function fetchGo(): Promise<void> {
  const genes = new Set(readTsv(`${RAW}/orthogroups.tsv`).map((r) => r.gene));
  const obo = readFileSync(await cached('http://purl.obolibrary.org/obo/go/go-basic.obo', `${CACHE}/go/go-basic.obo`), 'utf8');
  const namespace = new Map<string, string>();
  let cur = '';
  for (const l of obo.split('\n')) {
    if (l.startsWith('id: GO:')) cur = l.slice(4).trim();
    else if (l.startsWith('namespace:') && cur) namespace.set(cur, l.slice(10).trim());
  }
  const version = obo.match(/^data-version: (.*)$/m)?.[1] ?? 'unknown';
  const rows: Record<string, string>[] = [];
  for (const s of SP) {
    const file = await cached(`${PLAZA}/GO/go.${s.plaza}.csv.gz`, `${CACHE}/plaza_monocots_05/go.${s.plaza}.csv.gz`);
    const rl = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
    for await (const l of rl) {
      if (l.startsWith('#')) continue;
      const p = l.split('\t');
      if (!genes.has(p[0]) || p[4] !== 'primary' || !GO_EXPERIMENTAL.has(p[3]) || p[8] !== '0') continue;
      if (namespace.get(p[2]) !== 'biological_process') continue;
      rows.push({ gene: p[0], go: p[2], evidence: p[3], term: p[7] });
    }
  }
  rows.sort((a, b) => (a.gene + a.go + a.evidence < b.gene + b.go + b.evidence ? -1 : 1));
  writeTsv(`${RAW}/go_experimental.tsv`, ['gene', 'go', 'evidence', 'term'], rows);
  const src = JSON.parse(readFileSync(`${RAW}/sources.json`, 'utf8'));
  src.go = `PLAZA 5.0 Monocots GO (primary, not propagated), biological process with evidence ${[...GO_EXPERIMENTAL].join(', ')}; GO ${version}`;
  writeFileSync(`${RAW}/sources.json`, JSON.stringify(src, null, 2) + '\n');
  console.log(`GO: ${rows.length} experimental biological-process annotations for ${new Set(rows.map((r) => r.gene)).size} genes`);
}

/** ABA expression for aba_core: Arabidopsis from Expression Atlas, rice from GEO (log2 ABA/mock per array). */
async function fetchExpression(genes: Array<{ og: string; sp: string; g: string }>): Promise<void> {
  const atlas = await cached(`https://ftp.ebi.ac.uk/pub/databases/microarray/data/atlas/experiments/${ATLAS.accession}/${ATLAS.accession}-analytics.tsv`, `${CACHE}/${ATLAS.accession}-analytics.tsv`);
  const [ah, ...ar] = readFileSync(atlas, 'utf8').split('\n').filter(Boolean);
  const acols = ah.split('\t');
  const keepCols = ['Gene ID', `${ATLAS.contrast}.p-value`, `${ATLAS.contrast}.log2foldchange`];
  const aidx = keepCols.map((c) => acols.indexOf(c));
  const athGenes = new Set(genes.filter((x) => x.sp === 'ath').map((x) => x.g.toUpperCase()));
  writeFileSync(`${RAW}/expression_${ATLAS.accession}.tsv`, [keepCols.join('\t'), ...ar.map((r) => r.split('\t')).filter((r) => athGenes.has(r[0].toUpperCase())).map((r) => aidx.map((i) => r[i]).join('\t'))].join('\n') + '\n');

  const sm = gzLines(await cached(`https://ftp.ncbi.nlm.nih.gov/geo/series/GSE39nnn/${RICE.accession}/matrix/${RICE.accession}_series_matrix.txt.gz`, `${CACHE}/geo/${RICE.accession}_series_matrix.txt.gz`));
  const titles = sm.find((l) => l.startsWith('!Sample_title'))!.split('\t').slice(1).map((t) => t.replace(/"/g, ''));
  const plat = await cached(`https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GPL6864&targ=self&view=data&form=text`, `${CACHE}/geo/GPL6864_table.txt`);
  const probeGene = new Map<string, string>();
  for (const l of readFileSync(plat, 'utf8').split('\n')) {
    const p = l.split('\t');
    if (p.length > 9 && /^Os\d\dg\d{7}/.test(p[8])) probeGene.set(p[0], p[8].split('|')[0]);
  }
  const osaGenes = new Set(genes.filter((x) => x.sp === 'osa').map((x) => x.g));
  const cols = titles.map((t, i) => ({ t, i })).filter(({ t }) => RICE.conditions.some((c) => c.title.test(t)));
  const begin = sm.indexOf('!series_matrix_table_begin');
  const rows: Record<string, string>[] = [];
  for (const l of sm.slice(begin + 2)) {
    if (l.startsWith('!series_matrix_table_end')) break;
    const p = l.split('\t').map((v) => v.replace(/"/g, ''));
    const g = probeGene.get(p[0]);
    if (!g || !osaGenes.has(g)) continue;
    rows.push(Object.fromEntries([['probe', p[0]], ['gene', g], ...cols.map(({ t, i }) => [t, p[i + 1]])]));
  }
  writeTsv(`${RAW}/expression_${RICE.accession}.tsv`, ['probe', 'gene', ...cols.map((c) => c.t)], rows);

}

async function fetchAll(): Promise<void> {
  mkdirSync(RAW, { recursive: true });
  const pz = `${CACHE}/plaza_monocots_05`;
  const seeds = readTsv(SEEDS);

  // PLAZA orthogroups and identifiers
  const ortho = gzLines(await cached(`${PLAZA}/GeneFamilies/genefamily_data.ORTHOFAM.csv.gz`, `${pz}/genefamily_data.ORTHOFAM.csv.gz`));
  const plazaSp = new Set<string>(SP.map((s) => s.plaza));
  const famOf = new Map<string, string>();
  const members = new Map<string, Array<[string, string]>>();
  for (const l of ortho) {
    if (!l || l.startsWith('#')) continue;
    const [f, sp, g] = l.split('\t');
    if (!plazaSp.has(sp)) continue;
    (members.get(f) ?? members.set(f, []).get(f)!).push([sp, g]);
    if (sp === 'ath') famOf.set(g.toUpperCase(), f);
  }
  const fams = new Map<string, string[]>(); // orthogroup -> seed symbols
  const missing: string[] = [];
  for (const s of seeds) {
    const f = famOf.get(s.agi.toUpperCase());
    if (!f) missing.push(s.symbol);
    else (fams.get(f) ?? fams.set(f, []).get(f)!).push(s.symbol);
  }
  const kept: string[] = [];
  const dropped: Array<{ orthogroup: string; seeds: string; members: number }> = [];
  for (const [f, sy] of fams) {
    const n = members.get(f)!.length;
    if (n > MAX_MEMBERS) dropped.push({ orthogroup: f, seeds: sy.join('/'), members: n });
    else kept.push(f);
  }
  const genes = kept.flatMap((f) => members.get(f)!.map(([sp, g]) => ({ og: f, sp, g })));
  writeTsv(`${RAW}/orthogroups.tsv`, ['orthogroup', 'species', 'gene', 'seeds'], genes.map((x) => ({ orthogroup: x.og, species: x.sp, gene: x.g, seeds: fams.get(x.og)!.join('/') })));
  const wanted = new Set(genes.map((x) => x.g));
  const idRows: Record<string, string>[] = [];
  for (const s of SP) {
    for (const l of gzLines(await cached(`${PLAZA}/IdConversion/id_conversion.${s.plaza}.csv.gz`, `${pz}/id_conversion.${s.plaza}.csv.gz`))) {
      if (!l || l.startsWith('#')) continue;
      const [g, type, id] = l.split('\t');
      if (wanted.has(g) && id) idRows.push({ gene: g, id_type: type, id });
    }
  }
  writeTsv(`${RAW}/plaza_ids.tsv`, ['gene', 'id_type', 'id'], idRows);
  console.log(`PLAZA: ${kept.length} orthogroups kept, ${dropped.length} dropped, ${genes.length} genes`);

  // protein sequences (PLAZA representative transcript) and the DeepLoc 2.1 input
  const seqs: Array<[string, string]> = [];
  for (const s of SP) {
    const fa = gzLines(await cached(`${PLAZA}/Fasta/proteome.selected_transcript.${s.plaza}.fasta.gz`, `${pz}/proteome.selected_transcript.${s.plaza}.fasta.gz`));
    let gene = '';
    const buf = new Map<string, string>();
    for (const l of fa) {
      if (l.startsWith('>')) gene = l.split('|')[1]?.trim() ?? '';
      else if (wanted.has(gene)) buf.set(gene, (buf.get(gene) ?? '') + l.trim());
    }
    for (const x of genes.filter((y) => y.sp === s.plaza)) {
      const seq = buf.get(x.g)?.replace(/\*$/, '');
      if (seq) seqs.push([x.g, seq]);
    }
  }
  seqs.sort(([a], [b]) => (a < b ? -1 : 1));
  writeFileSync(`${RAW}/proteins.fasta`, seqs.map(([id, seq]) => `>${id}\n${seq.replace(/(.{60})/g, '$1\n').replace(/\n$/, '')}\n`).join(''));
  console.log(`proteins.fasta: ${seqs.length} of ${genes.length} genes have a sequence (input for DeepLoc 2.1)`);
  if (process.argv.includes('--fasta-only')) return;

  // candidate identifiers per gene (PLAZA id, UniProt, MSU, transcript/protein stems, maize v4)
  const cand = new Map<string, Set<string>>();
  for (const g of wanted) cand.set(g, new Set([g.toUpperCase()]));
  for (const r of idRows) {
    const c = cand.get(r.gene)!;
    c.add(r.id.toUpperCase());
    if (r.id_type === 'MSU-ID') c.add(r.id.split('.')[0].toUpperCase());
    if (r.id_type === 'tid' || r.id_type === 'pid') c.add(r.id.split('_')[0].toUpperCase());
  }

  // STRING 12.5: identifiers and the full-network file restricted to the gene set
  const st = `${CACHE}/string_v12.5`;
  const stringOf = new Map<string, string>();
  const ambiguous: string[] = [];
  for (const s of SP) {
    const alias = new Map<string, string>();
    for (const f of ['protein.info', 'protein.aliases']) {
      const lines = gzLines(await cached(`${STRING_DL}/${f}.${STRING_V}/${s.taxid}.${f}.${STRING_V}.txt.gz`, `${st}/${s.taxid}.${f}.${STRING_V}.txt.gz`));
      for (const l of lines.slice(1)) {
        if (!l) continue;
        const [sid, a] = l.split('\t');
        if (f === 'protein.info') alias.set(plainId(sid).toUpperCase(), sid);
        else if (!alias.has(a.toUpperCase())) alias.set(a.toUpperCase(), sid);
      }
    }
    for (const x of genes.filter((y) => y.sp === s.plaza)) {
      const hits = [...new Set([...cand.get(x.g)!].map((c) => alias.get(c)).filter((v): v is string => !!v))].sort();
      if (hits.length > 1) ambiguous.push(x.g);
      if (hits.length) stringOf.set(x.g, hits[0]);
    }
  }
  writeTsv(`${RAW}/string_ids.tsv`, ['gene', 'string_id'], [...stringOf].map(([gene, string_id]) => ({ gene, string_id })));
  const geneOfString = new Map([...stringOf].map(([g, s]) => [s, g]));
  const links: Record<string, string>[] = [];
  let header: string[] = [];
  // the slow step (streams ~0.8 GB): skipped when its output exists, unless --refresh-string
  const skipString = existsSync(`${RAW}/string_links.tsv`) && !process.argv.includes('--refresh-string');
  for (const s of skipString ? [] : SP) {
    const file = await cached(`${STRING_DL}/protein.links.full.${STRING_V}/${s.taxid}.protein.links.full.${STRING_V}.txt.gz`, `${st}/${s.taxid}.protein.links.full.${STRING_V}.txt.gz`);
    // several GB uncompressed for rice: stream it
    const rl = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
    let first = true;
    for await (const l of rl) {
      if (first) {
        header = l.split(' ');
        first = false;
        continue;
      }
      const sp1 = l.indexOf(' ');
      const a = geneOfString.get(l.slice(0, sp1));
      if (!a) continue;
      const p = l.split(' ');
      const b = geneOfString.get(p[1]);
      if (!b || a >= b) continue; // each pair is listed in both directions
      links.push(Object.fromEntries([['gene_a', a], ['gene_b', b], ...header.slice(2).map((h, j) => [h, p[j + 2]])]));
    }
    console.log(`STRING ${s.id}: ${links.length} pairs so far`);
  }
  if (!skipString) writeTsv(`${RAW}/string_links.tsv`, ['gene_a', 'gene_b', ...header.slice(2)], links);

  // ATTED-II v13 union co-expression, only the per-gene files of the gene set
  const attedIds: Record<string, string>[] = [];
  const coex: Record<string, string>[] = [];
  for (const s of SP) {
    const xf = await cached(`${ATTED_XREF}/${s.xref}/id/${s.xref}_gene_xref.tsv.zip`, `${CACHE}/atted_v13/${s.xref}_gene_xref.tsv.zip`);
    const xz = unzipFirst(readFileSync(xf)).split('\n').slice(1);
    const byKey = new Map<string, string>();
    for (const l of xz) {
      const p = l.split('\t');
      if (p.length < 2) continue;
      let key = p[1].toUpperCase().replace('ZEAMMB73_', '');
      if (key.startsWith('OSNPB_') && key.length === 15) key = `OS${key.slice(6, 8)}G${key.slice(8)}`; // RAP-DB
      if (!byKey.has(key)) byKey.set(key, p[0]);
    }
    const entrezOf = new Map<string, string>();
    for (const x of genes.filter((y) => y.sp === s.plaza)) {
      const hit = [...cand.get(x.g)!].map((c) => byKey.get(c)).find(Boolean);
      if (hit) entrezOf.set(x.g, hit);
    }
    for (const [gene, entrez] of entrezOf) attedIds.push({ gene, entrez });
    const geneOfEntrez = new Map([...entrezOf].map(([g, e]) => [e, g]));
    const zip = new RemoteZip(ATTED_ZENODO + s.atted);
    await zip.open();
    let n = 0;
    for (const [g, e] of entrezOf) {
      if (!zip.has(e)) continue;
      for (const line of (await zip.read(e)).split('\n')) {
        const [partner, z] = line.split('\t');
        const h = geneOfEntrez.get(partner);
        if (h && g < h) coex.push({ species: s.id, gene_a: g, gene_b: h, z });
      }
      if (++n % 25 === 0) console.log(`  ATTED ${s.id}: ${n}/${entrezOf.size}`);
      await new Promise((res) => setTimeout(res, 300));
    }
    console.log(`ATTED ${s.id}: ${entrezOf.size} genes mapped`);
  }
  writeTsv(`${RAW}/atted_ids.tsv`, ['gene', 'entrez'], attedIds);
  writeTsv(`${RAW}/atted_coex.tsv`, ['species', 'gene_a', 'gene_b', 'z'], coex);

  // UniProt (labels, curated location, GO cellular component)
  const accs = [...new Set([...stringOf.values()].map(plainId))].sort();
  const up = await uniprotByAccession(accs);
  writeFileSync(`${RAW}/uniprot.tsv`, ['Entry\tReviewed\tGene Names\tProtein names\tOrganism (ID)\tSubcellular location [CC]\tGene Ontology (cellular component)\tEnsemblPlants\tSTRING\tGene Ontology IDs', ...up].join('\n') + '\n');

  // expression: Arabidopsis (Atlas), rice (GEO, log2 ABA/mock per array); aba_core only
  if (CFG.expression) await fetchExpression(genes);
  const sources = {
    dataset: NAME,
    fetched: new Date().toISOString().slice(0, 10),
    plaza: `PLAZA 5.0 Monocots (${PLAZA}), OrthoFinder orthogroups (ORTHOFAM)`,
    seedsWithoutOrthogroup: missing,
    droppedOrthogroups: dropped,
    stringVersion: '12.5 (protein.links.full)',
    ambiguousStringIds: ambiguous.length,
    atted: 'ATTED-II v13.0 union co-expression, Zenodo 10.5281/zenodo.18688599 (CC BY 4.0)',
    expression: !CFG.expression ? [] : [
      { accession: ATLAS.accession, species: 'Ath', contrast: ATLAS.contrast, condition: ATLAS.condition, description: '100 µM ABA vs none, wild type (Expression Atlas differential analytics)' },
      { accession: RICE.accession, species: 'Osa', conditions: RICE.conditions.map((c) => c.condition), description: '50 µM ABA vs mock (0.1 % ethanol) at the same time point, co-hybridised two-colour Agilent arrays, log2 ratio; root n = 3, shoot n = 2' },
    ],
  };
  writeFileSync(`${RAW}/sources.json`, JSON.stringify(sources, null, 2) + '\n');
  await fetchGo();
}

function unzipFirst(buf: Buffer): string {
  const nlen = buf.readUInt16LE(26);
  const xlen = buf.readUInt16LE(28);
  const csize = buf.readUInt32LE(18);
  const method = buf.readUInt16LE(8);
  const data = buf.subarray(30 + nlen + xlen, 30 + nlen + xlen + csize);
  return (method === 8 ? inflateRawSync(data) : data).toString('utf8');
}

/* ------------------------------------------------------------------ phase 2: assemble */

/** Compartments of the existing datasets plus the DeepLoc classes they lack. */
const ALL_COMPARTMENTS = [
  ...COMPARTMENTS,
  { id: 'extracellular', label: 'Extracellular', color: '#9c755f' },
  { id: 'vacuole', label: 'Vacuole', color: '#ff9da7' },
  { id: 'golgi', label: 'Golgi', color: '#bab0ac' },
];
const DEEPLOC_CLASSES: Record<string, string> = {
  Cytoplasm: 'cytosol',
  Nucleus: 'nucleus',
  Extracellular: 'extracellular',
  'Cell membrane': 'plasma_membrane',
  Mitochondrion: 'mitochondrion',
  Plastid: 'chloroplast',
  'Endoplasmic reticulum': 'er',
  'Lysosome/Vacuole': 'vacuole',
  'Golgi apparatus': 'golgi',
  Peroxisome: 'peroxisome',
};

/** DeepLoc 2.1 web-server CSV (short output): predicted labels with their probabilities, membrane type, signals. */
function readDeepLoc(): Map<string, { comps: Array<{ id: string; p: number }>; membrane: string; signals: string[] }> {
  const out = new Map<string, { comps: Array<{ id: string; p: number }>; membrane: string; signals: string[] }>();
  const file = `${RAW}/deeploc.csv`;
  if (!existsSync(file)) return out;
  const parse = (line: string) => line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((f) => f.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
  const [head, ...rows] = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const cols = parse(head);
  for (const r of rows) {
    const v = parse(r);
    const get = (c: string) => v[cols.indexOf(c)] ?? '';
    const labels = get('Localizations').split('|').map((x) => x.trim()).filter(Boolean);
    const comps = labels
      .filter((l) => DEEPLOC_CLASSES[l])
      .map((l) => ({ id: DEEPLOC_CLASSES[l], p: Number(Number(get(l)).toFixed(4)) }))
      .sort((a, b) => b.p - a.p);
    out.set(get('Protein_ID'), { comps, membrane: get('Membrane types'), signals: get('Signals').split('|').map((x) => x.trim()).filter(Boolean) });
  }
  return out;
}

/** Regularised incomplete beta I_x(a, b) (continued fraction, Numerical Recipes). */
function betai(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbeta = lgamma(a + b) - lgamma(a) - lgamma(b);
  const front = Math.exp(Math.log(x) * a + Math.log(1 - x) * b + lbeta);
  const cf = (aa: number, bb: number, xx: number) => {
    let c = 1;
    let d = 1 - ((aa + bb) * xx) / (aa + 1);
    d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d);
    let h = d;
    for (let m = 1; m <= 200; m++) {
      const m2 = 2 * m;
      let num = (m * (bb - m) * xx) / ((aa + m2 - 1) * (aa + m2));
      d = 1 + num * d;
      c = 1 + num / c;
      d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d);
      h *= d * c;
      num = (-(aa + m) * (aa + bb + m) * xx) / ((aa + m2) * (aa + m2 + 1));
      d = 1 + num * d;
      c = 1 + num / c;
      d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d);
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-12) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (front * cf(a, b, x)) / a : 1 - (front * cf(b, a, 1 - x)) / b;
}
function lgamma(z: number): number {
  const g = [76.18009172947146, -86.5053203294168, 24.01409824083091, -1.231739572450155, 0.00120865097386618, -0.000005395239384953];
  let y = z;
  const t = z + 5.5 - (z + 0.5) * Math.log(z + 5.5);
  let s = 1.000000000190015;
  for (const c of g) s += c / ++y;
  return -t + Math.log((Math.sqrt(2 * Math.PI) * s) / z);
}
/** Two-sided p of a one-sample t-test of mean = 0. */
function tTestZero(xs: number[]): { mean: number; p: number | null } {
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, p: null };
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  if (sd === 0) return { mean, p: null };
  const t = mean / (sd / Math.sqrt(n));
  const df = n - 1;
  return { mean, p: betai(df / 2, 0.5, df / (df + t * t)) };
}

const ID_LIKE = /^(AT[1-5CM]G\d{5}|OS\d\dG\d{7}|LOC_OS|OSJNB|OSNPB|P0|B1|ZM\d{5}|GRMZM|ZEAMMB73|[A-Z0-9]{2,}_[A-Z0-9]+|[A-Z]\d{2}[A-Z0-9]\d{2,}|T\d+[A-Z]\d+)/i;

function assemble(): void {
  const seeds = readTsv(SEEDS);
  const roleOf = new Map(seeds.map((s) => [s.symbol, s.role]));
  const seedOfAgi = new Map(seeds.map((s) => [s.agi.toUpperCase(), s.symbol]));
  const og = readTsv(`${RAW}/orthogroups.tsv`);
  const sources = JSON.parse(readFileSync(`${RAW}/sources.json`, 'utf8'));
  const spOf = Object.fromEntries(SP.map((s) => [s.plaza, s.id]));
  const stringOf = new Map(readTsv(`${RAW}/string_ids.tsv`).map((r) => [r.gene, r.string_id]));
  const up = new Map(readTsv(`${RAW}/uniprot.tsv`).map((r) => [r.Entry, r]));
  const goOf = new Map<string, string[]>();
  if (existsSync(`${RAW}/go_experimental.tsv`))
    for (const r of readTsv(`${RAW}/go_experimental.tsv`)) {
      const list = goOf.get(r.gene) ?? goOf.set(r.gene, []).get(r.gene)!;
      if (!list.includes(r.term)) list.push(r.term);
    }

  // nodes
  const loc: Record<string, number> = { curated: 0, go: 0, none: 0 };
  const deeploc = readDeepLoc();
  const agree = { both: 0, overlap: 0 };
  const nodes: NodeInput[] = og.map((r) => {
    const sid = stringOf.get(r.gene);
    const u = sid ? up.get(plainId(sid)) : undefined;
    const own = u ? ownCompartments(u) : { comps: [] as string[], src: 'none' as const };
    loc[own.src]++;
    const pred = deeploc.get(r.gene);
    if (pred && own.comps.length) {
      agree.both++;
      if (pred.comps.some((c) => own.comps.includes(c.id))) agree.overlap++;
    }
    const seed = seedOfAgi.get(r.gene.toUpperCase());
    const name = (u?.['Gene Names'] ?? '').split(' ').find((t) => t && !ID_LIKE.test(t));
    const label = seed ?? name ?? r.gene;
    const annotations: Record<string, string | string[]> = {
      role: roleOf.get(r.seeds.split('/')[0]) ?? 'unknown',
      orthogroup: r.orthogroup,
      localisation_source: own.src,
      ...(own.comps.length ? { loc_experimental: own.comps } : {}),
      ...(pred ? { loc_predicted: pred.comps.map((c) => c.id), membrane_type: pred.membrane } : {}),
      ...(pred?.signals.length ? { sorting_signal: pred.signals } : {}),
    };
    if (seed) annotations.seed = 'yes';
    if (u) annotations.uniprot = u.Entry;
    const go = goOf.get(r.gene);
    if (go?.length) annotations.go_bp_exp = go;
    // compartments (pies, territories, anchors): DeepLoc 2.1 for every protein, the same method in every species
    // without a DeepLoc prediction (not yet run for this dataset) the annotated localisation is used instead
    const compartments = pred ? pred.comps.map((c) => ({ id: c.id, score: c.p })) : own.comps.length ? own.comps : undefined;
    annotations.compartment_source = pred ? 'deeploc' : own.comps.length ? 'annotated' : 'none';
    return { id: r.gene, label, species: spOf[r.species], ...(compartments?.length ? { compartments } : {}), annotations };
  });
  nodes.sort((a, b) => (a.id < b.id ? -1 : 1));
  const ids = new Set(nodes.map((n) => n.id));

  // orthogroups: one per PLAZA orthogroup, labelled by its seeds
  const byOg = new Map<string, { seeds: string; members: string[] }>();
  for (const r of og) (byOg.get(r.orthogroup) ?? byOg.set(r.orthogroup, { seeds: r.seeds, members: [] }).get(r.orthogroup)!).members.push(r.gene);
  const orthogroups: OrthogroupInput[] = [...byOg].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, v]) => {
    const sy = v.seeds.split('/');
    return { id, label: sy.slice(0, 3).join('/') + (sy.length > 3 ? '…' : ''), members: [...v.members].sort() };
  });

  // edges, two layers
  const edges: EdgeInput[] = [];
  const perLayer: Record<string, Record<string, number>> = { coexpression: {}, string: {} };
  const spOfGene = new Map(nodes.map((n) => [n.id, n.species!]));
  for (const r of readTsv(`${RAW}/atted_coex.tsv`)) {
    const z = Number(r.z);
    if (!(z >= COEX_Z) || !ids.has(r.gene_a) || !ids.has(r.gene_b)) continue;
    edges.push({ source: r.gene_a, target: r.gene_b, weight: z, layer: 'coexpression', scores: { z }, evidence: 'ATTED-II v13 co-expression' });
    perLayer.coexpression[r.species] = (perLayer.coexpression[r.species] ?? 0) + 1;
  }
  for (const r of readTsv(`${RAW}/string_links.tsv`)) {
    const exp = Number(r.experiments);
    const db = Number(r.database);
    if (Math.max(exp, db) < STRING_DIRECT || !ids.has(r.gene_a) || !ids.has(r.gene_b)) continue;
    const scores = { experiments: exp, database: db, coexpression: Number(r.coexpression), textmining: Number(r.textmining), combined: Number(r.combined_score) };
    const evidence = [exp >= STRING_DIRECT ? 'STRING experiments (direct)' : '', db >= STRING_DIRECT ? 'STRING database (direct)' : ''].filter(Boolean);
    edges.push({ source: r.gene_a, target: r.gene_b, weight: Number(r.combined_score) / 1000, layer: 'string', scores, evidence });
    const sp = spOfGene.get(r.gene_a)!;
    perLayer.string[sp] = (perLayer.string[sp] ?? 0) + 1;
  }
  edges.sort((a, b) => (a.layer! + a.source + a.target < b.layer! + b.source + b.target ? -1 : 1));

  // expression (aba_core only)
  const values: Record<string, Record<string, number | null>> = {};
  const pValues: Record<string, Record<string, number | null>> = {};
  const set = (g: string, c: string, v: number | null, p: number | null) => {
    (values[g] ??= {})[c] = v;
    (pValues[g] ??= {})[c] = p;
  };
  if (CFG.expression) {
  const atlasRows = new Map(readTsv(`${RAW}/expression_${ATLAS.accession}.tsv`).map((r) => [r['Gene ID'].toUpperCase(), r]));
  for (const n of nodes.filter((x) => x.species === 'Ath')) {
    const r = atlasRows.get(n.id.toUpperCase());
    const v = r ? Number(r[`${ATLAS.contrast}.log2foldchange`]) : NaN;
    const p = r ? Number(r[`${ATLAS.contrast}.p-value`]) : NaN;
    set(n.id, ATLAS.condition, Number.isFinite(v) ? v : null, Number.isFinite(p) ? p : null);
  }
  const rice = readTsv(`${RAW}/expression_${RICE.accession}.tsv`);
  for (const c of RICE.conditions) {
    const cols = Object.keys(rice[0] ?? {}).filter((k) => c.title.test(k));
    const byGene = new Map<string, number[][]>();
    for (const r of rice) (byGene.get(r.gene) ?? byGene.set(r.gene, []).get(r.gene)!).push(cols.map((k) => Number(r[k])));
    for (const n of nodes.filter((x) => x.species === 'Osa')) {
      const probes = byGene.get(n.id);
      if (!probes) {
        set(n.id, c.condition, null, null);
        continue;
      }
      // average the probes of a gene within each array, then test the replicate log2 ratios against 0
      const perArray = cols.map((_, j) => probes.reduce((a, pr) => a + pr[j], 0) / probes.length).filter(Number.isFinite);
      const { mean, p } = tTestZero(perArray);
      set(n.id, c.condition, Number.isFinite(mean) ? Number(mean.toFixed(4)) : null, p === null ? null : Number(p.toPrecision(4)));
    }
  }
  }
  const conditions = CFG.expression ? [ATLAS.condition, ...RICE.conditions.map((c) => c.condition)] : [];

  // compartments are DeepLoc { id, score } objects or annotated id strings; list the ones in use with labels and colours
  const used = new Set(
    nodes.flatMap((n) => (n.compartments ?? []).map((c) => (typeof c === 'string' ? c : c.id))),
  );
  const data: NetworkData = {
    compartments: ALL_COMPARTMENTS.filter((c) => used.has(c.id)),
    species: SP.map(({ id, label, color }) => ({ id, label, color })),
    orthogroups,
    nodes,
    edges,
    ...(conditions.length ? { expression: { metric: 'log2fc' as const, conditions, values, pValues } } : {}),
  };
  writeFileSync(`${ROOT}/${NAME}.json`, JSON.stringify(data, null, 1) + '\n');

  const perSpecies = Object.fromEntries(SP.map((s) => [s.id, nodes.filter((n) => n.species === s.id).length]));
  const manifest = {
    title: CFG.title,
    ...sources,
    config: { maxOrthogroupMembers: MAX_MEMBERS, coexpressionMinZ: COEX_Z, stringDirectMin: STRING_DIRECT },
    counts: {
      nodes: nodes.length,
      perSpecies,
      edges: edges.length,
      edgesPerSpecies: Object.fromEntries(SP.map((s) => [s.id, edges.filter((e) => spOfGene.get(e.source) === s.id).length])),
      edgesPerLayer: perLayer,
      orthogroups: orthogroups.length,
      conditions: conditions.length,
      withoutCompartment: nodes.filter((n) => !n.compartments).length,
      multiLocalised: nodes.filter((n) => ((n.compartments as string[] | undefined)?.length ?? 0) > 1).length,
      withStringId: nodes.filter((n) => stringOf.has(n.id)).length,
      withAttedId: readTsv(`${RAW}/atted_ids.tsv`).length,
      withExperimentalGoBp: Object.fromEntries(SP.map((x) => [x.id, nodes.filter((n) => n.species === x.id && n.annotations?.go_bp_exp).length])),
    },
    localisationSource: loc,
    deeploc: {
      predicted: deeploc.size,
      withExperimentalAndPredicted: agree.both,
      experimentalOverlapsPrediction: agree.overlap,
      note: 'DeepLoc 2.1 web server (Accurate, ProtT5), short output; predicted labels are the compartments, their probabilities the shares',
    },
    orthogroupMembers: orthogroups.map((o) => ({ id: o.id, label: o.label, ...Object.fromEntries(SP.map((s) => [s.id, o.members.filter((m) => spOfGene.get(m) === s.id).length])) })),
    method: {
      geneSet: `Seeds datasets/seeds/${CFG.seeds} mapped to PLAZA 5.0 Monocots OrthoFinder orthogroups; all Ath, Osa and Zma members kept; orthogroups with more than ${MAX_MEMBERS} members dropped (see droppedOrthogroups). No members are added through interactions.`,
      roles: 'annotations.role is the role of the seed that brought the orthogroup in, so it comes from gene families, not from compartments or edges',
      coexpression: `layer "coexpression": ATTED-II v13 union co-expression z >= ${COEX_Z}, computed in each species from its own expression data`,
      string: `layer "string": STRING 12.5 direct experiments or database subscore >= ${STRING_DIRECT} (transferred evidence ignored)`,
      localisation: 'compartments = DeepLoc 2.1 predicted labels weighted by their probability (same method in every species); annotations.loc_experimental = UniProt curated subcellular location, else GO cellular component (localisation_source), never inherited from orthologs',
      expression: CFG.expression ? 'Ath: Expression Atlas log2 fold change and p-value; Osa: mean log2(ABA/mock) of the replicate arrays (probes averaged per array) with a one-sample t-test' : 'none',
    },
  };
  writeFileSync(`${ROOT}/${NAME}.manifest.json`, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`${NAME}: ${nodes.length} nodes ${JSON.stringify(perSpecies)}, ${edges.length} edges ${JSON.stringify(perLayer)}, ${orthogroups.length} orthogroups, localisation ${JSON.stringify(loc)}`);
}

if (process.argv.includes('--go-only')) await fetchGo();
else if (!process.argv.includes('--assemble-only')) await fetchAll();
if (!process.argv.includes('--fasta-only')) assemble();
