**Scaling benchmark** (median of 7 runs, ms; layouts and SVG export: 3 runs above 1,000 proteins). Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz, Node v22.23.5, headless Cytoscape. Synthetic network: 2 species, 6 compartments, about 3 edges per protein.

| n | edges | build pie | build clones | build orthogroup-nodes | contextualize | layout anchored | layout fcose | territory field | export svg | edge analysis |
|---|---|---|---|---|---|---|---|---|---|---|
| 100 | 291 | 112 | 69 | 140 | 21 | 928 | 815 | 19 | 31 | 9.4 |
| 500 | 1492 | 256 | 246 | 445 | 69 | 5398 | 4793 | 66 | 60 | 31 |
| 1000 | 2990 | 497 | 610 | 1038 | 168 | 16620 | 11218 | 103 | 118 | 64 |
| 2000 | 5989 | 947 | 941 | 1432 | 282 | 42671 | 30979 | 197 | 305 | 143 |
| 5000 | 14990 | 3368 | 2804 | 3646 | 770 | not run | not run | 526 | 664 | 385 |
