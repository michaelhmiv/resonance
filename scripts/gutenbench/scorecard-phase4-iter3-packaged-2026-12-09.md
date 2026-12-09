# GutenBench scorecard — Gate 2 (Slice S2): packaged re-score of the iteration-3 student (2026-12-09)

The iteration-3 scorecard (`scorecard-phase4-iter3-2026-12-08.md`,
PR #134) measured the student from its **dequantized PyTorch
checkpoint**. Gate 2 re-scores the **packaged artifact** — the
path-(b) dequant-in-graph ONNX embedder the phone will actually
run, built from `student_int4_pt` by the packaging spike's §7
method (dynamo exporter, opset 18, session created with
ORT_DISABLE_ALL, no constant folding) — against the same bar,
before any app integration (S4–S6) begins.

Benchmark: **GutenBench** exclusively (pinned revision
`332bace214a48e58578c2acbfa9b756f2cd96e80`, CC BY 4.0; 2,170
topics, 10,753 graded qrels, 2,813 pericopes, WEB text). Same
committed harness and scorer (`scripts/gutenbench/score.py`),
unchanged. Packaged recipe: EG2 prompts (query
`task: search result | query: `, doc `title: none | text: `),
max-len 1024, mean-pool → slice 768→384 → L2-normalize; MiniLM-L6
**INT8** ONNX (upstream pin `233902d25c440f23af6f7d6e94d2946bac0bee0a`)
re-rank of the top 50. Machine-readable numbers:
`scorecard-phase4-iter3-packaged-2026-12-09.json`.

## Graph parity (packaged graph vs the scored PyTorch checkpoint)

Measured on the spike's §7 fixed inputs (315 docs / 100 queries,
identical truncated inputs, PT-truth recomputed from iter3's
`student_int4_pt`):

| Config | mean cosine | min cosine | frac < 0.999 |
|---|---:|---:|---:|
| doc @512 | 0.999970 | 0.999932 | 0.0 |
| doc @1024 | 0.999968 | 0.999918 | 0.0 |
| query (both caps) | 0.999958 | 0.999898 | 0.0 |

