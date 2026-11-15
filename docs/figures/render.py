"""Renders the paper figures from data/*.json (produced by scripts/figures-data.ts).

Network panels are a faithful re-drawing of Cytoscape node positions and pie data, not browser
screenshots. Overlay regions (trait bubbles, compartment hints) are approximated with smoothed
density contours instead of BubbleSets. Run: python3 render.py
"""
import json
import math
import os

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import FancyBboxPatch, Wedge, Rectangle
from scipy.ndimage import gaussian_filter

D = "data"
OUT = "."
plt.rcParams.update({"font.size": 9, "font.family": "DejaVu Sans", "axes.spines.top": False, "axes.spines.right": False})
net = json.load(open(f"{D}/network.json"))
COMP = {c["id"]: c for c in net["compartments"]}
SPEC = {s["id"]: s for s in net["species"]}
ANN = {n["id"]: n.get("annotations", {}) for n in net["nodes"]}
load = lambda n: json.load(open(f"{D}/{n}.json"))
save = lambda fig, name: (fig.savefig(f"{OUT}/{name}.png", dpi=200, bbox_inches="tight"), fig.savefig(f"{OUT}/{name}.svg", bbox_inches="tight"), plt.close(fig))


def pie(ax, x, y, r, data, edge="#444", lw=0.5, z=3):
    cols = [(data.get(f"pc{i}"), data.get(f"pf{i}", 0)) for i in range(1, 17)]
    cols = [(c, f) for c, f in cols if f and f > 0]
    tot = sum(f for _, f in cols) or 1
    a = 90.0
    if len(cols) == 1:
        ax.add_patch(plt.Circle((x, y), r, fc=cols[0][0], ec=edge, lw=lw, zorder=z))
        return
    for c, f in cols:
        span = 360 * f / tot
        ax.add_patch(Wedge((x, y), r, a - span, a, fc=c, ec="none", zorder=z))
        a -= span
    ax.add_patch(plt.Circle((x, y), r, fc="none", ec=edge, lw=lw, zorder=z + 0.1))


def draw(ax, snap, kind="pie", node_r=11, hulls=True, edge_alpha=0.35, protein_color=None):
    nodes = {n["id"]: n for n in snap["nodes"]}
    # compartment boxes (compound parents)
    for n in snap["nodes"]:
        if "compartment" in n["classes"] and n["children"] > 0:
            x1, y1, x2, y2 = n["bb"]
            c = n["data"]["color"]
            ax.add_patch(FancyBboxPatch((x1, y1), x2 - x1, y2 - y1, boxstyle="round,pad=0,rounding_size=18", fc=c, ec=c, alpha=0.10, lw=0.8, zorder=0))
            ax.text((x1 + x2) / 2, y1 - 6, n["data"]["label"], ha="center", va="bottom", fontsize=6.5, color=c, zorder=1)
    for e in snap["edges"]:
        s, t = nodes.get(e["source"]), nodes.get(e["target"])
        if not s or not t:
            continue
        ident = "identity" in e["classes"]
        ax.plot([s["x"], t["x"]], [s["y"], t["y"]], color="#d62728" if ident else "#8a8a8a", lw=0.9 if ident else 0.6, ls=(0, (2, 1.5)) if ident else "-", alpha=0.8 if ident else edge_alpha, zorder=1.5)
    for n in snap["nodes"]:
        d = n["data"]
        cl = n["classes"]
        if "compartment" in cl:
            continue
        if "pie" in cl:
            pie(ax, n["x"], n["y"], node_r, d)
        elif "clone" in cl:
            ax.add_patch(plt.Circle((n["x"], n["y"]), node_r * 0.55, fc=d["color"], ec="#333", lw=0.5, alpha=1 if "primary" in cl else 0.55, zorder=3))
        else:
            col = protein_color(d) if protein_color else d["color"]
            ax.add_patch(plt.Circle((n["x"], n["y"]), node_r * 0.6, fc=col, ec="#333", lw=0.4, zorder=3))
    ax.set_aspect("equal")
    ax.autoscale_view()
    ax.axis("off")


def fit(ax, snap):
    xs = [n["x"] for n in snap["nodes"] if "compartment" not in n["classes"]]
    ys = [n["y"] for n in snap["nodes"] if "compartment" not in n["classes"]]
    pad = 40
    ax.set_xlim(min(xs) - pad, max(xs) + pad)
    ax.set_ylim(max(ys) + pad, min(ys) - pad)


def label(ax, s):
    ax.text(0.0, 1.0, s, transform=ax.transAxes, fontweight="bold", fontsize=11, va="bottom")


