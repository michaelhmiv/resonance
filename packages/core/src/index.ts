// ── Pure shared types ──────────────────────────────────────────────────────
export * from './types';

// ── Bible canon (pure data + helpers) ──────────────────────────────────────
export * from './bible-canon';

// ── Embedding utilities (pure math & exact BPE tokenizer) ───────────────────
export * from './embedding';
export * from './bpe-tokenizer';

// ── LLM model catalog + system prompt ───────────────────────────────────────
export * from './llm';

// ── DataLayer interface (contract for mobile local + cloud impls) ───────────
export * from './data-layer';

// ── TF-IDF keyword extraction ──────────────────────────────────────────────
export * from './tfidf';

// ── Segment model (journal document structure) ─────────────────────────────
export * from './segmentModel';

// ── Schema (SQL DDL — same for both SQLite and PostgreSQL) ──────────────────
export * from './schema';

// ── HTTP cache (web-only; no-op on mobile and server) ───────────────────────
export * from './http-cache';

// ── Personal library document parsers & chunking pipeline (pure TS) ────────
export * from './epub-pdf-enhancements';
export * from './document-parsers';
export * from './corpus-pipeline';

// ── Shared offline-capable Patterns & Study Bookshelf concordance engine ────
export * from './patterns-engine';

// ── Reader v2 utilities (blocks, chapters, anchors, search, citations) ──────
export * from './reader-utils';

// ── Resonance Cloud Credits & packaged quality presets (pure TS) ───────────
export * from './cloud-credits';

// ── User-Owned Cloud Backup & Sync (types, deterministic merge, E2EE crypto) ──
export * from './backup-types';
export * from './backup-merge';
export * from './backup-crypto';
export * from './markdown-export';

// ── Online Echo Architecture v2 (DeepSeek F3 + Gemini Decision 2 Multimodal) ─
export * from './online-echo-router';

// ── Editor, rich-token, streak/heatmap, and Echo explain-why helpers ────────
export * from './editor-helpers';
export * from './text-utils';

