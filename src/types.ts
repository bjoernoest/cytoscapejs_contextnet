/** Public data types for cytoscape-contextnet. */

/**
 * - pie / clones / bubbles: see SPEC.md
 * - orthogroups: pie nodes inside one compound box per orthogroup (compartments stay visible as slices)
 * - orthogroup-nodes: collapsed view, one node per orthogroup (pie = species), one edge per
 *   (orthogroup pair, species) where that species has an interaction between members
 */
export type CompartmentMode = 'pie' | 'clones' | 'bubbles' | 'orthogroups' | 'orthogroup-nodes';
export type ExpressionMetric = 'abundance' | 'log2fc';

export interface CompartmentDef {
  id: string;
  label?: string;
  /** CSS hex colour, e.g. "#4e79a7". Auto-assigned when omitted. */
  color?: string;
}

/** A compartment id (score 1) or an id with a prediction score / probability. */
export type CompartmentAssignment = string | { id: string; score?: number };

export interface SpeciesDef {
  id: string;
  label?: string;
  /** CSS hex colour. Auto-assigned when omitted. */
  color?: string;
}

/**
 * A user-defined set of species analysed as one unit (e.g. "monocots"). Edge analysis in
 * 'orthogroup-nodes' mode works on units: each group is one unit and every ungrouped species is its own.
 * At most `MAX_ANALYSIS_UNITS` (3) units are supported.
 */
export interface SpeciesGroupDef {
  id: string;
  label?: string;
  /** CSS hex colour. Auto-assigned when omitted. */
  color?: string;
  /** Species ids (as used in `NodeInput.species`). A species can be in one group only. */
  species: string[];
}

/** An upstream-computed orthogroup (e.g. OrthoFinder). Same-species members are paralogs, others orthologs. */
export interface OrthogroupInput {
  id: string;
  label?: string;
  members: string[];
}

export interface NodeInput {
  id: string;
  label?: string;
  compartments?: CompartmentAssignment[];
  /** Species id; unknown ids get auto colours. */
  species?: string;
  /** Free-form annotations, e.g. { go: ['GO:0006950'], pathway: 'glycolysis' }. See `setBubbleBy`. */
  annotations?: Record<string, string | string[]>;
}

export interface EdgeInput {
  source: string;
  target: string;
  /** Interaction confidence / weight. Defaults to 1. */
  weight?: number;
  /** Provenance of the interaction (method, database, PMID, ...). Shown in tooltips and `info()`; merged for duplicate pairs. */
  evidence?: string | string[];
  /**
   * Evidence layer, e.g. 'coexpression' or 'string'. Layers are kept apart: the same pair in two layers is two
   * interactions, and `setEdgeLayers` chooses which layers are shown and analysed. Default 'default'.
   */
  layer?: string;
  /** Extra numeric scores (e.g. per-channel subscores), shown in `info()`. */
  scores?: Record<string, number>;
}

export interface ExpressionData {
  metric: ExpressionMetric;
  /** Optional; derived from `values` when omitted. */
  conditions?: string[];
  /** protein id -> condition -> value. Missing / null / non-finite = no measurement. */
  values: Record<string, Record<string, number | null | undefined>>;
  /**
   * Optional p-values (state in your data whether raw or adjusted), same shape as `values`.
   * Used by `ContextOptions.maxP`. Values outside [0, 1] are ignored.
   */
  pValues?: Record<string, Record<string, number | null | undefined>>;
}

export interface NetworkData {
  compartments?: CompartmentDef[];
  species?: SpeciesDef[];
  speciesGroups?: SpeciesGroupDef[];
  orthogroups?: OrthogroupInput[];
  nodes: NodeInput[];
  edges: EdgeInput[];
  expression?: ExpressionData;
}

/* ---------- normalised form ---------- */

export interface CompartmentShare {
  id: string;
  /** Fraction in (0, 1]; all shares of a node sum to 1. */
  fraction: number;
}

export interface NormalizedNode {
  id: string;
  label: string;
  /** Sorted by descending fraction; never empty. */
  compartments: CompartmentShare[];
  primary: string;
  species?: string;
  /** key -> distinct values */
  annotations: Record<string, string[]>;
}

export interface NormalizedOrthogroup {
  id: string;
  label: string;
  /** Protein ids present in the network (at least 2). */
  members: string[];
  /** Distinct species of the members (undefined species are skipped). */
  species: string[];
}

