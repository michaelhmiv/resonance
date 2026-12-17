#!/usr/bin/env python3
"""Build a license-clean (query, passage, label, source) dataset for Track 1
reranker fine-tuning (MiniLM-L6 INT8 ONNX).

Design constraints:
  - 100% public-domain / CC BY 4.0 / synthetic lineage (zero MS MARCO).
  - GutenBench is strictly exam-only: never read or include GutenBench rows.
  - Emits calibrated labels in [0.0, 1.0] (matching 0..3 / 3.0 when graded by
    an open-weights teacher on Colab A100, or derived from Phase 4 iter3
    teacher grades / positive-negative pairs).
  - Injects explicit mundane logistics/errand negative entries (label = 0.0)
    so the local reranker learns a sharp offline silence boundary.
"""

from __future__ import annotations

import argparse
import collections
import json
import random
import sys
from pathlib import Path
from typing import Any

# Representative mundane entries used as hard offline-silence negatives.
# Expanded combinatorially below so the model sees realistic phrasing variety.
MUNDANE_TEMPLATES = [
    "Picked up {item} from the store on the way home.",
    "Need to remember to {errand} tomorrow before noon.",
    "Paid the {bill} bill online and saved the confirmation number.",
    "Scheduled an appointment for {service} next Tuesday at 2 PM.",
    "Ordered {item} on sale; shipping says it arrives Friday.",
    "Quick reminder: call {person} back about the {topic}.",
    "Leftover {food} for lunch today, then ran out to get {item}.",
    "Checked the {appliance} filter and noted it needs replacing next month.",
    "Updated the spreadsheet with the {bill} estimate and emailed the PDF.",
    "Returned the {item} at the desk and got a receipt for the refund.",
    "Renewed the {doc} before the deadline; took about ten minutes.",
    "Filled up the gas tank on Highway 17 and grabbed coffee.",
    "Battery on the {device} is draining fast, ordering a replacement cable.",
    "Moved the {meeting} to 3:30 so I can pick up {item} first.",
    "Checked the weather for the weekend, looks clear until Sunday evening.",
]

MUNDANE_SLOTS = {
    "item": [
        "milk and eggs", "paper towels", "AA batteries", "printer ink",
        "dish soap", "oatmeal", "trash bags", "a spare charger", "dog food",
        "lightbulbs", "laundry detergent", "bandages", "olive oil",
    ],
    "errand": [
        "drop off the dry cleaning", "check the tire pressure", "water the fern",
        "mail the package", "buy stamps", "take out the recycling",
        "swap the air filter", "charge the lawnmower battery",
    ],
    "bill": ["electric", "water", "internet", "trash pickup", "car insurance", "phone"],
    "service": ["the oil change", "a haircut", "the dentist cleaning", "tire rotation"],
    "person": ["Dave", "the plumber", "Sarah", "the leasing office", "the vet"],
    "topic": ["parking pass", "delivery window", "invoice number", "gate code"],
    "food": ["pasta", "chicken soup", "sandwiches", "stir fry", "tacos"],
    "appliance": ["HVAC", "fridge water", "dryer lint", "dishwasher"],
    "doc": ["library card", "car registration", "gym pass", "parking sticker"],
    "device": ["tablet", "garage opener", "kitchen timer", "Bluetooth speaker"],
    "meeting": ["dentist checkup", "status call", "standup", "plumber visit"],
}

MUNDANE_PREFIXES = ["", "Note: ", "Todo: ", "Log: ", "Today: "]

PASSAGE_ID_KEYS = (
    "id", "passage_id", "pid", "doc_id", "docid", "passageId",
    "key", "uid", "ref", "chunk_id",
)
PASSAGE_TEXT_KEYS = (
    "text", "passage", "body", "content", "chunk", "excerpt",
    "verse_text", "passage_text", "doc",
)
QUERY_KEYS = (
    "query", "q", "question", "reflection", "anchor", "prompt",
    "text", "entry", "input",
)
POS_TEXT_KEYS = ("positive", "pos_text", "pos", "positive_text", "target")
POS_ID_KEYS = (
    "pos_id", "positive_id", "pid", "doc_id", "passage_id",
    "pos_pid", "target_id",
)
POS_LIST_KEYS = ("positive_refs", "positives", "pos_ids", "pos_passages", "relevant", "qrels")
NEG_LIST_KEYS = (
    "negative_refs", "negatives", "hard_negatives", "neg_ids", "hard_neg_ids",
    "negs", "neg_passages", "neg_pids",
)
NEG_SINGLE_KEYS = ("negative", "neg_text", "neg", "neg_id", "hard_neg")
SCORE_KEYS = ("grade", "score", "label", "relevance", "rel", "rating")


