import type { NetworkData } from '../src/types';

/** Deterministic PRNG so the demo network is identical on every load. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COMPARTMENTS = [
  { id: 'nucleus', label: 'Nucleus', color: '#4e79a7' },
  { id: 'cytosol', label: 'Cytosol', color: '#f28e2b' },
  { id: 'chloroplast', label: 'Chloroplast', color: '#59a14f' },
  { id: 'mitochondrion', label: 'Mitochondrion', color: '#e15759' },
  { id: 'peroxisome', label: 'Peroxisome', color: '#b07aa1' },
  { id: 'apoplast', label: 'Apoplast', color: '#9c755f' },
];

/** Typical dual-localisation pairs seen in plants. */
const DUAL: [string, string][] = [
  ['nucleus', 'cytosol'],
  ['chloroplast', 'cytosol'],
  ['mitochondrion', 'cytosol'],
  ['chloroplast', 'mitochondrion'],
  ['peroxisome', 'cytosol'],
  ['chloroplast', 'nucleus'],
  ['apoplast', 'cytosol'],
];

const SPECIES = [
  { id: 'Ath', label: 'A. thaliana', color: '#2b8a3e' },
  { id: 'Osa', label: 'O. sativa', color: '#e8590c' },
  { id: 'Zma', label: 'Z. mays', color: '#1971c2' },
];

const PATHWAYS = ['Calvin cycle', 'Glycolysis', 'ROS scavenging', 'Heat shock response', 'Photorespiration'];
const GO_TERMS = ['GO:0009408 response to heat', 'GO:0009414 response to water deprivation', 'GO:0006979 response to oxidative stress'];

const TRAITS = ['drought tolerance', 'heat tolerance', 'grain size', 'flowering time', 'salt tolerance'];

const CONDITIONS = ['drought_1h', 'drought_24h', 'heat_stress'];

export function makeDemoData(n = 110, seed = 42): NetworkData {
  const rnd = mulberry32(seed);
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rnd() * arr.length)];

  const speciesOf = (i: number) => SPECIES[Math.floor(i / 6) % SPECIES.length];
  const ids = Array.from(
    { length: n },
    (_, i) => `${speciesOf(i).id}${1 + (i % 5)}G${String(10000 + i * 37).slice(-5)}`,
  );
  const home: string[] = [];

  const nodes = ids.map((id, i) => {
    const primary = COMPARTMENTS[i % COMPARTMENTS.length].id;
    home.push(primary);
    const r = rnd();
    let compartments: { id: string; score: number }[];
    if (r < 0.55) {
      compartments = [{ id: primary, score: 1 }];
    } else if (r < 0.9) {
      const pair = DUAL.find((d) => d.includes(primary)) ?? pick(DUAL);
      const other = pair[0] === primary ? pair[1] : pair[0];
      const s = 0.5 + rnd() * 0.4;
      compartments = [
        { id: primary, score: s },
        { id: other, score: 1 - s },
      ];
    } else {
      const picks = [...new Set([primary, pick(COMPARTMENTS).id, pick(COMPARTMENTS).id])];
      compartments = picks.map((c) => ({ id: c, score: 0.3 + rnd() }));
    }
    const annotations: Record<string, string | string[]> = {
      pathway: rnd() < 0.7 ? PATHWAYS[i % PATHWAYS.length] : pick(PATHWAYS),
    };
    // trait links follow the orthogroup layout (same block/offset), so they recur across species
    if (rnd() < 0.7) annotations.trait = TRAITS[(Math.floor(i / 18) * 2 + (i % 6)) % TRAITS.length];
    if (rnd() < 0.6) annotations.go = [...new Set([pick(GO_TERMS), pick(GO_TERMS)])];
    return { id, label: `${id}`, compartments, species: speciesOf(i).id, annotations };
  });

  // Orthogroups: same-compartment proteins of the three species; some also get a paralog.
  const orthogroups: { id: string; members: string[] }[] = [];
  const inGroup = new Set<number>();
  for (let b = 0; b * 18 < n; b++) {
    for (let k = 0; k < 6; k++) {
      const idx = [k, k + 6, k + 12].map((o) => b * 18 + o).filter((i) => i < n);
      if (idx.length < 2 || rnd() < 0.15) continue;
      const para = b * 18 + k + 18;
      if ((b + k) % 4 === 0 && para < n) idx.push(para);
      // The paralog is the slot-k protein of the next block: a protein already claimed as a
      // paralog must not be listed again by that block's own orthogroup (one orthogroup per protein).
      const members = idx.filter((i) => !inGroup.has(i));
      if (members.length < 2) continue;
      members.forEach((i) => inGroup.add(i));
      orthogroups.push({ id: `OG${String(orthogroups.length + 1).padStart(4, '0')}`, members: members.map((i) => ids[i]) });
    }
  }

  // Edges: dense inside a compartment, sparse across.
  const edges: { source: string; target: string; weight: number }[] = [];
  const seen = new Set<string>();
  const add = (a: number, b: number, w: number) => {
    if (a === b) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ source: ids[a], target: ids[b], weight: Number(w.toFixed(2)) });
  };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const same = home[i] === home[j];
      if (rnd() < (same ? 0.09 : 0.012)) add(i, j, 0.35 + rnd() * 0.65);
    }
  }
  // ensure no protein is entirely unconnected
  for (let i = 0; i < n; i++) {
    if (![...seen].some((k) => k.split('|').includes(String(i)))) add(i, (i + 1) % n, 0.4);
  }

  // Expression (log2 fold-change). Modules respond differently per condition.
  const values: Record<string, Record<string, number | null>> = {};
  ids.forEach((id, i) => {
    const mod = i % COMPARTMENTS.length;
    const row: Record<string, number | null> = {};
    CONDITIONS.forEach((c, ci) => {
      if (rnd() < 0.04) {
        row[c] = null; // not measured
        return;
      }
      const responsive = (mod + ci) % 3 === 0 ? 2.2 : 0.5;
      const sign = rnd() < 0.5 ? -1 : 1;
      row[c] = Number((sign * rnd() * responsive * (ci === 1 ? 1.3 : 1)).toFixed(2));
    });
    values[id] = row;
  });

  return {
    compartments: COMPARTMENTS,
    species: SPECIES,
    speciesGroups: [{ id: 'monocots', label: 'Monocots', color: '#c2255c', species: ['Osa', 'Zma'] }],
    orthogroups,
    nodes,
    edges,
    expression: { metric: 'log2fc', conditions: CONDITIONS, values },
  };
}
