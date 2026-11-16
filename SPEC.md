# cytoscape-contextnet — Design Spec

A small Cytoscape.js extension that untangles biological-network "hairballs" by combining:

1. **Multi-compartment rendering** – a protein can have several predicted subcellular localisations.
2. **Expression contextualisation** – a full reference network is filtered to the sub-network that is active in a chosen condition/measurement.
3. **Compartment-aware layout** – `fcose` with compound nodes, re-run only on what is visible, with per-state position caching.

Heavy graph maths (overlapping community detection, Steiner trees, enrichment) stays **upstream** (Python/R). The package is the *presentation layer*: it consumes one JSON document and keeps the view coherent.

## Scope

| In v0.1 | Out of scope (roadmap) |
|---|---|
| Pie / clone / bubble-set compartment modes | In-browser clustering (Leiden, ClusterONE, …) |
| Orthogroup box mode and collapsed `orthogroup-nodes` mode (multispecies) | Statistical testing of conservation |
| Cross-species edge analysis (`setEdgeView`, `edgeAnalysis`) for ≤ 3 analysis units | More than 3 units / hierarchical grouping |
| Threshold-based contextualisation (abundance or log2FC), optional linker nodes, edge-weight filter, isolated-node removal | Prize-collecting Steiner forest / jActiveModules (do upstream, pass result as an expression/`active` map) |
| `hide` or `dim` display of inactive parts | Meta-node collapsing (use `cytoscape-expand-collapse` on top) |
| fcose layout on visible subgraph + position cache; annotation-driven `anchored` layout | Hive plots, edge bundling |
| Annotation overlays (`setBubbleBy`), compartment hints (`setCompartmentHints`) | Enrichment tests |
| Hairball metrics (`metrics()`) | Perceptual readability measures |
| Data validation, default stylesheet | Python exporter helper |

## Input schema (`NetworkData`)

```jsonc
{
  "compartments": [{ "id": "nucleus", "label": "Nucleus", "color": "#4e79a7" }],   // optional; unknown ids get auto colours
  "nodes": [
    { "id": "P001", "label": "P001",
      "compartments": ["nucleus", { "id": "cytosol", "score": 0.3 }] }              // string = score 1; omitted = "unassigned"
  ],
  "edges": [{ "source": "P001", "target": "P002", "weight": 0.8 }],
  "expression": {                                                                    // optional
    "metric": "log2fc",                                                              // "abundance" | "log2fc"
    "conditions": ["heat_1h", "heat_6h"],
    "values": { "P001": { "heat_1h": 2.1, "heat_6h": 0.4 } }                         // missing value = inactive
  }
}
```

Scores are normalised per node into fractions; the highest-scoring compartment is the **primary** one.

Validation: structural errors (duplicate/empty ids, node ids starting with a prefix reserved for generated elements — `cmp:`, `og:`, `hub:`, `solo:`, `clone:`, `edge:`, `oge:`, `hubedge:`, `identity:`) throw `NetworkDataError`. Recoverable problems are warnings: edges to unknown nodes are dropped, duplicate interactions (either direction) are merged keeping the highest weight, self-loops are dropped.

### Multispecies and annotations (optional)

```jsonc
{
  "species": [{ "id": "Ath", "label": "A. thaliana", "color": "#2b8a3e" }],           // optional; unknown ids get auto colours
  "orthogroups": [{ "id": "OG0001", "members": ["Ath1G1", "Osa1G7", "Ath2G9"] }],    // e.g. OrthoFinder output
  "nodes": [{ "id": "Ath1G1", "species": "Ath",
              "annotations": { "pathway": "glycolysis", "go": ["GO:0009408", "GO:0006979"] } }]
}
```

Orthology is computed upstream. Members of one orthogroup from different species are orthologs, from the same species paralogs. Unknown members are dropped with a warning, a protein keeps only its first orthogroup, and groups with fewer than two members are ignored. Annotation values are free strings (a string or a list per key).

## Compartment modes

| Mode | Representation | Compound parent | Notes |
|---|---|---|---|
| `pie` | One node, pie slices = compartment fractions | primary compartment | Compact; expression shown as border colour/size |
| `clones` | One node per (protein, compartment) | that compartment | Clones linked by dashed `identity` edges; interaction edges attach to clones in a *shared* compartment, else primary↔primary |
| `bubbles` | One node, no compound parents | none | Requires optional `cytoscape-bubblesets`; invisible per-compartment hub nodes pull members together in the layout |
| `orthogroups` | Pie nodes, as in `pie` | one dashed box per orthogroup (ungrouped proteins stay free) | Compartments remain visible as pie slices because a node has only one compound parent; species shown as a coloured halo |
| `orthogroup-nodes` | **One node per orthogroup** (ungrouped proteins become dotted singleton nodes); pie slices = species composition, size = member count | none | Edges are aggregated per (orthogroup pair, species): coloured by species when both interactors are from it, grey when mixed; width = number of underlying interactions. Under a context, groups/edges with no visible members/interactions are hidden, and the pie, size, border colour (log2FC: strongest change of the shown members, double border when they change in both directions; abundance: mean) and edge width are recomputed from what remains |

`net.setBubbleBy(key | null, { minSpecies })` is independent of the mode. It overlays a bubble path (needs `cytoscape-bubblesets`) on all *visible* nodes that share a value of annotation `key`, one path per value (values with one node are skipped). `minSpecies: 2` keeps only values carried by proteins from at least two species, i.e. cross-crop clusters (e.g. annotate nodes with `trait`; in `orthogroup-nodes` mode the bubbles then enclose orthogroups sharing a trait). `net.getAnnotationGroups()` returns the groups and colours (for legends) and `net.annotationKeys` lists the available keys.

