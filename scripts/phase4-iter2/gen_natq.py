#!/usr/bin/env python3
"""Iteration 2, step 2a: synthetic NATURAL-QUESTION training queries.

Why this exists (Phase 4 diagnosis, scorecard-phase4-2026-12-03.md):
the Phase 4 fine-tune cost -0.1464 nDCG because the training queries
were Nave's one-word topic headers, TSK verse-to-verse matches, and
devotional snippets — a much narrower query distribution than
GutenBench's natural-language information-seeking questions. Iteration
2 adds a major natural-question component.

ABSOLUTE RULE (brief amendment, 2026-12-03): GutenBench is the exam.
No GutenBench topic, qrel, pericope segmentation, or paraphrase of any
of them is read or used here. Questions are generated from the WEB
passage text alone, in the STYLE of real Bible-study search queries
(who/what/why/how/when/where, varied length and phrasing). Topics come
from the corpus passages themselves.

Generator: a LOCAL open-weights instruct model on the Colab T4
(Qwen/Qwen3-4B-Instruct-2507, **fp16** — the T4's tensor cores
accelerate fp16, NOT bf16; a bf16 load measured ~10x slower on this
hardware) — no paid API, no OpenRouter spend (Michael's balance is
low; local compute is the sanctioned route).

Input:  data/passages.jsonl (Phase 4 passage pool, WEB text)
Output: data/natq_raw.jsonl {id, source: "natq", query, positive_refs}
        data/natq_gen_log.json
Resumable: generations cache to data/natq_cache.jsonl.
"""
import json
import random
import re
from pathlib import Path

DATA = Path("data")
MODEL_ID = "Qwen/Qwen3-4B-Instruct-2507"
N_PASSAGES = 12000
SEED = 2024
BATCH = 32
MAX_NEW = 40
PROMPT_CHARS = 1200  # passages are truncated in the prompt only; the
# training positive always uses the full passage text

STYLES = [
    "Ask a question that begins with 'Who' about a person or people in the passage.",
    "Ask a question that begins with 'What' about an event, action, or meaning in the passage.",
    "Ask a question that begins with 'Why' about a reason or motive in the passage.",
    "Ask a question that begins with 'How' about the way something happens in the passage.",
    "Ask a question that begins with 'Where' or 'When' about the setting of the passage.",
    "Ask a question about what the passage teaches or means for someone reading it today.",
    "Ask a short, keyword-style search query (not a full sentence) about the main subject of the passage.",
    "Ask a question a Bible-study student might type when trying to find this exact passage again.",
]

SYSTEM = (
    "You write search queries for a Bible study app. Given a Bible "
    "passage, write ONE natural question that a real person might type "
    "into the app when looking for the teaching, story, or fact in this "
    "passage. The question must be answerable from the passage alone. "
    "Sound like a genuine search query, not a quiz or a sermon title. "
    "Do not mention 'the passage', 'this verse', or 'the Bible says'. "
    "Output only the question, nothing else."
)

META_RE = re.compile(
    r"passage|verse|scripture|bible|text (says|tells|describes)",
    re.IGNORECASE)


def clean(q):
    q = q.strip().strip('"').strip()
    q = q.split("\n")[0].strip()
    # strip a leading "Question:" style preamble if the model adds one
    q = re.sub(r"^(question|query)\s*:\s*", "", q, flags=re.IGNORECASE)
    return q


def acceptable(q):
    if not q:
        return False
    w = len(q.split())
    if w < 3 or w > 40:
        return False
    if META_RE.search(q):
        return False
    return True


