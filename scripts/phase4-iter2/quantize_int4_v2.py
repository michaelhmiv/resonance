#!/usr/bin/env python3
"""Iteration 2 quantization — PyTorch GPTQ (runs on Colab after
training). Phase 4's quantize_int4.py with the input checkpoint taken
from argv[1] (the dev-selected checkpoint) instead of a hardcoded
student_fp; the algorithm and settings are Phase 4's, unchanged.

Why not ONNX/ORT: ORT 1.32 removed the GPTQ path from its
MatMulNBits quantizer (constructor no longer accepts the calibration
reader / algo), and the legacy ONNX exporter needs a fragile detour
for this architecture. GPTQ is implemented directly here instead —
same algorithm, no toolchain roulette:

1. For every nn.Linear in the student's text tower, in forward order:
   capture the Hessian H = X^T X of its inputs over 512 in-domain
   calibration passages (previous layers already quantized — true
   sequential GPTQ), then quantize the weight to group-wise INT4
   (block 64 along the input dim, asymmetric per-group scale/zero)
   with GPTQ Cholesky error compensation.
2. Save the packed artifact (uint8-packed codes + fp16 scales/zeros +
   the unquantized tensors) to student_int4/ — those bytes are the
   shipped engine's weight bytes.
3. Save a dequantized copy of the checkpoint (student_int4_pt/) whose
   weights are exactly the INT4 model's dequantized values, so the
   harness scores the INT4 model itself, not an approximation of it.

Input:  argv[1] (ST checkpoint), data/passages.jsonl (calibration)
Output: student_int4/ (packed artifact) + student_int4_pt/ (scoring
        checkpoint) + quantize_log.json
"""
import json
import random
import sys
import shutil
from pathlib import Path

import torch
import torch.nn as nn

OUT = Path("student_int4")
EVAL_OUT = Path("student_int4_pt")
CALIB_N = 512
BLOCK = 64
DAMP = 0.01


@torch.no_grad()
def capture_hessian(lm, linear, texts, tok, device, max_tokens=262144):
    """H = sum over tokens of x x^T for `linear`'s inputs."""
    H = None
    seen = 0
    handle = None

    def hook(mod, inp):
        nonlocal H, seen
        x = inp[0].detach().reshape(-1, inp[0].shape[-1]).float()
        if H is None:
            H = torch.zeros(x.shape[1], x.shape[1], device=device)
        H += x.T @ x
        seen += x.shape[0]

    handle = linear.register_forward_pre_hook(hook)
    try:
        for i in range(0, len(texts), 16):
            batch = texts[i:i + 16]
            feats = tok(batch, padding=True, return_tensors="pt")
            ids = feats["input_ids"].to(device)
            mask = feats["attention_mask"].to(device)
            lm(input_ids=ids, attention_mask=mask)
            if seen >= max_tokens:
                break
    finally:
        handle.remove()
    return H, seen


@torch.no_grad()
def gptq_quantize(W, H, block=BLOCK, damp=DAMP):
    """GPTQ-quantize W (out x in, fp32) with group-wise asymmetric INT4.
    Returns (codes uint8 [out, in], scales [out, in/block],
    zeros [out, in/block], dequantized W)."""
    out_f, in_f = W.shape
    assert in_f % block == 0
    H = H.clone()
    H[range(in_f), range(in_f)] += damp * torch.diag(H).mean()
    Hinv = torch.cholesky_inverse(torch.linalg.cholesky(H))
    Hinv = torch.linalg.cholesky(Hinv, upper=True)  # upper factor
    Q = torch.zeros_like(W)
    codes = torch.zeros(out_f, in_f, dtype=torch.uint8, device=W.device)
    scales = torch.zeros(out_f, in_f // block, device=W.device)
    zeros = torch.zeros(out_f, in_f // block, device=W.device)
    W = W.clone()
    for g in range(in_f // block):
        cols = slice(g * block, (g + 1) * block)
        wmin = W[:, cols].min(dim=1, keepdim=True).values
        wmax = W[:, cols].max(dim=1, keepdim=True).values
        scale = ((wmax - wmin) / 15).clamp(min=1e-8)
        zero = wmin
        scales[:, g] = scale.squeeze(1)
        zeros[:, g] = zero.squeeze(1)
        for j in range(block):
            c = g * block + j
            w = W[:, c]
            q = torch.clamp(torch.round((w - zero.squeeze(1))
                                        / scale.squeeze(1)), 0, 15)
            codes[:, c] = q.to(torch.uint8)
            deq = q * scale.squeeze(1) + zero.squeeze(1)
            Q[:, c] = deq
            err = (w - deq) / Hinv[c, c]
            if c + 1 < in_f:
                W[:, c + 1:] -= err.unsqueeze(1) * Hinv[c, c + 1:].unsqueeze(0)
    return codes, scales, zeros, Q


def main():
    from sentence_transformers import SentenceTransformer

    device = "cuda"
    model = SentenceTransformer(sys.argv[1] if len(sys.argv) > 1
                                else "student_sel")
    model.eval()
    lm = model[0].auto_model.language_model.to(device)
    tok = model.tokenizer

    passages = [json.loads(l)["text"] for l in open("data/passages.jsonl")]
    random.Random(7).shuffle(passages)
    calib = passages[:CALIB_N]

    linears = [(n, m) for n, m in lm.named_modules()
               if isinstance(m, nn.Linear)]
    print(f"{len(linears)} linear layers to quantize", flush=True)

    packed = {}
    total_err = 0.0
    for name, linear in linears:
        H, seen = capture_hessian(lm, linear, calib, tok, device)
        W = linear.weight.data.float()
        codes, scales, zeros, Q = gptq_quantize(W, H)
        err = float((Q - W).pow(2).mean().sqrt() / (W.pow(2).mean().sqrt() + 1e-18))
        total_err += err
        linear.weight.data = Q.to(linear.weight.dtype)
        packed[name + ".codes"] = codes.cpu()
        packed[name + ".scales"] = scales.half().cpu()
        packed[name + ".zeros"] = zeros.half().cpu()
        print(f"{name}: rel err {err:.4f} ({seen} tokens)", flush=True)

    # ---- packed artifact -------------------------------------------------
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
           "block_size": BLOCK, "calib_texts": CALIB_N}
    Path("quantize_log.json").write_text(json.dumps(log, indent=1))
    (OUT / "quantize_log.json").write_text(json.dumps(log, indent=1))
    print(json.dumps(log, indent=1), flush=True)

    # ---- dequantized scoring checkpoint ----------------------------------
    if EVAL_OUT.exists():
        shutil.rmtree(EVAL_OUT)
    shutil.copytree(sys.argv[1] if len(sys.argv) > 1 else "student_sel",
                    str(EVAL_OUT))
    model.save(str(EVAL_OUT))
    print("saved dequantized scoring checkpoint", EVAL_OUT, flush=True)


if __name__ == "__main__":
    main()