export interface AnnotationGroup {
  value: string;
  color: string;
  /** Visible protein ids carrying this value. */
  proteins: string[];
  /** Visible Cytoscape node ids (several per protein in 'clones' mode, one per orthogroup in 'orthogroup-nodes'). */
  nodeIds: string[];
  /** Distinct species of the proteins in the group: more than one means the value spans several species. */
  species: string[];
}

export interface NormalizedEdge {
  index: number;
  source: string;
  target: string;
  weight: number;
  /** Distinct evidence strings (empty when none were given). */
  evidence: string[];
  layer: string;
  scores: Record<string, number>;
}

/** Unit of edge analysis: a user-defined species group, or a single ungrouped species. */
export interface AnalysisUnit {
  id: string;
  label: string;
  color: string;
  species: string[];
}

export const MAX_ANALYSIS_UNITS = 3;

export interface NormalizedNetwork {
  compartments: Map<string, Required<CompartmentDef>>;
  species: Map<string, Required<SpeciesDef>>;
  /** Analysis units (groups + ungrouped species that occur on nodes). Edge analysis needs 1..3. */
  units: AnalysisUnit[];
  /** species id -> unit id. */
  unitOf: Map<string, string>;
  orthogroups: NormalizedOrthogroup[];
  /** protein id -> orthogroup id (first one wins). */
  orthogroupOf: Map<string, string>;
  /** All annotation keys used by any node. */
  annotationKeys: string[];
  nodes: NormalizedNode[];
  nodeIndex: Map<string, NormalizedNode>;
  edges: NormalizedEdge[];
  /** Edge layers present in the data, in order of first appearance. */
  layers: string[];
  expression?: Required<ExpressionData>;
  warnings: string[];
}

/* ---------- contextualisation ---------- */

export type ContextDirection = 'both' | 'up' | 'down';
export type ContextDisplay = 'hide' | 'dim';

export interface ContextOptions {
  condition: string;
  /** abundance: value >= threshold. log2fc: |value| >= threshold (see `direction`). */
  threshold: number;
  /** Only meaningful for log2fc. Default 'both'. */
  direction?: ContextDirection;
  /**
   * Also require p ≤ maxP (from `ExpressionData.pValues`); a protein without a p-value for the condition is then
   * not active. Default: no p-value filter.
   */
  maxP?: number;
  /**
   * Proteins without a measurement for the condition, typically other species when each condition was measured in one.
   * 'inactive' (default): treated like proteins that did not respond, so they are hidden or dimmed.
   * 'keep': shown as *unmeasured* (neither active nor inactive), with the interactions among them, so the other
   * species stay visible next to the responding one. They never count as active or as linkers.
   */
  unmeasured?: 'inactive' | 'keep';
  /** Keep inactive proteins that bridge >= `minActiveNeighbors` active ones. Default false. */
  keepLinkers?: boolean;
  /** Default 2. */
  minActiveNeighbors?: number;
  /** Drop edges below this weight. Default 0. */
  minEdgeWeight?: number;
  /** Drop visible proteins without any visible edge. Default false. */
  hideIsolated?: boolean;
  /** How inactive elements are shown. Default 'hide'. */
  display?: ContextDisplay;
}

export interface ContextStats {
  totalNodes: number;
  totalEdges: number;
  activeNodes: number;
  linkerNodes: number;
  /** Shown without a measurement (`unmeasured: 'keep'`). */
  unmeasuredNodes: number;
  visibleNodes: number;
  visibleEdges: number;
}

export interface ContextResult {
  options: Required<ContextOptions>;
  metric: ExpressionMetric;
  /** Finite expression values for the chosen condition. */
  values: Map<string, number>;
  /** Largest |value| (log2fc) or max value (abundance) over all proteins; used for colour scaling. */
  scaleMax: number;
  active: Set<string>;
  linkers: Set<string>;
  /** Visible proteins without a measurement for the condition (only with `unmeasured: 'keep'`). */
  unmeasured: Set<string>;
  visibleNodes: Set<string>;
  /** Indices into `NormalizedNetwork.edges`. */
  visibleEdges: Set<number>;
  stats: ContextStats;
}

export interface FeatureSpec {
  /** 'compartments' or an annotation key (e.g. 'pathway'). */
  key: string;
  /** Relative weight of this feature. Default 1. */
  weight?: number;
}

