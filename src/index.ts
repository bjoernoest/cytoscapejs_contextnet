import { ContextualNetwork } from './contextual';
import type { ContextualOptions } from './types';
import type { Core, StylesheetJson } from 'cytoscape';

export { ContextualNetwork } from './contextual';
export { computeContext, ContextError } from './context';
export { normalizeNetwork, NetworkDataError, UNASSIGNED_ID } from './normalize';
export { countCrossings, segmentsCross } from './metrics';
export type { HairballMetrics, Segment, Point } from './metrics';
export { buildFeatureSpace, runAnchored } from './anchored';
export { computePairStats, categoryOf, conservationOf, passesFilter } from './edges';
export { MAX_ANALYSIS_UNITS } from './types';
export { buildElements, orthogroupNodeId } from './elements';
export { defaultStylesheet } from './style';
export { divergingColor, sequentialColor, sizeFor } from './colors';
export type * from './types';

type CreateOptions = ContextualOptions & { style?: StylesheetJson; applyDefaultStyle?: boolean };

declare module 'cytoscape' {
  interface Core {
    /** Create (with options) or return (without) the ContextNet controller. */
    contextual(options: CreateOptions): ContextualNetwork;
    contextual(): ContextualNetwork;
  }
}

const SCRATCH_KEY = '_contextnet';

function contextual(this: Core, options?: CreateOptions): ContextualNetwork {
  const existing = this.scratch(SCRATCH_KEY) as ContextualNetwork | undefined;
  if (!options) {
    if (!existing) {
      throw new Error('cy.contextual(options) has not been initialised for this instance.');
    }
    return existing;
  }
  existing?.destroy();
  const created = new ContextualNetwork(this, options);
  this.scratch(SCRATCH_KEY, created);
  return created;
}

/** Cytoscape extension registration: `cytoscape.use(register)`. */
export default function register(cytoscape: unknown): void {
  (cytoscape as (type: string, name: string, fn: unknown) => void)('core', 'contextual', contextual);
}

// Auto-register for <script> usage.
if (typeof window !== 'undefined') {
  const w = window as unknown as { cytoscape?: { use?: (ext: unknown) => void } };
  w.cytoscape?.use?.(register);
}