def _check_hygiene(path_str: str) -> None:
    lowered = path_str.lower()
    if "gutenbench" in lowered:
        raise ValueError(f"Refusing to train on held-out exam dataset: {path_str}")
    if "msmarco" in lowered or "ms-marco" in lowered:
        raise ValueError(f"Refusing MS MARCO lineage input: {path_str}")


def _first_nonempty(row: dict[str, Any], keys: tuple[str, ...]) -> Any:
    for k in keys:
        if k in row and row[k] is not None and row[k] != "":
            return row[k]
    return None


def _summarize_sample(row: dict[str, Any]) -> str:
    parts = []
    for k, v in row.items():
        if isinstance(v, str):
            preview = v[:40].replace("\n", " ")
            parts.append(f"{k}:str(len={len(v)}, {preview!r})")
        elif isinstance(v, list):
            parts.append(f"{k}:list(len={len(v)})")
        else:
            parts.append(f"{k}:{type(v).__name__}({v!r})")
    return "{" + ", ".join(parts) + "}"


def _load_passages(passages_path: Path) -> dict[str, str]:
    passages: dict[str, str] = {}
    sample_row: dict[str, Any] | None = None
    with passages_path.open("r", encoding="utf-8") as f:
        for idx, line in enumerate(f):
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            if sample_row is None and isinstance(row, dict):
                sample_row = row
                print(
                    f"[data] {passages_path.name} sample schema: {_summarize_sample(row)}",
                    flush=True,
                )
            if not isinstance(row, dict):
                continue
            pid_val = _first_nonempty(row, PASSAGE_ID_KEYS)
            text_val = _first_nonempty(row, PASSAGE_TEXT_KEYS)
            if text_val is None:
                # Fallback: pick longest string field that looks like prose
                str_fields = [
                    (len(v.strip()), v.strip())
                    for k, v in row.items()
                    if isinstance(v, str) and len(v.strip()) >= 20
                ]
                if str_fields:
                    str_fields.sort(reverse=True)
                    text_val = str_fields[0][1]
            pid = str(pid_val).strip() if pid_val is not None else str(idx)
            text = str(text_val).strip() if text_val is not None else ""
            if pid and text:
                passages[pid] = text
    if not passages:
        raise SystemExit(
            f"Loaded 0 passages from {passages_path}. "
            f"Sample row: {_summarize_sample(sample_row) if sample_row else 'empty'}"
        )
    return passages


def _resolve_passage_ref(val: Any, passages: dict[str, str]) -> str:
    if val is None:
        return ""
    if isinstance(val, dict):
        t = _first_nonempty(val, PASSAGE_TEXT_KEYS)
        if t:
            return str(t).strip()
        ref = _first_nonempty(val, PASSAGE_ID_KEYS)
        if ref is not None:
            return passages.get(str(ref).strip(), "")
        return ""
    s = str(val).strip()
    if not s:
        return ""
    if s in passages:
        return passages[s]
    # Treat as literal passage text only if it looks like prose rather than an ID
    return s if (" " in s or len(s) >= 25) else ""


