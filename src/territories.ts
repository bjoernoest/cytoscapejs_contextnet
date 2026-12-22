/**
 * Territory map: a background field that colours each area by the compartment that dominates there.
 *
 * Every visible node spreads its compartment shares over its surroundings with a Gaussian kernel.
 * A grid cell belongs to the compartment with the highest density, so territories never overlap,
 * and a multi-localised protein ends up near the border between its compartments.
 */

export interface TerritoryPoint {
  x: number;
  y: number;
  /** Compartment id -> share of this node (0..1). */
  shares: ReadonlyMap<string, number>;
}

export interface TerritoryFieldOptions {
  /** Kernel standard deviation in model units. Default: Scott's rule on the point cloud, at least 30. */
  bandwidth?: number;
  /** Upper bound on the number of grid cells. Default 40 000. */
  maxCells?: number;
  /** Finest cell edge as a fraction of the bandwidth. Default 1/3; exports use a smaller value for sharp edges. */
  minCellFraction?: number;
}

export interface TerritoryRegion {
  id: string;
  /** Number of grid cells owned. */
  cells: number;
  /** Model position for a label: the densest owned cell that is clear of nodes (or the densest, if none is). */
  labelX: number;
  labelY: number;
}

export interface TerritoryField {
  /** Model coordinates of the top-left corner of cell (0, 0). */
  x0: number;
  y0: number;
  /** Cell edge length in model units. */
  cell: number;
  cols: number;
  rows: number;
  bandwidth: number;
  /** Compartment ids, in the order `owner` indexes them. */
  ids: string[];
  /** Per cell: index into `ids`, or -1 where no compartment is dense enough. */
  owner: Int16Array;
  /** Per cell: 0..1, how firmly the cell is inside its territory (fades to 0 at the outer edge). */
  strength: Float32Array;
  regions: TerritoryRegion[];
}

/** Density below which a cell is empty; one isolated node of share 1 reaches this at about 2.1 bandwidths. */
const EDGE_LOW = 0.1;
/** Density from which a territory is drawn at full strength. */
const EDGE_HIGH = 0.35;
/** Kernel cut-off in bandwidths. */
const REACH = 3;
/** Labels avoid cells closer than this to a node (model units, about a node plus its caption). */
const LABEL_CLEARANCE = 38;

