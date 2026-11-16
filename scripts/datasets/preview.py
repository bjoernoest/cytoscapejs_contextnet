"""Draws datasets/preview_<dataset>.png from datasets/.cache/preview/<dataset>.json (run preview.ts first)."""
import json, sys
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Wedge, Circle

def pie(ax, x, y, r, parts, edge):
    a = 90.0
    for frac, col in parts:
        if frac <= 0: continue
        ax.add_patch(Wedge((x, y), r, a - 360 * frac, a, fc=col, ec="none", zorder=3)); a -= 360 * frac
    ax.add_patch(Circle((x, y), r, fc="none", ec=edge, lw=1.6, zorder=4))

def panel(ax, v, title, labels="seed", r=13):
    pos = {n["id"]: (n["x"], -n["y"]) for n in v["nodes"]}
    for e in v["edges"]:
        if e["s"] in pos and e["t"] in pos:
            (x1, y1), (x2, y2) = pos[e["s"]], pos[e["t"]]
            ax.plot([x1, x2], [y1, y2], color="#999", lw=0.6, alpha=0.5, zorder=1)
    for n in v["nodes"]:
        d = n["data"]; x, y = pos[n["id"]]
        parts = [(d.get(f"pf{i}", 0) / 100, d.get(f"pc{i}")) for i in range(1, 13) if d.get(f"pf{i}", 0) > 0]
        rr = d.get("size", 2 * r) / 2 if "size" in d else r
        pie(ax, x, y, rr, parts, d.get("speciesColor", "#444"))
        if labels == "all" or (labels == "seed" and d.get("species") == "Ath") or "members" in d:
            ax.text(x, y - rr - 3, d["label"], ha="center", va="top", fontsize=5.5, zorder=5)
    ax.set_aspect("equal"); ax.axis("off"); ax.set_title(f"{title}\n{v['crossings']} crossings", fontsize=9)
    xs = [p[0] for p in pos.values()]; ys = [p[1] for p in pos.values()]
    ax.set_xlim(min(xs) - 40, max(xs) + 40); ax.set_ylim(min(ys) - 40, max(ys) + 40)

for name in sys.argv[1:] or ["photorespiration", "aba_drought"]:
    d = json.load(open(f"datasets/.cache/preview/{name}.json"))
    fig, axs = plt.subplots(1, 3, figsize=(20, 7.2))
    panel(axs[0], d["fcose"], "pie nodes, fCoSE")
    panel(axs[1], d["anchored"], "pie nodes, anchored layout (fixed centres, λ = 0.5)")
    panel(axs[2], d["og"], "one node per orthogroup (pie = species)", r=0)
    h = [plt.Line2D([], [], marker="o", ls="", mfc=c["color"], mec="none", label=c["label"]) for c in d["compartments"]]
    h += [plt.Line2D([], [], marker="o", ls="", mfc="white", mec=s["color"], mew=1.6, label=s["label"]) for s in d["species"]]
    fig.legend(handles=h, loc="lower center", ncol=len(h), frameon=False, fontsize=8)
    fig.suptitle(name.replace("_", " "), fontsize=11)
    fig.savefig(f"datasets/preview_{name}.png", dpi=110, bbox_inches="tight"); print("wrote", name)
