import type { Core, EdgeSingular, NodeSingular } from 'cytoscape';

/** Options of `ContextNet.exportSvg` and `ContextNet.exportPng`. */
export interface ExportOptions {
  /** Model-unit margin around the visible network. Default 40. */
  padding?: number;
  /** Raster scale of `exportPng`, in pixels per model unit. Default 2. */
  scale?: number;
  /** CSS colour of the page, or 'transparent'. Default '#ffffff'. */
  background?: string;
  /** Draw node captions. Default true. */
  labels?: boolean;
  /** Add a legend (species, bubble values, territory regions) below the network. Default true. */
  legend?: boolean;
  /** Font size of captions and the legend, in model units. Default 12. */
  fontSize?: number;
  /** Accessible title of the SVG (`<title>`). Default 'ContextNet network'. */
  title?: string;
  /** Accessible description (`<desc>`). Default: the output of `describe()`. */
  description?: string;
}

export interface LegendEntry {
  color: string;
  label: string;
}
export interface LegendSection {
  title?: string;
  entries: LegendEntry[];
  /** 'dot' for categories of nodes, 'swatch' for regions. */
  kind: 'dot' | 'swatch';
}
export interface SceneOverlays {
  territory: {
    dataUrl: string;
    x: number;
    y: number;
    width: number;
    height: number;
    labels: Array<{ x: number; y: number; text: string; color: string }>;
  } | null;
  bubbles: Array<{ d: string; fill: string; stroke: string; strokeWidth: string }>;
  legend: LegendSection[];
  /** Text for the `<title>` of a node or an edge (shown as a tooltip and read by screen readers). */
  nodeTitle?: (n: NodeSingular) => string;
  edgeTitle?: (e: EdgeSingular) => string;
  /** Default description when `ExportOptions.description` is not given. */
  description?: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);

/** Cytoscape returns colours as `#rrggbb` or `rgb(...)`; both are valid in SVG. */
const colorOf = (n: { style(name: string): string }, name: string, fallback = '#888888') => {
  const v = n.style(name);
  return v && v !== 'undefined' ? v : fallback;
};

function pieWedges(n: NodeSingular, cx: number, cy: number, r: number): string {
  const slices: Array<{ color: string; frac: number }> = [];
  for (let i = 1; i <= 16; i++) {
    const f = Number(n.data(`pf${i}`));
    const c = n.data(`pc${i}`);
    if (f > 0 && c) slices.push({ color: String(c), frac: f / 100 });
  }
  const total = slices.reduce((s, x) => s + x.frac, 0);
  if (!slices.length || total <= 0) return '';
  if (slices.length === 1) return `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}" fill="${esc(slices[0].color)}"/>`;
  let a0 = -Math.PI / 2;
  let out = '';
  for (const s of slices) {
    const a1 = a0 + (s.frac / total) * Math.PI * 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    out += `<path d="M${num(cx)} ${num(cy)} L${num(cx + r * Math.cos(a0))} ${num(cy + r * Math.sin(a0))} A${num(r)} ${num(r)} 0 ${large} 1 ${num(cx + r * Math.cos(a1))} ${num(cy + r * Math.sin(a1))} Z" fill="${esc(s.color)}"/>`;
    a0 = a1;
  }
  return out;
}

const dash = (style: string, w: number) =>
  style === 'dashed'
    ? ` stroke-dasharray="${num(w * 4)} ${num(w * 3)}"`
    : style === 'dotted'
      ? ` stroke-dasharray="${num(w)} ${num(w * 2)}"`
      : '';

/**
 * Builds a self-contained SVG of the visible network: territories as an embedded raster, bubble sets and
 * everything else as vector shapes. The scene is framed on the network, so the result does not depend on pan or zoom.
 */