export interface AnchoredOptions {
  /** 'fixed' (default): term map computed once from all data. 'emergent': term centres follow the nodes. */
  centres?: 'emergent' | 'fixed';
  /** Features that define a node's anchor. Default `[{ key: 'compartments' }]`. */
  features?: FeatureSpec[];
  /** Pull toward the anchor, 0 = plain edge-driven layout. Default 0.3. */
  strength?: number;
  /** Terms carried by more than this fraction of the nodes are ignored (unless that would leave a node with none). Default 0.8. */
  maxFraction?: number;
  /** Vocabulary cap (most frequent terms kept). Default 400. */
  maxTerms?: number;
  /** Simulation iterations. Default 300. */
  iterations?: number;
  /** Emergent only: stop moving the term centres after this many iterations. Default never. */
  freezeAfter?: number;
  /** Ideal edge length in px. Default 75. */
  idealEdgeLength?: number;
  /** Multiplier for the size of the term map. Default 1. */
  scale?: number;
  /** Seed for the deterministic jitter. Default 1. */
  seed?: number;
  /**
   * 'orthogroup-nodes' mode: how an orthogroup's anchor is built from its member proteins' term vectors.
   * 'members' (default): mean over members, so each protein counts once (paralog-rich species weigh more).
   * 'species': mean per species first, then mean over species, so each species counts once.
   * Only members visible under the current expression context are pooled.
   */
  orthogroupPooling?: 'members' | 'species';
}

/** Quality of the anchored layout's term map, see `ContextNet.anchorDiagnostics`. */
export interface AnchorDiagnostics {
  /** Terms of the map with their unit-RMS positions. */
  terms: Array<{ term: string; x: number; y: number }>;
  /** Kruskal stress-1 of the 2D map (0 = exact). Above about 0.35 the map distorts the term relations. */
  stress: number;
  /** Share of proteins with terms whose anchor lies nearest one of their own terms. */
  anchorPurity: number;
  /** Proteins counted in `anchorPurity`. */
  proteins: number;
  /** Proteins whose anchor lies nearest a term they do not carry. */
  offTerm: string[];
}

/** Reserved overlay key: group by (sub)cellular compartment instead of an annotation. See `setBubbleBy`, `CompartmentHintOptions.by`. */
export const COMPARTMENT_KEY = 'compartment';

export interface CompartmentHintOptions {
  /**
   * What the hints are drawn from: `'compartment'` (default) or any annotation key (e.g. 'trait'). Lets the hints
   * and the `setBubbleBy` bubbles show two different things, such as territories by compartment and bubbles by trait.
   * Nodes without a value of the key contribute nothing, so unannotated nodes stay outside the regions.
   */
  by?: string;
  /** Ignore compartments below this share of a node (pooled over members for orthogroup nodes). Default 0.2. */
  minFraction?: number;
  /** Fill opacity. Default 0.09 for 'bubbles', 0.28 for 'territories'. */
  opacity?: number;
  /**
   * 'bubbles' (default): one faint outline per compartment, which may overlap. Needs cytoscape-bubblesets.
   * 'territories': a background map coloured by the compartment that dominates each area. Regions never
   * overlap, and a node in two compartments lies near their border. Needs no extra library.
   */
  style?: 'bubbles' | 'territories';
  /** 'territories': kernel width in model units (larger = smoother, wider regions). Default 0 = automatic. */
  bandwidth?: number;
  /** 'territories': write the compartment name into each region. Default true. */
  labels?: boolean;
}

export interface LayoutOptions {
  /** 'fcose' (default) or 'anchored' (annotation-driven; pie, bubbles and orthogroup-nodes modes). */
  algorithm?: 'fcose' | 'anchored';
  /** Options for `algorithm: 'anchored'`. */
  anchored?: AnchoredOptions;
  /** 'visible' lays out only non-hidden elements; 'all' keeps every element. Default 'visible'. */
  scope?: 'visible' | 'all';
  /** Reuse positions computed earlier for the same state. Default true. */
  cache?: boolean;
  /** Fit the viewport afterwards. Default true. */
  fit?: boolean;
  /**
   * Seed of the layout's random start, so that the same view always gets the same layout. Default 1; another number
   * gives another arrangement, `null` a different one every time. `anchored.seed` takes precedence for that layout.
   */
  seed?: number | null;
  /**
   * fcose: number of random starts to try; the one with the fewest edge crossings is kept. Default: 5 up to 150 nodes
   * and 600 edges, otherwise 1. Incremental and animated layouts use one.
   */
  tries?: number;
  /**
   * After the layout, move apart nodes that overlap (labels included), and boxes that overlap, each box as a whole.
   * Needs a core with styles. Default true.
   */
  avoidOverlap?: boolean;
  /** Extra options merged into the fcose layout options. */
  fcose?: Record<string, unknown>;
  /**
   * Start from the current positions instead of a fresh start (fCoSE without randomisation; the anchored layout
   * from each node's current position instead of its anchor), so that switching a condition moves nodes as little
   * as possible. Incremental layouts depend on where the nodes are, so they are never cached. Default false.
   */
  incremental?: boolean;
}

