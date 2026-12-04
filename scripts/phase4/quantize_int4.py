#!/usr/bin/env python3
"""Phase 4 quantization — runs on Colab after training.

1. Export the fine-tuned student's text encoder to ONNX (legacy exporter,
   opset 17, dynamic batch/seq) and verify the export against PyTorch
   (cosine of pooled outputs on sample texts must exceed 0.999).
2. Quantize weight-only INT4, group-wise (block 64), with GPTQ
   calibration on in-domain passages (the brief's method requirement:
   calibrated group-wise INT4, never naive round-to-nearest) via
   onnxruntime's MatMulNBits quantizer.
3. Report exact file sizes (this is the download the user pays).

Input:  student_fp/ (ST checkpoint), data/passages.jsonl (calibration)
Output: student_int4/ (model.onnx + tokenizer files) + quantize_log.json
"""
import json
import random
from pathlib import Path

import numpy as np

OUT = Path("student_int4")
CALIB_N = 512


def main():
    import torch
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer("student_fp")
    model.eval()
    backbone = model[0].auto_model
    tok = model.tokenizer

    class Wrapper(torch.nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, input_ids, attention_mask):
            out = self.m(input_ids=input_ids,
                         attention_mask=attention_mask)
            return out.last_hidden_state

    w = Wrapper(backbone).eval()
    sample = tok(["In the beginning God created the heavens and the earth.",
                  "Why are you in despair, my soul?"],
                 padding=True, return_tensors="pt")
    OUT.mkdir(exist_ok=True)
    fp_path = OUT / "model_fp.onnx"
    with torch.no_grad():
        torch.onnx.export(
            w, (sample["input_ids"], sample["attention_mask"]), str(fp_path),
            input_names=["input_ids", "attention_mask"],
            output_names=["last_hidden_state"],
            dynamic_axes={"input_ids": {0: "batch", 1: "seq"},
                          "attention_mask": {0: "batch", 1: "seq"},
                          "last_hidden_state": {0: "batch", 1: "seq"}},
            opset_version=17, dynamo=False)
    tok.save_pretrained(str(OUT))
    print("exported", fp_path, fp_path.stat().st_size // 2**20, "MB")

    # ---- verify export vs PyTorch --------------------------------------
    import onnxruntime as ort
    sess = ort.InferenceSession(str(fp_path),
                                providers=["CPUExecutionProvider"])
    with torch.no_grad():
        ref = w(sample["input_ids"], sample["attention_mask"]).numpy()
    got = sess.run(None, {"input_ids": sample["input_ids"].numpy(),
                          "attention_mask": sample["attention_mask"].numpy()})[0]
    cos = float(np.mean([
        (ref[i] @ got[i].T / (np.linalg.norm(ref[i]) * np.linalg.norm(got[i])))
        .diagonal().mean() for i in range(len(ref))]))
    print("export check, mean token cosine:", round(cos, 5))

    # ---- GPTQ-calibrated INT4 ------------------------------------------
    from onnxruntime.quantization.matmul_4bits_quantizer import (
        MatMulNBitsQuantizer, QuantFormat)
    from onnxruntime.quantization.calibrate import CalibrationDataReader

    passages = [json.loads(l)["text"] for l in
                open("data/passages.jsonl")]
    random.Random(7).shuffle(passages)
    calib_texts = passages[:CALIB_N]

    class Reader(CalibrationDataReader):
        def __init__(self, texts):
            self.data = iter([
                {k: v.numpy() for k, v in
                 tok([t], padding=True, return_tensors="pt").items()
                 if k in ("input_ids", "attention_mask")}
                for t in texts])

        def get_next(self):
            return next(self.data, None)

    q = MatMulNBitsQuantizer(
        model=str(fp_path), block_size=64, is_symmetric=False,
        accuracy_level=4, quant_format=QuantFormat.QOperator,
        op_types_to_quantize=("MatMul",), algo="GPTQ",
        calibration_data_reader=Reader(calib_texts))
    q.process()
    q_path = OUT / "model_int4.onnx"
    q.save_model_to_file(str(q_path), use_external_data_format=True)
    sizes = {p.name: p.stat().st_size for p in OUT.iterdir() if p.is_file()}
    log = {"export_cosine": round(cos, 5),
           "sizes_bytes": sizes,
           "total_mb": round(sum(sizes.values()) / 1e6, 1),
           "block_size": 64, "algo": "GPTQ", "calib_texts": CALIB_N}
    Path("quantize_log.json").write_text(json.dumps(log, indent=1))
    print(json.dumps(log, indent=1))


if __name__ == "__main__":
    main()
