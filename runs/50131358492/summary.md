# Track 1 — MiniLM-L6 Reranker Fine-Tune

- **Base model:** `nreimers/MiniLM-L6-H384-uncased` (zero MS MARCO lineage)
- **Teacher grading:** `none (Phase 4 labels + mundane negatives)`
- **Data:** 20000 train / 2500 dev rows
- **Elapsed:** 89.3s

## Dev Metrics

| Metric | Baseline | Best |
| --- | --- | --- |
| ROC-AUC | 0.5075 | **0.7719** |
| Spearman | 0.0119 | **0.4329** |
| Pos Recall @0.5 | 0.0 | **0.4723** |
| Mundane FP @0.5 | 0.0 | **0.0** |
| Mundane p95 prob | 0.4913 | **0.0207** |

## ONNX Bundle

- **File:** `model_int8.onnx` (22.0 MiB INT8 vs 86.8 MiB FP32)
- **SHA-256:** `beac7c2325a4c724254f8b9fb36890c41ef1f772562b0616a09b62b1091f9de5`
- **Inputs:** `['input_ids', 'attention_mask', 'token_type_ids']` → `['logits']` `[1, 1]`
- **`rerankerService.ts` compatible:** `True`