/**
 * Select orthogroup-pair edges by which analysis units (species or groups) have the interaction.
 * "Absent" means testable and absent: both orthogroups have members in that unit, but no interaction.
 */
export interface EdgeFilter {
  /** Unit ids in which the interaction must be present (all of them). */
  include?: string[];
  /** Unit ids in which the interaction must be absent although both orthogroups have members there. */
  absent?: string[];
  /** Minimum number of units with the interaction. */
  minUnits?: number;
  /** Minimum present / testable ratio (0..1). Edges testable in fewer than 2 units never pass. */
  minConservation?: number;
  /** Keep within-orthogroup (paralog) self-loops. Default true. */
  selfLoops?: boolean;
}

export interface EdgeViewOptions {
  /**
   * 'split' (default here; see `setEdgeView` for the view used until one is set): one edge per (orthogroup pair, species), coloured by species.
   * 'merged': one edge per orthogroup pair, encoding conservation (needs <= 3 analysis units).
   */
  style?: 'split' | 'merged';
  filter?: EdgeFilter | null;
}

/** Pair-level counts of what is currently shown in 'orthogroup-nodes' mode. */
export interface EdgeAnalysis {
  units: string[];
  /** Distinct orthogroup pairs with a shown edge. */
  pairs: number;
  /** Present in every unit where testable (and testable in >= 2). */
  conserved: number;
  /** Present in several, but not all testable, units. */
  partial: number;
  /** Present in exactly one unit although testable in >= 2 (lineage-specific). */
  specific: number;
  /** Testable in fewer than 2 units: conservation cannot be assessed. */
  untestable: number;
  /** Only cross-unit interactions (no unit has the pair). */
  crossOnly: number;
  /** unit id -> pairs where the interaction is present. */
  perUnit: Record<string, number>;
}

export interface ContextNetOptions {
  data: NetworkData;
  compartmentMode?: CompartmentMode;
}

/* ---------- events, selection, description, statistics ---------- */

export interface SelectionTarget {
  /** Protein ids. */
  proteins?: string[];
  /** Cytoscape node ids (an orthogroup node, a clone, ...). */
  nodeIds?: string[];
  /** All visible members of one value of an overlay key ('compartment' or an annotation key). */
  group?: { key: string; value: string };
}

export interface ContextNetEventMap {
  /** New data was loaded (`setData`). */
  data: { proteins: number; interactions: number };
  mode: { mode: CompartmentMode };
  /** The expression context changed; `context` is null once cleared. */
  context: { context: ContextResult | null };
  /** A layout finished (or was restored from the cache). */
  layout: { algorithm: 'fcose' | 'anchored'; mode: CompartmentMode; nodes: number; cached: boolean; milliseconds: number };
  /** Bubble or background-hint settings changed. */
  overlay: { bubbleBy: string | null; hints: { style: 'bubbles' | 'territories'; by: string } | null };
  edgeview: { style: 'split' | 'merged'; filter: EdgeFilter | null };
  /** The shown edge layers changed (`null` = all layers). */
  layers: { layers: string[] | null; interactions: number };
  /** The selection changed (`source` says why). */
  select: { proteins: string[]; nodeIds: string[]; source: 'api' | 'click' | 'search' | 'keyboard' };
  expand: { orthogroup: string; members: string[]; auto: boolean };
  collapse: { orthogroup: string; auto: boolean };
}
export type ContextNetEventName = keyof ContextNetEventMap;

export interface NodeInfo {
  kind: 'protein' | 'orthogroup';
  /** Cytoscape node id. */
  id: string;
  label: string;
  species?: string;
  /** Protein: its compartments. Orthogroup: mean share over the (visible) members. */
  compartments: Array<{ id: string; label: string; fraction: number }>;
  annotations: Record<string, string[]>;
  expression: { condition: string; metric: ExpressionMetric; value: number } | null;
  /** Visible interactions (proteins) or visible orthogroup edges. */
  degree: number;
  orthogroup?: string;
  /** Orthogroup nodes: the members (visible ones first). */
  members?: Array<{ id: string; label: string; species?: string; visible: boolean }>;
  state: 'active' | 'linker' | 'unmeasured' | 'plain';
  /** One plain-language sentence, also used as the accessible name. */
  summary: string;
}

