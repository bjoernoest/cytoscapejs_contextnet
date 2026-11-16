/** Dataset definitions for the real-data case studies. See datasets/README.md. */

export interface SpeciesCfg {
  id: string;
  label: string;
  color: string;
  taxid: number;
  /** UniProt reference proteome. */
  proteome: string;
}

export const SPECIES: SpeciesCfg[] = [
  { id: 'Ath', label: 'A. thaliana', color: '#2b8a3e', taxid: 3702, proteome: 'UP000006548' },
  { id: 'Osa', label: 'O. sativa', color: '#e8590c', taxid: 39947, proteome: 'UP000059680' },
  { id: 'Zma', label: 'Z. mays', color: '#1971c2', taxid: 4577, proteome: 'UP000007305' },
];

export interface ExpressionSpec {
  /** Expression Atlas experiment accession (differential, from the Atlas FTP analytics file). */
  accession: string;
  species: string;
  /** Atlas contrast id -> condition name used in the network. */
  contrasts: { id: string; condition: string }[];
}

export interface DatasetCfg {
  name: string;
  title: string;
  /** Minimum STRING combined score (0-1) per species, applied when assembling (raw files hold everything >= 0.3). STRING's Arabidopsis network is far denser than rice or maize. */
  minStringScore: Record<string, number>;
  /** Max co-orthologs kept per seed and monocot species. */
  maxPerSpecies: number;
  /** GO biological-process terms exposed as the `process` annotation (direct UniProt GO annotation, independent per species). */
  processTerms?: Record<string, string>;
  expression?: ExpressionSpec[];
}

export const DATASETS: Record<string, DatasetCfg> = {
  photorespiration: {
    name: 'photorespiration',
    title: 'Photorespiration (glycolate pathway) in A. thaliana, rice and maize',
    minStringScore: { Ath: 0.95, Osa: 0.7, Zma: 0.3 },
    maxPerSpecies: 1,
  },
  aba_drought: {
    name: 'aba_drought',
    title: 'ABA signalling and drought response in A. thaliana, rice and maize',
    minStringScore: { Ath: 0.95, Osa: 0.7, Zma: 0.3 },
    maxPerSpecies: 1,
    processTerms: {
      'GO:0009737': 'response to abscisic acid',
      'GO:0009738': 'abscisic acid-activated signalling',
      'GO:0009414': 'response to water deprivation',
      'GO:0009651': 'response to salt stress',
      'GO:0010118': 'stomatal movement',
      'GO:0009688': 'abscisic acid biosynthesis',
    },
    expression: [
      {
        accession: 'E-GEOD-114379',
        species: 'Ath',
        contrasts: [
          { id: 'g6_g2', condition: 'ABA_100uM' },
          { id: 'g6_g4', condition: 'mannitol_300mM' },
        ],
      },
      {
        accession: 'E-MTAB-4325',
        species: 'Zma',
        contrasts: [
          { id: 'g2_g6', condition: 'drought_6h' },
          { id: 'g1_g5', condition: 'drought_24h' },
        ],
      },
      {
        accession: 'E-MTAB-1625',
        species: 'Osa',
        contrasts: [
          { id: 'g1_g4', condition: 'NaCl_1h' },
          { id: 'g3_g6', condition: 'NaCl_24h' },
        ],
      },
    ],
  },
};
