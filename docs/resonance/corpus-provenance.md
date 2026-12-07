# Corpus provenance — the canonical chunks_v3 build

**Canonical build:** 104,692 chunks · sha256
`5ff0fd5577e3b4cf8c5d2c5e917acadad7918c80f8d77d8c37ce0aacee454b30`
(the Dec 1, 2026 rebuild over the completed clean corpus:
97,960 units across 79 works + 6,220 Bible groups).

## How the canonical build is produced

`corpus/chunks_v3.jsonl` is a **derived artifact** — it is gitignored and
is never committed. It regenerates deterministically from tracked inputs:

```
python3 scripts/corpus/build_units.py   # corpus/staging_v4_clean/** -> corpus/units/
python3 scripts/corpus/chunk_v3.py      # corpus/units/ -> corpus/chunks_v3.jsonl
```

These are exactly the steps `.github/workflows/build-corpus-packs.yml`
runs before embedding, and the workflow now asserts the result with
`scripts/corpus/verify_chunks.py`. Regeneration from `main` was verified
on 2026-12-06 to reproduce the pinned sha256 byte-for-byte.

## The stale build (do not use)

An older local build with **110,996 rows** (sha256
`e91afe7a927ddc7243ee5c9e182e436db30d26b0e9aea80e6da343e3dcff6105`,
Nov 23, 2026) circulated in local worktrees. It predates the
corpus-completion merges (the six works fetched for the golden set) and
the final chunker state, and it is **not** the corpus any scorecard was
measured against. Any `chunks_v3.jsonl` whose hash is not the canonical
pin above is stale by definition: delete it and regenerate.

## Rule

The single source of truth is: tracked corpus inputs + `chunk_v3.py` on
`main`, pinned by the count/hash in `scripts/corpus/verify_chunks.py`.
If a corpus change ever moves the canonical build, update the pin and
this document in the same PR that changes the inputs.
