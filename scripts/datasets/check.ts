/** Loads each datasets/*.json into the package, lays it out and prints metrics. Run: npx tsx scripts/datasets/check.ts */
import { readFileSync } from 'node:fs';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from '../../src/index';
import { DATASETS } from './config';
import type { NetworkData } from '../../src/types';
import { summaryProblems } from './summary';

cytoscape.use(fcose);
cytoscape.use(contextnet);

// documentation and manifests must agree with the JSON
const problems = summaryProblems();
for (const p of problems) console.error('MISMATCH', p);
if (problems.length) process.exit(1);
for (const name of [...Object.keys(DATASETS), 'flowering_time']) {
  const data = JSON.parse(readFileSync(`datasets/${name}.json`, 'utf8')) as NetworkData;
  for (const mode of ['pie', 'bubbles', 'orthogroup-nodes'] as const) {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data, compartmentMode: mode });
    await net.layout({ cache: false, fit: false });
    const m = net.metrics();
    console.log(name.padEnd(17), mode.padEnd(17), `nodes ${m.visibleNodes} edges ${m.visibleEdges} crossings ${m.edgeCrossings} maxPerCompartment ${m.maxNodesPerCompartment}`);
    net.destroy();
    cy.destroy();
  }
  for (const c of data.expression?.conditions ?? []) {
    const cy = cytoscape({ headless: true, styleEnabled: true });
    const net = cy.contextnet({ data, compartmentMode: 'pie' });
    net.contextualize({ condition: c, threshold: 1, direction: 'both', keepLinkers: true, hideIsolated: true, display: 'hide' });
    const m = net.metrics();
    console.log(name.padEnd(17), `contextualize ${c}`.padEnd(30), `visible ${m.visibleNodes} nodes, ${m.visibleEdges} edges`);
    net.destroy();
    cy.destroy();
  }
  console.log(name, 'warnings:', new (cytoscape as any)({ headless: true }).contextnet({ data }).warnings);
}
