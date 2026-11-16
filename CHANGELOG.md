# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Added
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