def territory(ax, pts, color, label_txt=None, sigma=14, level=0.35, alpha=0.18, bounds=None, res=3.0, z=0.5, lw=0.8, fs=6):
    pts = np.array(pts)
    x0, y0, x1, y1 = bounds
    W, H = int((x1 - x0) / res) + 1, int((y1 - y0) / res) + 1
    g = np.zeros((H, W))
    for x, y in pts:
        i, j = int((y - y0) / res), int((x - x0) / res)
        if 0 <= i < H and 0 <= j < W:
            g[i, j] += 1
    g = gaussian_filter(g, sigma / res)
    if g.max() <= 0:
        return
    g /= g.max()
    xs = np.linspace(x0, x1, W)
    ys = np.linspace(y0, y1, H)
    ax.contourf(xs, ys, g, levels=[level, 2], colors=[color], alpha=alpha, zorder=z)
    ax.contour(xs, ys, g, levels=[level], colors=[color], linewidths=lw, zorder=z, alpha=0.8)
    if label_txt:
        cx, cy = pts[:, 0].mean(), pts[:, 1].mean()
        ax.text(cx, cy - 22, label_txt, ha="center", fontsize=fs, color=color, zorder=5, fontweight="bold")


def prot_pts(snap):
    return {n["id"]: (n["x"], n["y"], n["data"]) for n in snap["nodes"] if "protein" in n["classes"]}


# ------------------------------------------------------------------ Fig 1: architecture
fig, ax = plt.subplots(figsize=(8.2, 3.6))
ax.set_xlim(0, 100)
ax.set_ylim(0, 44)
ax.axis("off")


def box(x, y, w, h, txt, fc="#eef2f7", ec="#4e79a7", fs=7.5, bold=False):
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.2,rounding_size=1.2", fc=fc, ec=ec, lw=1))
    ax.text(x + w / 2, y + h / 2, txt, ha="center", va="center", fontsize=fs, fontweight="bold" if bold else "normal")


def arrow(x1, y1, x2, y2):
    ax.annotate("", (x2, y2), (x1, y1), arrowprops=dict(arrowstyle="-|>", color="#444", lw=1))


box(1, 28, 20, 12, "Input data\nnodes · edges\ncompartment scores\nspecies · orthogroups\nannotations · expression", "#fff4e6", "#f28e2b")
box(28, 28, 20, 12, "Normalisation\nvalidation · warnings\nprimary compartment", fs=7.5)
box(55, 30, 20, 10, "Representation\npie · clones · bubbles\northogroups · orthogroup-nodes", "#e9f7ef", "#59a14f")
box(80, 30, 19, 10, "Cytoscape.js\nelements + style", "#f3e8f7", "#b07aa1")
box(28, 10, 20, 12, "Contextualisation\nexpression threshold\nkeep linkers · hide isolated")
box(55, 12, 20, 10, "Layout\nfcose · anchored\n(IDF, λ, position cache)", "#e9f7ef", "#59a14f")
box(80, 12, 19, 10, "Overlays\nbubbles · hints\nedge analysis", "#f3e8f7", "#b07aa1")
box(55, 0, 44, 6, "metrics(): crossings · nodes/compartment · edgeAnalysis(): conserved / specific", "#fdecea", "#d62728", fs=7)
for a in [(21, 34, 28, 34), (48, 34, 55, 34), (75, 35, 80, 35)]:
    arrow(*a)
arrow(38, 28, 38, 22)
arrow(48, 16, 55, 17)
arrow(75, 17, 80, 17)
arrow(65, 12, 65, 6)
ax.text(51, 43.5, "cytoscape-compartments", ha="center", fontweight="bold", fontsize=9)
save(fig, "fig1_architecture")

# ------------------------------------------------------------------ Fig 2: representations
fig, axs = plt.subplots(1, 3, figsize=(11, 4))
for ax, (m, t) in zip(axs, [("pie", "Pie nodes"), ("clones", "Clones"), ("bubbles", "Bubbles (colour = primary)")]):
    s = load(f"mode_{m}")
    draw(ax, s, m, node_r=11 if m == "pie" else 13)
    if m == "bubbles":
        P = prot_pts(s)
        b = (min(v[0] for v in P.values()) - 60, min(v[1] for v in P.values()) - 60, max(v[0] for v in P.values()) + 60, max(v[1] for v in P.values()) + 60)
        for cid, c in COMP.items():
            territory(ax, [(x, y) for x, y, d in P.values() if d["primary"] == cid], c["color"], c["label"], bounds=b, sigma=18)
    ax.set_title(f"{t}\n{s['metrics']['visibleNodes']} nodes · {s['metrics']['edgeCrossings']} crossings", fontsize=9)
    label(ax, "ABC"[["pie", "clones", "bubbles"].index(m)])
