# GutenBench scorecard — Gate 3: fusion calibration for the student engine (2026-12-10)

Gate 3 (brief §4) calibrates the packaged student engine for the app's
actual ranking path. Gate 2 (PR #139) scored the packaged engine the way
the bench does — **pure cross-encoder re-ordering** of the dense top-50.
The app does not rank that way: it fuses via `perLibraryZScoreFuse`
(`packages/core/src/embedding.ts`) —
`fused = α · z_lib(dense) + (1 − α) · z_global(rerank logit)` — and
applies Calibrated Silence on `max(rerankProb)`. MiniLM emits an
unbounded logit, not a probability, so the logit→prob mapping, α, and
the two silence thresholds (journal 0.06 in the manifest, reader 0.03
hardcoded in `resonanceService.ts`) had to be calibrated before S4
wires the engine in.

**Method.** Pools built the way the app does: packaged-embedder top-50
per GutenBench topic from Gate 2 v2's preserved embeddings/rankings,
scored by MiniLM INT8 (the preserved `rerank_chunks2` logits, verified
index-aligned with the dense ranking order and score-identical to the
Gate 2 MiniLM rankings file). Every configuration ran through the
**actual** `perLibraryZScoreFuse` compiled from `packages/core` — never
a reimplementation — with candidates built exactly as
`resonanceService.ts` builds them (scripture `workId: 'web'`,
`bibleBook` via the real `extractBibleBookKey`). Scored with the repo's
GutenBench scorer, unchanged. Drivers:
`scripts/gutenbench/calibrate_gate3.py` + `calibrate_gate3_fuse.mjs`.
Machine-readable numbers: `scorecard-gate3-calibration-2026-12-10.json`.

**Frames.** *Frame A (formula frame)* isolates the calibration
variables: app-exact candidates with the diversity caps set non-binding
(perWorkCap 50, perBibleBookCap 0) and topK 10. *Frame B (app-literal)*
runs the exact call-site options (perWorkCap 2, perBibleBookCap 1,
topK 6/8) and is reported separately below — on an all-scripture pool
the caps are dominated by a pre-existing workId artifact, not by
anything Gate 3 calibrates.

## Verdict: PASS — with the chosen constants below

The STOP conditions (brief §4) are one-sided — through-formula quality
*materially below* 0.6389, or erratic silence — and neither occurs:

- Through the formula at α = 0.60 the fused ranking scores **0.6584**,
  and end-to-end with calibrated silence **0.6546** (journal) /
  **0.6576** (reader) — all **above** the pure-rerank packaged number
  0.6389. The ±0.005 band was written expecting fusion to be roughly
  neutral; it is not — the dense signal adds real ranking value on top
  of MiniLM (see the α sweep), so the through-formula number lands
  above the band, not inside it. That is the gate's protective purpose
  satisfied with margin, stated plainly rather than rounded into the
  band.
- Silence under the *plain* sigmoid mapping at the incumbent
  thresholds **is** erratic (244 topics silenced at 0.06, including 79
  strong ones — exactly the failure this gate existed to catch). The
  chosen offset/temperature mapping fixes it: silence fires only on
  the weakest ~1% of pools.

## Chosen constants (for OFFLINE_ENGINE_MANIFEST via S4.4)

| Constant | Value | Disposition |
|---|---|---|
| `fusionAlpha` | **0.60** | Incumbent kept — on a broad plateau (below) |
| logit→prob mapping (local MiniLM backend only) | **prob = sigmoid((logit + 2) / 2)** | New — replaces plain `sigmoid(logit)` for MiniLM |
| `silenceThreshold` (journal) | **0.06** | Incumbent confirmed under the new mapping |
| Reader silence threshold | **0.03** | **Confirmed as-is** — see below |

The mapping is a single change in the local MiniLM reranker backend
(brief §3.5's `{ prob, logit }` emission). The cloud Qwen3 path keeps
its true P(yes) — it does not pass through this mapping — so the shared
thresholds keep one meaning across both paths: 0.06 / 0.03 stay the
numbers a probability is compared against; the mapping makes MiniLM's
pseudo-probability comparable to them. `rerankProb` has no other
numeric consumer in the app (the fuse's silence test + fallback signal,
and card `similarity` display), so the mapping change is contained.

**Reader 0.03:** the sweep confirms the hardcoded value as-is — under
the chosen mapping it silences 5/2,170 topics (0.23%), none of them
strong, end-to-end 0.6576. No value change is needed; S4.4 may lift it
into `OFFLINE_ENGINE_MANIFEST` at the same 0.03 for single-sourcing,
but must not silently diverge from it.

## Harness validation (anchors)

| Check | Result |
|---|---|
| α = 0 through the fuse reproduces pure MiniLM rerank | **0.6389 — exact** |
| α = 1 reproduces dense-only | **0.6113 — exact** |
| Analytic silence (maxProb < thr) vs the function's own `silent` flags, plain sigmoid @0.03 / @0.06 | identical topic sets (194 / 244) |
| Chosen config run end-to-end through the function vs analytic prediction | identical (0.6546 / 20 silenced; 0.6576 / 5) |

## α sweep (Frame A, no silence)

| α | nDCG@10 | recall@10 | hit@10 |
|---:|---:|---:|---:|
| 0 (pure rerank) | 0.6389 | 0.7287 | 0.8737 |
| 0.2 | 0.6662 | — | — |
| **0.3 (peak)** | **0.6727** | 0.7521 | 0.8908 |
| 0.4 | 0.6699 | — | — |
| 0.5 | 0.6663 | — | — |
| 0.55 | 0.6637 | — | — |
| **0.6 (chosen)** | **0.6584** | 0.7472 | 0.8885 |
| 0.65 | 0.6531 | — | — |
| 0.7 | 0.6482 | — | — |
| 0.8 | 0.6363 | — | — |
| 1.0 (dense only) | 0.6113 | 0.7059 | 0.8498 |

Every α in [0.2, 0.7] beats pure rerank. α = 0.60 is kept rather than
chasing the 0.3 peak: the peak is a bench argmax (+0.014 over 0.60) on
factual Bible questions, the app's real queries are journal prose, and
this program's discipline is not to fit locked constants to the exam.
0.60 sits on the plateau and preserves continuity with the shipped
engine's calibration.

## Silence sweep

All nine mappings at the journal threshold 0.06 (α = 0.60; full
12-threshold tables for every mapping are in the JSON):

| Mapping | Silenced | End-to-end nDCG@10 | Strong topics silenced (of 1,412) |
|---|---:|---:|---:|
| sigmoid(logit) — plain | 244 | 0.6053 | 79 |
| sigmoid(logit + 4) | 30 | 0.6525 | 6 |
| sigmoid(logit + 2) | 109 | 0.6365 | 26 |
| sigmoid(logit − 2) | 478 | 0.5484 | 184 |
| sigmoid(logit − 4) | 842 | 0.4507 | 396 |
| sigmoid(logit / 2) | 72 | 0.6450 | 14 |
| sigmoid(logit / 4) | 0 | 0.6584 | 0 |
| **sigmoid((logit + 2) / 2) — chosen** | **20** | **0.6546** | **2** |
| sigmoid((logit − 2) / 2) | 192 | 0.6176 | 55 |

The mappings are monotone recenterings of one max-logit distribution
(per-topic max logit: min −9.53, p25 −0.28, median +2.31, p90 +6.21),
so a (mapping, threshold) pair is a choice of where the silence cut
falls on that axis. Plain sigmoid puts the incumbent thresholds at a
cut of max-logit −2.75 — far too high, silencing pools whose pure-rerank
nDCG averages 0.34. The chosen pair puts the journal cut at max-logit
**−7.50** and the reader cut at **−8.95**: only the bottom tail.

Chosen mapping, full threshold table (α = 0.60):

| Threshold | Silenced | End-to-end nDCG@10 | Silenced mean pure-rerank nDCG | Strong silenced |
|---:|---:|---:|---:|---:|
| 0.01 | 0 | 0.6584 | — | 0 |
| 0.02 | 0 | 0.6584 | — | 0 |
| **0.03 (reader)** | **5** | **0.6576** | 0.2176 | **0** |
| 0.04 | 10 | 0.6560 | 0.2567 | 1 |
| 0.05 | 16 | 0.6552 | 0.2479 | 2 |
| **0.06 (journal)** | **20** | **0.6546** | 0.2342 | **2** |
| 0.08 | 27 | 0.6535 | 0.2211 | 4 |
| 0.10 | 41 | 0.6507 | 0.2239 | 9 |
| 0.15 | 76 | 0.6441 | 0.2358 | 15 |
| 0.20 | 109 | 0.6365 | 0.2802 | 26 |
| 0.30 | 179 | 0.6209 | 0.3150 | 49 |
| 0.50 | 324 | 0.5847 | 0.3776 | 117 |

**Silence behavior of the chosen configuration.** Journal: 20/2,170
topics silenced (0.92%); their pure-rerank nDCG averages 0.234 against
a bench mean of 0.6389 — silence fires on the weakest pools. 2 of
1,412 strong topics (pure-rerank nDCG ≥ 0.5) are silenced (0.14%).
Reader: 5 silenced (0.23%), mean pure nDCG 0.218, zero strong.
Spearman correlation between chosen-mapping maxProb and pure-rerank
nDCG is 0.417 — MiniLM's absolute confidence is only moderately
coupled to retrieval success on this corpus, which is precisely why
the conservative bottom-~1% cut is the right posture. Caveat:
GutenBench has no truly unanswerable topics (88% of pools contain a
judged-relevant passage; even the silenced pools are 75–80%
relevant-containing), so the bench can validate that silence
*concentrates on weak pools* — it cannot measure production silence
precision on journal prose. The device-check list (brief §9, item 4)
remains the real-world check.

## Chosen configuration, per level (end-to-end, silence applied)

| Arm | Overall | L1 | L2 | L3 | L4 |
|---|---:|---:|---:|---:|---:|
| Packaged pure rerank (Gate 2) | 0.6389 | 0.7534 | 0.4426 | 0.4138 | 0.2741 |
| Fused α = 0.6, no silence | 0.6584 | 0.7696 | 0.4735 | 0.4275 | 0.3078 |
| **Gate 3 journal (thr 0.06)** | **0.6546** | 0.7645 | 0.4726 | 0.4262 | 0.3049 |
| **Gate 3 reader (thr 0.03)** | **0.6576** | 0.7687 | 0.4726 | 0.4275 | 0.3078 |

The fused configuration beats the pure-rerank packaged number at every
taxonomy level, before and after silence.

## Frame B — app-literal call sites (observation, not a gate input)

With the exact production options (perWorkCap 2, perBibleBookCap 1) the
bench scores 0.5157 (journal, topK 6) / 0.5185 (reader, topK 8) /
0.5157 (topK 10). Decomposition at the chosen constants:
formula 0.6584 → silence −0.0038 → **caps −0.1389**. The binding
constraint is perWorkCap: in the app every scripture passage carries
`workId: 'web'` (resonanceService pool builders), so the cap limits
the whole Bible to 2 selections — B_journal returns ≤ 2 results per
topic (mean 1.98) regardless of topK. On the bench's all-scripture
pools that is mechanical; in production the pool mixes scripture,
witness, and personal libraries and the cap acts as per-work
diversity. This behavior is **pre-existing and engine-independent** —
it applies identically to the shipped Voyage + Qwen3 engine — and it
is not a MiniLM calibration variable, so it does not block Gate 3.
It is recorded here because the through-app top-10 on a
scripture-only pool is materially lower than the formula number, and
Jeff/Michael may want the `workId: 'web'` granularity reviewed as its
own question (it also caps production journal echoes at 2 scripture
passages per fuse).

## Reproduction

```
python3 scripts/gutenbench/calibrate_gate3.py --outdir <scratch>
python3 scripts/gutenbench/calibrate_gate3.py --outdir <scratch> \
    --star-alpha 0.6 --star-map offset-2_temp2 \
    --thr-journal 0.06 --thr-reader 0.03
```

Requires Gate 2's preserved artifacts
(`~/workspace/resonance-weights/iter3-packaged/`: v2 rankings +
`work/rerank_chunks2/` MiniLM logits) and a tsc able to compile
`packages/core` (the fuse runner follows the
`verify-essence-retrieval.mjs` compile pattern; `GATE3_BUILD_DIR`
may point at a pre-built core build).
