# Real-data case-study networks

Two multi-species networks (*A. thaliana* Ath, *O. sativa* Osa, *Z. mays* Zma) in the `NetworkData` format of the package,
built from public sources instead of the synthetic demo generator.

| File | Story | Nodes (Ath/Osa/Zma) | Edges | Orthogroups | Expression |
|---|---|---|---|---|---|
| `photorespiration.json` | glycolate pathway across chloroplast, peroxisome, mitochondrion and cytosol | 78 (32/23/23) | 151 | 23 | none |
| `aba_drought.json` | ABA perception, signalling, biosynthesis and transport; cytosol, nucleus, plasma membrane, chloroplast, ER | 84 (36/22/26) | 115 | 24 | 6 conditions |

| `flowering_time.json` | two organisms (Ath, Osa) with a **trait overlay**: flowering time, for finding connected proteins that lack the annotation | 141 (66/75) | 287 | 47 | none |

`*.manifest.json` records counts, source versions and methods. `preview_*.png` are quick Matplotlib renderings of the package layouts.

## Reproduce

```bash
npx tsx scripts/datasets/build.ts all                 # fetch + assemble (needs network and blastp, ~5 min the first time)
npx tsx scripts/datasets/build.ts aba_drought --assemble-only   # offline, from datasets/raw/ only
npx tsx scripts/datasets/check.ts                     # loads the JSON in the package, prints metrics and warnings
npx tsx scripts/datasets/preview.ts && python3 scripts/datasets/preview.py
```

Other flags: `--string-only`, `--expression-only` refresh one source. Everything the networks are built from is committed in
`datasets/raw/<dataset>/`, so `--assemble-only` reproduces the JSON exactly; the large proteome downloads live in `datasets/.cache/` (ignored).

## Pipeline

1. **Seeds** (`seeds/*.tsv`): curated Arabidopsis genes (AGI), 32 for photorespiration and 36 for ABA. Resolved to UniProt accessions (reviewed entries first).
2. **Orthology**: `blastp` (e ≤ 1e-10) of the seeds against the UniProt reference proteomes of rice (UP000059680) and maize (UP000007305).
   A hit is an ortholog if its best hit in the Arabidopsis proteome (UP000006548) is a seed with identity ≥ 35 % (reciprocal best hit). One co-ortholog per seed and species is kept.
   Seed paralogs scoring within 90 % of the primary seed link to the same hit, and orthogroups are the connected components. This is a simple seed-anchored scheme, not OrthoFinder.
3. **Compartments**: UniProt curated subcellular location; if absent, GO cellular component; if absent, inherited from the orthologous seed. The source is stored in `annotations.localisation_source` (`curated`, `go`, `inherited`).
4. **Interactions**: STRING functional network within each species. Thresholds differ per species (Ath ≥ 0.95, Osa ≥ 0.7, Zma ≥ 0.3) because STRING's Arabidopsis network is far denser. The Arabidopsis cut-off was raised from 0.9 to 0.95 after the first figures were drawn, purely to reduce crowding (0.9 gives about 30 % more Arabidopsis edges); raw STRING files keep everything ≥ 0.3, so it can be changed offline.
5. **Expression** (`aba_drought` only): Expression Atlas differential analytics, log2 fold change against the experiment's own control.
   Conditions are species specific: Ath `ABA_100uM`, `mannitol_300mM` (E-GEOD-114379, wild type); Zma `drought_6h`, `drought_24h` (E-MTAB-4325, severe drought); Osa `NaCl_1h`, `NaCl_24h` (E-MTAB-1625, no rice drought RNA-seq was available).

## Caveats

- Maize is sparse in STRING (14 of 23 photorespiration proteins have an entry, 7 edges at ≥ 0.3), so many maize nodes are isolated. Edges are not transferred from Arabidopsis, because that would make conservation true by construction.
- Contextualise on the Arabidopsis conditions (`ABA_100uM`: 29 nodes, 70 edges at |log2FC| ≥ 1). The maize and rice conditions show few strong responses in these genes (rice: none ≥ 1).
- Seeds without a monocot ortholog under these cut-offs: PGLP1 (photorespiration); PP2CA and RD29B (ABA). Maize RBCS and a few other genes are missing from one species.
- The compartment sets are the ones found in the data (5 and 5), not the six of the synthetic demo.

## Trait dataset: flowering time in Arabidopsis and rice (`flowering_time.json`)

Built by `scripts/datasets/build-trait.ts` (`npx tsx scripts/datasets/build-trait.ts`, or `--assemble-only` offline; raw files in `raw/flowering_time/`).
It is meant for the collapsed orthogroup view (pie = species) with `setBubbleBy('trait')`: the bubble marks proteins annotated with the trait, and connected proteins outside it are candidates. In the demo: `npm run dev`, then open `/?data=flowering_time`.

- **Arabidopsis trait genes**: AraGWAS Catalog (1001 Genomes GWAS), 36 flowering-time studies (phenotypes mapped to "days to flowering trait" or "flowering time trait", excluding the FLC and FRI expression phenotypes). A gene is annotated if a SNP annotated to it scores at or above the study's Bonferroni threshold in at least 3 studies (1,793 genes have at least one hit). SNP-to-gene annotation is positional, so a hit does not prove the gene is causal, and GWAS misses genes without natural variation.
- **Rice trait genes**: funRiceGenes (literature-curated), keywords "flowering time", "heading date" or "flowering" (134 genes).
- **Network**: STRING functional network (Ath ≥ 0.9, Osa ≥ 0.7) of the stronger trait genes (Ath ≥ 5 studies: 45; Osa ≥ 2 papers: 33) plus up to 30 best-connected partners per species. The reciprocal-best-hit ortholog (`blastp`, e ≤ 1e-10) of every node is pulled into the other species. Nodes without an edge or an ortholog link are dropped. Proteins are annotated only where a source supports it, so 102 of 141 carry no trait annotation.
- **Orthogroups**: reciprocal best hits plus one-sided best hits with identity ≥ 40 % (47 orthogroups, all with both species).
- **What it shows**: 16 orthogroups are annotated only in rice, 10 only in Arabidopsis and 1 in both. For example Arabidopsis PHYA, PHYB and ELF3 are not GWAS-annotated although their rice orthologs are literature-annotated flowering genes (29 unannotated proteins have an annotated ortholog, 62 have an annotated STRING neighbour).
- **Limits**: the two annotations come from different kinds of evidence (association statistics against curated papers), so differences in coverage are not differences in biology. Compartments come from UniProt (curated location, else GO cellular component, else inherited from an orthogroup partner; 10 proteins have none) and are shown in `pie` mode. No expression is included.
