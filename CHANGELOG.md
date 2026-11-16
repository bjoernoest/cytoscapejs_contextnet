# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Added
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

## [0.1.0]
- Initial version: pie / clone / bubble compartment modes, orthogroup views, expression contextualisation, anchored layout, edge analysis.
