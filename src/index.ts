import { ContextNet } from './contextnet';
import type { ContextNetOptions } from './types';
import type { Core, StylesheetJson } from 'cytoscape';

export { ContextNet } from './contextnet';
export { computeContext, ContextError } from './context';
export { normalizeNetwork, NetworkDataError, UNASSIGNED_ID, DEFAULT_LAYER, withLayers } from './normalize';
export { removeOverlaps } from './overlap';
export type { Rect } from './overlap';
export { countCrossings, segmentsCross } from './metrics';
export type { HairballMetrics, Segment, Point } from './metrics';
export { buildFeatureSpace, anchorPurity, smacof, stress1, runAnchored, runAnchoredAsync, anchoredSteps } from './anchored';
export { computePairStats, categoryOf, conservationOf, passesFilter, CATEGORY_LABELS, CATEGORY_NOTE } from './edges';
export { MAX_ANALYSIS_UNITS, COMPARTMENT_KEY } from './types';
export type { ExportOptions } from './export';
export { attachKeyboard } from './a11y';
export type { KeyboardHost } from './a11y';
export { conservationTest, enrichmentRows, hypergeometricUpper, benjaminiHochberg } from './stats';
export { buildElements, orthogroupNodeId } from './elements';
export { defaultStylesheet } from './style';
export { placeTerritoryLabels, computeTerritoryField, defaultBandwidth, territoryQuality } from './territories';
export type { Obstacle, TerritoryField, TerritoryPoint, TerritoryRegion, TerritoryFieldOptions, TerritoryQuality } from './territories';
export { divergingColor, sequentialColor, sizeFor } from './colors';
export type * from './types';

type CreateOptions = ContextNetOptions & { style?: StylesheetJson; applyDefaultStyle?: boolean };

declare module 'cytoscape' {
  interface Core {
    /** Create (with options) or return (without) the ContextNet controller. */
    contextnet(options: CreateOptions): ContextNet;
    contextnet(): ContextNet;
  }
}

const SCRATCH_KEY = '_contextnet';

function contextnet(this: Core, options?: CreateOptions): ContextNet {
  const existing = this.scratch(SCRATCH_KEY) as ContextNet | undefined;
  if (!options) {
    if (!existing) {
      throw new Error('cy.contextnet(options) has not been initialised for this instance.');
    }
    return existing;
  }
  existing?.destroy();
  const created = new ContextNet(this, options);
  this.scratch(SCRATCH_KEY, created);
  return created;
}

/** Cytoscape extension registration: `cytoscape.use(register)`. */
export default function register(cytoscape: unknown): void {
  (cytoscape as (type: string, name: string, fn: unknown) => void)('core', 'contextnet', contextnet);
}

// Auto-register for <script> usage.
if (typeof window !== 'undefined') {
  const w = window as unknown as { cytoscape?: { use?: (ext: unknown) => void } };
  w.cytoscape?.use?.(register);
}