def main():
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    passages = [json.loads(l) for l in (DATA / "passages.jsonl").open()]
    rng = random.Random(SEED)
    chosen = rng.sample(passages, N_PASSAGES)
    styles = [STYLES[i % len(STYLES)] for i in range(len(chosen))]
    rng.shuffle(styles)

    cache_path = DATA / "natq_cache.jsonl"
    done = {}
    if cache_path.exists():
        for l in cache_path.open():
            r = json.loads(l)
            done[r["ref"]] = r["query"]
    todo = [(p, s) for p, s in zip(chosen, styles) if p["ref"] not in done]
    print(f"natq: {len(done)} cached, {len(todo)} to generate", flush=True)

    if todo:
        tok = AutoTokenizer.from_pretrained(MODEL_ID)
        tok.padding_side = "left"
        if tok.pad_token is None:
            tok.pad_token = tok.eos_token
        model = AutoModelForCausalLM.from_pretrained(
            MODEL_ID, dtype=torch.float16).cuda().eval()

        prompts = []
        for p, s in todo:
            msgs = [{"role": "system", "content": SYSTEM},
                    {"role": "user",
                     "content": f"Passage: {p['text'][:PROMPT_CHARS]}"
                                f"\n\nStyle: {s}"}]
            prompts.append(tok.apply_chat_template(
                msgs, tokenize=False, add_generation_prompt=True))
        # Length-sorted batching (longest first): padding waste is the
        # dominant cost at mixed prompt lengths, and an OOM would
        # surface on the first batch, not the last.
        order = sorted(range(len(prompts)), key=lambda i: -len(prompts[i]))
        prompts = [prompts[i] for i in order]
        todo = [todo[i] for i in order]

        def gen_chunk(chunk):
            """Generate for one batch; on OOM, split and retry (the
            longest-first sort puts the worst case first, and a split
            guarantees forward progress instead of a dead run)."""
            enc = tok(chunk, return_tensors="pt", padding=True).to("cuda")
            try:
                with torch.no_grad():
                    out = model.generate(
                        **enc, max_new_tokens=MAX_NEW, do_sample=True,
                        temperature=0.8, top_p=0.95, logits_to_keep=1,
                        pad_token_id=tok.pad_token_id)
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
                if len(chunk) <= 4:
                    raise
                mid = len(chunk) // 2
                print(f"  OOM: splitting batch {len(chunk)} -> "
                      f"{mid}+{len(chunk) - mid}", flush=True)
                return gen_chunk(chunk[:mid]) + gen_chunk(chunk[mid:])
            gen = out[:, enc["input_ids"].shape[1]:]
            texts = tok.batch_decode(gen, skip_special_tokens=True)
            del enc, out, gen
            torch.cuda.empty_cache()
            return texts

        cache_f = cache_path.open("a")
        n_ok = 0
        for i in range(0, len(prompts), BATCH):
            chunk = prompts[i:i + BATCH]
            texts = gen_chunk(chunk)
            for (p, _s), raw in zip(todo[i:i + BATCH], texts):
                q = clean(raw)
                if acceptable(q):
                    done[p["ref"]] = q
                    cache_f.write(json.dumps(
                        {"ref": p["ref"], "query": q}) + "\n")
                    n_ok += 1
                else:
                    cache_f.write(json.dumps(
                        {"ref": p["ref"], "query": "",
                         "rejected": raw[:120]}) + "\n")
            cache_f.flush()
            if (i // BATCH) % 20 == 0:
                print(f"  gen {i + len(chunk)}/{len(prompts)} "
                      f"({n_ok} accepted)", flush=True)
        cache_f.close()

    rows, seen_q = [], set()
    for i, p in enumerate(chosen):
        q = done.get(p["ref"], "")
        if not q or q.lower() in seen_q:
            continue
        seen_q.add(q.lower())
        rows.append({"id": f"natq-{i:05d}", "source": "natq",
                     "query": q, "positive_refs": [p["ref"]]})
    with (DATA / "natq_raw.jsonl").open("w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    log = {"model": MODEL_ID, "sampled_passages": len(chosen),
           "rows_written": len(rows), "seed": SEED}
    (DATA / "natq_gen_log.json").write_text(json.dumps(log, indent=1))
    print(json.dumps(log, indent=1))


if __name__ == "__main__":
    main()