def _extract_rows(
    split_path: Path,
    passages: dict[str, str],
    rng: random.Random,
    max_neg_per_pos: int,
) -> list[dict[str, Any]]:
    """Extract (query, passage, label, source, qid) pairs from phase4-iter3 JSONL."""
    out: list[dict[str, Any]] = []
    all_pids = list(passages.keys())
    sample_row: dict[str, Any] | None = None
    with split_path.open("r", encoding="utf-8") as f:
        for idx, line in enumerate(f):
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            if sample_row is None and isinstance(row, dict):
                sample_row = row
                print(
                    f"[data] {split_path.name} sample schema: {_summarize_sample(row)}",
                    flush=True,
                )
            if not isinstance(row, dict):
                continue

            query_val = _first_nonempty(row, QUERY_KEYS)
            query = str(query_val).strip() if query_val is not None else ""
            if not query:
                continue
            source = str(row.get("source") or row.get("src") or "phase4_iter3")
            qid = str(row.get("qid") or row.get("id") or f"{split_path.stem}_{idx}")

            # Resolve positive text(s)
            pos_text = ""
            pos_raw = _first_nonempty(row, POS_TEXT_KEYS)
            if pos_raw is not None:
                pos_text = _resolve_passage_ref(pos_raw, passages)
            if not pos_text:
                pos_id = _first_nonempty(row, POS_ID_KEYS)
                if pos_id is not None:
                    pos_text = passages.get(str(pos_id).strip(), "")
            if not pos_text:
                for key in POS_LIST_KEYS:
                    vals = row.get(key)
                    if isinstance(vals, list) and vals:
                        pos_text = _resolve_passage_ref(vals[0], passages)
                        if pos_text:
                            break
                    elif isinstance(vals, dict) and vals:
                        first_k = next(iter(vals.keys()))
                        pos_text = passages.get(str(first_k).strip(), "")
                        if pos_text:
                            break

            if pos_text and pos_text.strip():
                raw_score = _first_nonempty(row, SCORE_KEYS)
                if raw_score is not None:
                    try:
                        val = float(raw_score)
                        label = val / 3.0 if val > 1.0 else max(0.0, min(1.0, val))
                    except (TypeError, ValueError):
                        label = 1.0
                else:
                    label = 1.0
                out.append(
                    {
                        "qid": qid,
                        "query": query,
                        "passage": pos_text.strip()[:1600],
                        "label": round(float(label), 4),
                        "source": source,
                        "is_mundane": False,
                    }
                )

            # Resolve hard negatives when present, otherwise sample random passage
            neg_candidates: list[str] = []
            for key in NEG_LIST_KEYS:
                vals = row.get(key)
                if isinstance(vals, list):
                    for v in vals:
                        t = _resolve_passage_ref(v, passages)
                        if t and t != pos_text.strip():
                            neg_candidates.append(t)
            if not neg_candidates:
                single_neg = _first_nonempty(row, NEG_SINGLE_KEYS)
                if single_neg is not None:
                    t = _resolve_passage_ref(single_neg, passages)
                    if t and t != pos_text.strip():
                        neg_candidates.append(t)

            if not neg_candidates and all_pids and pos_text:
                for _ in range(max_neg_per_pos):
                    rp = passages[rng.choice(all_pids)]
                    if rp != pos_text.strip():
                        neg_candidates.append(rp)

            for nt in neg_candidates[:max_neg_per_pos]:
                out.append(
                    {
                        "qid": qid,
                        "query": query,
                        "passage": nt[:1600],
                        "label": 0.0,
                        "source": f"{source}_neg",
                        "is_mundane": False,
                    }
                )
    if not out:
        print(
            f"[data] WARNING: extracted 0 rows from {split_path.name}. "
            f"Sample row: {_summarize_sample(sample_row) if sample_row else 'empty'}",
            flush=True,
        )
    return out


def _generate_mundane_negatives(
    passages: dict[str, str],
    count: int,
    rng: random.Random,
    prefix_qid: str,
) -> list[dict[str, Any]]:
    """Create mundane logistics entries paired against random corpus passages with label 0."""
    all_passages = list(passages.values())
    if not all_passages or count <= 0:
        return []
    out: list[dict[str, Any]] = []
    for i in range(count):
        tpl = rng.choice(MUNDANE_TEMPLATES)
        filled = tpl.format(**{k: rng.choice(v) for k, v in MUNDANE_SLOTS.items()})
        query = f"{rng.choice(MUNDANE_PREFIXES)}{filled}".strip()
        passage = rng.choice(all_passages)[:1600]
        out.append(
            {
                "qid": f"{prefix_qid}_{i}",
                "query": query,
                "passage": passage,
                "label": 0.0,
                "source": "mundane_silence",
                "is_mundane": True,
            }
        )
    return out


