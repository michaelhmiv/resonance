#!/usr/bin/env python3
"""Track 1: Fine-tune a license-clean MiniLM-L6 cross-encoder reranker and
export an INT8 dynamic-quantized ONNX bundle compatible with
`apps/mobile/src/embedding/rerankerService.ts`.

Tensor contract verified against `rerankerService.ts`:
  - Inputs: `input_ids` (int64), `attention_mask` (int64), optional `token_type_ids` (int64)
  - Output: first output `logits` with shape `[batch, 1]` (or `[batch, 2]`)
  - Runtime scoring: `prob = 1 / (1 + exp(-logit))`

Default base model: `nreimers/MiniLM-L6-H384-uncased` (zero MS MARCO lineage).
Outputs written to:
  - `colab-output/metrics.json` & `colab-output/summary.md` (committed to `colab-results`)
  - `colab-artifacts/` (`model_int8.onnx`, `tokenizer.json`, `config.json`, `onnx_manifest.json`)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import subprocess
import sys
import time
from pathlib import Path
from typing import Any


def _ensure_deps() -> None:
    """Install minimal GPU training/ONNX export deps on fresh Colab runtimes."""
    needed = ["torch", "transformers", "onnx", "onnxruntime", "onnxscript", "scikit-learn", "scipy"]
    missing = []
    for pkg in needed:
        mod = "sklearn" if pkg == "scikit-learn" else pkg
        try:
            __import__(mod)
        except ImportError:
            missing.append(pkg)
    if missing:
        print(f"[setup] Installing missing packages: {missing}", flush=True)
        subprocess.check_call(
            [sys.executable, "-m", "pip", "install", "-q", *missing]
        )


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _load_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def _sigmoid(x: float) -> float:
    if x >= 0:
        z = math.exp(-x)
        return 1.0 / (1.0 + z)
    z = math.exp(x)
    return z / (1.0 + z)


def _evaluate(
    model: Any,
    tokenizer: Any,
    rows: list[dict[str, Any]],
    device: Any,
    max_length: int,
    batch_size: int,
) -> dict[str, Any]:
    import numpy as np
    import torch
    from scipy.stats import spearmanr
    from sklearn.metrics import roc_auc_score

    model.eval()
    logits_all: list[float] = []
    labels_all: list[float] = [float(r["label"]) for r in rows]
    mundane_probs: list[float] = []
    non_mundane_pos_probs: list[float] = []

    with torch.no_grad():
        for start in range(0, len(rows), batch_size):
            batch = rows[start : start + batch_size]
            enc = tokenizer(
                [r["query"] for r in batch],
                [r["passage"] for r in batch],
                padding=True,
                truncation=True,
                max_length=max_length,
                return_tensors="pt",
            ).to(device)
            out = model(**enc).logits.squeeze(-1).float().cpu().tolist()
            if isinstance(out, float):
                out = [out]
            logits_all.extend(out)
            for r, lg in zip(batch, out):
                p = _sigmoid(lg)
                if r.get("is_mundane"):
                    mundane_probs.append(p)
                elif float(r["label"]) >= 0.5:
                    non_mundane_pos_probs.append(p)

    probs = [_sigmoid(lg) for lg in logits_all]
    y_bin = [1 if y >= 0.5 else 0 for y in labels_all]

    auc = float(roc_auc_score(y_bin, probs)) if len(set(y_bin)) > 1 else 0.0
    corr = float(spearmanr(labels_all, probs).statistic or 0.0)
    mundane_fp_05 = (
        sum(1 for p in mundane_probs if p >= 0.5) / len(mundane_probs)
        if mundane_probs
        else 0.0
    )
    mundane_p95 = float(np.percentile(mundane_probs, 95)) if mundane_probs else 0.0
    pos_recall_05 = (
        sum(1 for p in non_mundane_pos_probs if p >= 0.5) / len(non_mundane_pos_probs)
        if non_mundane_pos_probs
        else 0.0
    )
    return {
        "roc_auc": round(auc, 4),
        "spearman": round(corr, 4),
        "pos_recall_at_0_5": round(pos_recall_05, 4),
        "mundane_fp_rate_at_0_5": round(mundane_fp_05, 4),
        "mundane_p95_prob": round(mundane_p95, 4),
        "n_dev": len(rows),
        "n_mundane": len(mundane_probs),
    }


def _export_and_quantize_onnx(
    model: Any,
    tokenizer: Any,
    out_dir: Path,
    max_length: int,
) -> dict[str, Any]:
    import numpy as np
    import onnxruntime as ort
    import torch
    from onnxruntime.quantization import QuantType, quantize_dynamic

    out_dir.mkdir(parents=True, exist_ok=True)
    fp32_path = out_dir / "model_fp32.onnx"
    int8_path = out_dir / "model_int8.onnx"

    model_cpu = model.to("cpu").eval()
    sample = tokenizer(
        ["Feeling exhausted and unsure what step to take next."],
        ["Come to me, all you who labor and are heavily burdened, and I will give you rest."],
        padding=True,
        truncation=True,
        max_length=max_length,
        return_tensors="pt",
    )
    input_names = ["input_ids", "attention_mask"]
    dummy_args: list[Any] = [sample["input_ids"], sample["attention_mask"]]
    dynamic_axes = {
        "input_ids": {0: "batch", 1: "seq"},
        "attention_mask": {0: "batch", 1: "seq"},
        "logits": {0: "batch"},
    }
    if "token_type_ids" in sample:
        input_names.append("token_type_ids")
        dummy_args.append(sample["token_type_ids"])
        dynamic_axes["token_type_ids"] = {0: "batch", 1: "seq"}

    print(f"[onnx] Exporting FP32 ONNX to {fp32_path}...", flush=True)
    export_kwargs: dict[str, Any] = {
        "input_names": input_names,
        "output_names": ["logits"],
        "dynamic_axes": dynamic_axes,
        "opset_version": 17,
        "do_constant_folding": True,
    }
    try:
        torch.onnx.export(
            model_cpu,
            tuple(dummy_args),
            str(fp32_path),
            dynamo=False,
            **export_kwargs,
        )
    except TypeError:
        torch.onnx.export(
            model_cpu,
            tuple(dummy_args),
            str(fp32_path),
            **export_kwargs,
        )

    print(f"[onnx] Dynamic-quantizing to INT8 -> {int8_path}...", flush=True)
    quantize_dynamic(
        model_input=str(fp32_path),
        model_output=str(int8_path),
        weight_type=QuantType.QInt8,
    )

    # Save tokenizer JSON + config for mobile runtime
    tokenizer.save_pretrained(str(out_dir))
    model_cpu.config.save_pretrained(str(out_dir))

    # Verify ONNX tensor contract matches rerankerService.ts
    sess = ort.InferenceSession(str(int8_path), providers=["CPUExecutionProvider"])
    feeds = {
        "input_ids": sample["input_ids"].numpy().astype(np.int64),
        "attention_mask": sample["attention_mask"].numpy().astype(np.int64),
    }
    if any("token_type_ids" in inp.name for inp in sess.get_inputs()):
        feeds["token_type_ids"] = sample.get(
            "token_type_ids", torch.zeros_like(sample["input_ids"])
        ).numpy().astype(np.int64)
    out = sess.run(None, feeds)[0]
    logit = float(out[0][0])
    prob = _sigmoid(logit)

    fp32_bytes = fp32_path.stat().st_size
    int8_bytes = int8_path.stat().st_size
    fp32_path.unlink(missing_ok=True)  # Keep artifacts bundle lean for mobile release

    manifest = {
        "model_file": int8_path.name,
        "int8_bytes": int8_bytes,
        "fp32_bytes": fp32_bytes,
        "sha256": _sha256(int8_path),
        "tokenizer_file": "tokenizer.json",
        "tokenizer_sha256": _sha256(out_dir / "tokenizer.json")
        if (out_dir / "tokenizer.json").exists()
        else None,
        "input_names": [inp.name for inp in sess.get_inputs()],
        "output_names": [o.name for o in sess.get_outputs()],
        "output_shape": list(out.shape),
        "smoke_test_logit": round(logit, 4),
        "smoke_test_prob": round(prob, 4),
        "reranker_service_compatible": (len(out.shape) == 2 and out.shape[1] in (1, 2)),
    }
    (out_dir / "onnx_manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )
    return manifest


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Fine-tune MiniLM-L6 reranker (Track 1).")
    p.add_argument(
        "--base-model",
        default="nreimers/MiniLM-L6-H384-uncased",
        help="Non-MS-MARCO backbone (e.g. nreimers/MiniLM-L6-H384-uncased, BAAI/bge-small-en-v1.5)",
    )
    p.add_argument("--phase4-data-dir", default="scripts/phase4-iter3/data")
    p.add_argument("--data-dir", default="reranker_data")
    p.add_argument("--output-dir", default="colab-output")
    p.add_argument("--artifacts-dir", default="colab-artifacts")
    p.add_argument("--epochs", type=int, default=3)
    p.add_argument("--batch-size", type=int, default=64)
    p.add_argument("--eval-batch-size", type=int, default=128)
    p.add_argument("--lr", type=float, default=3e-5)
    p.add_argument("--weight-decay", type=float, default=0.01)
    p.add_argument("--max-length", type=int, default=384)
    p.add_argument("--max-train-rows", type=int, default=20000)
    p.add_argument("--max-dev-rows", type=int, default=2500)
    p.add_argument("--mundane-train", type=int, default=2500)
    p.add_argument("--mundane-dev", type=int, default=300)
    p.add_argument("--grade-with-teacher", action="store_true")
    p.add_argument("--teacher-model", default="Qwen/Qwen3-Reranker-4B")
    p.add_argument("--seed", type=int, default=42)
    return p.parse_args()


def main() -> int:
    t0 = time.monotonic()
    args = parse_args()
    _ensure_deps()

    import random
    import torch
    from torch.utils.data import DataLoader, Dataset
    from transformers import AutoModelForSequenceClassification, AutoTokenizer, get_linear_schedule_with_warmup

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[train] Device: {device} | Base model: {args.base_model}", flush=True)

    output_dir = Path(args.output_dir)
    artifacts_dir = Path(args.artifacts_dir)
    data_dir = Path(args.data_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    artifacts_dir.mkdir(parents=True, exist_ok=True)

    # Auto-build dataset if not already staged
    if not (data_dir / "train.jsonl").exists() or not (data_dir / "dev.jsonl").exists():
        build_script = Path(__file__).parent / "build_reranker_data.py"
        if not build_script.exists():
            build_script = Path("scripts/reranker/build_reranker_data.py")
        cmd = [
            sys.executable,
            str(build_script),
            "--data-dir", args.phase4_data_dir,
            "--out-dir", str(data_dir),
            "--max-train-rows", str(args.max_train_rows),
            "--max-dev-rows", str(args.max_dev_rows),
            "--mundane-train", str(args.mundane_train),
            "--mundane-dev", str(args.mundane_dev),
            "--seed", str(args.seed),
        ]
        if args.grade_with_teacher:
            cmd.extend(["--grade-with-teacher", "--teacher-model", args.teacher_model])
        print(f"[train] Building dataset: {' '.join(cmd)}", flush=True)
        subprocess.check_call(cmd)

    train_rows = _load_jsonl(data_dir / "train.jsonl")
    dev_rows = _load_jsonl(data_dir / "dev.jsonl")
    print(f"[train] Loaded {len(train_rows)} train, {len(dev_rows)} dev rows.", flush=True)

    tokenizer = AutoTokenizer.from_pretrained(args.base_model)
    model = AutoModelForSequenceClassification.from_pretrained(
        args.base_model,
        num_labels=1,
    ).to(device)

    class PairDataset(Dataset):
        def __init__(self, rows: list[dict[str, Any]]) -> None:
            self.rows = rows

        def __len__(self) -> int:
            return len(self.rows)

        def __getitem__(self, idx: int) -> dict[str, Any]:
            r = self.rows[idx]
            return {
                "query": r["query"],
                "passage": r["passage"],
                "label": float(r["label"]),
            }

    def collate(batch: list[dict[str, Any]]) -> dict[str, Any]:
        enc = tokenizer(
            [b["query"] for b in batch],
            [b["passage"] for b in batch],
            padding=True,
            truncation=True,
            max_length=args.max_length,
            return_tensors="pt",
        )
        enc["labels"] = torch.tensor([b["label"] for b in batch], dtype=torch.float32)
        return enc

    train_loader = DataLoader(
        PairDataset(train_rows),
        batch_size=args.batch_size,
        shuffle=True,
        collate_fn=collate,
        num_workers=2 if torch.cuda.is_available() else 0,
        pin_memory=torch.cuda.is_available(),
    )

    optimizer = torch.optim.AdamW(
        model.parameters(), lr=args.lr, weight_decay=args.weight_decay
    )
    total_steps = max(1, len(train_loader) * args.epochs)
    scheduler = get_linear_schedule_with_warmup(
        optimizer, num_warmup_steps=int(0.1 * total_steps), num_training_steps=total_steps
    )
    loss_fn = torch.nn.BCEWithLogitsLoss()
    use_amp = torch.cuda.is_available()

    baseline_eval = _evaluate(
        model, tokenizer, dev_rows, device, args.max_length, args.eval_batch_size
    )
    print(f"[eval] Baseline: {json.dumps(baseline_eval)}", flush=True)

    history: list[dict[str, Any]] = []
    best_auc = -1.0
    best_state: dict[str, Any] | None = None

    for epoch in range(1, args.epochs + 1):
        model.train()
        running_loss = 0.0
        for step, batch in enumerate(train_loader, start=1):
            labels = batch.pop("labels").to(device)
            batch = {k: v.to(device) for k, v in batch.items()}
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=use_amp, dtype=torch.bfloat16):
                logits = model(**batch).logits.squeeze(-1)
                loss = loss_fn(logits, labels)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            scheduler.step()
            running_loss += float(loss.item())
            if step % 50 == 0 or step == len(train_loader):
                print(
                    f"[train] epoch {epoch}/{args.epochs} step {step}/{len(train_loader)} "
                    f"loss={running_loss / step:.4f}",
                    flush=True,
                )

        ev = _evaluate(
            model, tokenizer, dev_rows, device, args.max_length, args.eval_batch_size
        )
        ev["epoch"] = epoch
        ev["train_loss"] = round(running_loss / max(1, len(train_loader)), 4)
        history.append(ev)
        print(f"[eval] Epoch {epoch}: {json.dumps(ev)}", flush=True)
        if ev["roc_auc"] >= best_auc:
            best_auc = ev["roc_auc"]
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    if best_state is not None:
        model.load_state_dict(best_state)

    final_eval = _evaluate(
        model, tokenizer, dev_rows, device, args.max_length, args.eval_batch_size
    )
    onnx_manifest = _export_and_quantize_onnx(model, tokenizer, artifacts_dir, args.max_length)
    elapsed_s = round(time.monotonic() - t0, 1)

    metrics = {
        "track": "track1-minilm-reranker",
        "base_model": args.base_model,
        "teacher_graded": bool(args.grade_with_teacher),
        "teacher_model": args.teacher_model if args.grade_with_teacher else None,
        "train_rows": len(train_rows),
        "dev_rows": len(dev_rows),
        "epochs": args.epochs,
        "elapsed_seconds": elapsed_s,
        "baseline_eval": baseline_eval,
        "best_eval": final_eval,
        "history": history,
        "onnx": onnx_manifest,
    }
    (output_dir / "metrics.json").write_text(
        json.dumps(metrics, indent=2) + "\n", encoding="utf-8"
    )

    summary_lines = [
        "# Track 1 — MiniLM-L6 Reranker Fine-Tune",
        "",
        f"- **Base model:** `{args.base_model}` (zero MS MARCO lineage)",
        f"- **Teacher grading:** `{args.teacher_model if args.grade_with_teacher else 'none (Phase 4 labels + mundane negatives)'}`",
        f"- **Data:** {len(train_rows)} train / {len(dev_rows)} dev rows",
        f"- **Elapsed:** {elapsed_s}s",
        "",
        "## Dev Metrics",
        "",
        "| Metric | Baseline | Best |",
        "| --- | --- | --- |",
        f"| ROC-AUC | {baseline_eval['roc_auc']} | **{final_eval['roc_auc']}** |",
        f"| Spearman | {baseline_eval['spearman']} | **{final_eval['spearman']}** |",
        f"| Pos Recall @0.5 | {baseline_eval['pos_recall_at_0_5']} | **{final_eval['pos_recall_at_0_5']}** |",
        f"| Mundane FP @0.5 | {baseline_eval['mundane_fp_rate_at_0_5']} | **{final_eval['mundane_fp_rate_at_0_5']}** |",
        f"| Mundane p95 prob | {baseline_eval['mundane_p95_prob']} | **{final_eval['mundane_p95_prob']}** |",
        "",
        "## ONNX Bundle",
        "",
        f"- **File:** `{onnx_manifest['model_file']}` ({onnx_manifest['int8_bytes'] / (1024 * 1024):.1f} MiB INT8 vs {onnx_manifest['fp32_bytes'] / (1024 * 1024):.1f} MiB FP32)",
        f"- **SHA-256:** `{onnx_manifest['sha256']}`",
        f"- **Inputs:** `{onnx_manifest['input_names']}` → `{onnx_manifest['output_names']}` `{onnx_manifest['output_shape']}`",
        f"- **`rerankerService.ts` compatible:** `{onnx_manifest['reranker_service_compatible']}`",
    ]
    (output_dir / "summary.md").write_text("\n".join(summary_lines) + "\n", encoding="utf-8")
    print(f"[done] Track 1 complete in {elapsed_s}s. Metrics written to {output_dir}/metrics.json", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
