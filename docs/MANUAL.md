# ContextNet (`cytoscape-contextnet`): User Manual

Version 0.1.0 · MIT licence

A Cytoscape.js extension for protein interaction networks that are too dense to read. It handles proteins with several subcellular localisations, filters the network to what is active in a condition, compares interactions across species, and lays nodes out by functional annotation. The package only presents the data. Orthology, localisation prediction, expression statistics and clustering are computed elsewhere and passed in as one JSON document.

For design notes see [SPEC.md](../SPEC.md).

---

## Contents

1. [Installation](#1-installation)
2. [Quick start](#2-quick-start)
3. [Input data](#3-input-data)
4. [Compartment modes](#4-compartment-modes)
5. [Expression contextualisation](#5-expression-contextualisation)
6. [Layout](#6-layout)
7. [Multispecies analysis](#7-multispecies-analysis)
8. [Annotation overlays](#8-annotation-overlays)
9. [Metrics and the case study](#9-metrics-and-the-case-study)
10. [API reference](#10-api-reference)
11. [Styling and CSS classes](#11-styling-and-css-classes)
12. [Running the demo](#12-running-the-demo)
13. [Troubleshooting](#13-troubleshooting)

---

## 1. Installation

```bash
npm install cytoscape cytoscape-fcose cytoscape-contextnet
npm install cytoscape-bubblesets   # optional, see below
```

| Package | Needed for |
|---|---|
| `cytoscape` ≥ 3.30 | everything |
| `cytoscape-fcose` ≥ 2.2 | the default layout (optional if you only use `algorithm: 'anchored'`; calling the default layout without it throws a clear error) |
| `cytoscape-bubblesets` ≥ 4 | `bubbles` mode, `setBubbleBy`, `setCompartmentHints` (optional) |

Register the extensions once:

```ts
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import bubbleSets from 'cytoscape-bubblesets'; // optional
import contextnet from 'cytoscape-contextnet';

cytoscape.use(fcose);
cytoscape.use(bubbleSets);
cytoscape.use(contextnet);
```

## 2. Quick start

```ts
const cy = cytoscape({ container: document.getElementById('cy') });
const net = cy.contextnet({ data, compartmentMode: 'pie' });

net.contextualize({ condition: 'heat_1h', threshold: 1, keepLinkers: true });
await net.layout();               // lays out the visible sub-network
console.log(net.metrics());       // { visibleNodes, visibleEdges, edgeCrossings, ... }

net.clearContext();               // back to the full network
net.destroy();
```

`cy.contextnet()` without arguments returns the controller that was created earlier on the same Cytoscape instance.

---

## 3. Input data

One `NetworkData` object. Only `nodes` and `edges` are required.

```jsonc
{
  "compartments": [{ "id": "nucleus", "label": "Nucleus", "color": "#4e79a7" }],
  "species": [{ "id": "Ath", "label": "A. thaliana", "color": "#2b8a3e" }],
  "speciesGroups": [{ "id": "monocots", "label": "Monocots", "species": ["Osa", "Zma"] }],
  "orthogroups": [{ "id": "OG0001", "members": ["Ath1G1", "Osa1G7", "Ath2G9"] }],
  "nodes": [
    {
      "id": "Ath1G1",
      "label": "Ath1G1",
      "species": "Ath",
      "compartments": ["nucleus", { "id": "cytosol", "score": 0.3 }],
      "annotations": { "pathway": "glycolysis", "go": ["GO:0009408", "GO:0006979"], "trait": "drought" }
    }
  ],
  "edges": [{ "source": "Ath1G1", "target": "Osa1G7", "weight": 0.8 }],
  "expression": {
    "metric": "log2fc",
    "conditions": ["heat_1h", "heat_6h"],
    "values": { "Ath1G1": { "heat_1h": 2.1, "heat_6h": null } }
  }
}
```

### Fields

| Field | Meaning |
|---|---|
| `compartments` | Optional. Unknown ids used on nodes are created with an automatic colour. |
| `nodes[].compartments` | A string (score 1) or `{ id, score }`. Scores are normalised per node into fractions. The highest is the *primary* compartment. A node without compartments becomes `Unassigned`. |
| `nodes[].species` | Species id. Unknown ids get an automatic colour. |
| `nodes[].annotations` | Free key → string or list of strings (pathway, GO, trait, …). Used for overlays and the anchored layout. |
| `edges[].weight` | Interaction confidence, default 1. Used by the `minEdgeWeight` filter. |
| `orthogroups` | From OrthoFinder or similar. Members from different species are orthologs, from the same species paralogs. |
| `speciesGroups` | Your own grouping of species for edge comparison (see [section 7.3](#73-comparing-interactions-across-species-or-groups)). A species can be in one group only. |
| `expression.metric` | `abundance` or `log2fc`. |
| `expression.values` | protein → condition → number. Missing, `null` or non-finite means not measured, which counts as inactive. |

### Validation

Structural errors throw `NetworkDataError`: duplicate or empty ids, a node id starting with a reserved prefix (`cmp:`, `og:`, `hub:`, `solo:`, `clone:`, `edge:`, `oge:`, `hubedge:`, `identity:`, used for generated elements), a species in two groups, a malformed compartment, species, group or orthogroup. Recoverable problems do not throw. The item is dropped or repaired and a message is collected in `net.warnings`:

- an edge to an unknown node is ignored;
- duplicate interactions (the same pair, in either direction) are merged, keeping the highest weight;
- self-loops are ignored, and a non-finite edge weight becomes 1;
- compartment assignments without id or with a non-positive score are ignored;
- annotations without usable string values are ignored;
- unknown orthogroup members are dropped;
- a protein listed in several orthogroups keeps its first one;
- orthogroups with fewer than two members are ignored;
- unknown species in a species group are ignored, and a group with no species on any node is dropped;
- expression values for unknown proteins are ignored;
- more than 3 species or groups are present (edge analysis then needs groups).

Always check `net.warnings` after loading.

---

## 4. Compartment modes

Choose with `compartmentMode` at creation or `net.setCompartmentMode(mode)`.

| Mode | What you see | Use it when |
|---|---|---|
| `pie` | One node per protein. Pie slices show the compartment fractions. | You want a compact default view. |
| `clones` | One node per (protein, compartment), inside a box per compartment, linked by dashed identity edges. | The question is which compartment an interaction happens in. |
| `bubbles` | One node per protein. A bubble outlines each compartment. | You want one node per protein but visible regions. Needs `cytoscape-bubblesets`. |
| `orthogroups` | Pie nodes with a dashed box per orthogroup. Species is shown as a halo. | You want to see the member proteins of each orthogroup. |
| `orthogroup-nodes` | **One node per orthogroup.** The pie shows species composition, and size shows member count. Ungrouped proteins are dotted singleton nodes. | Cross-species integration (section 7). |

Switching mode clears the layout cache but keeps the active context.

<table>
<tr><td width="50%" valign="top"><img src="images/mode-pie.webp" alt="<code>pie</code>: one node per protein; slices are compartments, the halo is the species. With fcose, each protein sits in the box of its main compartment." width="400"><br><sub><code>pie</code>: one node per protein; slices are compartments, the halo is the species. With fcose, each protein sits in the box of its main compartment.</sub></td><td width="50%" valign="top"><img src="images/mode-clones.webp" alt="<code>clones</code>: one node per protein and compartment, linked by dashed identity edges." width="400"><br><sub><code>clones</code>: one node per protein and compartment, linked by dashed identity edges.</sub></td></tr>
<tr><td width="50%" valign="top"><img src="images/mode-bubbles.webp" alt="<code>bubbles</code>: one node per protein; a Bubble Set outlines each compartment." width="400"><br><sub><code>bubbles</code>: one node per protein; a Bubble Set outlines each compartment.</sub></td><td width="50%" valign="top"><img src="images/mode-orthogroups.webp" alt="<code>orthogroups</code>: a dashed box around the members of each orthogroup." width="400"><br><sub><code>orthogroups</code>: a dashed box around the members of each orthogroup.</sub></td></tr>
<tr><td width="50%" valign="top"><img src="images/mode-orthogroup-nodes.webp" alt="<code>orthogroup-nodes</code>: one node per orthogroup, the pie shows its species; ungrouped proteins are dotted." width="400"><br><sub><code>orthogroup-nodes</code>: one node per orthogroup, the pie shows its species; ungrouped proteins are dotted.</sub></td><td></td></tr>
</table>

The images in this manual are ContextNet's own PNG export of the demo's synthetic network (110 proteins in three species, six compartments), made with `npm run manual:images`.

### Compartment hints

In `pie`, `clones`, `orthogroups` and `orthogroup-nodes` modes, `net.setCompartmentHints()` draws a faint territory per compartment behind the nodes. A node in two compartments sits in the overlap.

```ts
net.setCompartmentHints();                                  // defaults
net.setCompartmentHints({ minFraction: 0.3, opacity: 0.12 });
net.setCompartmentHints(null);                              // off
net.setCompartmentHints({ style: 'territories', by: 'trait' }); // hints from an annotation instead of the compartments
```

`by` (default `'compartment'`) is any key from `net.overlayKeys`. It lets the hints and the `setBubbleBy` bubbles show different things, for example territories by compartment with bubbles by trait, or the reverse. Nodes without a value of the key add nothing to the territories, so unannotated nodes stay outside them.

`minFraction` (default 0.2) is the minimum share of a compartment for a node to count as carrying it; 0 includes every compartment. `opacity` (default 0.09) is the fill opacity; 0 draws outlines only. For orthogroup nodes the shares are pooled over the members visible under the current context. Needs `cytoscape-bubblesets`. Not drawn in `bubbles` mode, which already draws compartment bubbles.

<img src="images/hints-territories.webp" alt="Pie nodes over compartment territories" width="560">

<sub><code>setCompartmentHints({ style: 'territories' })</code> with the anchored layout (λ = 0.3): each compartment is a background region, and proteins in two compartments sit near the border.</sub>

---

## 5. Expression contextualisation

Reduce the full reference network to what is active in one condition.

```ts
const result = net.contextualize({
  condition: 'heat_1h',
  threshold: 1,
  direction: 'both',      // 'up' | 'down' | 'both' (log2fc only)
  keepLinkers: true,
  minActiveNeighbors: 2,
  minEdgeWeight: 0,
  hideIsolated: false,
  maxP: 0.05,             // optional, needs expression.pValues
  unmeasured: 'keep',     // or 'inactive' (default)
  display: 'hide',        // or 'dim'
});
```

| Option | Effect |
|---|---|
| `condition`, `threshold` | `abundance`: active if `value ≥ threshold`. `log2fc`: active if `\|value\| ≥ threshold`. |
| `direction` | Restricts log2fc to up (`≥ t`) or down (`≤ −t`). With abundance data only `'both'` is allowed; `'up'`/`'down'` throw a `ContextError`. |
| `keepLinkers` | Keeps inactive proteins that bridge at least `minActiveNeighbors` active ones, so signalling paths are not cut. |
| `minEdgeWeight` | Drops weak interactions. |
| `hideIsolated` | Drops visible proteins that have no visible edge. |
| `maxP` | Also requires `p ≤ maxP` from `expression.pValues`; a protein without a p-value for the condition is then not active. |
| `unmeasured` | Proteins with no value for the condition, typically other species when each condition was measured in one. `'inactive'` (default) treats them like non-responders. `'keep'` shows them faded with a dotted outline (class `unmeasured`), with the interactions among them; they never count as active or linker. |
| `display` | `hide` sets `display:none`. `dim` fades the inactive part so the global mental map is kept. |

A **visible edge** has both ends visible, at least one end active (or, with `unmeasured: 'keep'`, both ends unmeasured), and a weight of at least `minEdgeWeight`. Empty compartment boxes and orthogroup boxes disappear.

Nodes get the data fields `expr`, `ctxColor` and `ctxSize`. The colour scale is blue–white–red for log2FC and sequential for abundance. A node's border shows its value.

Nothing is removed from the graph. `clearContext()` restores everything, and positions are kept.

<table>
<tr><td width="50%" valign="top"><img src="images/context-full.webp" alt="The full reference network (110 proteins)." width="400"><br><sub>The full reference network (110 proteins).</sub></td><td width="50%" valign="top"><img src="images/context-condition.webp" alt="<code>contextualize({ condition: 'drought_1h', threshold: 1, keepLinkers: true })</code>: only the proteins changed at least two-fold, the linkers between them, and their interactions." width="400"><br><sub><code>contextualize({ condition: 'drought_1h', threshold: 1, keepLinkers: true })</code>: only the proteins changed at least two-fold, the linkers between them, and their interactions.</sub></td></tr>
</table>

`contextualize` returns a `ContextResult` with the `active`, `linkers`, `visibleNodes` and `visibleEdges` sets and a `stats` summary. `net.getContext()` returns the same result later. A Cytoscape `contextualize` event is emitted on every change.

In `orthogroup-nodes` mode a group is shown when any member is. Its pie, size, border colour and edge widths are recomputed from what remains. For log2FC the border shows the strongest change among the shown members (data field `expr`), so an up- and a down-regulated paralog do not cancel to white; a double border (`exprMixed`) marks orthogroups whose active members change in both directions. For abundance the mean is used.

---

## 6. Layout

```ts
await net.layout({ scope: 'visible', cache: true, fit: true });
```

| Option | Default | Meaning |
|---|---|---|
| `algorithm` | `'fcose'` | `'fcose'` or `'anchored'`. |
| `scope` | `'visible'` | `'visible'` lays out only what is shown. `'all'` keeps every element in the layout (use with `display: 'dim'`). |
| `cache` | `true` | Positions are cached per (mode, context, layout settings). Returning to a seen state is instant. |
| `fit` | `true` | Fit the viewport afterwards. |
| `fcose` | `{}` | Extra options merged into the fcose options. |
| `seed` | `1` | Seed of the random start: the same view always gets the same layout. Another number gives another arrangement, `null` a different one every time. |
| `tries` | 5 for small networks, else 1 | fCoSE only: number of random starts; the one with the fewest edge crossings is kept. Small = up to 150 nodes and 600 edges. |
| `avoidOverlap` | `true` | Afterwards, move apart nodes that overlap (labels included), then boxes, each as a whole, so that no protein appears in a compartment it does not belong to. |
| `incremental` | `false` | Start from the current positions (fCoSE without randomisation; the anchored layout from each node's position instead of its anchor). Use it when switching conditions: nodes move 2–4× less than with a fresh fCoSE layout. Never cached. |

`net.clearLayoutCache()` forgets the cached positions.

<table>
<tr><td width="50%" valign="top"><img src="images/layout-fcose.webp" alt="<code>fcose</code>: structure-driven, with a compound box per compartment." width="400"><br><sub><code>fcose</code>: structure-driven, with a compound box per compartment.</sub></td><td width="50%" valign="top"><img src="images/layout-anchored.webp" alt="<code>anchored</code> (fixed centres, λ = 0.3): positions follow the compartment annotations, without boxes." width="400"><br><sub><code>anchored</code> (fixed centres, λ = 0.3): positions follow the compartment annotations, without boxes.</sub></td></tr>
</table>

### 6.1 fcose

Structure-driven. Compartment boxes are compound nodes, and clones are held together by identity edges.

### 6.2 Anchored, annotation-driven layout

No edges are added. Each protein gets an *anchor* computed from its annotations, and a force layout (edge springs, repulsion, anchor pull) places the nodes.

```ts
await net.layout({
  algorithm: 'anchored',
  anchored: {
    centres: 'emergent',                          // or 'fixed'
    strength: 0.3,
    features: [{ key: 'compartments' }, { key: 'pathway', weight: 0.7 }],
  },
});
```

How the anchor is built:

1. **Term vector per protein.** The vector holds compartments plus any annotation keys listed in `features`. Each term is IDF-weighted, `ln(1 + N/df)`, so a rare term counts more than a common one. The vector is then normalised to sum 1. Terms carried by more than `maxFraction` (0.8) of all nodes are dropped, unless they are all a protein has. Only the `maxTerms` (400) most frequent terms are kept.
2. **Term map.** Terms are placed in 2D by MDS on weighted-Jaccard distance. Terms that occur on the same proteins end up close together.
3. **Anchor.** The weighted mean of the protein's term positions. A protein only in the nucleus sits in the nucleus region. A protein in nucleus and cytosol sits between them.
4. **Simulation.** Springs, repulsion and the anchor pull.

Proteins without an anchor:

- **When it happens.** A protein has no term left: it has no compartment prediction and no value under the `features` keys, or its only terms fall outside the `maxTerms` kept. It then gets no term vector and therefore no anchor.
- **Start position.** It starts at the mean position of its anchored neighbours, or at a random position if it has none.
- **During the simulation.** It feels no anchor pull and is placed by edge springs and repulsion alone, like in a plain force layout. A weak pull toward the centre, applied to every node, keeps isolated ones from drifting off.
- **What you see.** Unannotated proteins sit next to their interaction partners instead of in a term region. Missing annotation never moves a protein to an arbitrary region, and never stops the layout.
- **Orthogroup nodes.** Pooling skips members without an anchor. An orthogroup node gets no anchor only if none of its pooled members has one.

| Option | Default | Meaning |
|---|---|---|
| `centres` | `'fixed'` | `'fixed'`: the term map is computed once and stays fixed, so layouts are comparable between contexts. `'emergent'`: term centres drift to the mean position of their nodes, so regions follow the network. |
| `strength` (λ) | 0.3 | Pull toward the anchor. 0 gives a pure network layout. Higher values give tighter functional grouping and more edge crossings. |
| `features` | compartments | Annotation keys that shape the anchor, each with an optional `weight`. |
| `maxFraction`, `maxTerms` | 0.8, 400 | Vocabulary limits. |
| `iterations`, `idealEdgeLength`, `scale`, `seed` | 300, 75, 1, 1 | Simulation controls. The layout is deterministic for a given seed. |
| `orthogroupPooling` | `'members'` | `orthogroup-nodes` mode: how an orthogroup's anchor is built from its members. `'members'`: mean over member proteins (a species with many paralogs weighs more). `'species'`: mean within each species, then over species (each species counts once). |

Notes:

- Works in `pie`, `bubbles` and `orthogroup-nodes` modes. In `clones` and `orthogroups` (compound boxes) it falls back to fcose with a console warning, because a box must enclose its members.
- The layout runs in short time slices, so the page stays responsive on large networks. While it runs, the core emits `layoutprogress` with the fraction done (`cy.on('layoutprogress', (e, f) => ...)`). Calling `layout()` again abandons a running anchored layout. `runAnchoredAsync` and the synchronous `runAnchored` are also exported.
- In anchored layouts the compartment boxes are hidden (class `box-off`). Combine with `setCompartmentHints()` to keep a visual cue.
- Orthogroup nodes are anchored by the pooled term vectors of their member proteins (see `orthogroupPooling`). Under an expression context only the visible members are pooled, like the node's pie and size. The term map itself is always built from the proteins, so orthogroup and protein views share one map.
- Do not use an exploratory annotation such as `trait` as a layout feature if you also overlay it as a bubble. The overlay is no longer independent evidence.
- With thousands of distinct terms use a coarse vocabulary (e.g. GO slim). A 2D map cannot separate them.

---

## 7. Multispecies analysis

### 7.1 Orthogroup boxes

`orthogroups` mode draws one dashed box per orthogroup around the member proteins. Species is shown as a halo.

### 7.2 Collapsed orthogroup view

`orthogroup-nodes` mode collapses each orthogroup to one node. With 2 or 3 species or groups, the default is one edge per orthogroup pair, coloured by which of them have the interaction (section 7.3), without paralog self-loops. `setEdgeView({ style: 'split' })` aggregates edges per (orthogroup pair, species) instead: an edge is then coloured by species when both interactors belong to it, and grey when they are from different species. Width follows the number of underlying interactions. A within-orthogroup interaction (paralog–paralog) becomes a self-loop, shown once you set an edge view of your own.

### 7.3 Comparing interactions across species or groups

The question: *is this interaction present in species A but absent in B?*

**Analysis units.** Groups you define in `speciesGroups` are one unit each. Every ungrouped species is a unit of its own. **At most 3 units** are supported. With more, loading adds a warning and `setEdgeView` throws until you define groups.

```ts
net.units;                                   // [{ id, label, color, species }]
net.setEdgeView({ style: 'merged' });        // one edge per orthogroup pair
net.setEdgeView({ style: 'split' });         // one edge per orthogroup pair and species
net.setEdgeView(null);                       // back to the default for the data
net.edgeAnalysis();
```

**Testable vs absent.** For a pair of orthogroups, a unit is *testable* if, for at least one species in it, both orthogroups have members of that species. A paralog self-loop needs at least two members of the same species. The interaction is *present* in a unit if two members of the same species in that unit interact (an interaction between two species of one group counts as cross-species). It is *absent* only where it is testable and not present. A unit where one orthogroup has no member does not count as absent, because nothing could have been observed there.

**Edge categories** (merged style, in `edge.data('category')`):

| Category | Label shown | Condition | Drawn |
|---|---|---|---|
| `conserved` | recorded in all | present in all testable units, testable in ≥ 2 | teal |
| `partial` | recorded in some | present in several, but not all, testable units | amber |
| `specific` | recorded in one | present in exactly one unit although testable in ≥ 2 | that unit's colour, dashed |
| `untestable` | not comparable | testable in fewer than 2 units | grey, dotted |
| `cross` | cross-species only | only interactions between different species | grey |

"Recorded" means present in the input at the analysis cut-off (`CATEGORY_LABELS` and `CATEGORY_NOTE` are exported for your own legends).

<img src="images/species-merged.webp" alt="Orthogroup nodes with merged edges" width="520">

<sub><code>orthogroup-nodes</code> with <code>setEdgeView({ style: 'merged' })</code>: teal edges are recorded in all units, dashed edges in one unit only (green: <i>A. thaliana</i>, magenta: monocots), dotted grey edges are not comparable, and loops are paralog interactions.</sub>

Each merged edge also carries `conservation` (present ÷ testable, or `null`), `present`, `testable`, `count` and `indices` (indices into the original edge list, so you can list the underlying protein pairs).

**Filter** (hides edges, keeps the graph):

```ts
net.setEdgeView({
  style: 'merged',
  filter: {
    include: ['Ath'],        // present in all these units
    absent: ['monocots'],    // testable and absent in all these units
    minUnits: 1,             // present in at least n units
    minConservation: 0.5,    // present ÷ testable (needs testable in ≥ 2 units)
    selfLoops: false,        // hide paralog self-loops
  },
});
net.setEdgeView({ style: 'merged', filter: null });   // clear
```

**Summary** of the pairs currently shown, respecting the filter and the expression context:

```ts
net.edgeAnalysis();
// { units, pairs, conserved, partial, specific, untestable, crossOnly, perUnit: { monocots: 34, Ath: 14 } }
```

### 7.4 Integrating across crops by annotation

Combine the collapsed view with an overlay (section 8):

```ts
net.setCompartmentMode('orthogroup-nodes');
net.setBubbleBy('trait', { minSpecies: 2 });
```

Each bubble then outlines orthogroups whose members share a trait term in at least two species.

---

## 8. Annotation overlays

```ts
net.setBubbleBy('pathway');                      // one bubble per value over all visible nodes carrying it
net.setBubbleBy('trait', { minSpecies: 2 });     // only values seen in ≥ 2 species
net.getAnnotationGroups();                       // [{ value, color, proteins, nodeIds, species }]
net.annotationKeys;                              // annotation keys
net.overlayKeys;                                 // 'compartment' + the annotation keys
net.setBubbleBy('compartment');                  // one bubble per compartment (localisation)
net.setBubbleBy('pathway', { avoid: true });     // route outlines around non-members (default 'auto': up to 200 shown nodes)
net.setBubbleBy(null);                           // remove
```

The key `'compartment'` is reserved for the compartments, so keep annotation names such as `localisation` for something else (the datasets store where a compartment came from as `localisation_source`).

- Values carried by one node are skipped.
- Overlays follow contextualisation: hidden nodes drop out.
- Independent of the compartment mode. Needs `cytoscape-bubblesets`.
- Use `getAnnotationGroups()` to build a legend. Colours match the overlays.

<img src="images/overlay-pathway.webp" alt="Bubbles by pathway" width="560">

<sub><code>setBubbleBy('pathway')</code> on pie nodes (anchored layout): one outline per pathway, routed around proteins that are not members.</sub>

---

## 9. Metrics and the case study

`net.metrics()` describes what is currently shown:

| Field | Meaning |
|---|---|
| `visibleNodes`, `visibleEdges` | Shown counts. |
| `edgeCrossings` | Pairs of crossing interactions (straight lines) in the **current layout**, so call it after `layout()`. In `clones` mode an interaction drawn in several compartments counts once per crossing pair. |
| `nodesPerCompartment`, `maxNodesPerCompartment` | Visible proteins per compartment, counting a protein in every compartment it carries. |
| `nodesPerPrimaryCompartment`, `maxNodesPerPrimaryCompartment` | Visible proteins per primary compartment (each protein counted once). |

Both per-compartment counts are computed from the data, not from the drawing, so they are identical in every compartment mode and can be compared across modes. In `orthogroup-nodes` mode they count the visible member proteins of the shown orthogroups.

The helpers `countCrossings(segments)` and `segmentsCross(a, b)` are exported for use outside the controller.

### Reproducible case study

```bash
npm run case-study                  # markdown tables
npm run case-study -- --csv         # CSV
npm run case-study -- --runs=50     # more repeats (default 20; fcose is randomised)
npm run case-study -- --seed=7      # another random seed (default 42); same seed, same numbers
```

It runs every compartment mode on the synthetic demo network, full against contextualised, and compares the layout algorithms (crossings and compartment *cohesion*: the mean distance between proteins sharing a primary compartment divided by the mean distance between all other pairs; lower means tighter groups).

---

## 10. API reference

### Creating

| Call | Description |
|---|---|
| `cy.contextnet({ data, compartmentMode? })` | Create the controller. Optional `style` and `applyDefaultStyle: false` control the stylesheet. |
| `cy.contextnet()` | Return the existing controller. |
| `net.destroy()` | Remove overlays and listeners. |

### Controller methods

| Method | Description |
|---|---|
| `setData(data)` | Replace the data. Keeps the mode and clears the context. |
| `setCompartmentMode(mode)` | See section 4. |
| `setCompartmentHints(opts \| boolean \| null)` | Faint territories or outlines, by compartment or (`by`) any annotation. |
| `contextualize(options)` → `ContextResult` | Section 5. |
| `clearContext()`, `getContext()` | Reset or read the context. |
| `layout(options)` → `Promise<void>` | Section 6. |
| `clearLayoutCache()` | Forget cached positions. |
| `setBubbleBy(key \| null, { minSpecies?, avoid? })` | Annotation overlays. `avoid` (`true`, `false`, `'auto'`) routes each outline around nearby non-members. |
| `exportSvg(options?)` / `exportPng(options?)` | The visible network with the active overlays as an SVG string / PNG `Blob`, framed on the network (independent of pan and zoom). Options: `padding` (40), `scale` (PNG, 2), `background` ('#ffffff' or 'transparent'), `labels`, `legend`, `fontSize`. Territories are embedded as an image, everything else is vector. Needs a core with a style engine; overlays need a DOM; `exportPng` needs a browser. |
| `getAnnotationGroups(key?)` | Overlay groups. |
| `setEdgeView({ style?, filter? })` | Section 7.3. |
| `edgeAnalysis()` | Section 7.3. |
| `metrics()` | Section 9. |
| `getProteinNodeIds(pid)` | Cytoscape ids that represent a protein. There are several in `clones` mode and one orthogroup node in the collapsed view. |
| `stylesheet()` | The default stylesheet, to extend. |

### Controller properties

`compartmentMode`, `warnings`, `conditions`, `metric`, `compartments`, `species`, `units`, `orthogroups`, `annotationKeys`, `bubbleBy` (active overlay key).

### Exports

`ContextNet`, `computeContext`, `normalizeNetwork`, `NetworkDataError`, `ContextError`, `buildElements`, `buildFeatureSpace`, `runAnchored`, `computePairStats`, `categoryOf`, `conservationOf`, `passesFilter`, `defaultStylesheet`, `divergingColor`, `sequentialColor`, `sizeFor`, `countCrossings`, `segmentsCross`, `MAX_ANALYSIS_UNITS`, and all types (`NetworkData`, `LayoutOptions`, `EdgeFilter`, `EdgeAnalysis`, …).

### Errors

| Error | When |
|---|---|
| `NetworkDataError` | Invalid input data. |
| `ContextError` | No expression data, unknown condition, non-finite threshold. |
| `Error` | `setEdgeView` with more than 3 units or an unknown unit id. `edgeAnalysis()` outside `orthogroup-nodes`. `setBubbleBy` with an unknown key. |

---

## 11. Styling and CSS classes

The default stylesheet is applied unless `applyDefaultStyle: false`. Extend it through `net.stylesheet()` or the `style` option.

| Class | Element |
|---|---|
| `protein` | protein node (pie, bubbles, orthogroups modes) |
| `compartment`, `orthogroup` | compound boxes. `box-off` hides compartment boxes in the anchored layout. |
| `ogroup`, `singleton` | collapsed orthogroup nodes |
| `interaction`, `identity`, `hubedge` | edge types (`cross` marks cross-species interactions) |
| `hub` | invisible compartment hub nodes used by `bubbles` mode layout |
| `ogedge`, `ogmerged` | collapsed-view edges, and the merged style |
| `active`, `linker` | context roles |
| `ctx-hidden`, `ctx-dim` | context display state |
| `ef-off` | edge hidden by an edge filter |

Useful data fields: `expr`, `ctxColor`, `ctxSize` (nodes under a context); `category`, `conservation`, `present`, `testable`, `indices`, `count` (collapsed-view edges).

---

## 12. Running the demo

```bash
npm install
npm run dev            # http://localhost:5173 by default
npm run build:demo     # static build in demo-dist/
```

The published demo is at https://bjoernoest.github.io/cytoscapejs_contextnet/.

<img src="images/demo.jpg" alt="The demo page" width="760">

The demo opens the core ABA module (*A. thaliana*, *O. sativa*, *Z. mays*). The numbered buttons are guided views of the same data: every protein, gene families, the links recorded in every comparable species, those links by compartment, and the response to a condition. Each view sets the sidebar controls, so the sidebar shows how it was made, and has its own address, e.g. `?data=aba_core&view=shared` (`raw`, `families`, `shared`, `cell`, `response`). `?data=<name>` loads `datasets/<name>.json`, `?data=synthetic` the generated network used for the images in this manual, and `?view=plain` starts from ContextNet's defaults.

The sidebar offers:

- **View and overlays**: mode, bubbles by (compartment or any annotation), background hints with hints by (compartment or any annotation), only values spanning ≥ 2 species
- **Interactions**: evidence layer, split or merged style, and filters such as "recorded in every comparable species" or "recorded in one species only"
- **Expression context**: condition, direction, threshold, linkers, isolated, display
- **Layout**: fcose or anchored (emergent / fixed), λ, extra feature
- **Expand gene families**, **Analysis** (description, conservation test, enrichment) and **Counts**

---

## 13. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `bubbles` mode, overlays or hints draw nothing | `cytoscape-bubblesets` is not registered. Call `cytoscape.use(bubbleSets)`. |
| `setEdgeView` throws "at most 3" | More than 3 species or groups. Add `speciesGroups`. |
| Anchored layout looks like fcose in `clones` or `orthogroups` | It is not supported for compound boxes and falls back. Use `pie`, `bubbles` or `orthogroup-nodes`. |
| `edgeCrossings` is 0 or odd | Call `metrics()` after `await net.layout()`. |
| Layout jumps between runs | Both layouts are deterministic for a given `seed` (default 1). `seed: null` or another version of Cytoscape.js or fCoSE changes the fcose layout. |
| Nothing visible after `contextualize` | The threshold is too strict, or the condition has no values. Check `net.getContext().stats`. |
| Orthogroup missing | It had fewer than two valid members. Check `net.warnings`. |
| Unexpected number of units | Species that appear on no node are ignored. Species not in any group are separate units. |
| Headless tests (Node) | Create Cytoscape with `{ headless: true, styleEnabled: true }` and call `cy.destroy()` when done. |
