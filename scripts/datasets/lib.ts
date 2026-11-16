/** Shared helpers of the dataset builders. */
import { readFileSync, writeFileSync } from 'node:fs';

export const ROOT = 'datasets';
export const CACHE = `${ROOT}/.cache`;
export const UA = 'cytoscape-contextnet-dataset-builder';
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------- small utilities ---------- */

export async function http(url: string, init?: RequestInit, tries = 4): Promise<Response> {
  let err: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...init, headers: { 'user-agent': UA, ...(init?.headers ?? {}) } });
      if (r.ok) return r;
      err = new Error(`${r.status} ${url}`);
    } catch (e) {
      err = e;
    }
    await sleep(1500 * (i + 1));
  }
  throw err;
}
export const text = async (url: string, init?: RequestInit) => (await http(url, init)).text();

export function readTsv(file: string): Record<string, string>[] {
  const [head, ...rows] = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const cols = head.split('\t');
  return rows.map((r) => Object.fromEntries(r.split('\t').map((v, i) => [cols[i], v])));
}
export function writeTsv(file: string, cols: string[], rows: Record<string, string | number>[]) {
  writeFileSync(file, [cols.join('\t'), ...rows.map((r) => cols.map((c) => r[c] ?? '').join('\t'))].join('\n') + '\n');
}
export function readFasta(file: string): Map<string, string> {
  const out = new Map<string, string>();
  let id = '';
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('>')) {
      id = line.slice(1).split('|')[1] ?? line.slice(1).split(' ')[0];
      out.set(id, '');
    } else if (id) out.set(id, out.get(id)! + line.trim());
  }
  return out;
}
export const writeFasta = (file: string, seqs: [string, string][]) => writeFileSync(file, seqs.map(([i, s]) => `>${i}\n${s}\n`).join(''));
export const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export class UnionFind {
  private p = new Map<string, string>();
  find(x: string): string {
    if (!this.p.has(x)) this.p.set(x, x);
    let r = x;
    while (this.p.get(r) !== r) r = this.p.get(r)!;
    this.p.set(x, r);
    return r;
  }
  union(a: string, b: string) {
    this.p.set(this.find(a), this.find(b));
  }
}


export const UNIPROT_FIELDS = 'accession,reviewed,gene_names,protein_name,organism_id,cc_subcellular_location,go_c,xref_ensemblplants,xref_string,go_id';

export async function uniprotByAccession(accs: string[]): Promise<string[]> {
  const lines: string[] = [];
  for (const part of chunk(accs, 60)) {
    const q = part.map((a) => `accession:${a}`).join(' OR ');
    const t = await text(`https://rest.uniprot.org/uniprotkb/search?format=tsv&size=500&fields=${UNIPROT_FIELDS}&query=${encodeURIComponent(q)}`);
    lines.push(...t.split('\n').slice(1).filter(Boolean));
  }
  return lines;
}


export const COMPARTMENTS = [
  { id: 'nucleus', label: 'Nucleus', color: '#4e79a7' },
  { id: 'cytosol', label: 'Cytosol', color: '#f28e2b' },
  { id: 'chloroplast', label: 'Chloroplast', color: '#59a14f' },
  { id: 'mitochondrion', label: 'Mitochondrion', color: '#e15759' },
  { id: 'peroxisome', label: 'Peroxisome', color: '#b07aa1' },
  { id: 'plasma_membrane', label: 'Plasma membrane', color: '#edc948' },
  { id: 'er', label: 'ER', color: '#76b7b2' },
];

/** First matching rule wins per term, so "mitochondrial nucleoid" counts as mitochondrion only. */
export const RULES: [RegExp, string][] = [
  [/chloroplast|plastid|thylakoid/i, 'chloroplast'],
  [/mitochondri/i, 'mitochondrion'],
  [/peroxisom|glyoxysom/i, 'peroxisome'],
  [/cell membrane|plasma membrane/i, 'plasma_membrane'],
  [/endoplasmic reticulum/i, 'er'],
  [/nucle/i, 'nucleus'],
  [/cytosol|cytoplasm(?!ic vesicle)/i, 'cytosol'],
];
export function parseCompartments(terms: string[]): string[] {
  const out: string[] = [];
  for (const t of terms) {
    const rule = RULES.find(([re]) => re.test(t));
    if (rule && !out.includes(rule[1])) out.push(rule[1]);
  }
  return out;
}


/** Compartments of a UniProt row: curated subcellular location, else GO cellular component, else none. */
export function ownCompartments(u: Record<string, string>): { comps: string[]; src: 'curated' | 'go' | 'none' } {
  const cc = u['Subcellular location [CC]'].replace(/^SUBCELLULAR LOCATION:\s*/, '').replace(/Note=.*$/s, '');
  const ccTerms = cc.replace(/\{[^}]*\}/g, '').split(/[.;]/).map((t) => t.trim()).filter(Boolean);
  const c1 = parseCompartments(ccTerms);
  if (c1.length) return { comps: c1, src: 'curated' };
  const c2 = parseCompartments(u['Gene Ontology (cellular component)'].split(';').map((t) => t.trim()));
  return c2.length ? { comps: c2, src: 'go' } : { comps: [], src: 'none' };
}
