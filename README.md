# ContextNet (`cytoscape-contextnet`)

Cytoscape.js extension that untangles biological-network "hairballs":

1. **Multi-compartment rendering** – `pie`, `clones` or `bubbles` modes (plus an `orthogroups` box mode for multispecies data) for proteins with several predicted localisations.
2. **Expression contextualisation** – filter a reference network to what is active in one condition.
3. **Compartment-aware layout** – `fcose` on the visible sub-graph, with per-state position caching.

<img src="https://raw.githubusercontent.com/bjoernoest/cytoscapejs_contextnet/main/docs/images/demo.jpg" alt="The ContextNet demo: links between ABA signalling gene families shared by Arabidopsis, rice and maize, arranged by compartment" width="760">

<sub>The [demo](https://bjoernoest.github.io/cytoscapejs_contextnet/) goes from 352 proteins and 1,426 interactions to the 24 links between gene families recorded in every comparable species. The [manual](https://github.com/bjoernoest/cytoscapejs_contextnet/blob/main/docs/MANUAL.md) shows every mode and overlay.</sub>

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
net.setEdgeView({ style: 'merged' }); // one edge per orthogroup pair, coloured by conservation (default, without self-loops)
net.setEdgeView({ style: 'merged', filter: { include: ['Ath'], absent: ['monocots'] } });
net.edgeAnalysis(); // { pairs, conserved, partial, specific, untestable, crossOnly, perUnit }
```

An interaction counts as **absent** in a unit only when it is *testable* there, i.e. both orthogroups have members of the same species in that unit (interactions between two species of one group count as cross-species, so they cannot make a pair present). Pairs testable in fewer than 2 units are `untestable`, so lineage-specific edges are not confused with missing data. Filters: `include`, `absent`, `minUnits`, `minConservation`, `selfLoops: false` (hide paralog self-loops). More than 3 units gives a warning at load and `setEdgeView` throws until you define groups. A pair with no within-species interaction is `cross` whatever its testability; cross-species interactions behind any other pair are kept as `crossCount`. Each merged edge carries `category`, `conservation`, `present`, `testable`, `crossCount` and `indices` (the underlying protein interactions).

Both respect contextualisation: hidden nodes and empty boxes drop out of the boxes/bubbles. Bubble overlays need `cytoscape-bubblesets`.

`bubbles` mode additionally requires `cytoscape.use(bubbleSets)` from `cytoscape-bubblesets`. `cytoscape-fcose` is needed only for the default layout; with `algorithm: 'anchored'` it can be left out. Development (tests, build) needs Node.js ≥ 20.19.

### Export

`net.exportPng({ scale: 2 })` (a `Blob`) and `net.exportSvg()` (a string) render the visible network with the active overlays (territories, bubbles, pies, legend), framed on the network whatever the pan and zoom. The demo has Export PNG / SVG buttons. `scripts/capture-figures.ts` captures views of the case studies this way in headless Chromium.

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

`centres: 'fixed'` keeps the term map as computed; `'emergent'` lets each term centre drift to the mean of its nodes, so regions follow the network structure. `strength` trades edge crossings (low λ) for functional grouping (high λ). Orthogroup nodes use their members' pooled vectors (only the visible members under a context; `orthogroupPooling: 'species'` weighs every species equally instead of every protein). In `clones` mode every clone is anchored to its own compartment (the clones of one protein are tied loosely); in `orthogroups` mode the members of a box are tied together and the boxes stay visible. In `clones`, `pie` and `bubbles` modes the compartment boxes are hidden, because an anchored layout does not keep their members together. Do not use exploratory annotations such as `trait` as features if you want bubbles over them to stay informative; with thousands of terms use a coarse vocabulary (e.g. GO slim) since a 2D map cannot separate them.

Case-study data (photorespiration network, pie mode, seed 42, `npx tsx scripts/figures-data.ts`; full tables in [docs/figures/data/tables.md](docs/figures/data/tables.md); the networks are built by `scripts/datasets/build.ts`, see [datasets/README.md](datasets/README.md)): fcose 425 ± 37 crossings / cohesion 0.31 (lower = tighter); anchored fixed λ=0 162 ± 9 / 0.75, λ=0.3 257 ± 62 / 0.56, λ=0.6 417 ± 46 / 0.50; emergent centres give fewer crossings and tighter groups on this network (λ=0.3: 214 ± 28 / 0.53). Mean ± SD of 20 layouts with different seeds (`npx tsx scripts/lambda-sweep.ts 20 photorespiration`; the two larger networks are in docs/figures/data/lambda_sweep.md).

### Exploring: expand, select, search, inspect

```ts
net.expandOrthogroup('OG0001');           // orthogroup node -> box with its member proteins (orthogroup-nodes mode)
net.collapseOrthogroup('OG0001');
net.setSemanticZoom({ zoom: 1.5, maxMembers: 150 });   // expand what is in view when zoomed in, collapse when zoomed out

net.search('flowering');                  // ids, labels and annotation values of what is visible
net.focus('FT');                          // select the best match and bring it into view
net.select({ group: { key: 'trait', value: 'flowering time' } });   // all visible members of a bubble / territory value
net.info(nodeId);                         // { summary, compartments, annotations, expression, degree, members, ... } or edge evidence
net.hitTest({ x, y });                    // which bubbles / territories contain a model position
net.enableOverlayClick();                 // click a bubble or territory to select its members
net.on('select', ({ proteins }) => {});   // events: data, mode, context, layout, overlay, edgeview, select, expand, collapse
```

Every event is also emitted on the Cytoscape core as `contextnet:<name>`. Interactions can carry provenance (`EdgeInput.evidence`: a string or an array, merged for duplicate pairs), which `info()` and the SVG tooltips report.

### Statistics

```ts
net.conservationTest({ permutations: 10000, seed: 1, minUnits: 3 });
// is the overlap of the species' / groups' networks larger than chance? Orthogroup pairs with a
// within-species interaction in >= minUnits units (default 2), against degree-preserving edge swaps within each unit.
// Use it on an evidence layer measured independently per species (net.setEdgeLayers(['coexpression'])).
net.enrichment({ key: 'trait', set: 'active' });          // hypergeometric test + Benjamini-Hochberg
net.enrichment({ key: 'compartment', set: { key: 'trait', value: 'flowering time' } });
```

Both respect the active expression context. Proteins without a value of the tested key are excluded from the set and the background, so annotation coverage cannot create enrichment or depletion. The conservation test leaves out paralog self-loops and cross-species interactions. Neither test replaces upstream statistics (orthology inference, network-level significance of the interactions themselves).

### Reading the network (accessibility, AI)

`net.describe()` returns a plain-language summary of what is shown (counts, species, compartments, context, overlays, conservation, top candidates) as `text` and as data; `net.findCandidates()` ranks nodes and (collapsed view) orthogroup interactions with the reasons. Exported SVGs carry `role="img"`, a `<title>`, a `<desc>` (the description above, or your own via `ExportOptions.title` / `description`) and a `<title>` on every node and edge. `net.enableKeyboard()` makes the canvas focusable (arrow keys move between nodes, Enter expands or collapses, Esc clears, D describes, +/- zoom) and announces the selection in a live region. The demo uses all of these.

### Plotly Dash

`pip install dash-contextnet` gives a Dash component, `dash_contextnet.ContextNet`, with ContextNet and all its JavaScript dependencies bundled. Its props follow this API (`data`, `compartment_mode`, `context`, `layout`, `edge_layers`, `edge_view`, `bubble_by`, `hints`), and it reports `selection`, `network_info`, `metrics`, `last_event` and exports back to Python. See [python/dash_contextnet](./python/dash_contextnet) and the full app in [examples/dash](./examples/dash).

## Scripts

`npm test` · `npm run test:browser` (Playwright smoke test of the demo) · `npm run lint` · `npm run format:check` · `npm run typecheck` · `npm run build` · `npm run check` (all of these) · `npm run dev` (demo) · `npm run build:demo` · `npx tsx scripts/bench.ts` (scaling benchmark, writes `docs/figures/data/bench.md`) · `npm run manual:images` (the images in this README and the manual, `docs/images/`, captured in Chromium; needs `npx playwright install chromium`)

## Continuous integration and releases

GitHub Actions builds and tests the three parts separately:

| Workflow | Jobs | When |
| --- | --- | --- |
| `ci.yml` | `check` (lint, format, types, unit tests, build on Node 20 and 22), `browser` (Playwright smoke test of the demo), `datasets` (datasets rebuild byte for byte), `dash-build` (bundle, generated files up to date, wheel, sdist, `twine check`), `dash-test` (tests against the wheel: Python 3.12 with the newest Dash, Python 3.10 with Dash 2.9.3; the example app) | pushes to `main`, pull requests |
| `pages.yml` | the demo on GitHub Pages | pushes to `main` |
| `release.yml` | the full CI, then `npm` or `pypi` | version tags |

Releases: bump the version, commit, then tag and push. The release workflow runs the full CI for the tagged commit, checks that the tag matches the version and publishes.

- npm: tag `vX.Y.Z` (version in `package.json`). Uses npm trusted publishing, no token: on npmjs.com the package's trusted publisher is GitHub Actions with owner `bjoernoest`, repository `cytoscapejs_contextnet`, workflow `release.yml` and environment `npm`.
- PyPI: tag `dash-contextnet-vX.Y.Z` (version in `python/dash_contextnet/dash_contextnet/_version.py` and its `package.json`). Uses PyPI trusted publishing, no token: on pypi.org add a (pending) trusted publisher for `dash-contextnet` with owner `bjoernoest`, repository `cytoscapejs_contextnet`, workflow `release.yml` and environment `pypi`.

Both jobs run in GitHub environments (`npm`, `pypi`); add yourself as a required reviewer there (Settings → Environments) to approve each upload by hand, and restrict them to the tag patterns above.

## Evaluating hairball reduction

`net.metrics()` reports visible nodes/edges, straight-line edge crossings in the current layout and visible proteins per compartment (all compartments and primary only; the same definition in every mode). Call it after `layout()` with and without a context to compare.

### Case study

`npm run case-study` (add `-- --csv` for CSV, `-- --runs=N` to change the number of layout repeats, default 20, `-- --seed=S` for another seed, default 42) runs every compartment mode on the synthetic demo network, full vs. contextualised for each condition, and prints a table of visible nodes/edges, mean edge crossings and the largest compartment. fcose is randomised, so crossings are reported as mean ± SD; the fixed seed makes the numbers reproducible.

MIT licensed.

## Demo and citation

Live demo with the case-study networks: https://bjoernoest.github.io/cytoscapejs_contextnet/ (pick a network under "Data").

If you use ContextNet, please cite it as given in [`CITATION.cff`](CITATION.cff): Oest Hansen B. *ContextNet: condition-, localisation- and species-aware views of plant interaction networks in Cytoscape.js*, version 0.2.1. https://github.com/bjoernoest/cytoscapejs_contextnet

## Documentation

- [User manual](docs/MANUAL.md): installation, input format, every option and the API.
- [SPEC.md](SPEC.md): design specification.
