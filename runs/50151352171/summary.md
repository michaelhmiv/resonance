# Track 1 — MiniLM-L6 Reranker Fine-Tune

- **Base model:** `nreimers/MiniLM-L6-H384-uncased` (zero MS MARCO lineage)
- **Teacher grading:** `Qwen/Qwen3-Reranker-4B`
- **Data:** 20000 train / 2500 dev rows
- **Elapsed:** 579.0s

## Dev Metrics

| Metric | Baseline | Best |
| --- | --- | --- |
| ROC-AUC | 0.4989 | **0.9647** |
| Spearman | -0.0612 | **0.6999** |
| Pos Recall @0.5 | 0.0 | **1.0** |
| Mundane FP @0.5 | 0.0 | **0.0** |
| Mundane p95 prob | 0.4913 | **0.0094** |

## ONNX Bundle

- **File:** `model_int8.onnx` (22.0 MiB INT8 vs 86.8 MiB FP32)
- **SHA-256:** `7cec0a3572076a49da106f54a65d423cd0f0df077764392ebc987a5e3a041084`
- **Inputs:** `['input_ids', 'attention_mask', 'token_type_ids']` → `['logits']` `[1, 1]`
- **`rerankerService.ts` compatible:** `True`