const smoothstep = (lo: number, hi: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/** Scott's rule for two dimensions, narrowed because node clouds are clustered rather than normal. */
export function defaultBandwidth(points: readonly TerritoryPoint[]): number {
  const n = points.length;
  if (n < 2) return 60;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let v = 0;
  for (const p of points) v += (p.x - mx) ** 2 + (p.y - my) ** 2;
  const sigma = Math.sqrt(v / (2 * n));
  return Math.max(30, 0.6 * sigma * n ** (-1 / 6));
}

/** Compute the territory field for a set of points. Returns null when there is nothing to draw. */
export function computeTerritoryField(
  points: readonly TerritoryPoint[],
  ids: readonly string[],
  options: TerritoryFieldOptions = {},
): TerritoryField | null {
  const pts = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!pts.length || !ids.length) return null;
  const h = options.bandwidth && options.bandwidth > 0 ? options.bandwidth : defaultBandwidth(pts);
  const maxCells = Math.max(100, options.maxCells ?? 40_000);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const pad = REACH * h;
  const width = maxX - minX + 2 * pad;
  const height = maxY - minY + 2 * pad;
  const cell = Math.max(h * (options.minCellFraction ?? 1 / 3), Math.sqrt((width * height) / maxCells));
  const cols = Math.max(1, Math.ceil(width / cell));
  const rows = Math.max(1, Math.ceil(height / cell));
  const x0 = minX - pad;
  const y0 = minY - pad;

  const index = new Map(ids.map((id, i) => [id, i]));
  const density = ids.map(() => new Float32Array(cols * rows));
  const reach = Math.ceil(pad / cell);
  const inv = 1 / (2 * h * h);
  const occupied = new Uint8Array(cols * rows);
  const clear = LABEL_CLEARANCE * LABEL_CLEARANCE;
  for (const p of pts) {
    const active: Array<[Float32Array, number]> = [];
    for (const [id, share] of p.shares) {
      const k = index.get(id);
      if (k !== undefined && share > 0) active.push([density[k], share]);
    }
    if (!active.length) continue;
    const ci = Math.floor((p.x - x0) / cell);
    const cj = Math.floor((p.y - y0) / cell);
    for (let j = Math.max(0, cj - reach); j <= Math.min(rows - 1, cj + reach); j++) {
      const dy = y0 + (j + 0.5) * cell - p.y;
      for (let i = Math.max(0, ci - reach); i <= Math.min(cols - 1, ci + reach); i++) {
        const dx = x0 + (i + 0.5) * cell - p.x;
        const d2 = dx * dx + dy * dy;
        if (d2 < clear) occupied[j * cols + i] = 1;
        const w = Math.exp(-d2 * inv);
        if (w < 0.01) continue;
        for (const [grid, share] of active) grid[j * cols + i] += share * w;
      }
    }
  }

  const owner = new Int16Array(cols * rows).fill(-1);
  const strength = new Float32Array(cols * rows);
  const count = new Array<number>(ids.length).fill(0);
  const peak = new Array<number>(ids.length).fill(0);
  const peakCell = new Array<number>(ids.length).fill(-1);
  const freePeak = new Array<number>(ids.length).fill(0);
  const freeCell = new Array<number>(ids.length).fill(-1);
  for (let c = 0; c < cols * rows; c++) {
    let best = -1;
    let bestD = EDGE_LOW;
    for (let k = 0; k < ids.length; k++) {
      const d = density[k][c];
      if (d > bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best < 0) continue;
    owner[c] = best;
    strength[c] = smoothstep(EDGE_LOW, EDGE_HIGH, bestD);
    count[best]++;
    if (bestD > peak[best]) {
      peak[best] = bestD;
      peakCell[best] = c;
    }
    if (!occupied[c] && bestD >= EDGE_HIGH && bestD > freePeak[best]) {
      freePeak[best] = bestD;
      freeCell[best] = c;
    }
  }

  const regions: TerritoryRegion[] = [];
  for (let k = 0; k < ids.length; k++) {
    if (!count[k]) continue;
    const c = freeCell[k] >= 0 ? freeCell[k] : peakCell[k];
    regions.push({
      id: ids[k],
      cells: count[k],
      labelX: x0 + ((c % cols) + 0.5) * cell,
      labelY: y0 + (Math.floor(c / cols) + 0.5) * cell,
    });
  }
  return { x0, y0, cell, cols, rows, bandwidth: h, ids: [...ids], owner, strength, regions };
}

export interface TerritoryQuality {
  /** Share of points whose own grid cell belongs to one of their compartments (share >= minShare). */
  purity: number;
  /** Share of territory area (owned cells) farther than `strayDistance` bandwidths from every point of the owning compartment. */
  strayArea: number;
  /** Points counted in `purity`. */
  points: number;
  /** Owned cells. */
  cells: number;
}

/**
 * How faithfully a territory field represents its points. `purity` asks whether each node sits in a territory of
 * one of its own compartments; `strayArea` asks how much territory is drawn where no member of that compartment is
 * nearby. "Nearby" defaults to 2 bandwidths, about where the territory of a single isolated node ends (EDGE_LOW), so
 * that a cleanly separated compartment scores close to 0. Both are 0..1; high purity and low stray area are good.
 */
export function territoryQuality(
  field: TerritoryField,
  points: readonly TerritoryPoint[],
  minShare = 0.2,
  strayDistance = 2,
): TerritoryQuality {
  const index = new Map(field.ids.map((id, i) => [id, i]));
  const n = field.cols * field.rows;
  const covered = field.ids.map(() => new Uint8Array(n));
  const h = strayDistance * field.bandwidth;
  const reach = Math.ceil(h / field.cell);
  let counted = 0;
  let pure = 0;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const entries = [...p.shares].filter(([id, f]) => index.has(id) && f > 0);
    if (!entries.length) continue;
    const top = Math.max(...entries.map(([, f]) => f));
    const own = new Set(entries.filter(([, f]) => f >= minShare || f === top).map(([id]) => index.get(id)!));
    const ci = Math.floor((p.x - field.x0) / field.cell);
    const cj = Math.floor((p.y - field.y0) / field.cell);
    counted++;
    if (ci >= 0 && cj >= 0 && ci < field.cols && cj < field.rows && own.has(field.owner[cj * field.cols + ci])) pure++;
    for (let j = Math.max(0, cj - reach); j <= Math.min(field.rows - 1, cj + reach); j++) {
      const dy = field.y0 + (j + 0.5) * field.cell - p.y;
      for (let i = Math.max(0, ci - reach); i <= Math.min(field.cols - 1, ci + reach); i++) {
        const dx = field.x0 + (i + 0.5) * field.cell - p.x;
        if (dx * dx + dy * dy > h * h) continue;
        for (const k of own) covered[k][j * field.cols + i] = 1;
      }
    }
  }
  let owned = 0;
  let stray = 0;
  for (let c = 0; c < n; c++) {
    const k = field.owner[c];
    if (k < 0) continue;
    owned++;
    if (!covered[k][c]) stray++;
  }
  return { purity: counted ? pure / counted : 1, strayArea: owned ? stray / owned : 0, points: counted, cells: owned };
}

