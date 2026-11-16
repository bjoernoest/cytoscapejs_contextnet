# ContextNet (`cytoscape-contextnet`)

Cytoscape.js extension that untangles biological-network "hairballs":

1. **Multi-compartment rendering** – `pie`, `clones` or `bubbles` modes (plus an `orthogroups` box mode for multispecies data) for proteins with several predicted localisations.
2. **Expression contextualisation** – filter a reference network to what is active in one condition.
3. **Compartment-aware layout** – `fcose` on the visible sub-graph, with per-state position caching.

Input problems that can be repaired (edges to unknown proteins, duplicate interactions, …) are dropped or merged and reported in `net.warnings`; check it after loading. Heavy graph maths (clustering, Steiner trees, enrichment) stays upstream; this package is the presentation layer. See [SPEC.md](./SPEC.md) for the input schema and semantics.

```ts
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from 'cytoscape-contextnet';
cytoscape.use(fcose);
cytoscape.use(contextnet);

const cy = cytoscape({ container });
const net = cy.contextnet({ data, compartmentMode: 'clones' });

net.contextualize({ condition: 'heat_1h', threshold: 1, keepLinkers: true });
await net.layout({ scope: 'visible', cache: true });
net.metrics(); // { visibleNodes, visibleEdges, edgeCrossings, nodesPerCompartment, ... }
net.clearContext();
net.destroy();
```

### Multispecies and annotation bubbles

Add `species`, `orthogroups` (e.g. OrthoFinder output: `[{ id, members: [nodeIds] }]`) and per-node `species` / `annotations` to the data (see [SPEC.md](./SPEC.md)).

```ts
net.setCompartmentMode('orthogroups'); // one dashed box per orthogroup; species shown as a halo
net.setBubbleBy('pathway');            // bubble path over all visible nodes sharing a pathway value
net.setBubbleBy('trait', { minSpecies: 2 }); // only traits seen in ≥ 2 species (cross-crop clusters)
net.getAnnotationGroups();             // [{ value, color, proteins, nodeIds, species }]
net.setBubbleBy('compartment');        // bubbles by localisation; any key of net.overlayKeys works
net.setCompartmentHints({ style: 'territories', by: 'trait' }); // background by one thing, bubbles by another
net.setBubbleBy(null);
```

For an integrated cross-species view use `net.setCompartmentMode('orthogroup-nodes')`: one node per orthogroup (pie = species composition, size = member count), edges aggregated per species. Combine it with `setBubbleBy('trait', { minSpecies: 2 })` to find clusters of orthogroups linked to the same trait in several crops.

### Comparing interactions across species or groups

In `orthogroup-nodes` mode, define up to **3 analysis units**: list your own `speciesGroups` in the input (`[{ id: 'monocots', species: ['Osa', 'Zma'] }]`); every ungrouped species is its own unit.

```js
net.setEdgeView({ style: 'merged' }); // one edge per orthogroup pair, coloured by conservation
net.setEdgeView({ style: 'merged', filter: { include: ['Ath'], absent: ['monocots'] } });
net.edgeAnalysis(); // { pairs, conserved, partial, specific, untestable, crossOnly, perUnit }
```

An interaction counts as **absent** in a unit only when it is *testable* there, i.e. both orthogroups have members of the same species in that unit (interactions between two species of one group count as cross-species, so they cannot make a pair present). Pairs testable in fewer than 2 units are `untestable`, so lineage-specific edges are not confused with missing data. Filters: `include`, `absent`, `minUnits`, `minConservation`, `selfLoops: false` (hide paralog self-loops). More than 3 units gives a warning at load and `setEdgeView` throws until you define groups. A pair with no within-species interaction is `cross` whatever its testability; cross-species interactions behind any other pair are kept as `crossCount`. Each merged edge carries `category`, `conservation`, `present`, `testable`, `crossCount` and `indices` (the underlying protein interactions).

Both respect contextualisation: hidden nodes and empty boxes drop out of the boxes/bubbles. Bubble overlays need `cytoscape-bubblesets`.

`bubbles` mode additionally requires `cytoscape.use(bubbleSets)` from `cytoscape-bubblesets`. `cytoscape-fcose` is needed only for the default layout; with `algorithm: 'anchored'` it can be left out. Development (tests, build) needs Node.js ≥ 20.19.