handles = [plt.Line2D([], [], marker="o", ls="", mfc=c["color"], mec="#333", label=c["label"]) for c in COMP.values()]
fig.legend(handles=handles, loc="lower center", ncol=6, frameon=False, fontsize=8)
fig.subplots_adjust(bottom=0.1, wspace=0.05)
save(fig, "fig2_representations")

# ------------------------------------------------------------------ Fig 3: contextualisation
tab = load("table_context")
fig = plt.figure(figsize=(11, 7.2))
gs = fig.add_gridspec(2, 3, height_ratios=[1.15, 1])
a0 = fig.add_subplot(gs[0, 0]); s = load("mode_pie"); draw(a0, s); a0.set_title(f"Full network ({s['metrics']['visibleNodes']} nodes, {s['metrics']['visibleEdges']} edges)", fontsize=9); label(a0, "A")
for i, c in enumerate(["drought_1h", "heat_stress"]):
    a = fig.add_subplot(gs[0, 1 + i]); s = load(f"ctx_{c}"); draw(a, s, node_r=14); fit(a, s)
    ns = sum(1 for n in s["nodes"] if "protein" in n["classes"])
    a.set_title(f"{c}: |log2FC| ≥ 1 ({ns} proteins, {s['metrics']['visibleEdges']} edges)", fontsize=9); label(a, "BC"[i])
bx = fig.add_subplot(gs[1, :2]); label(bx, "D")
conds = ["full", "drought_1h", "drought_24h", "heat_stress"]
w = 0.26
for k, (m, col) in enumerate([("pie", "#4e79a7"), ("clones", "#59a14f"), ("bubbles", "#f28e2b")]):
    vals = [next(r["crossings"] for r in tab if r["mode"] == m and r["condition"] == c) for c in conds]
    bars = bx.bar(np.arange(4) + (k - 1) * w, vals, w, label=m, color=col)
    for b_, v in zip(bars, vals):
        bx.text(b_.get_x() + b_.get_width() / 2, v + 6, f"{v:.0f}" if v >= 10 else f"{v:.1f}", ha="center", fontsize=7)
bx.set_xticks(range(4)); bx.set_xticklabels(["full network", "drought 1 h", "drought 24 h", "heat stress"])
bx.set_ylabel("edge crossings (mean of 5 layouts)"); bx.legend(frameon=False, title="compartment mode", fontsize=8)
nx = fig.add_subplot(gs[1, 2]); label(nx, "E")
pie_rows = [next(r for r in tab if r["mode"] == "pie" and r["condition"] == c) for c in conds]
nx.bar(np.arange(4) - 0.2, [r["nodes"] for r in pie_rows], 0.4, label="nodes", color="#8c8c8c")
nx.bar(np.arange(4) + 0.2, [r["edges"] for r in pie_rows], 0.4, label="edges", color="#c9c9c9")
nx.set_xticks(range(4)); nx.set_xticklabels(["full", "d1h", "d24h", "heat"]); nx.set_ylabel("visible elements (pie mode)"); nx.legend(frameon=False, fontsize=8)
fig.subplots_adjust(hspace=0.3, wspace=0.12)
save(fig, "fig3_contextualisation")

# ------------------------------------------------------------------ Fig 4: layouts
lay = load("table_layout")
fig = plt.figure(figsize=(11, 7.2))
gs = fig.add_gridspec(2, 4, height_ratios=[1, 1])
panels = [("layout_fcose", "fcose"), ("layout_anchored_0", "anchored, fixed, λ = 0"), ("layout_anchored_0.3", "anchored, fixed, λ = 0.3"), ("layout_anchored_0.6", "anchored, fixed, λ = 0.6")]
for i, (f, t) in enumerate(panels):
    a = fig.add_subplot(gs[0, i]); s = load(f); draw(a, s, node_r=10, edge_alpha=0.25); a.set_title(f"{t}\n{s['metrics']['edgeCrossings']} crossings", fontsize=8.5); label(a, "ABCD"[i])
tx = fig.add_subplot(gs[1, :2]); label(tx, "E")
for centres, col, mk in [("fixed", "#4e79a7", "o"), ("emergent", "#e15759", "s")]:
    rows = [r for r in lay if r["centres"] == centres]
    tx.plot([r["cohesion"] for r in rows], [r["crossings"] for r in rows], "-" + mk, color=col, label=f"anchored, {centres} centres")
    for r in rows:
        tx.annotate(f"{r['lambda']:g}", (r["cohesion"], r["crossings"]), textcoords="offset points", xytext=(4, 4), fontsize=6.5, color=col)
