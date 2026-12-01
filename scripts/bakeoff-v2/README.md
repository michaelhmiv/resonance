# Bake-off v2 — quantization head-to-head eval

The instrument for settling the offline embedder stack with evidence
(approved 2026-12-01): the shipped Voyage-4-Nano INT8 engine is frozen as the
baseline on golden set v2, then Voyage and EmbeddingGemma variants at
INT8/INT4 and reduced Matryoshka dimensions are scored on the identical set.

## Pieces

- `golden.py` — parses `docs/resonance/golden-set-v2.md` (50 entries).
- `resolve_anchors.py` — resolves every expected echo and hard negative to
  concrete chunk IDs in `corpus/chunks_v3.jsonl` (Bible by citation, authors
  by verified phrase anchors). Output: `anchors_v2.json`.
  Result: **152/154 echoes resolved, 10/10 hard negatives resolved.**
- `build_pool.py` — the fixed eval pool: all 291 anchor chunks plus a
  stratified sample (seed 20261201) across every work and Bible book.
  Output: `eval_pool_v2.jsonl` (4,500 chunks). Every candidate embeds this
  identical pool.
- `run_eval.py` — embeds pool + queries on a Colab runtime, mirroring each
  model's shipped recipe exactly (Voyage: the app's own prefixes, pooling,
  MRL slice from `embeddingService.ts`/`embedding.ts`; EG2: the bake-off v2
  recipe). Partitioned so CPU runs fit the execute window; `--combine`
  writes top-25 rankings per dimension.
- `score.py` — recall@10 (any echo), recall@3 (primary echo), per-echo
  recall@10, hard-negative violations in top 10, MRR.

## Waived echoes (excluded from scoring, with reasons)

- **G20 / Herbert, *The Temple*** — the Internet Archive djvu text's long-s
  OCR garble defeats passage anchoring.
- **G41 / Ignatius, discernment of spirits** — the corpus's Ignatius is an
  adapted eight-days-retreat edition that does not contain the discernment
  rules. (Its Principle-and-Foundation echoes at G10/G31 resolve fine — the
  edition carries the Foundation as meditations on indifference.)

## Corpus additions that landed with this program

Golden v1/v2 cited six works the clean corpus did not contain; all six are
now in `corpus/staging_v4_clean/` from the library manifest's own candidate
sources (public domain): Eckhart *Selected Sermons* (Field 1909, CCEL),
Bunyan *Pilgrim's Progress* (CCEL), Julian *Revelations of Divine Love*
(CCEL), Luther *Commentary on Galatians* (CCEL), Pascal *Pensées* (Trotter,
CCEL), Herbert *The Temple* (IA djvu). The manifest should adopt the Pascal
entry (it had none).
