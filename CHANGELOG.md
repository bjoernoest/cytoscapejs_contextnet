# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [0.3.0] - 2026-12-22

Layouts no longer place compartment boxes on top of each other, and the same view always gets the same layout. `cytoscape-contextnet` and `dash-contextnet` share the version number.

**Upgrading from 0.2.x**
- Collapsed views (`orthogroup-nodes`) of 2 or 3 species or groups now start with merged edges and without self-loops. For the previous view, call `net.setEdgeView({ style: 'split' })`, or pass `edge_view={'style': 'split'}` in Dash.
- Layouts look different from 0.2.x, and lines are somewhat longer: on the bundled networks fCoSE has 3-8 % more edge crossings. `layout({ avoidOverlap: false, seed: null, tries: 1 })` behaves as before.

### Added
- `LayoutOptions.seed` (default 1, `null` = random): the fCoSE layout is now the same every time for the same view. Its crossings differed up to twofold between runs. `LayoutOptions.tries` keeps the best of several starts (5 by default for up to 150 nodes and 600 edges).
- `LayoutOptions.avoidOverlap` (default true): nodes with their labels, and then compartment and orthogroup boxes, are moved apart after every layout. `removeOverlaps` is exported.
- `setEdgeView(null)` returns to the default edge view for the data.
- Demo: guided views (every protein, gene families, shared links, place in the cell, response) that set the same controls as the sidebar, each with its own address (`?data=aba_core&view=shared`). `?view=plain` keeps ContextNet's defaults; the capture and benchmark scripts use it.
- Demo: works on a phone (controls in a sheet, network first).

### Fixed
- Compartment boxes could overlap after an fCoSE layout, which drew proteins inside compartments they do not belong to: on average 52 of 352 proteins in `aba_core`, 33 of 170 in `photo_core` and 9 of 141 in `flowering_time` (20 runs each), now none.
- Keyboard support: Enter / Space on an orthogroup announced the opposite of what happened ("Collapsed" after expanding). It now reads the state after the toggle, and stays silent on nodes that are not orthogroups.
- Node ids starting with `mx:` are rejected like the other reserved prefixes; they could collide with the member-level edges of an expanded orthogroup.
- The browser scripts (figure capture, `bubble-check.ts`, `bench-browser.ts`) left the demo's Vite server running after they finished, and a later run on the same port silently used the old server. They now share `scripts/lib/demo-server.ts`, which stops Vite itself and refuses a port that is already in use.
- `scripts/bubble-check.ts` read the bubble metadata from a field that moved in the module split.

### Changed
- **Default edge view** in `orthogroup-nodes` mode: with 2 or 3 species or groups, one edge per orthogroup pair coloured by which of them have it, without paralog self-loops. `setEdgeView({ style: 'split' })` gives the previous default. The same applies to `edge_view=None` in `dash-contextnet`.
- Territory labels are placed clear of nodes, node labels and (in networks with up to 150 edges) edges, on screen and in exports, with a light outline. `placeTerritoryLabels` is exported.
- The anchored layout is about 3 times faster at 500 proteins and 6 times at 2,000. Rounding differs, so positions differ slightly from earlier versions.
- The evaluation scripts pass `seed: null, tries: 1` and keep their own seeds; the tables in `docs/figures/data` are regenerated.
- Demo: opens the core ABA module instead of the synthetic network (now `?data=synthetic`); the legend lists only what the current filter can show; the "only in one species" edge filters follow the species or groups of the dataset.
- The anchored layout computes fixed-centre anchors once per run instead of once per iteration (same positions, less work).
- Internal clean-up without changes to results: one seeded generator (`src/random.ts`) for layouts, tests, the demo and the benchmarks; shared helpers for expression colouring, the hidden/dimmed class, layout snapshots, orthogroup node and edge sizes and the drawn bubble groups; the 20 % compartment share is one constant.
- `src/contextnet.ts` (2,180 lines) is split into modules that share one `Scene`: `render.ts` (elements and context classes), `expansion.ts` (semantic zoom), `layout.ts`, `overlays.ts` (bubbles and territories), `describe.ts` (info, search, description, candidates) and `analysis.ts` (metrics and statistics). `ContextNet` keeps the public API and the events; results are unchanged. Helpers used only inside their module are no longer exported from it.
- `docs/MANUAL.md`: what happens to proteins without an anchor in the anchored layout; the default of `centres` is `'fixed'`.
- `scripts/bench.ts` destroys its Cytoscape cores, so it exits when done.
- Figure pipeline: `scripts/capture-figures.ts` can share positions between panels, label only chosen nodes, crop insets, hide elements and mark nodes inside a foreign Bubble Set, and writes each panel's legend to a sidecar file; `docs/figures/compose.py` draws one legend per figure from them.