f0 = next(r for r in lay if r["name"] == "fcose")
tx.plot([f0["cohesion"]], [f0["crossings"]], "*", ms=13, color="k", label="fcose")
tx.set_xlabel("compartment cohesion (lower = tighter)"); tx.set_ylabel("edge crossings"); tx.legend(frameon=False, fontsize=8)
tx.set_title("Trade-off between readability and annotation cohesion (labels = λ)", fontsize=8.5)
hx = fig.add_subplot(gs[1, 2:]); label(hx, "F")
s = load("layout_anchored_0.3"); P = prot_pts(s)
mix = {}
for pid, (x, y, d) in P.items():
    pass
net_nodes = {n["id"]: n for n in net["nodes"]}
# annotation-defined position: single-compartment vs dual proteins, coloured by compartment share
for pid, (x, y, d) in P.items():
    cs = net_nodes[pid]["compartments"]
    tot = sum(c["score"] for c in cs)
    top = max(cs, key=lambda c: c["score"])
    hx.scatter(x, y, s=26, color=COMP[top["id"]]["color"], ec="#333", lw=0.3, alpha=1.0 if len(cs) == 1 else 0.55, marker="o" if len(cs) == 1 else "D", zorder=3)
hx.set_aspect("equal"); hx.axis("off"); hx.invert_yaxis()
hx.set_title("λ = 0.3: single-compartment (circles) vs multi-localised proteins (diamonds)\nlie between their compartments", fontsize=8.5)
fig.subplots_adjust(hspace=0.3, wspace=0.08)
save(fig, "fig4_layouts")

# ------------------------------------------------------------------ Fig 5: orthogroup edge analysis
tab5 = load("table_edges")
fig = plt.figure(figsize=(11, 7.4))
gs = fig.add_gridspec(2, 3, height_ratios=[1.2, 0.8])
CAT = {"specific": "#e8590c", "conserved": "#2b8a3e", "partial": "#f2c94c", "untestable": "#b0b0b0", "cross": "#9ecae1"}


def draw_og(ax, snap, edges_by="category"):
    nodes = {n["id"]: n for n in snap["nodes"]}
    for e in snap["edges"]:
        s, t = nodes[e["source"]], nodes[e["target"]]
        d = e["data"]
        col = d.get("color", "#999") if edges_by == "split" else CAT.get(d.get("category", "cross"), "#999")
        ax.plot([s["x"], t["x"]], [s["y"], t["y"]], color=col, lw=0.6 + 0.5 * min(d.get("count", 1), 3), alpha=0.7, zorder=1)
    for n in snap["nodes"]:
        r = max(n["data"].get("size", 20) / 2, 6)
        pie(ax, n["x"], n["y"], r, n["data"], lw=0.5)
    ax.set_aspect("equal"); ax.autoscale_view(); ax.axis("off"); ax.invert_yaxis()


a = fig.add_subplot(gs[0, 0]); s = load("og_split"); draw_og(a, s, "split"); a.set_title(f"Split edges (one per species)\n{s['metrics']['visibleEdges']} edges", fontsize=9); label(a, "A")
a = fig.add_subplot(gs[0, 1]); s = load("og_merged"); draw_og(a, s); a.set_title(f"Merged edges, coloured by category\n{s['metrics']['visibleEdges']} edges", fontsize=9); label(a, "B")
a = fig.add_subplot(gs[0, 2]); s = load("og_ath_specific"); draw_og(a, s); a.set_title("Filter: present in Ath, absent in monocots\n8 edges", fontsize=9); label(a, "C")
bx = fig.add_subplot(gs[1, :2]); label(bx, "D")
allr = tab5["all"]
cats = [("conserved", allr["conserved"]), ("partial", allr["partial"]), ("specific", allr["specific"]), ("untestable", allr["untestable"]), ("cross", allr["crossOnly"])]
bars = bx.barh([c for c, _ in cats][::-1], [v for _, v in cats][::-1], color=[CAT[c] for c, _ in cats][::-1])
for b_, (_, v) in zip(bars, cats[::-1]):
    bx.text(v + 1, b_.get_y() + b_.get_height() / 2, str(v), va="center", fontsize=8)
