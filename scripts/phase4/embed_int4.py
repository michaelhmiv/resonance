#!/usr/bin/env python3
"""INT4 student arm for the GutenBench harness: run the quantized ONNX
text encoder (GPTQ-calibrated MatMulNBits INT4 from quantize_int4.py),
mean-pool with the attention mask (the ST stack is Transformer ->
Pooling -> Normalize, projection lives inside the backbone), slice to
--dim, normalize, rank. Same rankings format as every other arm.
"""
import argparse
import json
import time
from pathlib import Path

import numpy as np


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-dir", default="student_int4")
    ap.add_argument("--dim", type=int, default=256)
    ap.add_argument("--out", required=True)
    ap.add_argument("--data-dir", default="gbdata")
    ap.add_argument("--max-len", type=int, default=4096)
    ap.add_argument("--batch", type=int, default=32)
    args = ap.parse_args()

    import onnxruntime as ort
    from tokenizers import Tokenizer

    mdir = Path(args.model_dir)
    onnx_file = next(mdir.glob("model_int4*.onnx"))
    sess = ort.InferenceSession(str(onnx_file),
                                providers=["CUDAExecutionProvider",
                                           "CPUExecutionProvider"])
    tok = Tokenizer.from_file(str(mdir / "tokenizer.json"))
    tok.enable_padding()
    tok.enable_truncation(max_length=args.max_len)
    # EG2 document/query prefixes (the model's own recipe)
    DOC_PREFIX = "title: none | text: "
    Q_PREFIX = "task: search result | query: "

    data = Path(args.data_dir)
    corpus = [json.loads(l) for l in (data / "corpus.jsonl").open()]
    topics = [json.loads(l) for l in (data / "topics.jsonl").open()]

    def encode(texts, prefix):
        embs = []
        for i in range(0, len(texts), args.batch):
            enc = tok.encode_batch([prefix + t
                                    for t in texts[i:i + args.batch]])
            ids = np.array([e.ids for e in enc], dtype=np.int64)
            mask = np.array([e.attention_mask for e in enc],
                            dtype=np.int64)
            h = sess.run(None, {"input_ids": ids,
                                "attention_mask": mask})[0]
            m = mask[..., None].astype(np.float32)
            pooled = (h * m).sum(1) / np.clip(m.sum(1), 1e-9, None)
            embs.append(pooled)
        E = np.concatenate(embs).astype(np.float32)
        E = E[:, :args.dim]
        return E / np.linalg.norm(E, axis=1, keepdims=True)

    t0 = time.time()
    D = encode([d["text"] for d in corpus], DOC_PREFIX)
    print(f"docs {D.shape} in {time.time()-t0:.0f}s", flush=True)
    Q = encode([t["text"] for t in topics], Q_PREFIX)
    sims = Q @ D.T
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w") as f:
        for qi, t in enumerate(topics):
            top = np.argsort(-sims[qi])[:100]
            f.write(json.dumps({
                "topic_id": t["id"],
                "ranking": [{"doc_id": corpus[j]["doc_id"],
                             "score": float(sims[qi][j])} for j in top],
            }) + "\n")
    print(f"wrote {out} (dim {args.dim})")


if __name__ == "__main__":
    main()
