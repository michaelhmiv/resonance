# Resonance Principles

## 1. Curation, not generation

Resonance should bring the user's life into contact with Scripture and faithful Christian witnesses. It should not replace the Word with generated spiritual advice.

Allowed LLM uses:

- cluster labels
- shift narratives
- concise summaries of evidence windows
- operational organization
- **passage selection for retrieval (ruled by Michael, 2026-11-24):** a
  *local, on-device* model may read a journal entry together with an
  embedding-retrieved candidate shortlist and choose/order the passages
  shown — a librarian, never an author. It produces no text the user reads
  as spiritual content; every passage shown remains a real text from
  Scripture, the author library, or the user's own writings. Embeddings
  retrieve by resemblance and cannot discern posture or direction (who
  wronged whom, which way the writer is moving); the reader step exists
  to exercise exactly that judgment, locally and privately. *(Adopted
  2026-11-24 via bake-off v2: `Voyage-4-Nano` INT8 ONNX @ 512d `int8`
  packs + `Qwen3-Reranker-0.6B` INT8 ONNX yes/no scorer, both Apache 2.0,
  generating zero user-facing prose; see `bakeoff-v2-decision.md`.)*

- **opt-in cloud compute — Resonance Cloud Credits or BYOK OpenRouter (ruled by Michael, 2026-11-27; updated 2026-11-28):** the
  default product remains 100% local, offline, free, ad-free, and text-focused
  with zero account required. Users who want zero-setup cloud speed and media
  features may opt into either **Resonance Cloud Credits** (prepaid consumable
  packs backed by hard-capped provisioned OpenRouter sub-keys; Resonance servers
  verify store receipts only and never see, log, or store user writing, audio,
  photos, or prompts) or **Bring Your Own Key (BYOK OpenRouter)**. Both paths
  offer packaged 100%-cloud quality presets (`Light`, `Balanced`, `Deep`) plus
  optional per-model customization, unlocking cloud embeddings (including
  non-destructive library re-embedding), cloud reranking, direct canonical
  recall, speech-to-text voice transcription, factual photo/video memory
  indexing, and scanned PDF OCR. Even via cloud compute, AI remains strictly a
  *librarian and factual memory indexer — never an author of spiritual advice,
  diagnoses, or devotional prose*. Zero Data Retention (`data_collection: "deny"`)
  is enabled by default, and all journals, media, and transcripts remain stored
  locally on the user's device.

Disallowed posture:

- generated prayers/advice as the primary product
- generated reflection questions or devotional prompts (Michael, 2026-11-24:
  no boilerplate questions wasting the user's time — the app leads people to
  real texts; it does not manufacture engagement filler)
- any non-opt-in cloud LLM in the default product path (without opt-in
  Resonance Cloud Credits or a user-supplied BYOK OpenRouter key, nothing
  leaves the device)
- storing user journals, highlights, media, or prompts on Resonance servers,
  or introducing ads / subscription retention dark patterns
- confident spiritual diagnosis
- treating model interpretations as source-of-truth

## 2. Events are durable; interpretations are provisional

Durable facts:

| Durable | Example |
|---|---|
| Journal entry | The user wrote a specific text at a specific time |
| Highlight | The user highlighted Matthew 6:34 |
| Note | The user wrote a note on a passage |
| Reading event | The user read Psalm 34 |
| Resonance interaction | The user opened/saved/dismissed a result |
| Book added | A corpus package was ingested |

Provisional interpretations:

| Provisional | Why provisional |
|---|---|
| Theme label | Time-windowed summary, not identity |
| Candidate edge | Similarity/evidence, not truth |
| Season label | Seasons end |
| “Answers/deepens/contrasts” | Interpretive relation |
| Cluster names | Recomputable summaries |

## 3. Never store identity claims

Wrong:

```text
user_is_anxious = true
```

Right:

```text
Between June 19 and June 26, these entries and highlights clustered around trust, tomorrow, and refuge.
```

Resonance remembers what happened and what was noticed. It does not define who the user is.

## 4. User action outranks model guess

Signal strength, strongest first:

1. Explicit save/append to journal
2. Highlight or note
3. Dismissal/negative feedback
4. Repeated return to a passage or trail
5. Opening a resonance card
6. Raw embedding similarity

A semantically close passage that the user repeatedly dismisses should fade. A moderately close passage the user highlighted and noted should rise.

## 5. New books enrich; they do not rewrite the person

When a new book is added:

- it participates in future search immediately
- recent/high-signal history can be selectively backfilled
- older entries are lazily refreshed when opened
- previous results are marked stale, not “wrong”

Do not recompute every user interpretation synchronously after corpus changes.

## 6. Old data becomes context and contrast

Old provisional labels should not remain active forever. But old durable events remain valuable as history.

Safe language:

> “This contrasts with several June entries that carried more tension around work.”

Unsafe language:

> “You are still anxious about work.”

## 7. UI stays humble

Approved language:

- “This echoes…”
- “This sits near…”
- “You returned to…”
- “Recently, several entries touched on…”
- “A newly added voice also sits near this entry.”

Avoid:

- “You are…”
- “Your problem is…”
- “The meaning of this entry is…”
- “Your spiritual condition is…”

## 8. Request-time brute force is not the final architecture

A prototype may scan vectors directly. The production direction is:

```text
embed once -> store node/embedding -> retrieve candidates -> rerank with evidence -> cache result -> reinforce/decay over time
```

Repeated `✦` views should read cached/durable results, not rebuild the universe.
