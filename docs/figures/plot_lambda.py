"""Figure: the λ trade-off (revision plan 3.1). Reads data/lambda_sweep.json (scripts/lambda-sweep.ts).

Run from docs/figures: python3 plot_lambda.py  ->  fig5_lambda_sweep.{png,svg}
One panel per dataset: mean edge crossings (x) against mean compartment cohesion (y, lower = tighter grouping),
with ±1 SD error bars over the seeded replicates; fixed and emergent term centres as two lines, fCoSE as the
reference point. λ is written next to selected points.
"""
import json

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams.update({"font.size": 9, "font.family": "DejaVu Sans", "axes.spines.top": False, "axes.spines.right": False})

INK, MUTED, GRID = "#2b2b2b", "#6b6b6b", "#e4e4e4"
SERIES = {"fixed": ("#2a78d6", "fixed centres"), "emergent": ("#eb6834", "emergent centres")}  # categorical slots 1, 2
LABEL_LAMBDAS = {0.3}  # λ = 0 is labelled once (both series start there); λ = 0.8 is the line end
TITLES = {"photo_core": "Photorespiration (photo_core, 170 proteins)", "aba_core": "Core ABA module (aba_core, 352 proteins)"}

data = json.load(open("data/lambda_sweep.json"))
datasets = list(dict.fromkeys(p["dataset"] for p in data["points"]))
fig, axes = plt.subplots(1, len(datasets), figsize=(3.6 * len(datasets), 3.3), squeeze=False)

for ax, name in zip(axes[0], datasets):
    pts = [p for p in data["points"] if p["dataset"] == name]
    ax.grid(True, color=GRID, linewidth=0.6)
    ax.set_axisbelow(True)
    for key, (color, label) in SERIES.items():
        s = sorted((p for p in pts if p["layout"] == key), key=lambda p: p["lambda"])
        x = [p["crossings"]["mean"] for p in s]
        y = [p["cohesion"]["mean"] for p in s]
        ax.errorbar(
            x, y,
            xerr=[p["crossings"]["sd"] for p in s], yerr=[p["cohesion"]["sd"] for p in s],
            color=color, linewidth=2, marker="o", markersize=5, markeredgecolor="white", markeredgewidth=1,
            elinewidth=0.9, capsize=0, label=label, zorder=3,
        )
        for p in s:
            if p["lambda"] in LABEL_LAMBDAS:
                ax.annotate(f"λ={p['lambda']:g}", (p["crossings"]["mean"], p["cohesion"]["mean"]),
                            textcoords="offset points", xytext=(6, 2) if key == "fixed" else (-30, -3), fontsize=7, color=MUTED)
        # direct label at the λ = 0.8 end
        ax.annotate(f"{label}, λ=0.8", (x[-1], y[-1]), textcoords="offset points", xytext=(6, -2 if key == "fixed" else -12),
                    fontsize=7.5, color=INK)
    p0 = next(p for p in pts if p["layout"] == "fixed" and p["lambda"] == 0)
    ax.annotate("λ=0", (p0["crossings"]["mean"], p0["cohesion"]["mean"]), textcoords="offset points", xytext=(6, 2),
                fontsize=7, color=MUTED)
    f = next(p for p in pts if p["layout"] == "fcose")
    anchored_max = max(p["crossings"]["mean"] + p["crossings"]["sd"] for p in pts if p["layout"] != "fcose")
    if f["crossings"]["mean"] > 2 * anchored_max:
        # fCoSE is far off to the right: zoom on the anchored curves and mark fCoSE at the edge with its value
        xr = anchored_max * 1.45
        anchored_min = min(p["crossings"]["mean"] - p["crossings"]["sd"] for p in pts if p["layout"] != "fcose")
        ax.set_xlim(anchored_min * 0.85, xr)  # means of a scatter, not bars: the axis need not start at 0
        ax.zoomed = True
        ax.errorbar(xr * 0.97, f["cohesion"]["mean"], yerr=f["cohesion"]["sd"], color=MUTED, marker=">", markersize=6,
                    linewidth=0, elinewidth=0.9, zorder=3, label="fCoSE (compartment boxes)", clip_on=False)
        ax.annotate(f"fCoSE, off scale:\n{f['crossings']['mean']:,.0f} ± {f['crossings']['sd']:,.0f} crossings",
                    (xr * 0.97, f["cohesion"]["mean"]), textcoords="offset points", xytext=(-6, 8), ha="right",
                    fontsize=7, color=INK)
        ax.set_title(TITLES.get(name, name), fontsize=9, color=INK, loc="left")
        ax.set_xlabel("Edge crossings (mean ± SD)", color=INK)
        ax.set_ylabel("Compartment cohesion (lower = tighter)", color=INK)
        ax.tick_params(colors=MUTED)
        continue
    ax.errorbar(f["crossings"]["mean"], f["cohesion"]["mean"], xerr=f["crossings"]["sd"], yerr=f["cohesion"]["sd"],
                color=MUTED, marker="s", markersize=6, markeredgecolor="white", linewidth=0, elinewidth=0.9, zorder=3,
                label="fCoSE (compartment boxes)")
    ax.annotate("fCoSE", (f["crossings"]["mean"], f["cohesion"]["mean"]), textcoords="offset points",
                xytext=(6, 2), fontsize=7.5, color=INK)
    ax.set_title(TITLES.get(name, name), fontsize=9, color=INK, loc="left")
    ax.set_xlabel("Edge crossings (mean ± SD)", color=INK)
    ax.set_ylabel("Compartment cohesion (lower = tighter)", color=INK)
    ax.tick_params(colors=MUTED)
    xmax = max(p["crossings"]["mean"] + p["crossings"]["sd"] for p in pts)
    ax.set_xlim(0, xmax * 1.5)  # room for the direct labels at the line ends

for ax in axes[0]:
    ax.legend(frameon=False, fontsize=7, loc="lower left" if getattr(ax, "zoomed", False) else "upper right")  # high cohesion with many crossings never occurs: empty corner
fig.text(0.01, -0.02, f"Mean ± SD of {data['seeds']} layouts with different seeds per point; λ from {min(data['lambdas'])} to {max(data['lambdas'])}.",
         fontsize=7, color=MUTED)
fig.tight_layout()
fig.savefig("fig5_lambda_sweep.png", dpi=200, bbox_inches="tight")
fig.savefig("fig5_lambda_sweep.svg", bbox_inches="tight")
print("wrote fig5_lambda_sweep.{png,svg}")