export interface EdgeInfo {
  kind: 'interaction';
  id: string;
  source: string;
  target: string;
  /** Underlying protein-level interactions. */
  interactions: Array<{
    source: string;
    target: string;
    weight: number;
    evidence: string[];
    layer: string;
    scores: Record<string, number>;
  }>;
  species: string | null;
  category?: string;
  conservation?: number | null;
  presentIn?: string[];
  testableIn?: string[];
  evidence: string[];
  summary: string;
}

export interface SearchHit {
  kind: 'protein' | 'orthogroup';
  /** Cytoscape node id that shows it. */
  nodeId: string;
  id: string;
  label: string;
  /** What matched: 'id', 'label' or 'annotation:<key>'. */
  matched: string;
}

export interface OverlayHit {
  overlay: 'territory' | 'bubble';
  key: string;
  value: string;
  color: string;
  proteins: string[];
  nodeIds: string[];
}

export interface Candidate {
  kind: 'protein' | 'orthogroup' | 'interaction';
  id: string;
  label: string;
  /** 0..1, higher is more notable. A ranking aid, not a probability. */
  score: number;
  /** Plain-language reasons, in order of weight. */
  reasons: string[];
}

export interface NetworkDescription {
  /** The description as plain text (suitable for a figure caption, alt text or an LLM prompt). */
  text: string;
  mode: CompartmentMode;
  proteins: { total: number; shown: number };
  interactions: { total: number; shown: number };
  species: Array<{ id: string; label: string; proteins: number }>;
  compartments: Array<{ id: string; label: string; proteins: number }>;
  context: {
    condition: string;
    metric: ExpressionMetric;
    threshold: number;
    direction: ContextDirection;
    active: number;
    linkers: number;
  } | null;
  overlays: {
    bubbleBy: string | null;
    hints: string | null;
    groups: Array<{ value: string; proteins: number; species: number }>;
  };
  edgeAnalysis: EdgeAnalysis | null;
  expanded: string[];
  candidates: { nodes: Candidate[]; interactions: Candidate[] };
  warnings: string[];
}

export interface SemanticZoomOptions {
  /** Expand orthogroups in view once the zoom level reaches this. Default 1.5. */
  zoom?: number;
  /** Never show more than this many member proteins at once. Default 150. */
  maxMembers?: number;
}

export interface ConservationTestOptions {
  /** Number of degree-preserving randomisations. Default 1000. */
  permutations?: number;
  /** Seed of the random generator (the test is deterministic for a given seed). Default 1. */
  seed?: number;
  /** Edge swaps per edge and randomisation. Default 5. */
  swapsPerEdge?: number;
  /** A pair counts as shared when it is recorded in at least this many units. Default 2 (all: the number of units). */
  minUnits?: number;
}

/**
 * Is the overlap between the interaction networks of the analysis units larger than chance?
 * Statistic: number of orthogroup pairs with a within-species interaction in at least two units.
 * Null: each unit's network is rewired by random edge swaps that keep every orthogroup's degree in that unit.
 */
export interface ConservationTestResult {
  units: string[];
  /** Orthogroup pairs (between different orthogroups) with a within-species interaction, per unit. */
  edgesPerUnit: Record<string, number>;
  /** Pairs seen in at least two units. */
  observed: number;
  /** Mean and standard deviation of that count under the null. */
  expected: number;
  sd: number;
  /** (observed - expected) / sd; 0 when the null has no spread. */
  z: number;
  /** One-sided, (1 + #null >= observed) / (1 + permutations). */
  pValue: number;
  permutations: number;
  /** Paralog self-loops and cross-species interactions are left out of the test. */
  note: string;
}

export interface EnrichmentOptions {
  /** Annotation key to test, or 'compartment'. */
  key: string;
  /**
   * The set to test: 'active' (proteins passing the expression context, default when a context is on),
   * 'visible', protein ids, or the members of an overlay group.
   */
  set?: 'active' | 'visible' | string[] | { key: string; value: string };
  /** Skip values carried by fewer than this many proteins of the set. Default 2. */
  minCount?: number;
}

export interface EnrichmentRow {
  value: string;
  /** Proteins of the set that carry the value. */
  inSet: number;
  /** Proteins of the set that have any value of the key (the draw size). */
  setSize: number;
  /** Proteins of the universe that carry the value. */
  inUniverse: number;
  /** All proteins that have any value of the key. */
  universeSize: number;
  /** (inSet / setSize) / (inUniverse / universeSize). */
  fold: number;
  /** Hypergeometric upper tail, P(X >= inSet). */
  pValue: number;
  /** Benjamini-Hochberg adjusted over the values tested. */
  qValue: number;
}
