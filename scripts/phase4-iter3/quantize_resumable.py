#!/usr/bin/env python3
"""Resumable driver around the committed GPTQ pass
(../phase4-iter2/quantize_int4_v2.py).

Why this exists: on 2026-12-06 Colab reaped three consecutive
sessions ~50 min into the (single-process) quantization pass for the
384d regen, so the regen drove the same algorithm through a resumable
wrapper. This is that wrapper, committed this time: it calls the
committed module's own capture_hessian / gptq_quantize functions in
the committed order over the committed calibration set, and persists
each linear's result (packed tensors + dequantized weight) to
qstate/ as it lands. A reaped session resumes by re-applying the
persisted dequantized weights to a fresh load of the input
checkpoint and continuing at the next linear -- the model state at
every Hessian capture is therefore exactly the committed pass's
state. The artifact-construction tail (packed safetensors, rest
file, tokenizer, quantize_log.json, dequantized scoring checkpoint)
is the committed code's, replicated line for line.

Usage: python3 quantize_resumable.py <ckpt_dir>
Working dir must contain data/passages.jsonl (calibration pool) and
the quantize_int4_v2.py module one level up in ../phase4-iter2/
(or set QV2_PATH).
"""
import importlib.util
import json
import os
import random
import shutil
import sys
from pathlib import Path

import torch
import torch.nn as nn

QV2_PATH = os.environ.get(
    "QV2_PATH",
    str(Path(__file__).parent.parent / "phase4-iter2" /
        "quantize_int4_v2.py"))
spec = importlib.util.spec_from_file_location("quantize_int4_v2",
                                              QV2_PATH)
qv2 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qv2)

OUT = Path("student_int4")
EVAL_OUT = Path("student_int4_pt")
STATE = Path("qstate")
CALIB_N = qv2.CALIB_N


def main():
    from sentence_transformers import SentenceTransformer

    ckpt = sys.argv[1] if len(sys.argv) > 1 else "student_sel"
    STATE.mkdir(exist_ok=True)
    model = SentenceTransformer(ckpt)
    model.eval()
    lm = model[0].auto_model.language_model.to("cuda")
    tok = model.tokenizer

    passages = [json.loads(l)["text"] for l in open("data/passages.jsonl")]
    random.Random(7).shuffle(passages)
    calib = passages[:CALIB_N]

    linears = [(n, m) for n, m in lm.named_modules()
               if isinstance(m, nn.Linear)]
    print(f"{len(linears)} linear layers to quantize", flush=True)

    done_file = STATE / "done.json"
    done = {"next": 0, "errs": {}}
    if done_file.exists():
        done = json.loads(done_file.read_text())
    # Re-apply persisted dequantized weights for completed linears so
    # subsequent Hessian captures see the committed pass's state.
    by_name = dict(linears)
    for i in range(done["next"]):
        name = linears[i][0]
        q = torch.load(STATE / f"q_{i:03d}.pt", map_location="cpu")
        by_name[name].weight.data = q.to(
            by_name[name].weight.dtype).to("cuda")
    if done["next"]:
        print(f"resumed: {done['next']} linears already quantized",
              flush=True)

    for i in range(done["next"], len(linears)):
        name, linear = linears[i]
        H, seen = qv2.capture_hessian(lm, linear, calib, tok, "cuda")
        W = linear.weight.data.float()
        codes, scales, zeros, Q = qv2.gptq_quantize(W, H)
        err = float((Q - W).pow(2).mean().sqrt()
                    / (W.pow(2).mean().sqrt() + 1e-18))
        linear.weight.data = Q.to(linear.weight.dtype)
        torch.save({"codes": codes.cpu(), "scales": scales.half().cpu(),
                    "zeros": zeros.half().cpu()},
                   STATE / f"p_{i:03d}.pt")
        torch.save(Q.cpu(), STATE / f"q_{i:03d}.pt")
        done["next"] = i + 1
        done["errs"][name] = err
        done_file.write_text(json.dumps(done))
        print(f"[{i + 1}/{len(linears)}] {name}: rel err {err:.4f} "
              f"({seen} tokens)", flush=True)

    # ---- artifact tail: the committed quantize_int4_v2 tail --------
    packed = {}
    total_err = 0.0
    for i, (name, _lin) in enumerate(linears):
        p = torch.load(STATE / f"p_{i:03d}.pt", map_location="cpu")
        packed[name + ".codes"] = p["codes"]
        packed[name + ".scales"] = p["scales"]
        packed[name + ".zeros"] = p["zeros"]
        total_err += done["errs"][name]

    OUT.mkdir(exist_ok=True)
    keep = {}
    for n, p in lm.named_parameters():
        if not any(n.startswith(ln + ".") and n.endswith(".weight")
                   for ln, _ in linears):
            keep["lm." + n] = p.data.half().cpu()
    for n, b in lm.named_buffers():
        keep["lm." + n] = b.cpu()
    from safetensors.torch import save_file
    save_file(packed, str(OUT / "weights_int4.safetensors"),
              metadata={"format": "pt"})
    save_file(keep, str(OUT / "weights_rest.safetensors"),
              metadata={"format": "pt"})
    tok.save_pretrained(str(OUT))
    sizes = {p.name: p.stat().st_size for p in OUT.iterdir() if p.is_file()}
    log = {"method": "GPTQ group-wise INT4, block 64, asymmetric, "
                     "sequential Hessians, 512-passage in-domain calib",
           "linear_layers": len(linears),
           "mean_rel_weight_err": round(total_err / max(1, len(linears)), 4),
           "sizes_bytes": sizes,
           "total_mb": round(sum(sizes.values()) / 1e6, 1),
           "block_size": qv2.BLOCK, "calib_texts": CALIB_N}
    Path("quantize_log.json").write_text(json.dumps(log, indent=1))
    (OUT / "quantize_log.json").write_text(json.dumps(log, indent=1))
    print(json.dumps(log, indent=1), flush=True)

    if EVAL_OUT.exists():
        shutil.rmtree(EVAL_OUT)
    shutil.copytree(ckpt, str(EVAL_OUT))
    model.save(str(EVAL_OUT))
    print("saved dequantized scoring checkpoint", EVAL_OUT, flush=True)


if __name__ == "__main__":
    main()
