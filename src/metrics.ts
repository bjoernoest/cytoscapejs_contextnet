/** Hairball metrics: pure geometry helpers (no DOM / Cytoscape needed). */

export interface Point {
  x: number;
  y: number;
}

export interface Segment {
  a: Point;
  b: Point;
  /** Endpoint node ids; segments sharing an endpoint never count as crossing. */
  u: string;
  v: string;
  /**
   * Optional id of the underlying interaction. In 'clones' mode one interaction can be drawn as several
   * segments (one per shared compartment); with keys, two interactions that cross count once however
   * many of their segments cross, and segments of the same interaction never count. This keeps clones
   * comparable with the other modes.
   */
  key?: number | string;
}

export interface HairballMetrics {
  visibleNodes: number;
  visibleEdges: number;
  /** Straight-line edge crossings of the visible interaction edges in the current layout. */
  edgeCrossings: number;
  /**
   * Visible proteins per compartment id, counting a protein in *every* compartment it carries.
   * Defined on the data, not on the drawing, so it is the same in every compartment mode.
   * In 'orthogroup-nodes' mode the visible member proteins of the shown orthogroups are counted.
   */
  nodesPerCompartment: Record<string, number>;
  maxNodesPerCompartment: number;
  /** Visible proteins per *primary* compartment (each protein counted once). Same in every mode. */
  nodesPerPrimaryCompartment: Record<string, number>;
  maxNodesPerPrimaryCompartment: number;
  /**
   * Territory map by compartment (default bandwidth, shares >= 0.2) for the current positions: share of shown nodes
   * whose own cell belongs to one of their compartments, and share of territory area farther than two bandwidths from
   * any member of the owning compartment (see `territoryQuality`). null when there is nothing to map.
   */
  territoryPurity: number | null;
  territoryStrayArea: number | null;
}

const orient = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);

/** Proper intersection (touching endpoints / collinear overlaps are ignored). */
export function segmentsCross(s: Segment, t: Segment): boolean {
  const d1 = orient(t.a, t.b, s.a);
  const d2 = orient(t.a, t.b, s.b);
  const d3 = orient(s.a, s.b, t.a);
  const d4 = orient(s.a, s.b, t.b);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** Number of crossing pairs. O(n^2) with a bounding-box pre-check; fine for a few thousand edges. */
export function countCrossings(segments: Segment[]): number {
  const boxes = segments.map((s) => ({
    x0: Math.min(s.a.x, s.b.x),
    x1: Math.max(s.a.x, s.b.x),
    y0: Math.min(s.a.y, s.b.y),
    y1: Math.max(s.a.y, s.b.y),
  }));
  let count = 0;
  const keyed = new Set<string>();
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const bi = boxes[i];
    for (let j = i + 1; j < segments.length; j++) {
      const t = segments[j];
      if (s.u === t.u || s.u === t.v || s.v === t.u || s.v === t.v) continue;
      const bj = boxes[j];
      if (bi.x1 < bj.x0 || bj.x1 < bi.x0 || bi.y1 < bj.y0 || bj.y1 < bi.y0) continue;
      if (!segmentsCross(s, t)) continue;
      if (s.key === undefined || t.key === undefined) {
        count++;
        continue;
      }
      if (s.key === t.key) continue;
      const k = String(s.key) < String(t.key) ? `${s.key}|${t.key}` : `${t.key}|${s.key}`;
      if (!keyed.has(k)) {
        keyed.add(k);
        count++;
      }
    }
  }
  return count;
}
