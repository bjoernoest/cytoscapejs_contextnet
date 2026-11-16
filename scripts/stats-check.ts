/** Runs the new statistics on the bundled case studies (a sanity check on real data, not part of the build). */
import cytoscape from 'cytoscape';
import { readFileSync } from 'node:fs';
import register from '../src/index';
import type { NetworkData } from '../src/types';

cytoscape.use(register);
const PERMS = Number(process.argv[2] ?? 1000);
for (const name of (process.argv[3] ?? 'photorespiration,aba_drought,flowering_time').split(',')) {
  const data = JSON.parse(readFileSync(`datasets/${name}.json`, 'utf8')) as NetworkData;
  const cy = cytoscape({ headless: true, styleEnabled: true });
  const net = cy.contextnet({ data, compartmentMode: 'orthogroup-nodes' });
  const t0 = Date.now();
  const r = net.conservationTest({ permutations: PERMS, seed: 1 });
  console.log(`\n== ${name}: units ${r.units.join(', ')}; edges ${JSON.stringify(r.edgesPerUnit)}`);
  console.log(
    `conservation: observed ${r.observed}, expected ${r.expected.toFixed(1)} ± ${r.sd.toFixed(1)}, z ${r.z.toFixed(1)}, p ${r.pValue.toFixed(4)} (${Date.now() - t0} ms)`,
  );
  for (const key of net.annotationKeys.slice(0, 2)) {
    const g = net.getAnnotationGroups(key).sort((a, b) => b.proteins.length - a.proteins.length)[0];
    if (!g) continue;
    const rows = net.enrichment({ key: 'compartment', set: { key, value: g.value }, minCount: 2 }).slice(0, 3);
    console.log(`enrichment of compartments in ${key}=${g.value} (${g.proteins.length} proteins):`);
    for (const x of rows)
      console.log(
        `  ${x.value}: ${x.inSet}/${x.setSize} vs ${x.inUniverse}/${x.universeSize} fold ${x.fold.toFixed(2)} p ${x.pValue.toExponential(1)} q ${x.qValue.toExponential(1)}`,
      );
  }
  const d = net.describe();
  if (name === 'flowering_time') console.log('\n' + d.text.slice(0, 900));
  net.destroy();
  cy.destroy();
}
