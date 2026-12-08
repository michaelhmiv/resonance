#!/usr/bin/env python3
"""Iteration 3, step 2a: synthetic REPLAY questions over public-domain
general text -- the clean replacement for iteration 2's MS MARCO
replay slice.

Why: iteration 2's anti-forgetting replay was MS MARCO, whose license
(Microsoft research terms: non-commercial only, no IP license) makes
the trained weights unpublishable. Michael's ruling (2026-12-07):
synthetic replay. The replay's job is unchanged -- general-domain
retrieval signal so specialization does not erase the base model's
general skill -- but every passage is verified public domain
(fetch_seeds.py: Project Gutenberg nonfiction, all authors died
<= 1928, header copyright scan) and every question is generated
locally. Zero MS MARCO lineage anywhere in this component.

Generator: the iteration-2 natq pattern, unchanged machinery --
Qwen/Qwen3-4B-Instruct-2507 LOCALLY on the Colab T4 in fp16 (T4 tensor
cores accelerate fp16, not bf16), 8 rotating style prompts, output
filtered 3-40 words with meta-reference stripping, resumable cache.
No paid API, no OpenRouter spend.

ABSOLUTE RULE: GutenBench is the exam. No GutenBench topic, qrel,
pericope segmentation, or paraphrase is read or used here; questions
are generated from the seed passage text alone.

Input:  data/synseed_passages.jsonl (fetch_seeds.py)
Output: data/synq_raw.jsonl {id, source: "synreplay", query,
        positive_refs} + data/synq_gen_log.json
"""
import json
import random
import re
from pathlib import Path

DATA = Path("data")
MODEL_ID = "Qwen/Qwen3-4B-Instruct-2507"
N_PASSAGES = 10500
SEED = 2024
BATCH = 32
MAX_NEW = 40
PROMPT_CHARS = 1200

STYLES = [
    "Ask a question that begins with 'Who' about a person or people in the passage.",
    "Ask a question that begins with 'What' about an event, action, process, or fact in the passage.",
    "Ask a question that begins with 'Why' about a reason or cause in the passage.",
    "Ask a question that begins with 'How' about the way something works or happens in the passage.",
    "Ask a question that begins with 'Where' or 'When' about the place or time in the passage.",
    "Ask a question about the main idea, explanation, or lesson the passage presents.",
    "Ask a short, keyword-style search query (not a full sentence) about the main subject of the passage.",
    "Ask a question someone might type into a search engine when trying to find this exact information again.",
]

SYSTEM = (
    "You write search queries for a general knowledge search engine. "
    "Given a passage from a reference work, write ONE natural question "
    "that a real person might type into a search engine when looking "
    "for the information, explanation, or fact in this passage. The "
    "question must be answerable from the passage alone. Sound like a "
    "genuine search query, not a quiz or an essay title. Do not "
    "mention 'the passage', 'this text', or 'the author'. Output only "
    "the question, nothing else."
)

META_RE = re.compile(
    r"passage|this text|the text (says|tells|describes)|the author|"
    r"this chapter|the chapter", re.IGNORECASE)


def clean(q):
    q = q.strip().strip('"').strip()
    q = q.split("\n")[0].strip()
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

    passages = [json.loads(l) for l in (DATA / "synseed_passages.jsonl").open()]
    rng = random.Random(SEED)
    chosen = rng.sample(passages, min(N_PASSAGES, len(passages)))
    styles = [STYLES[i % len(STYLES)] for i in range(len(chosen))]
    rng.shuffle(styles)

    cache_path = DATA / "synq_cache.jsonl"
    done = {}
    if cache_path.exists():
        for l in cache_path.open():
            r = json.loads(l)
            done[r["ref"]] = r["query"]
    todo = [(p, s) for p, s in zip(chosen, styles) if p["ref"] not in done]
    print(f"synq: {len(done)} cached, {len(todo)} to generate", flush=True)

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
        order = sorted(range(len(prompts)), key=lambda i: -len(prompts[i]))
        prompts = [prompts[i] for i in order]
        todo = [todo[i] for i in order]

        def gen_chunk(chunk):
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
        rows.append({"id": f"synreplay-{len(rows):05d}", "source": "synreplay",
                     "query": q, "positive_refs": [p["ref"]]})
    with (DATA / "synq_raw.jsonl").open("w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    log = {"model": MODEL_ID, "sampled_passages": len(chosen),
           "rows_written": len(rows), "seed": SEED,
           "seed_source": "Project Gutenberg public-domain nonfiction "
                          "(fetch_seeds.py / seeds_manifest.json)"}
    (DATA / "synq_gen_log.json").write_text(json.dumps(log, indent=1))
    print(json.dumps(log, indent=1))


if __name__ == "__main__":
    main()