Same fidelity class as the iter2 spike graph (0.999982 / 0.999980 /
0.999969). The dequant-in-graph packaging is numerically faithful
to the checkpoint that scored 0.6386. Graph: 160,728,221 B,
sha256 `d5f00b5692202911…` (iter2's was 160,752,189 B); weight
matcher 219/219 matched, max match err 0.0234375 (fp16-stored
scales signature, as in the spike).

## Results

| Arm | nDCG@10 | recall@10 | hit@10 |
|---|---:|---:|---:|
| shipped-voyage-int8 (baseline) | 0.6325 | 0.7152 | 0.8636 |
| ceiling-gemini-embedding-2 | 0.8047 | 0.8336 | 0.9539 |
| student3 INT4 PyTorch (bench, PR #134) @384d | 0.5895 | 0.6853 | 0.8290 |
| student3 INT4 + MiniLM-L6 PyTorch (bench, PR #134) @384d | 0.6386 | 0.7275 | 0.8733 |
| **packaged student3 @384d, embedder-only** | **0.6113** | 0.7059 | 0.8498 |
| **packaged student3 @384d + MiniLM-L6 INT8** | **0.6389** | 0.7287 | 0.8737 |

Per-level detail: see the JSON.

## Gate verdict — PASS

- **Packaged @384d + MiniLM-L6 INT8 = 0.6389 nDCG@10 ≥ 0.6325
  bar** (margin +0.0064), and within +0.0003 of the PyTorch bench
  number (0.6386). The artifact that ships reproduces the bench
  result; packaging costs nothing measurable.
- Packaged embedder-only @384d = 0.6113 — *above* the bench's
  PyTorch embedder-only arm (0.5895). The bench encoded through
  SentenceTransformers (whose max_seq_length handling in this
  stack does not truncate the way the scorecard header describes;
  spike §7.2), while the packaged run applies the committed
  max-len 1024 truncation with exact masked mean-pooling. The
  difference is confined to the embedder-only arm; once the
  reranker is applied both pipelines land on the same number
  (0.6386 vs 0.6389), which is the configuration that ships.

## Packaged bundle accounting (byte-exact)

| Component | Bytes |
|---|---:|
| Embedder graph (path-(b) dequant-in-graph ONNX) | 160,728,221 |
| Embedder tokenizer.json | 32,170,665 |
| Passage index, 384d INT8 × 104,692 chunks (RVEC, computed per the committed `build_packs.py` writer: 16 B header + 4 B/chunk scales + 384 B/chunk payload) | 40,620,512 |
| MiniLM-L6 reranker, INT8 ONNX | 23,075,223 |
| MiniLM tokenizer.json | 711,396 |
| **Total packaged bundle @384d** | **257,306,017 (≈257.3 MB)** |

~7 MB over the original 250 MB goal — inside Michael's
2026-12-07 relaxed framing ("a little over 250 MB is not a huge
deal"); no size trims were attempted in this run, per the Gate 2
brief. A real RVEC artifact was built and verified for the bench
corpus: 1,091,460 B for 2,813 pericopes (16 + 2813×4 + 2813×384,
exact). The full 104,692-chunk index build is Slice S3.

## ⚠️ Method pitfall found and fixed during this run (read before S4)

The student's `tokenizer.json` carries a **padding config**
(pad_id 0, right). `tokenizers.encode_batch` therefore pads every
sequence to the batch maximum — and a first packaged run that
treated the padded length as real tokens (mask = 1 over trailing
`<pad>`s) silently corrupted every embedding: packaged scores
came out 0.5288 embedder-only / 0.6224 with rerank, an apparent
gate FAIL, while graph parity on pre-tokenized inputs stayed
0.99997. Root-caused by comparing full-corpus embeddings against
PT-truth on identical texts (docs 0.980 / queries 0.948 mean
cosine), then isolating ids (identical) vs masks (divergent).
Fix: strip each encoding by its own `attention_mask` before
batching. Validated before the re-run: fixed pipeline reproduces
PT-truth at query 0.999958 / doc 0.999968 mean cosine. The v1
(corrupted) artifacts are preserved alongside v2 for the record.
**The app-side tokenizer work in S4 must handle this: padded
positions are never content, whatever tokenizer stack the app
ends up with.**

## Artifact preservation

Everything under `~/workspace/resonance-weights/iter3-packaged/`
(sha256 inventory in `logs/final.sha256`):

- `graph/embedder_dequant_graph.onnx` — 160,728,221 B,
  sha256 `d5f00b5692202911…`
- `graph/embedder_tokenizer.json` — 32,170,665 B, `22c064aaa468855d…`
  (byte-identical to iter2's — same tokenizer)
- `graph/minilm_int8.onnx` — 23,075,223 B, `3166a1ce5c4bcb1f…`
- `graph/minilm_tokenizer.json` — 711,396 B, `d241a60d5e8f04cc…`
- `index/gutenbench-pericopes-384d-v2.rvec` — 1,091,460 B,
  `ad24c6c4ac96610c…`
- `rankings/packaged2-student3-int4-384d.jsonl` (embedder-only)
  and `rankings/packaged2-student3-int4-384d-minilm.jsonl`,
  2,170 topics each
- `parity/parity3.json` — the parity measurements above
- `scores/scorecard-packaged2-raw.json` — raw scorer output
  (this scorecard's JSON is a copy)
- v1 (padding-corrupted) rankings/scores preserved under the
  `packaged-student3-*` names and `scores/scorecard-packaged-raw.json`
- `work/` — every script used (recon/export/graph-build/parity/
  embed/rank/rerank, v1 + v2), per-chunk checkpoints, logs in
  `logs/`

## Execution notes

- All local CPU work on this VM (1.5 shared CPUs); **no Colab**
  (file transfer into sessions is broken in this environment —
  not attempted). OpenRouter spend: **$0.00**.
- Wall time: ~2 days elapsed (2026-12-08 → 2026-12-09) including
  the v1 run, diagnosis, and v2 re-run; the VM restarted
  repeatedly throughout, killing background jobs — per-chunk
  checkpointing + relaunch wrappers kept every loss to minutes.
- Deviations, stated plainly: (1) the v1 embedding pass's
  tokenization bug above — diagnosed, fixed, fully re-run; the
  gate number reported is from the corrected v2 pipeline only.
  (2) The export needed `opset_version=18` passed directly after
  the 18→17 version-converter assertion — the identical failure
  and fix recorded in the spike's logs; not a method change.
  (3) No size trims (per brief + Michael's relaxed framing).
  (4) On-device execution of the graph (Gate 5) is untouched by
  this run — parity here is desktop ONNX Runtime vs PyTorch.
