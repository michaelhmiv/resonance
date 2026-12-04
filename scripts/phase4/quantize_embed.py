#!/usr/bin/env python3
"""Phase 4 quantization add-on: embedding INT4 + true code packing.

The GPTQ pass (quantize_int4.py) quantized the 218 MatMul linears but
left two size problems in the artifact accounting:

1. Its codes were stored one byte per code. True INT4 packing stores
   two codes per byte — repack losslessly here.
2. The token embedding (262,144 x 512 = 134M params) sat in the
   "rest" file at fp16 = 268 MB, blowing the size bar by itself.
   Embeddings are a lookup table (no MatMul Hessian), so they take
   group-wise RTN INT4 (block 64 along the hidden dim, asymmetric) —
   the standard treatment in production INT4 builds. The scoring
   checkpoint (student_int4_pt/) gets the dequantized embedding, so
   the scored model is exactly the shipped artifact's function.

Run AFTER quantize_int4.py. Updates student_int4/ + student_int4_pt/
+ quantize_log.json.
"""
import json
from pathlib import Path

import torch
from safetensors.torch import load_file, save_file

BLOCK = 64
OUT = Path("student_int4")


def pack_codes(codes):
    """uint8 [.., in] with values 0-15 -> uint8 [.., in/2] packed."""
    assert codes.shape[-1] % 2 == 0
    lo = codes[..., 0::2]
    hi = codes[..., 1::2]
    return (lo | (hi << 4)).to(torch.uint8)


def main():
    # 1) repack linear codes
    int4 = load_file(str(OUT / "weights_int4.safetensors"))
    new_int4, n_codes = {}, 0
    for k, v in int4.items():
        if k.endswith(".codes"):
            new_int4[k] = pack_codes(v)
            n_codes += v.numel()
        else:
            new_int4[k] = v
    save_file(new_int4, str(OUT / "weights_int4.safetensors"),
              metadata={"format": "pt", "packing": "2 codes per byte, "
                        "low nibble first"})
    print(f"repacked {n_codes/1e6:.0f}M linear codes")

    # 2) embedding RTN INT4 from the scoring checkpoint's current
    #    (still full-precision) embedding
    from sentence_transformers import SentenceTransformer
    model = SentenceTransformer("student_int4_pt")
    lm = model[0].auto_model.language_model
    emb = lm.embed_tokens
    W = emb.weight.data.float()
    rows, dim = W.shape
    assert dim % BLOCK == 0
    Wg = W.view(rows, dim // BLOCK, BLOCK)
    wmin = Wg.min(dim=2, keepdim=True).values
    wmax = Wg.max(dim=2, keepdim=True).values
    scale = ((wmax - wmin) / 15).clamp(min=1e-8)
    codes = torch.clamp(torch.round((Wg - wmin) / scale), 0, 15)
    deq = (codes * scale + wmin).view(rows, dim)
    err = float((deq - W).pow(2).mean().sqrt()
                / (W.pow(2).mean().sqrt() + 1e-18))
    print(f"embedding rel err {err:.4f}")
    emb.weight.data = deq.to(emb.weight.dtype)
    model.save("student_int4_pt")
    save_file({"embed_tokens.codes": pack_codes(
                   codes.view(rows, dim).to(torch.uint8)),
               "embed_tokens.scales": scale.squeeze(2).half(),
               "embed_tokens.zeros": wmin.squeeze(2).half()},
              str(OUT / "weights_embed_int4.safetensors"),
              metadata={"format": "pt"})

    # 3) rest file without the embedding
    rest = load_file(str(OUT / "weights_rest.safetensors"))
    rest = {k: v for k, v in rest.items() if "embed_tokens" not in k}
    save_file(rest, str(OUT / "weights_rest.safetensors"),
              metadata={"format": "pt"})

    sizes = {p.name: p.stat().st_size for p in OUT.iterdir() if p.is_file()}
    log = json.loads(Path("quantize_log.json").read_text())
    log["embedding"] = ("group-wise RTN INT4, block 64, asymmetric; "
                        f"rel err {err:.4f}")
    log["sizes_bytes"] = sizes
    log["total_mb"] = round(sum(sizes.values()) / 1e6, 1)
    Path("quantize_log.json").write_text(json.dumps(log, indent=1))
    (OUT / "quantize_log.json").write_text(json.dumps(log, indent=1))
    print(json.dumps(log, indent=1))


if __name__ == "__main__":
    main()
