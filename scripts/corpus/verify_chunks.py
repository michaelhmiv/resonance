#!/usr/bin/env python3
"""Verify a chunks_v3.jsonl build against the pinned canonical build.

The canonical corpus build (see docs/resonance/corpus-provenance.md) is
the 104,692-chunk Dec 1 rebuild, regenerated deterministically from the
tracked corpus inputs by build_units.py + chunk_v3.py — the same steps
.github/workflows/build-corpus-packs.yml runs. corpus/chunks_v3.jsonl is
gitignored: any local copy whose hash differs from the pin is a stale
build from an incomplete corpus and must be regenerated, never trusted.

Usage: python3 scripts/corpus/verify_chunks.py [path]
Exit 0 = canonical; exit 1 = mismatch (with both hashes printed).
"""
import hashlib
import sys
from pathlib import Path

CANONICAL_ROWS = 104_692
CANONICAL_SHA256 = "5ff0fd5577e3b4cf8c5d2c5e917acadad7918c80f8d77d8c37ce0aacee454b30"


def main() -> int:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "corpus/chunks_v3.jsonl")
    if not path.exists():
        print(f"FAIL: {path} does not exist — regenerate with "
              f"build_units.py + chunk_v3.py")
        return 1
    h = hashlib.sha256()
    rows = 0
    with path.open("rb") as f:
        for line in f:
            h.update(line)
            rows += 1
    digest = h.hexdigest()
    ok = rows == CANONICAL_ROWS and digest == CANONICAL_SHA256
    print(f"{path}: {rows} rows, sha256 {digest}")
    print(f"canonical: {CANONICAL_ROWS} rows, sha256 {CANONICAL_SHA256}")
    print("OK: canonical build" if ok else
          "FAIL: not the canonical build — regenerate, do not use")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