`net.setEdgeView({ style, filter })` (orthogroup-nodes mode) analyses interactions per **analysis unit** (max 3): each group of `NetworkData.speciesGroups` (user-defined, a species in one group only) plus every ungrouped species. `style: 'split'` (default) keeps per-species edges; `'merged'` draws one edge per orthogroup pair coloured by `category`: `conserved` (present in all testable units, testable in >= 2), `partial`, `specific` (present in one unit though testable in >= 2; coloured by that unit, dashed), `untestable` (testable in < 2 units; dotted) or `cross` (only cross-species interactions). *Testable* = for some species of the unit, both orthogroups have members of that species (a self-loop needs >= 2 of one species), matching *present*, which only counts within-species interactions; absence means testable and absent, never merely unobserved. Edge data: `category`, `conservation` (present/testable or null), `present`, `testable`, `crossCount`, `indices`. Category precedence: no within-species interaction → `cross` (regardless of testability); else testable in < 2 units → `untestable`; else conserved/specific/partial. Cross-species interactions behind any pair are kept as `crossCount`. `EdgeFilter { include, absent, minUnits, minConservation, selfLoops }` hides edges via the `ef-off` class; counts follow any active expression context. `net.edgeAnalysis()` summarises the shown pairs. More than 3 units: a normalisation warning, and `setEdgeView` throws.

## Contextualisation

`contextualize({ condition, threshold, direction?, keepLinkers?, minActiveNeighbors?, minEdgeWeight?, hideIsolated?, display? })`

- **Active** node: `abundance` → `value >= threshold`; `log2fc` → `|value| >= threshold` (`direction: 'up' | 'down'` restricts the sign; with `abundance` only `'both'` is accepted, otherwise a `ContextError` is thrown). Missing value → inactive.
- **Linker** (optional): inactive node with `>= minActiveNeighbors` (default 2) distinct active neighbours. Keeps signalling bridges alive.
- **Visible edge**: both endpoints visible, at least one endpoint active, `weight >= minEdgeWeight`.
- **Isolated** (optional, `hideIsolated`): visible nodes left without a visible edge are hidden too.
- **Empty compartment boxes** (and, in `bubbles` mode, compartment hubs without a visible member) are hidden automatically.
- `display: 'hide'` → `display:none` (class `ctx-hidden`); `display: 'dim'` → low opacity (class `ctx-dim`). Nothing is removed, so positions and state are preserved.

Colour/size mapping (data fields `expr`, `ctxColor`, `ctxSize`): diverging blue–white–red for log2FC, sequential for abundance.

## Public API

```ts
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import contextnet from 'cytoscape-contextnet';
cytoscape.use(fcose); cytoscape.use(contextnet);

const cy = cytoscape({ container });
const net = cy.contextnet({ data, compartmentMode: 'clones' });

net.setCompartmentMode('pie');
net.contextualize({ condition: 'heat_1h', threshold: 1, keepLinkers: true });
await net.layout({ scope: 'visible', cache: true });
net.clearContext();
net.getContext();   // { active, linkers, visibleNodes, visibleEdges }
net.metrics();      // visible nodes/edges, edge crossings, proteins per (primary) compartment
net.destroy();
```

## Layout strategy

- `fcose`, `packComponents`, `nodeDimensionsIncludeLabels`.
- Identity edges get long ideal length / low elasticity so clones sit in their own compartment boxes.
- `layout({scope:'all'})` keeps the global mental map (use with `display:'dim'`); `scope:'visible'` re-lays out only the active sub-network.
- Positions are cached per `(mode, scope, context, edge view, algorithm + its options)` key (options serialised order-independently, functions by source text); switching back to a seen state is instantaneous. Cache is cleared on data/mode change.
- The anchored layout runs in time slices (emits `layoutprogress`); a new `layout()` call abandons a running one.
- `cytoscape-fcose` is an optional peer dependency: it is needed only for the default layout, which throws a clear error without it.

## Metrics

`metrics()` returns visible nodes/edges, straight-line `edgeCrossings` of the current layout, and per-compartment counts that are computed from the data (not the drawing), so they are identical in every mode: `nodesPerCompartment` (a protein counts in every compartment it carries) and `nodesPerPrimaryCompartment` (counted once), each with its maximum. In `orthogroup-nodes` mode nodes/edges/crossings refer to orthogroup nodes and edges, and the compartment counts to their visible member proteins.
- `layout({algorithm:'anchored', anchored:{...}})`: annotation-driven force layout (IDF-weighted per-protein term vectors → 2D term map → per-node anchor pull, no extra edges). `centres:'fixed'` vs `'emergent'`; see README. Orthogroup nodes are anchored by the pooled vectors of their visible members (`orthogroupPooling: 'members' | 'species'`).

## Quality plan

- Pure logic (`normalize`, `elements`, `context`, `colors`) unit-tested without a DOM.
- Cytoscape integration tested headless.
- Demo app with synthetic plant data for visual validation and thesis figures.

## Thesis framing (suggested)

1. Problem: polyploid plant genomes → paralog-rich, multi-localised, dense networks.
2. Method: upstream predictions (localisation, networks) → one JSON → this package.
3. Evaluation: hairball metrics (visible edges, edge crossings, nodes per compartment) before/after contextualisation on a case study; usability walk-through.
4. Release: npm package, MIT, demo page; optional Application Note.