export function buildSvg(cy: Core, overlays: SceneOverlays, o: ExportOptions = {}): { svg: string; width: number; height: number } {
  const pad = o.padding ?? 40;
  const fs = o.fontSize ?? 12;
  const bg = o.background ?? '#ffffff';
  const showLabels = o.labels ?? true;
  const nodes = cy.nodes().filter((n: NodeSingular) => n.style('display') !== 'none' && !n.hasClass('hub'));
  const edges = cy
    .edges()
    .filter(
      (e: EdgeSingular) =>
        e.style('display') !== 'none' &&
        !e.hasClass('hubedge') &&
        e.source().style('display') !== 'none' &&
        e.target().style('display') !== 'none',
    );

  // frame: all visible nodes with their labels, plus the territory map where it overlaps
  let x1 = Infinity,
    y1 = Infinity,
    x2 = -Infinity,
    y2 = -Infinity;
  const grow = (a: number, b: number, c: number, d: number) => {
    x1 = Math.min(x1, a);
    y1 = Math.min(y1, b);
    x2 = Math.max(x2, c);
    y2 = Math.max(y2, d);
  };
  nodes.forEach((n: NodeSingular) => {
    const bb = n.boundingBox({ includeLabels: showLabels, includeOverlays: false });
    grow(bb.x1, bb.y1, bb.x2, bb.y2);
  });
  if (!Number.isFinite(x1)) {
    x1 = y1 = 0;
    x2 = y2 = 100;
  }
  x1 -= pad;
  y1 -= pad;
  x2 += pad;
  y2 += pad;
  const width = x2 - x1;
  let height = y2 - y1;

  // legend band below the network
  const sections = (o.legend ?? true) ? overlays.legend.filter((s) => s.entries.length) : [];
  const rowH = fs * 1.5;
  let legendSvg = '';
  if (sections.length) {
    const longest = Math.max(...sections.flatMap((x) => x.entries.map((e) => e.label.length)));
    const colW = Math.max(120, fs * 2.6 + longest * fs * 0.58);
    const perRow = Math.max(1, Math.floor((width - 2 * pad) / colW));
    let y = y2 + fs;
    for (const sec of sections) {
      if (sec.title) {
        legendSvg += `<text x="${num(x1 + pad)}" y="${num(y)}" font-size="${fs}" font-weight="600" fill="#444">${esc(sec.title)}</text>`;
        y += rowH;
      }
      sec.entries.forEach((e, i) => {
        const cx = x1 + pad + (i % perRow) * colW;
        const cyy = y + Math.floor(i / perRow) * rowH;
        legendSvg +=
          sec.kind === 'dot'
            ? `<circle cx="${num(cx + fs * 0.45)}" cy="${num(cyy - fs * 0.3)}" r="${num(fs * 0.42)}" fill="${esc(e.color)}" stroke="#333" stroke-width="0.5"/>`
            : `<rect x="${num(cx)}" y="${num(cyy - fs * 0.8)}" width="${num(fs * 0.9)}" height="${num(fs * 0.9)}" fill="${esc(e.color)}" fill-opacity="0.45" stroke="${esc(e.color)}" stroke-width="1"/>`;
        legendSvg += `<text x="${num(cx + fs * 1.4)}" y="${num(cyy)}" font-size="${fs}" fill="#222">${esc(e.label)}</text>`;
      });
      y += Math.ceil(sec.entries.length / perRow) * rowH + fs * 0.4;
    }
    height += y - y2;
  }

  const parts: string[] = [];
  if (bg !== 'transparent')
    parts.push(`<rect x="${num(x1)}" y="${num(y1)}" width="${num(width)}" height="${num(height)}" fill="${esc(bg)}"/>`);

  // compartment / orthogroup boxes
  nodes
    .filter((n: NodeSingular) => n.isParent())
    .forEach((n: NodeSingular) => {
      const bb = n.boundingBox({ includeLabels: false, includeOverlays: false });
      const col = colorOf(n, 'background-color');
      const bo = n.numericStyle('background-opacity');
      const bw = n.numericStyle('border-width');
      const stroke =
        bw > 0
          ? ` stroke="${esc(colorOf(n, 'border-color'))}" stroke-opacity="${n.numericStyle('border-opacity')}" stroke-width="${num(bw)}"${dash(n.style('border-style'), bw)}`
          : '';
      parts.push(
        `<rect x="${num(bb.x1)}" y="${num(bb.y1)}" width="${num(bb.w)}" height="${num(bb.h)}" rx="8" fill="${esc(col)}" fill-opacity="${bo}"${stroke}/>`,
      );
      const label = n.style('label');
      if (showLabels && label)
        parts.push(
          `<text x="${num((bb.x1 + bb.x2) / 2)}" y="${num(bb.y1 - 4)}" text-anchor="middle" font-size="${num(fs * 1.15)}" font-weight="bold" fill="#333">${esc(label)}</text>`,
        );
    });

  if (overlays.territory) {
    const t = overlays.territory;
    parts.push(
      `<image x="${num(t.x)}" y="${num(t.y)}" width="${num(t.width)}" height="${num(t.height)}" href="${t.dataUrl}" preserveAspectRatio="none"/>`,
    );
    for (const l of overlays.territory.labels)
      parts.push(
        `<text x="${num(l.x)}" y="${num(l.y)}" text-anchor="middle" dominant-baseline="middle" font-size="${num(fs * 1.1)}" font-weight="600" fill="${esc(l.color)}" fill-opacity="0.9">${esc(l.text)}</text>`,
      );
  }
  for (const b of overlays.bubbles)
    parts.push(`<path d="${b.d}" fill="${esc(b.fill)}" stroke="${esc(b.stroke)}" stroke-width="${esc(b.strokeWidth)}"/>`);

  // edges: straight, parallel edges bent apart
  const seen = new Map<string, number>();
  edges.forEach((e: EdgeSingular) => {
    const s = e.source().position(),
      t = e.target().position();
    const w = e.numericStyle('width');
    const op = e.numericStyle('opacity');
    const col = colorOf(e, 'line-color', '#9aa0a6');
    const key = [e.source().id(), e.target().id()].sort().join('|');
    const k = seen.get(key) ?? 0;
    seen.set(key, k + 1);
    const attr = `fill="none" stroke="${esc(col)}" stroke-width="${num(w)}" stroke-opacity="${op}"${dash(e.style('line-style'), w)}`;
    const tip = overlays.edgeTitle?.(e);
    const shape = (tag: string, geom: string) =>
      tip ? `<${tag} ${geom} ${attr}><title>${esc(tip)}</title></${tag}>` : `<${tag} ${geom} ${attr}/>`;
    if (e.source().id() === e.target().id()) {
      const r = 14 + 5 * k;
      parts.push(shape('circle', `cx="${num(s.x)}" cy="${num(s.y - r)}" r="${r}"`));
    } else if (k === 0) {
      parts.push(shape('line', `x1="${num(s.x)}" y1="${num(s.y)}" x2="${num(t.x)}" y2="${num(t.y)}"`));
    } else {
      const mx = (s.x + t.x) / 2,
        my = (s.y + t.y) / 2;
      const dx = t.x - s.x,
        dy = t.y - s.y;
      const len = Math.hypot(dx, dy) || 1;
      const off = 14 * Math.ceil(k / 2) * (k % 2 ? 1 : -1);
      parts.push(
        shape('path', `d="M${num(s.x)} ${num(s.y)} Q${num(mx - (dy / len) * off)} ${num(my + (dx / len) * off)} ${num(t.x)} ${num(t.y)}"`),
      );
    }
  });

  // nodes
  nodes
    .filter((n: NodeSingular) => !n.isParent())
    .forEach((n: NodeSingular) => {
      const { x, y } = n.position();
      const r = n.numericStyle('width') / 2;
      const op = n.numericStyle('opacity');
      const g: string[] = [];
      const halo = n.data('speciesColor');
      if (halo) g.push(`<circle cx="${num(x)}" cy="${num(y)}" r="${num(r + 4)}" fill="${esc(String(halo))}" fill-opacity="0.55"/>`);
      g.push(`<circle cx="${num(x)}" cy="${num(y)}" r="${num(r)}" fill="${esc(colorOf(n, 'background-color'))}"/>`);
      if (n.hasClass('pie')) g.push(pieWedges(n, x, y, r * 0.92));
      const bw = n.numericStyle('border-width');
      if (bw > 0)
        g.push(
          `<circle cx="${num(x)}" cy="${num(y)}" r="${num(r - bw / 2)}" fill="none" stroke="${esc(colorOf(n, 'border-color'))}" stroke-width="${num(bw)}"${dash(n.style('border-style'), bw)}/>`,
        );
      else
        g.push(`<circle cx="${num(x)}" cy="${num(y)}" r="${num(r)}" fill="none" stroke="#333" stroke-opacity="0.35" stroke-width="0.6"/>`);
      const tip = overlays.nodeTitle?.(n);
      parts.push(`<g opacity="${op}">${tip ? `<title>${esc(tip)}</title>` : ''}${g.join('')}</g>`);
      const label = n.style('label');
      if (showLabels && label && n.numericStyle('text-opacity') > 0)
        parts.push(
          `<text x="${num(x)}" y="${num(y + r + fs * 0.9)}" text-anchor="middle" font-size="${num(fs * 0.75)}" fill="#333" opacity="${op}">${esc(label.length > 22 ? label.slice(0, 21) + '…' : label)}</text>`,
        );
    });
  parts.push(legendSvg);

  const title = o.title ?? 'ContextNet network';
  const desc = o.description ?? overlays.description ?? '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="cn-title${desc ? ' cn-desc' : ''}" viewBox="${num(x1)} ${num(y1)} ${num(width)} ${num(height)}" width="${num(width)}" height="${num(height)}" font-family="system-ui, Helvetica, Arial, sans-serif">` +
    `<title id="cn-title">${esc(title)}</title>` +
    (desc ? `<desc id="cn-desc">${esc(desc)}</desc>` : '') +
    parts.join('') +
    '</svg>';
  return { svg, width, height };
}

/** Rasterises an SVG string to a PNG blob (browser only). */
export async function svgToPng(svg: string, width: number, height: number, scale: number): Promise<Blob> {
  if (typeof document === 'undefined') throw new Error('exportPng needs a browser (DOM canvas).');
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('Could not rasterise the SVG.'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D canvas available.');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG encoding failed.'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}
