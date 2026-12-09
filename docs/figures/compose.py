"""Tiles the browser captures (data/shots/, from scripts/capture-figures.ts) into the chapter's network figures, letters
the panels and draws one legend per figure from the panels' sidecar files (legend entries, expression scale). Every
network panel is ContextNet's own export; nothing in it is redrawn here. Figure 3C is drawn from
data/aba_core_views.json (scripts/aba-core-views.ts), the same numbers as Table 3.
Run from docs/figures: python3 compose.py
"""
import json

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import LinearSegmentedColormap, Normalize
from matplotlib.lines import Line2D
from matplotlib.patches import Patch
from PIL import Image

D = "data/shots"
WIDTH = 7.2  # inches: full text width
INK, MUTED = "#222222", "#666666"
plt.rcParams.update({"font.size": 8, "font.family": "DejaVu Sans", "axes.titlesize": 8.5, "legend.fontsize": 7.5})

# colours of the package (src/colors.ts, src/edges.ts)
BLUE, WHITE, RED = "#2166ac", "#f7f7f7", "#b2182b"
EXPR = LinearSegmentedColormap.from_list("expr", [BLUE, WHITE, RED])
CONSERVED, PARTIAL, UNTESTABLE = "#2a9d8f", "#e9a23b", "#9aa0a6"


def img(name):
    im = Image.open(f"{D}/{name}.png").convert("RGB")
    ink = np.asarray(im).min(axis=2) < 245  # trim the white margin of the export
    rows, cols = np.where(ink)
    pad = 10
    im = im.crop((max(cols.min() - pad, 0), max(rows.min() - pad, 0), min(cols.max() + pad, im.width), min(rows.max() + pad, im.height)))
    im.thumbnail((2400, 2400))  # exports are up to 7000 px; 2400 px per panel is plenty at 300 dpi
    return np.asarray(im)


def side(name):
    return json.load(open(f"{D}/{name}.json"))


def letter(ax, k, title):
    ax.set_title(f"$\\bf{{{'ABCDEFGH'[k]}}}$   {title}", loc="left", pad=3, color=INK, fontsize=9)


def grid(rows, titles, legend_h=1.1):
    """rows: lists of panel names; every row fills the width, its height follows the panels' aspect ratios.
    `legend_h` inches stay free below the panels for the legend."""
    ims = [[img(n) for n in r] for r in rows]
    aspect = [sum(i.shape[1] / i.shape[0] for i in r) for r in ims]  # row width per unit height
    hs = [0.92 * WIDTH / a for a in aspect]  # the panels share 92 % of the width with margins and gaps
    height = sum(hs) + 0.3 * len(rows) + legend_h
    fig = plt.figure(figsize=(WIDTH, height))
    fig.legend_top = legend_h / height
    outer = fig.add_gridspec(len(rows), 1, height_ratios=hs, hspace=0.12, bottom=fig.legend_top, top=1 - 0.3 / height, left=0.04, right=0.98)
    axes, k = [], 0
    for r, (row, h) in enumerate(zip(ims, hs)):
        inner = outer[r].subgridspec(1, len(row), width_ratios=[i.shape[1] / i.shape[0] for i in row], wspace=0.06)
        for c, im in enumerate(row):
            ax = fig.add_subplot(inner[c])
            ax.imshow(im)
            ax.axis("off")
            letter(ax, k, titles[k])
            axes.append(ax)
            k += 1
    return fig, axes


def handles(names, species_title="Species", skip=()):
    """Legend handles from the panels' sidecars: species dots, compartment and bubble swatches (deduplicated)."""
    out, seen = [], set()
    for n in names:
        for sec in side(n)["legend"]:
            title = sec.get("title") or species_title
            title = "Territories" if title.startswith("Background") else title
            if title in skip:
                continue
            for e in sec["entries"]:
                key = (title, e["label"])
                if key in seen:
                    continue
                seen.add(key)
                if sec["kind"] == "dot":
                    h = Line2D([], [], marker="o", ls="", markersize=6, markerfacecolor=e["color"], markeredgecolor="#333", markeredgewidth=0.4)
                else:
                    h = Patch(facecolor=e["color"] + "73", edgecolor=e["color"], linewidth=0.8)
                out.append((title, e["label"], h))
    return out