## [0.2.1] - 2026-12-06

First releases from GitHub: `cytoscape-contextnet` 0.2.1 on npm and `dash-contextnet` 0.2.1 on PyPI (0.2.0 of both was the first upload; this release adds the images to their package pages).

### Added
- Figures in `README.md`, `docs/MANUAL.md` and the `dash-contextnet` README: every compartment mode, contextualisation, both layouts, merged species edges, annotation bubbles and the demo page (`docs/images/`, `npm run manual:images`).
- `dash-contextnet` (`python/dash_contextnet/`): a Plotly Dash component for PyPI with ContextNet, Cytoscape.js, cytoscape-fcose and cytoscape-bubblesets in one bundle, licence notices included. `examples/dash` uses it instead of copying bundles into `assets/`.
- GitHub Actions: `pages.yml` deploys the demo to GitHub Pages; `release.yml` publishes to npm and PyPI on version tags after the full CI, both with trusted publishing (no tokens).

### Changed
- The repository moved to GitHub (https://github.com/bjoernoest/cytoscapejs_contextnet); demo at https://bjoernoest.github.io/cytoscapejs_contextnet/. `.gitlab-ci.yml` removed.

## [0.2.0] - 2026-12-04

### Added
- `LayoutOptions.incremental`: start a layout from the current positions (fCoSE without randomisation, anchored from current positions); the demo uses it when the condition changes.
- `conservationTest({ minUnits })`: count pairs shared by at least `minUnits` units (e.g. all three species).
- `photo_core` dataset (photorespiration with the aba_core pipeline); `scripts/datasets/build-core.ts` builds both (`build-aba-core.ts` renamed). `aba_core` gains experimental GO biological process (`go_bp_exp`, PLAZA, experimental evidence codes only) and `compartment_source`.
- `flowering_time` gains `trait_curated` (FLOR-ID for Arabidopsis, funRiceGenes for rice) next to the GWAS-based `trait`.
- Analysis scripts: `layout-stability.ts`, `conservation.ts` (10,000 permutations), `cutoff-sensitivity.ts`, `filter-control.ts`, `aba-core-views.ts`, `flowering-example.ts`, `bench-browser.ts`.
- `setBubbleBy(key, { avoid })`: outlines are routed around nearby non-members (Bubble Sets avoid set). Default `'auto'` (on up to 200 shown nodes). Without it, 10–17 % of nodes sat inside another group's bubble when all groups were shown (`scripts/bubble-check.ts`).
- `metrics()` reports `territoryPurity` and `territoryStrayArea`; `territoryQuality(field, points)` is exported. `scripts/territory-quality.ts`, `scripts/lambda-sweep.ts` and `scripts/role-grouping.ts` evaluate the layouts.
- `ContextOptions.unmeasured: 'keep'`: proteins without a value for the condition (e.g. other species) stay visible as *unmeasured* instead of being treated as non-responders; `ContextResult.unmeasured`, `stats.unmeasuredNodes`, `info()` state `'unmeasured'`. Demo checkbox "Keep unmeasured species" (on by default).
- Edge layers: `EdgeInput.layer` and `EdgeInput.scores`; `net.layers`, `net.setEdgeLayers(layers)` (context, layouts, edge analysis and statistics then use only those edges), `layers` event, `withLayers`, `DEFAULT_LAYER`. The demo has an evidence-layer selector.
- `aba_core` dataset: the core ABA module in A. thaliana, rice and maize from PLAZA 5.0 orthogroups, ATTED-II v13 co-expression and direct STRING evidence as separate layers, DeepLoc 2.1 localisation with UniProt/GO as an experimental layer, and ABA expression in Arabidopsis and rice (`scripts/datasets/build-core.ts`).
- `net.anchorDiagnostics()` (term-map stress, anchor purity) and `anchorPurity`, `smacof`, `stress1` exports; a console warning when the term map fits poorly.
- `ExpressionData.pValues` and `ContextOptions.maxP` (p-value filter for contextualisation); the ABA dataset carries the Expression Atlas p-values.
- `CATEGORY_LABELS` and `CATEGORY_NOTE` for legends.
- `scripts/datasets/summary.ts`: generates the dataset tables in `datasets/README.md` and checks README and manifests against the JSON (`--check`, also in CI).
- `.gitlab-ci.yml` with the same jobs as the GitHub workflow.
- Benchmark: warm-up run, median and interquartile range, machine and version details.

- Events: `net.on(name, handler)` and `contextnet:<name>` on the core for `data`, `mode`, `context`, `layout`, `overlay`, `edgeview`, `select`, `expand`, `collapse`.
- Semantic zoom: `expandOrthogroup`, `collapseOrthogroup`, `expandAll`, `collapseAll` and `setSemanticZoom` turn orthogroup nodes into boxes of their member proteins and back.
- Anchored layout in `clones` and `orthogroups` modes (it used to fall back to fcose).
- Selection and linking: `search`, `focus`, `select`, `getSelection`, `info` (tooltips with evidence), `hitTest`, `enableOverlayClick`; `EdgeInput.evidence`.
- Statistics: `conservationTest` (degree-preserving permutation test) and `enrichment` (hypergeometric, Benjamini-Hochberg).
- Accessibility and AI readability: `describe()`, `findCandidates()`, accessible SVG (`role`, `<title>`, `<desc>`, titles on nodes and edges), `enableKeyboard()`; the demo has search, tooltips, ARIA labels and a live region.
- `scripts/stats-check.ts` runs the new statistics on the bundled case studies.
- `net.exportPng()` and `net.exportSvg()`: the visible network with territories, Bubble Sets, pies and a legend, framed on the network.
- `'compartment'` as an overlay key; `setBubbleBy` and `setCompartmentHints({ by })` can show the compartments or any annotation independently (`net.overlayKeys`).
- Territory map (`setCompartmentHints({ style: 'territories' })`).
- Real-data case studies (photorespiration, ABA / drought, flowering time) with a reproducible build pipeline in `scripts/datasets/` and committed raw downloads.
- Demo: `?data=<name>` loader, "Bubbles by" / "Hints by" selectors, Export PNG / SVG buttons.
- CI (lint, format, typecheck, tests, build, browser smoke test, dataset rebuild check), ESLint and Prettier configuration, `.nvmrc`.

- Scaling benchmark (`scripts/bench.ts`), a performance regression test, and a Playwright smoke test of the demo (`npm run test:browser`).
- `npm run figures:capture`: headless capture of the browser figures.

### Changed
- Territory exports are rendered on a finer grid than the live map, so edges are sharper (`TerritoryFieldOptions.minCellFraction`).
- Source files renamed `contextual.ts` -> `contextnet.ts`.
- The annotation recording where a compartment came from is now `localisation_source`.
- Anchored layout: the term map is refined by stress majorisation (SMACOF) after classical MDS, so terms that share few proteins no longer collapse onto each other. Anchored layouts differ from earlier versions.
- Anchored layout: `centres` now defaults to `'fixed'` (was `'emergent'`).
- Edge categories are shown as "recorded in all / some / one", "not comparable" and "cross-species only"; the `category` values are unchanged.

### Fixed
- Annotation bubbles were not drawn at all for data without species (the default `minSpecies: 1` dropped every group).
- Dual-localised proteins whose compartment has no single-compartment members no longer produce NaN in the figure tables.
- Dataset manifests record the STRING cut-off the JSON was assembled with (Arabidopsis 0.95, not 0.9).
- ESLint no longer crawls `examples/` (including a Python virtualenv).

## [0.1.0]
- Initial version: pie / clone / bubble compartment modes, orthogroup views, expression contextualisation, anchored layout, edge analysis.