def _grade_with_qwen_reranker(
    rows: list[dict[str, Any]],
    model_name: str,
    batch_size: int = 16,
) -> list[dict[str, Any]]:
    """Re-grade non-mundane pairs using an open-weights Qwen3 reranker teacher on GPU."""
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    print(f"[data] Loading teacher reranker {model_name}...", flush=True)
    tok = AutoTokenizer.from_pretrained(model_name, padding_side="left")
    model = AutoModelForCausalLM.from_pretrained(
        model_name,
        torch_dtype=torch.bfloat16 if torch.cuda.is_available() else torch.float32,
        device_map="auto",
    ).eval()

    yes_id = tok.convert_tokens_to_ids("yes")
    no_id = tok.convert_tokens_to_ids("no")
    instruction = (
        "Does this classic Christian or Scripture passage offer genuine spiritual, "
        "emotional, or thematic resonance for the user's reflection?"
    )

    to_grade = [i for i, r in enumerate(rows) if not r.get("is_mundane")]
    for start in range(0, len(to_grade), batch_size):
        idxs = to_grade[start : start + batch_size]
        prompts = [
            f"<Instruct>: {instruction}\n<Query>: {rows[i]['query']}\n"
            f"<Document>: {rows[i]['passage']}\nAnswer yes or no:"
            for i in idxs
        ]
        enc = tok(
            prompts,
            return_tensors="pt",
            padding=True,
            truncation=True,
            max_length=1024,
        ).to(model.device)
        with torch.no_grad():
            logits = model(**enc).logits[:, -1, :]
            pair = torch.stack([logits[:, no_id], logits[:, yes_id]], dim=-1)
            probs = torch.softmax(pair.float(), dim=-1)[:, 1].cpu().tolist()
        for i, p in zip(idxs, probs):
            rows[i]["label"] = round(float(p), 4)
            rows[i]["teacher"] = model_name
        if (start // batch_size) % 25 == 0:
            print(
                f"[data] Teacher graded {min(start + batch_size, len(to_grade))}/{len(to_grade)}",
                flush=True,
            )
    return rows


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Build Track 1 reranker dataset.")
    p.add_argument("--data-dir", default="scripts/phase4-iter3/data")
    p.add_argument("--out-dir", default="reranker_data")
    p.add_argument("--max-train-rows", type=int, default=20000)
    p.add_argument("--max-dev-rows", type=int, default=2500)
    p.add_argument("--max-neg-per-pos", type=int, default=2)
    p.add_argument("--mundane-train", type=int, default=2500)
    p.add_argument("--mundane-dev", type=int, default=300)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument(
        "--grade-with-teacher",
        action="store_true",
        help="Optionally re-grade pairs using an open-weights teacher on A100",
    )
    p.add_argument("--teacher-model", default="Qwen/Qwen3-Reranker-4B")
    p.add_argument("--teacher-batch-size", type=int, default=16)
    return p.parse_args()


def _write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def main() -> int:
    args = parse_args()
    data_dir = Path(args.data_dir)
    out_dir = Path(args.out_dir)
    _check_hygiene(str(data_dir))
    rng = random.Random(args.seed)

    passages_path = data_dir / "passages3.jsonl"
    train_path = data_dir / "train3.jsonl"
    dev_path = data_dir / "dev3.jsonl"
    for p in (passages_path, train_path, dev_path):
        if not p.exists():
            raise SystemExit(f"Required dataset file not found: {p}")

    print(f"[data] Loading passages from {passages_path}...", flush=True)
    passages = _load_passages(passages_path)
    print(f"[data] Loaded {len(passages)} passages.", flush=True)

    train_rows = _extract_rows(train_path, passages, rng, args.max_neg_per_pos)
    dev_rows = _extract_rows(dev_path, passages, rng, args.max_neg_per_pos)
    non_mundane_train = len(train_rows)
    non_mundane_dev = len(dev_rows)
    if non_mundane_train == 0 or non_mundane_dev == 0:
        raise SystemExit(
            f"Extracted 0 non-mundane rows (train={non_mundane_train}, dev={non_mundane_dev}). "
            "Check sample schema logged above."
        )

    rng.shuffle(train_rows)
    rng.shuffle(dev_rows)

    train_rows = train_rows[: max(0, args.max_train_rows - args.mundane_train)]
    dev_rows = dev_rows[: max(0, args.max_dev_rows - args.mundane_dev)]

    train_rows.extend(_generate_mundane_negatives(passages, args.mundane_train, rng, "mtrain"))
    dev_rows.extend(_generate_mundane_negatives(passages, args.mundane_dev, rng, "mdev"))
    rng.shuffle(train_rows)
    rng.shuffle(dev_rows)

    if args.grade_with_teacher:
        train_rows = _grade_with_qwen_reranker(
            train_rows, args.teacher_model, args.teacher_batch_size
        )
        dev_rows = _grade_with_qwen_reranker(
            dev_rows, args.teacher_model, args.teacher_batch_size
        )

    _write_jsonl(out_dir / "train.jsonl", train_rows)
    _write_jsonl(out_dir / "dev.jsonl", dev_rows)

    stats = {
        "train_rows": len(train_rows),
        "dev_rows": len(dev_rows),
        "teacher_graded": bool(args.grade_with_teacher),
        "teacher_model": args.teacher_model if args.grade_with_teacher else None,
        "train_sources": dict(collections.Counter(r["source"] for r in train_rows)),
        "dev_sources": dict(collections.Counter(r["source"] for r in dev_rows)),
        "hygiene": {
            "ms_marco": False,
            "gutenbench_leakage": False,
        },
    }
    (out_dir / "dataset_stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    print(f"[data] Wrote {len(train_rows)} train + {len(dev_rows)} dev rows to {out_dir}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