def legend(fig, items, y=None, width=100):
    """The legend below the figure: one row per section (title first), wrapped at about `width` characters."""
    sections = {}
    for title, label, h in items:
        sections.setdefault(title, []).append((label, h))
    row = 0.24 / fig.get_figheight()
    y = fig.legend_top - 0.22 / fig.get_figheight() if y is None else y
    for title, entries in sections.items():
        rows, used = [[]], len(title) + 4
        for e in entries:
            if rows[-1] and used + len(e[0]) + 5 > width:
                rows.append([])
                used = len(title) + 4
            rows[-1].append(e)
            used += len(e[0]) + 5
        for k, part in enumerate(rows):
            head = f"$\\bf{{{title.replace(' ', '~')}}}$" if k == 0 else ""
            keep(
                fig,
                fig.legend(
                    [Line2D([], [], ls="")] + [h for _, h in part],
                    [head] + [l for l, _ in part],
                    loc="upper left",
                    bbox_to_anchor=(0.06, y),
                    ncol=len(part) + 1,
                    frameon=False,
                    handlelength=1.4,
                    handletextpad=0.5,
                    columnspacing=1.1,
                    borderpad=0,
                ),
            )
            y -= row


def keep(fig, artist):
    """Artists outside the axes that the saved image must include (matplotlib 3.2 leaves figure legends out)."""
    fig.extra = getattr(fig, "extra", []) + [artist]


def save(fig, name):
    fig.savefig(f"{name}.png", dpi=300, bbox_inches="tight", bbox_extra_artists=getattr(fig, "extra", []))
    plt.close(fig)
    print("wrote", name)


# ---- Figure 2: three representations, with the catalases enlarged ------------------------------------------------
fig, _ = grid(
    [["fig2_pie", "fig2_clones", "fig2_bubbles"], ["fig2_pie_inset", "fig2_clones_inset", "fig2_bubbles_inset"]],
    ["Pie nodes", "Clones", "Bubbles", "Pie: cytosol slice", "Clones: identity edge", "Bubbles: two outlines"],
)
items = handles(["fig2_pie", "fig2_bubbles"], species_title="Species (halo)")
items.append(("Clones", "identity edge (same protein)", Line2D([], [], color="#c0392b", lw=2, ls="--")))
legend(fig, items)
save(fig, "fig2_representations")

# ---- Figure 3: condition views and the response by role ------------------------------------------------------------
views = {c["condition"]: c for c in json.load(open("data/aba_core_views.json"))["conditions"]}
fig = plt.figure(figsize=(WIDTH, 8.2))
gs = fig.add_gridspec(2, 2, height_ratios=[3.7, 2.0], hspace=0.2, wspace=0.08, bottom=1.5 / 8.2, top=0.97, left=0.2, right=0.98)
for k, (name, title, cond) in enumerate(
    [("fig3_ath", "Arabidopsis, 100 µM ABA", "ABA_Ath"), ("fig3_osa", "Rice root, 50 µM ABA, 3 h", "ABA_Osa_root_3h")]
):
    ax = fig.add_subplot(gs[0, k])
    ax.imshow(img(name))
    ax.axis("off")
    letter(ax, k, title)
    s = side(name)["scaleMax"]
    cax = ax.inset_axes([0.62, -0.035, 0.36, 0.025])
    cb = fig.colorbar(plt.cm.ScalarMappable(norm=Normalize(-s, s), cmap=EXPR), cax=cax, orientation="horizontal")
    cb.set_ticks([-s, 0, s])
    cb.set_ticklabels([f"{-s:.1f}", "0", f"{s:.1f}"])
    cb.ax.tick_params(labelsize=6.5, length=2)
    cb.set_label("ring: log2 fold change", fontsize=7, labelpad=1)
    cb.outline.set_linewidth(0.4)