bx.set_xlabel("orthogroup pairs (total 122)"); bx.set_title("Edge categories (units: monocots = Osa + Zma, Ath)", fontsize=8.5)
lx = fig.add_subplot(gs[1, 2]); lx.axis("off")
lx.legend(handles=[plt.Line2D([], [], marker="o", ls="", mfc=SPEC[k]["color"], mec="#333", label=SPEC[k]["label"]) for k in SPEC] + [plt.Line2D([], [], color=CAT[c], lw=2, label=f"edge: {c}") for c in ["conserved", "specific", "untestable", "cross"]], loc="center", frameon=False, fontsize=8, title="pie slice = species share")
fig.subplots_adjust(hspace=0.3, wspace=0.08)
save(fig, "fig5_orthogroup_edges")

# ------------------------------------------------------------------ Fig 6: trait bubbles + Fig 7 hints
s = load("trait_bubbles")
P = prot_pts(s)
b = (min(v[0] for v in P.values()) - 80, min(v[1] for v in P.values()) - 80, max(v[0] for v in P.values()) + 80, max(v[1] for v in P.values()) + 80)
TRAIT_COL = {"drought tolerance": "#d62728", "heat tolerance": "#ff7f0e", "grain size": "#9467bd", "flowering time": "#17becf", "salt tolerance": "#8c564b"}
fig, axs = plt.subplots(1, 2, figsize=(11, 5.2))
for k, (ax, only_cross) in enumerate([(axs[0], False), (axs[1], True)]):
    nodes = {n["id"]: n for n in s["nodes"]}
    for e in s["edges"]:
        a_, b_ = nodes[e["source"]], nodes[e["target"]]
        ax.plot([a_["x"], b_["x"]], [a_["y"], b_["y"]], color="#aaa", lw=0.4, alpha=0.4, zorder=1)
    for pid, (x, y, d) in P.items():
        ax.add_patch(plt.Circle((x, y), 6.5, fc=SPEC[d["species"]]["color"], ec="#222", lw=0.3, zorder=3))
    for tr, col in TRAIT_COL.items():
        members = [pid for pid in P if ANN[pid].get("trait") == tr]
        if only_cross and len({P[p][2]["species"] for p in members}) < 2:
            continue
        territory(ax, [(P[p][0], P[p][1]) for p in members], col, tr, bounds=b, sigma=22, level=0.28, z=0.6)
    ax.set_aspect("equal"); ax.axis("off"); ax.set_xlim(b[0], b[2]); ax.set_ylim(b[3], b[1])
    ax.set_title("bubbleBy = trait" + (", minSpecies = 2" if only_cross else ""), fontsize=9); label(ax, "AB"[k])
fig.legend(handles=[plt.Line2D([], [], marker="o", ls="", mfc=SPEC[k]["color"], mec="#333", label=SPEC[k]["label"]) for k in SPEC], loc="lower center", ncol=3, frameon=False, fontsize=8)
fig.subplots_adjust(bottom=0.08, wspace=0.03)
save(fig, "fig6_trait_bubbles")

fig, axs = plt.subplots(1, 2, figsize=(11, 5.2))
for ax, (fn, ttl, lbl) in zip(axs, [("layout_fcose", "fcose, hints on", "A"), ("layout_anchored_0.3", "anchored (fixed, λ = 0.3), hints on", "B")]):
    s = load(fn); P = prot_pts(s)
    b = (min(v[0] for v in P.values()) - 80, min(v[1] for v in P.values()) - 80, max(v[0] for v in P.values()) + 80, max(v[1] for v in P.values()) + 80)
    nodes = {n["id"]: n for n in s["nodes"]}
    for e in s["edges"]:
        a_, b_ = nodes.get(e["source"]), nodes.get(e["target"])
        if a_ and b_:
            ax.plot([a_["x"], b_["x"]], [a_["y"], b_["y"]], color="#aaa", lw=0.4, alpha=0.4, zorder=1)
    for cid, c in COMP.items():
        mem = [(x, y) for x, y, d in P.values() if any(cc["id"] == cid for cc in next(n for n in net["nodes"] if n["id"] == d["id"])["compartments"])]
        territory(ax, mem, c["color"], c["label"], bounds=b, sigma=30, level=0.2, alpha=0.10, z=0.4, fs=7)
    for x, y, d in P.values():
        pie(ax, x, y, 9, d, z=3)
    ax.set_aspect("equal"); ax.axis("off"); ax.set_xlim(b[0], b[2]); ax.set_ylim(b[3], b[1]); ax.set_title(ttl, fontsize=9); label(ax, lbl)
save(fig, "fig7_compartment_hints")
print("ok")