### Export

`net.exportPng({ scale: 2 })` (a `Blob`) and `net.exportSvg()` (a string) render the visible network with the active overlays (territories, bubbles, pies, legend), framed on the network whatever the pan and zoom. The demo has Export PNG / SVG buttons. Figures 2, 6, 7 and 8 of the chapter are made this way (`scripts/capture-figures.ts`).

### Annotation-driven layout (`algorithm: 'anchored'`)

An alternative to fcose where per-protein annotation terms (compartments plus optional annotation keys) shape the layout without adding edges.

```ts
await net.layout({
  algorithm: 'anchored',
  anchored: {
    centres: 'emergent',                 // or 'fixed'
    strength: 0.3,                       // λ: pull toward the protein's anchor (0 = pure network layout)
    features: [{ key: 'pathway', weight: 0.7 }],   // extra annotation keys, besides compartments
  },
});
```

1. Each protein gets a term vector, IDF-weighted (`ln(1 + N/df)`) and L1-normalised. Terms carried by more than `maxFraction` (0.8) of nodes are dropped; the vocabulary is capped at `maxTerms` (400).
2. Terms are placed on a 2D map by MDS on weighted-Jaccard distance (terms that co-occur on proteins end up close).
3. A protein's anchor is the weighted mean of its terms' positions: single-term proteins sit at that term's region, multi-term proteins between regions.
4. A force simulation (edge springs, repulsion, anchor pull) places the nodes.

`centres: 'fixed'` keeps the term map as computed; `'emergent'` lets each term centre drift to the mean of its nodes, so regions follow the network structure. `strength` trades edge crossings (low λ) for functional grouping (high λ). Orthogroup nodes use their members' pooled vectors (only the visible members under a context; `orthogroupPooling: 'species'` weighs every species equally instead of every protein). Not supported for `clones`/`orthogroups` modes (falls back to fcose). Do not use exploratory annotations such as `trait` as features if you want bubbles over them to stay informative; with thousands of terms use a coarse vocabulary (e.g. GO slim) since a 2D map cannot separate them.

Case-study data (photorespiration network, pie mode, seed 42, `npx tsx scripts/figures-data.ts`; full tables in [docs/figures/data/tables.md](docs/figures/data/tables.md); the networks are built by `scripts/datasets/build.ts`, see [datasets/README.md](datasets/README.md)): fcose 424 ± 21 crossings / cohesion 0.32; anchored fixed λ=0 154 / 0.81, λ=0.3 357 / 0.52, λ=0.6 497 / 0.47; emergent behaves similarly (λ=0.6: 356 / 0.47). Crossings are not strictly monotone in λ.

## Scripts

`npm test` · `npm run test:browser` (Playwright smoke test of the demo) · `npm run lint` · `npm run format:check` · `npm run typecheck` · `npm run build` · `npm run check` (all of these) · `npm run dev` (demo) · `npm run build:demo` · `npx tsx scripts/bench.ts` (scaling benchmark, writes `docs/figures/data/bench.md`) · `npm run figures:capture` (browser figures 2, 6, 7, 8; needs `npx playwright install chromium`)

## Evaluating hairball reduction

`net.metrics()` reports visible nodes/edges, straight-line edge crossings in the current layout and visible proteins per compartment (all compartments and primary only; the same definition in every mode). Call it after `layout()` with and without a context to compare.

### Case study

`npm run case-study` (add `-- --csv` for CSV, `-- --runs=N` to change the number of layout repeats, default 20, `-- --seed=S` for another seed, default 42) runs every compartment mode on the synthetic demo network, full vs. contextualised for each condition, and prints a table of visible nodes/edges, mean edge crossings and the largest compartment. fcose is randomised, so crossings are reported as mean ± SD; the fixed seed makes the numbers reproducible.

MIT licensed.

## Documentation

- [User manual](docs/MANUAL.md): installation, input format, every option and the API.
- [Features and benefits](docs/FEATURES.md): what each feature solves and how it helps analysis (written as a thesis-chapter template).
- [Paper draft](docs/chapter.md): the features written up as a paper (abstract, methods, results, discussion), with figures in `docs/figures/`.
- [SPEC.md](SPEC.md): design specification.