ROLES = ["PP2C phosphatase", "ABA receptor", "SnRK2 kinase", "bZIP transcription factor", "ABA biosynthesis", "ABA transporter", "anion channel", "potassium channel", "NADPH oxidase"]
PARTS = [("up", RED, "induced"), ("down", BLUE, "repressed"), ("linkers", "#9aa0a6", "kept as linker"), ("rest", "#e4e4e4", "below threshold, not a linker")]
for k, (cond, title) in enumerate([("ABA_Ath", "Arabidopsis"), ("ABA_Osa_root_3h", "Rice root")]):
    ax = fig.add_subplot(gs[1, k])
    for y, role in enumerate(ROLES):
        r = views[cond]["roles"][role]
        n = {"up": len(r["up"]), "down": len(r["down"]), "linkers": len(r["linkers"])}
        n["rest"] = r["measured"] - sum(n.values())
        x = 0
        for part, color, _ in PARTS:
            ax.barh(y, n[part], left=x, color=color, height=0.72, edgecolor="white", linewidth=1)
            if n[part] and part != "rest":
                ax.text(x + n[part] / 2, y, str(n[part]), ha="center", va="center", fontsize=6.5, color="white" if part != "linkers" else INK)
            x += n[part]
    ax.set_yticks(range(len(ROLES)))
    ax.set_yticklabels(ROLES if k == 0 else [])
    ax.invert_yaxis()
    ax.set_xlabel("measured proteins")
    for sp in ("top", "right"):
        ax.spines[sp].set_visible(False)
    ax.tick_params(axis="y", length=0)
    letter(ax, 2 + k, f"Response by family, {title}")
keep(fig, fig.legend([Patch(color=c) for _, c, _ in PARTS], [l for _, _, l in PARTS], loc="upper center", bbox_to_anchor=(0.5, 1.1 / 8.2), ncol=4, frameon=False))
items = handles(["fig3_ath", "fig3_osa"], species_title="Species (halo)")
legend(fig, items, y=0.8 / 8.2)
save(fig, "fig3_condition")

# ---- Figure 4: layouts with compartment territories ----------------------------------------------------------------
fig, _ = grid(
    [["fig4_fcose", "fig4_l0"], ["fig4_l03", "fig4_l06"]],
    ["fCoSE, compartment boxes", "anchored, λ = 0", "anchored, λ = 0.3", "anchored, λ = 0.6"],
)
legend(fig, handles(["fig4_fcose", "fig4_l0", "fig4_l03", "fig4_l06"], species_title="Species (halo)", skip=("Compartment",)))
save(fig, "fig4_layouts")

# ---- Figure 6: orthogroup edges, one layer at a time, on the same positions -----------------------------------------
fig, _ = grid([["fig6_coex", "fig6_string", "fig6_conserved"]], ["Co-expression (ATTED-II)", "Direct STRING evidence", "Co-expression: recorded in all"])
items = handles(["fig6_coex"], species_title="Species (pie)")
for label, kw in [
    ("recorded in all comparable species", dict(color=CONSERVED, lw=2.4)),
    ("recorded in some", dict(color=PARTIAL, lw=2.4)),
    ("recorded in one (that species' colour)", dict(color="#555555", lw=1.6, ls="--")),
    ("not comparable", dict(color=UNTESTABLE, lw=1.6, ls=":")),
]:
    items.append(("Edges", label, Line2D([], [], **kw)))
legend(fig, items)
save(fig, "fig6_orthogroup_edges")

# ---- Figure 7: Bubble Sets with and without routing around non-members ---------------------------------------------
titles = []
for n, t in [("fig7_plain", "Not routed"), ("fig7_avoid", "Routed around non-members")]:
    i = side(n)["intruders"]
    titles.append(f"{t}: {i['nodes']} of {i['shown']} enclosed")
fig, _ = grid([["fig7_plain", "fig7_avoid"]], titles, legend_h=1.45)
items = handles(["fig7_plain"], species_title="Species (halo)", skip=("Compartment",))
items = [(("GO biological process" if t.startswith("Bubbles") else t), l, h) for t, l, h in items]
items.append(("Marked", "inside the outline of a term it lacks", Line2D([], [], marker="o", ls="", markersize=7, markerfacecolor="white", markeredgecolor="#111", markeredgewidth=2)))
legend(fig, items)
save(fig, "fig7_overlays")

# ---- Figure 8: flowering-time evidence per species over compartment territories -------------------------------------
fig, _ = grid([["fig8_gwas", "fig8_curated"]], ["GWAS hits (Arabidopsis), curated genes (rice)", "Curated genes in both (FLOR-ID, funRiceGenes)"])
items = handles(["fig8_gwas", "fig8_curated"], species_title="Species (pie)")
items = [(("Trait evidence" if t.startswith("Bubbles") else t), l, h) for t, l, h in items]
legend(fig, items)
save(fig, "fig8_trait")
