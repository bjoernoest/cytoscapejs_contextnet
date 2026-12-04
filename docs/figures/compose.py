"""Tiles the browser captures (data/shots/, from scripts/capture-figures.ts) into the chapter's network figures and
letters the panels. Every panel is ContextNet's own exportPng output; nothing is redrawn here.
Run from docs/figures: python3 compose.py
"""
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from PIL import Image
import numpy as np

D = "data/shots"
plt.rcParams.update({"font.size": 9, "font.family": "DejaVu Sans"})


def mosaic(files, titles, name, cols=None, height=4.2):
    imgs = []
    for f in files:
        im = Image.open(f"{D}/{f}.png").convert("RGBA")
        im.thumbnail((1800, 1800))  # exports are up to 7000 px; 1800 px per panel is plenty at 200 dpi
        imgs.append(np.asarray(im))
    cols = cols or len(imgs)
    rows = (len(imgs) + cols - 1) // cols
    ratio = max(im.shape[1] / im.shape[0] for im in imgs)
    fig, axs = plt.subplots(rows, cols, figsize=(height * ratio * cols, height * rows), squeeze=False)
    for k, ax in enumerate(axs.flat):
        ax.axis("off")
        if k >= len(imgs):
            continue
        ax.imshow(imgs[k])
        ax.set_title(titles[k], fontsize=10, loc="left")
        ax.text(-0.01, 1.02, "ABCDEFGH"[k], transform=ax.transAxes, fontsize=13, fontweight="bold", va="bottom", ha="right")
    fig.tight_layout()
    fig.savefig(f"{name}.png", dpi=200, bbox_inches="tight")
    plt.close(fig)
    print("wrote", name)


mosaic(["fig2_pie", "fig2_clones", "fig2_bubbles"], ["Pie nodes", "Clones", "Bubbles (compartments as overlays)"], "fig2_representations")
mosaic(["fig3_ath", "fig3_osa"], ["Arabidopsis, ABA (bubbles by role)", "Rice root, ABA 3 h (bubbles by role)"], "fig3_condition")
mosaic(["fig4_fcose", "fig4_l0", "fig4_l03", "fig4_l06"], ["fCoSE (compartment boxes)", "anchored, λ = 0", "anchored, λ = 0.3", "anchored, λ = 0.6"], "fig4_layouts", cols=2)
mosaic(["fig5_coex", "fig5_string"], ["Co-expression (ATTED-II)", "Direct STRING evidence"], "fig6_orthogroup_edges")
mosaic(["fig6_all", "fig6_shared"], ["Experimental GO (biological process)", "Terms in ≥ 2 species"], "fig7_overlays")
mosaic(["fig7_fcose", "fig7_anchored"], ["fCoSE, territories", "anchored (λ = 0.3), territories"], "fig8_territories")
mosaic(["fig8_gwas", "fig8_curated"], ["GWAS (Arabidopsis) vs curated (rice)", "Curated in both (FLOR-ID, funRiceGenes)"], "fig9_trait")
