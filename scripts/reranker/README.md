# Track 1 — Local Cross-Encoder Reranker Fine-Tune (`MiniLM-L6` INT8 ONNX)

Drop-in cross-encoder fine-tune that improves offline metaphorical resonance and mundane-entry silence with **zero corpus re-embedding**.

## Files

- `build_reranker_data.py` — Assembles a license-clean `(query, passage, label)` dataset from `scripts/phase4-iter3/data/` (zero MS MARCO, zero GutenBench), injects explicit mundane-errand negatives (`label = 0.0`) for silence calibration, and optionally grades pairs with `Qwen/Qwen3-Reranker-4B` on Colab A100.
- `train_minilm_reranker.py` — Fine-tunes `nreimers/MiniLM-L6-H384-uncased` (configurable via `--base-model`), evaluates ROC-AUC / Spearman / mundane FP rate, exports INT8 dynamic-quantized ONNX matching `apps/mobile/src/embedding/rerankerService.ts`, and writes `colab-output/{metrics.json,summary.md}` + `colab-artifacts/{model_int8.onnx,tokenizer.json,config.json,onnx_manifest.json}`.

## Run on Colab A100 via GitHub Actions

Go to **Actions → Colab GPU Job → Run workflow** with:

| Input | Value |
| --- | --- |
| `script_path` | `scripts/reranker/train_minilm_reranker.py` |
| `variant` | `VARIANT_GPU` |
| `accelerator` | `A100` |
| `shape` | `SHAPE_STANDARD` |
| `upload_paths` | `scripts/reranker scripts/phase4-iter3/data` |
| `script_args` | `--epochs 3 --grade-with-teacher` (omit `--grade-with-teacher` for a fast ~5–10 min baseline run) |
| `publish_release_tag` | `reranker-minilm-v1` (optional draft release for storing the INT8 ONNX bundle) |

Results (`metrics.json`, `summary.md`, `run_metadata.json`, `execution_tail.log`) commit automatically to the orphan `colab-results` branch under `runs/<run_id>/`.

## Dual-Gate Evaluation (Before Merging to Mobile)

1. **Resonance 50-entry golden set + 10 mundane silence entries** (measure AnyEcho@5, hub balance, and 10/10 mundane silence).
2. **GutenBench (strictly held-out exam)** via `scripts/gutenbench/calibrate_gate3_fuse.mjs` — target beating the **0.6584** Gate 3 bar.

## Compatibility Notes

`apps/mobile/src/embedding/rerankerService.ts` already feeds `input_ids`, `attention_mask`, optional `position_ids` / `token_type_ids` (all `int64`), and reads the first output tensor shaped `[1, 1]` or `[1, 2]`, applying `sigmoid(diffLogit)`. The exported `model_int8.onnx` satisfies this contract directly.
