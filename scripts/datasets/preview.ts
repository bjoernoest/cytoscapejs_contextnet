/** Exports layout geometry of each dataset for datasets/preview.py. Run: npx tsx scripts/datasets/preview.ts */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from '../../src/index';
import { DATASETS } from './config';
import type { NetworkData, LayoutOptions } from '../../src/types';
import { seedMathRandom } from '../bench-utils';

cytoscape.use(fcose);
cytoscape.use(contextnet);
mkdirSync('datasets/.cache/preview', { recursive: true });
for (const name of Object.keys(DATASETS)) {
  const data = JSON.parse(readFileSync(`datasets/${name}.json`, 'utf8')) as NetworkData;
  const views: [string, 'pie' | 'orthogroup-nodes', LayoutOptions][] = [
    ['fcose', 'pie', {}],
    ['anchored', 'pie', { algorithm: 'anchored', anchored: { centres: 'fixed', strength: 0.5 } }],
    ['og', 'orthogroup-nodes', {}],
  ];
  const out: Record<string, unknown> = { compartments: data.compartments, species: data.species };
  for (const [key, mode, layout] of views) {
    seedMathRandom(42);
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data, compartmentMode: mode });
    if (mode === 'orthogroup-nodes') net.setEdgeView({ style: 'split' }); // preview.py colours edges by species
    await net.layout({ cache: false, fit: false, seed: null, tries: 1, ...layout });
    out[key] = {
      crossings: net.metrics().edgeCrossings,
      nodes: cy.nodes(':visible').not('.compartment').map((n: cytoscape.NodeSingular) => ({ id: n.id(), x: n.position('x'), y: n.position('y'), data: n.data() })),
      edges: cy.edges(':visible').map((e) => ({ s: e.source().id(), t: e.target().id(), data: e.data() })),
    };
    net.destroy();
    cy.destroy();
  }
  writeFileSync(`datasets/.cache/preview/${name}.json`, JSON.stringify(out));
}