/** A node (or its label) that a territory label should not cover, in model coordinates. */
export interface Obstacle {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const overlapArea = (a: Obstacle, b: Obstacle) =>
  Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));

/** Candidate positions examined per region. */
const LABEL_CANDIDATES = 250;

/**
 * Positions for the region labels, given the size of each label in model units: inside its own territory, clear of the
 * obstacles and of the other labels, and as close to the densest free spot (`labelX`, `labelY`) as that allows. Where
 * no spot is free, the one that covers least is used. Small regions choose first, since they have fewer options.
 */
export function placeTerritoryLabels(
  field: TerritoryField,
  sizes: ReadonlyMap<string, { w: number; h: number }>,
  obstacles: readonly Obstacle[],
): Map<string, { x: number; y: number }> {
  const { cols, rows, cell, x0, y0, owner, strength } = field;
  const out = new Map<string, { x: number; y: number }>();
  const placed: Obstacle[] = [];
  const cellsOf = new Map<number, number[]>();
  for (let c = 0; c < owner.length; c++) {
    if (owner[c] < 0 || strength[c] < 0.3) continue;
    const list = cellsOf.get(owner[c]);
    if (list) list.push(c);
    else cellsOf.set(owner[c], [c]);
  }
  for (const r of [...field.regions].sort((a, b) => a.cells - b.cells)) {
    const size = sizes.get(r.id);
    if (!size) continue;
    const k = field.ids.indexOf(r.id);
    const cells = cellsOf.get(k) ?? [];
    const stride = Math.max(1, Math.ceil(cells.length / LABEL_CANDIDATES));
    const area = size.w * size.h;
    const span = Math.sqrt(r.cells) * cell || 1;
    let best = { x: r.labelX, y: r.labelY };
    let bestCost = Infinity;
    const consider = (x: number, y: number) => {
      const box = { x1: x - size.w / 2, y1: y - size.h / 2, x2: x + size.w / 2, y2: y + size.h / 2 };
      let cost = (0.15 * Math.hypot(x - r.labelX, y - r.labelY)) / span;
      for (const o of placed) cost += (6 * overlapArea(box, o)) / area;
      // the label should stay on its own colour
      for (let s = 0; s < 5; s++) {
        const i = Math.floor((box.x1 + (s / 4) * size.w - x0) / cell);
        const j = Math.floor((y - y0) / cell);
        if (i < 0 || j < 0 || i >= cols || j >= rows || owner[j * cols + i] !== k) cost += 0.25;
      }
      for (const o of obstacles) {
        if (cost >= bestCost) return;
        cost += (3 * overlapArea(box, o)) / area;
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = { x, y };
      }
    };
    consider(r.labelX, r.labelY);
    for (let i = 0; i < cells.length; i += stride) {
      consider(x0 + ((cells[i] % cols) + 0.5) * cell, y0 + (Math.floor(cells[i] / cols) + 0.5) * cell);
    }
    out.set(r.id, best);
    placed.push({ x1: best.x - size.w / 2, y1: best.y - size.h / 2, x2: best.x + size.w / 2, y2: best.y + size.h / 2 });
  }
  return out;
}

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})/i.exec(hex) ?? /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex);
  if (!m) return [128, 128, 128];
  const full = m.length === 2 ? m[1] : m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
  const v = parseInt(full, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** A region's label colour: its territory colour darkened, so the label reads on the territory. */
function labelColor(hex: string, alpha?: number): string {
  const [r, g, b] = hexToRgb(hex).map((v) => Math.round(v * 0.55));
  return alpha === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** The territory map as an image in model coordinates, with its labels (for SVG and PNG export). */
export interface TerritorySnapshot {
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
  labels: Array<{ x: number; y: number; text: string; color: string }>;
}

/** Draws a territory field into a canvas of one pixel per grid cell. */
function paintField(canvas: HTMLCanvasElement, field: TerritoryField, style: TerritoryStyle): void {
  canvas.width = field.cols;
  canvas.height = field.rows;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(field.cols, field.rows);
  const rgb = field.ids.map((id) => hexToRgb(style.defs.get(id)?.color ?? '#888888'));
  for (let c = 0; c < field.owner.length; c++) {
    const k = field.owner[c];
    if (k < 0) continue;
    img.data[4 * c] = rgb[k][0];
    img.data[4 * c + 1] = rgb[k][1];
    img.data[4 * c + 2] = rgb[k][2];
    img.data[4 * c + 3] = Math.round(255 * style.opacity * field.strength[c]);
  }
  ctx.putImageData(img, 0, 0);
}

export interface TerritoryStyle {
  /** Compartment id -> { colour, label }. */
  defs: ReadonlyMap<string, { color: string; label: string }>;
  opacity: number;
  labels: boolean;
  /** What the labels should not cover; read when the labels are placed. */
  obstacles?: () => Obstacle[];
}

const LABEL_FONT = '600 12px system-ui, sans-serif';
/** Size of a label for a font size, without a canvas to measure it (exports). */
const labelSize = (text: string, fontSize: number) => ({ w: text.length * fontSize * 0.6 + 4, h: fontSize * 1.3 });

/** The parts of a Cytoscape core the layer needs. */
interface CyLike {
  container(): HTMLElement | null;
  zoom(): number;
  pan(): { x: number; y: number };
  on(events: string, handler: () => void): unknown;
  off(events: string, handler: () => void): unknown;
}

/**
 * Canvas under the Cytoscape canvases that shows a territory field and follows pan and zoom.
 * The field is rasterised once per update at grid resolution and scaled smoothly when drawn.
 */
export class TerritoryLayer {
  private readonly canvas: HTMLCanvasElement;
  private readonly raster: HTMLCanvasElement;
  private field: TerritoryField | null = null;
  private style: TerritoryStyle | null = null;
  private frame = 0;
  /** Label positions for the current field, per zoom step (labels keep their screen size, so their model size changes). */
  private placement: { step: number; at: Map<string, { x: number; y: number }> } | null = null;
  private readonly redraw = () => this.schedule();

  /** Returns null where there is no DOM or no 2D canvas (headless cores, tests). */
  static create(cy: CyLike): TerritoryLayer | null {
    const container = cy.container();
    if (typeof document === 'undefined' || !container || typeof container.insertBefore !== 'function') return null;
    const canvas = document.createElement('canvas');
    if (!canvas.getContext?.('2d')) return null;
    return new TerritoryLayer(cy, container, canvas);
  }

  private constructor(
    private readonly cy: CyLike,
    private readonly container: HTMLElement,
    canvas: HTMLCanvasElement,
  ) {
    this.canvas = canvas;
    this.raster = document.createElement('canvas');
    Object.assign(canvas.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      zIndex: '0',
    });
    canvas.setAttribute('data-contextnet', 'territories');
    container.insertBefore(canvas, container.firstChild);
    cy.on('viewport resize', this.redraw);
  }

  update(field: TerritoryField | null, style: TerritoryStyle): void {
    this.field = field;
    this.style = style;
    this.placement = null;
    if (field) {
      paintField(this.raster, field, style);
    }
    this.schedule();
  }

  private rasterOf(field: TerritoryField, style: TerritoryStyle): HTMLCanvasElement {
    if (field === this.field) return this.raster;
    const canvas = document.createElement('canvas');
    paintField(canvas, field, style);
    return canvas;
  }

  /** The map as an image in model coordinates, with its labels at the given font size (for export). */
  snapshot(fine?: TerritoryField, fontSize = 13): TerritorySnapshot | null {
    const { style } = this;
    const field = fine ?? this.field;
    if (!field || !style) return null;
    const sizes = new Map(field.regions.map((r) => [r.id, labelSize(style.defs.get(r.id)?.label ?? '', fontSize)]));
    const at = style.labels ? placeTerritoryLabels(field, sizes, style.obstacles?.() ?? []) : new Map<string, { x: number; y: number }>();
    const labels = style.labels
      ? field.regions.flatMap((r) => {
          const def = style.defs.get(r.id);
          return def ? [{ ...at.get(r.id)!, text: def.label, color: labelColor(def.color) }] : [];
        })
      : [];
    return {
      dataUrl: this.rasterOf(field, style).toDataURL('image/png'),
      x: field.x0,
      y: field.y0,
      width: field.cols * field.cell,
      height: field.rows * field.cell,
      labels,
    };
  }

  destroy(): void {
    this.cy.off('viewport resize', this.redraw);
    if (this.frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.frame);
    this.canvas.remove();
  }

  private schedule(): void {
    if (this.frame) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.draw();
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw(): void {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const w = Math.round(this.container.clientWidth * dpr);
    const h = Math.round(this.container.clientHeight * dpr);
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { field, style } = this;
    if (!field || !style) return;
    const zoom = this.cy.zoom();
    const pan = this.cy.pan();
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * pan.x, dpr * pan.y);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.raster, field.x0, field.y0, field.cols * field.cell, field.rows * field.cell);
    if (!style.labels) return;
    // Labels in screen space, so they keep a readable size at every zoom level.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = LABEL_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const step = Math.round(Math.log2(zoom) * 4);
    if (this.placement?.step !== step) {
      const sizes = new Map(
        field.regions.map((r) => {
          const text = style.defs.get(r.id)?.label ?? '';
          return [r.id, { w: (ctx.measureText(text).width + 6) / zoom, h: 16 / zoom }];
        }),
      );
      this.placement = { step, at: placeTerritoryLabels(field, sizes, style.obstacles?.() ?? []) };
    }
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
    for (const r of field.regions) {
      const def = style.defs.get(r.id);
      const p = this.placement.at.get(r.id);
      if (!def || !p) continue;
      const [x, y] = [p.x * zoom + pan.x, p.y * zoom + pan.y];
      ctx.strokeText(def.label, x, y);
      ctx.fillStyle = labelColor(def.color);
      ctx.fillText(def.label, x, y);
    }
  }
}
