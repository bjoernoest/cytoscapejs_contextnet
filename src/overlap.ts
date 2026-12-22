/** Overlap removal for rectangles: pure geometry, no DOM or Cytoscape needed. */

/** A rectangle given by its centre and size. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Overlap lengths below this are rounding, not overlap. */
const EPS = 1e-6;

/** Moves overlapping pairs apart along the axis that needs the smaller move; returns the number of pairs moved. */
function pushApart(rects: Rect[], gap: number): number {
  let widest = 0;
  for (const r of rects) if (r.w > widest) widest = r.w;
  const order = rects.map((_, i) => i).sort((a, b) => rects[a].x - rects[b].x || a - b);
  let moved = 0;
  for (let p = 0; p < order.length; p++) {
    const a = rects[order[p]];
    for (let q = p + 1; q < order.length; q++) {
      const b = rects[order[q]];
      // sorted by centre: nothing further right can reach `a` (moves within this pass are caught by the next one)
      if (b.x - a.x > (a.w + widest) / 2 + gap) break;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const ox = (a.w + b.w) / 2 + gap - Math.abs(dx);
      const oy = (a.h + b.h) / 2 + gap - Math.abs(dy);
      if (ox <= EPS || oy <= EPS) continue;
      moved++;
      // the smaller rectangle gives way
      const areaA = Math.max(a.w * a.h, 1);
      const areaB = Math.max(b.w * b.h, 1);
      const shareA = areaB / (areaA + areaB);
      if (ox < oy) {
        const s = dx < 0 ? -1 : 1;
        a.x -= s * ox * shareA;
        b.x += s * ox * (1 - shareA);
      } else {
        const s = dy < 0 ? -1 : 1;
        a.y -= s * oy * shareA;
        b.y += s * oy * (1 - shareA);
      }
    }
  }
  return moved;
}

/**
 * Moves rectangles (in place) until no two are closer than `gap`, changing the arrangement as little as is practical.
 * Crowded inputs that do not settle are spread from their centre a little at a time, so the result has no overlaps
 * whatever the input. Deterministic. Returns true when anything moved.
 */
export function removeOverlaps(rects: Rect[], gap = 0): boolean {
  if (rects.length < 2) return false;
  let any = false;
  for (let round = 0; ; round++) {
    for (let pass = 0; pass < 60; pass++) {
      if (pushApart(rects, gap) === 0) return any;
      any = true;
    }
    const cx = rects.reduce((s, r) => s + r.x, 0) / rects.length;
    const cy = rects.reduce((s, r) => s + r.y, 0) / rects.length;
    const k = 1.05 + 0.05 * round;
    for (const r of rects) {
      r.x = cx + (r.x - cx) * k;
      r.y = cy + (r.y - cy) * k;
    }
  }
}
