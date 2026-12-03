**Scaling benchmark** (ms: median and interquartile range of 10 runs after one discarded warm-up run; layouts and SVG export above 1,000 proteins: 3 runs). Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz (8 threads), 19 GB RAM, Node v22.23.5, Cytoscape.js 3.35.0, cytoscape-fcose 2.2.0; headless, no rendering. Synthetic networks (scripts/bench-utils.ts, seed 42): 2 species, 6 compartments; 100: 291 edges (mean degree 5.8), 13 % multi-localised; 500: 1492 edges (mean degree 6.0), 13 % multi-localised; 1000: 2990 edges (mean degree 6.0), 14 % multi-localised; 2000: 5989 edges (mean degree 6.0), 13 % multi-localised; 5000: 14990 edges (mean degree 6.0), 13 % multi-localised.

| n | edges | build pie | build clones | build orthogroup-nodes | contextualize | layout anchored | layout fcose | territory field | export svg | edge analysis |
|---|---|---|---|---|---|---|---|---|---|---|
| 100 | 291 | 208 (201–249) | 213 (178–292) | 399 (308–792) | 38 (33–45) | 1459 (1153–1660) | 1184 (1134–1299) | 20 (20–22) | 144 (134–155) | 14 (13–15) |
| 500 | 1492 | 536 (517–587) | 505 (474–617) | 1186 (1060–1286) | 132 (122–153) | 11626 (9398–15541) | 11673 (11216–13765) | 109 (94–177) | 1366 (1238–1534) | 100 (90–114) |
| 1000 | 2990 | 1282 (1149–1478) | 1238 (1035–1723) | 2170 (1889–2274) | 260 (250–346) | 38312 (37349–41821) | 22886 (20940–25102) | 116 (114–123) | 1156 (1119–1202) | 121 (117–122) |
| 2000 | 5989 | 1389 (1333–1575) | 2091 (1713–2323) | 2572 (2262–2717) | 410 (390–427) | 87767 (81034–108606) | 46102 (45296–48769) | 289 (265–301) | 2173 (2147–2234) | 270 (250–309) |
| 5000 | 14990 | 4542 (4215–5765) | 4692 (4307–5039) | 6628 (6434–7419) | 1199 (1149–1410) | not run | not run | 774 (761–808) | 6267 (6190–6364) | 853 (822–983) |
