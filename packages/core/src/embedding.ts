/**
 * Pure embedding, reranker, and vector-math utilities — model catalog,
 * pinned Hugging Face + GitHub Releases offline-engine manifest, int8
 * vector quantization, RVEC binary codec, and Per-Library Z-Score Fusion.
 *
 * No platform dependencies.
 */

import type {
  CorpusPacksManifest,
  DownloadArtifactSpec,
  EmbeddingModelId,
  EmbeddingModelInfo,
  OfflineEngineManifest,
  RerankerModelId,
  RerankerModelInfo,
} from './types';

/** Locked shipping vector dimension (Voyage-4-Nano MRL @ 512d, bake-off v2). */
export const EMBEDDING_DIM = 512;

/** Legacy 384d dimension retained for migrating pre-v2 SQLite vectors. */
export const LEGACY_EMBEDDING_DIM = 384;

export const DEFAULT_LOCAL_EMBEDDING_MODEL: EmbeddingModelId = 'voyage-4-nano';
export const DEFAULT_RERANKER_MODEL: RerankerModelId = 'qwen3-reranker-0.6b';

/** Exact pinned Hugging Face commit SHAs verified against HF tree API. */
export const VOYAGE_4_NANO_HF_REPO = 'onnx-community/voyage-4-nano-ONNX';
export const VOYAGE_4_NANO_COMMIT_SHA = 'fb6f32cceb63b6eac92e1fdc08e00d03c41cdf5a';

export const QWEN3_RERANKER_HF_REPO = 'n24q02m/Qwen3-Reranker-0.6B-ONNX';
export const QWEN3_RERANKER_COMMIT_SHA = '342a8a54de23bba03eb8cce5f5bef503edf18315';

/** GitHub Releases URL for editable/updatable corpus packs manifest. */
export const CORPUS_PACKS_RELEASE_BASE =
  'https://github.com/michaelhmiv/resonance/releases/download/corpus-packs-latest';
export const CORPUS_PACKS_MANIFEST_URL = `${CORPUS_PACKS_RELEASE_BASE}/packs-manifest.json`;

/** Exact query & document prefixes matching bake-off v2 & pack build pipeline. */
export const VOYAGE_QUERY_PREFIX =
  'Represent the query for retrieving supporting documents: ';
export const VOYAGE_DOC_PREFIX =
  'Represent the document for retrieval: ';

/** Essence-over-keywords posture rubric for Qwen3-Reranker pointwise Yes/No scoring. */
export const QWEN3_RERANKER_INSTRUCTION =
  'Judge whether this Scripture or classic Christian passage genuinely speaks to the ' +
  "writer's underlying human situation, emotional posture, and spiritual direction — " +
  'including through metaphor, poetry, or shared lived experience. ' +
  "Answer yes ONLY when the passage's deeper meaning and posture meet the writer where " +
  'they actually are. Answer no if it merely shares surface keywords or nouns while ' +
  "missing the real emotional core or contradicting the writer's posture (such as a " +
  'bitter protest passage for someone seeking to forgive, or condemning doubt for ' +
  'someone honestly wrestling with faith).';

export const EMBEDDING_MODELS: readonly EmbeddingModelInfo[] = [
  {
    id: 'voyage-4-nano',
    label: 'Voyage-4-Nano (INT8 · 512d)',
    dim: 512,
    sizeMb: 411,
    license: 'Apache 2.0',
    tier: 'local',
    quantization: 'int8',
    huggingfaceRepo: VOYAGE_4_NANO_HF_REPO,
    commitSha: VOYAGE_4_NANO_COMMIT_SHA,
  },
  { id: 'gte-small', label: 'GTE-small (legacy)', dim: 384, sizeMb: 33, license: 'MIT', tier: 'cloud' },
  { id: 'bge-small-en', label: 'BGE-small-en-v1.5 (legacy)', dim: 384, sizeMb: 34, license: 'MIT', tier: 'local' },
  { id: 'all-minilm-l6', label: 'all-MiniLM-L6-v2 (legacy)', dim: 384, sizeMb: 23, license: 'Apache 2.0', tier: 'local' },
] as const;

export const RERANKER_MODELS: readonly RerankerModelInfo[] = [
  {
    id: 'qwen3-reranker-0.6b',
    label: 'Qwen3-Reranker-0.6B (INT8 Yes/No)',
    sizeMb: 583,
    license: 'Apache 2.0',
    quantization: 'int8',
    huggingfaceRepo: QWEN3_RERANKER_HF_REPO,
    commitSha: QWEN3_RERANKER_COMMIT_SHA,
  },
  {
    id: 'none',
    label: 'Disabled (retriever only)',
    sizeMb: 0,
    license: '—',
    quantization: 'none',
  },
] as const;

export const CLOUD_EMBEDDING_MODELS = EMBEDDING_MODELS.filter((m) => m.tier === 'cloud');
export const LOCAL_EMBEDDING_MODELS = EMBEDDING_MODELS.filter((m) => m.tier === 'local');

export function getModelInfo(id: EmbeddingModelId): EmbeddingModelInfo {
  return EMBEDDING_MODELS.find((m) => m.id === id) ?? EMBEDDING_MODELS[0];
}

export function getRerankerInfo(id: RerankerModelId): RerankerModelInfo {
  return RERANKER_MODELS.find((m) => m.id === id) ?? RERANKER_MODELS[0];
}

/**
 * Exact pinned model weight + tokenizer downloads (immutable HF commit SHAs +
 * verified SHA-256 digests). Total model weights: ~994 MB (411 + 583 MB).
 */
export const OFFLINE_MODEL_ARTIFACTS: readonly DownloadArtifactSpec[] = [
  {
    id: 'voyage-4-nano-onnx',
    group: 'embedder',
    label: 'Voyage-4-Nano ONNX graph',
    url: `https://huggingface.co/${VOYAGE_4_NANO_HF_REPO}/resolve/${VOYAGE_4_NANO_COMMIT_SHA}/onnx/model_quantized.onnx`,
    relativePath: 'models/voyage-4-nano/model_quantized.onnx',
    sizeBytes: 268_076,
    sha256: 'e2999ae63b575e34b7bef6a513f48c7f7701cebfb1bfffcb9db23ab0db324157',
  },
  {
    id: 'voyage-4-nano-data',
    group: 'embedder',
    label: 'Voyage-4-Nano INT8 weights',
    url: `https://huggingface.co/${VOYAGE_4_NANO_HF_REPO}/resolve/${VOYAGE_4_NANO_COMMIT_SHA}/onnx/model_quantized.onnx_data`,
    relativePath: 'models/voyage-4-nano/model_quantized.onnx_data',
    sizeBytes: 421_625_856,
    sha256: 'db94fc1655db1a1b55f67f7019ebbd803142f54e1bd83cfd1c2d6faadd6a648c',
  },
  {
    id: 'voyage-4-nano-tokenizer',
    group: 'embedder',
    label: 'Voyage-4-Nano tokenizer',
    url: `https://huggingface.co/${VOYAGE_4_NANO_HF_REPO}/resolve/${VOYAGE_4_NANO_COMMIT_SHA}/tokenizer.json`,
    relativePath: 'models/voyage-4-nano/tokenizer.json',
    sizeBytes: 9_116_486,
    sha256: 'c40c3736449ad0f4084a187dfe16f6850b2a2933dfe041394f850608b2890140',
  },
  {
    id: 'voyage-4-nano-tokenizer-config',
    group: 'embedder',
    label: 'Voyage-4-Nano tokenizer config',
    url: `https://huggingface.co/${VOYAGE_4_NANO_HF_REPO}/resolve/${VOYAGE_4_NANO_COMMIT_SHA}/tokenizer_config.json`,
    relativePath: 'models/voyage-4-nano/tokenizer_config.json',
    sizeBytes: 3_262,
    sha256: 'ca057610cc7151781181806adda7ac01a2b09c4d4756983a9e49d69252689522',
  },
  {
    id: 'qwen3-reranker-onnx',
    group: 'reranker',
    label: 'Qwen3-Reranker-0.6B INT8 Yes/No weights',
    url: `https://huggingface.co/${QWEN3_RERANKER_HF_REPO}/resolve/${QWEN3_RERANKER_COMMIT_SHA}/onnx/model_yesno_quantized.onnx`,
    relativePath: 'models/qwen3-reranker-0.6b/model_yesno_quantized.onnx',
    sizeBytes: 600_120_496,
    sha256: '2bc0a77812a15ff6ead003370f36149139ae2c1bb1faf779b00c00886cd919ef',
  },
  {
    id: 'qwen3-reranker-tokenizer',
    group: 'reranker',
    label: 'Qwen3-Reranker tokenizer',
    url: `https://huggingface.co/${QWEN3_RERANKER_HF_REPO}/resolve/${QWEN3_RERANKER_COMMIT_SHA}/tokenizer.json`,
    relativePath: 'models/qwen3-reranker-0.6b/tokenizer.json',
    sizeBytes: 11_422_818,
    sha256: '8579e1ca7cc5d82a9e0202eed555529996f4ffe7f563c2979a0290cf3db452d3',
  },
  {
    id: 'qwen3-reranker-tokenizer-config',
    group: 'reranker',
    label: 'Qwen3-Reranker tokenizer config',
    url: `https://huggingface.co/${QWEN3_RERANKER_HF_REPO}/resolve/${QWEN3_RERANKER_COMMIT_SHA}/tokenizer_config.json`,
    relativePath: 'models/qwen3-reranker-0.6b/tokenizer_config.json',
    sizeBytes: 349,
    sha256: 'bc3e7cb4dad833a185d4bfbb4880562dc9b0cb101c47b8985078122a122d553a',
  },
] as const;

/**
 * Fallback corpus packs catalog used when offline or before a remote
 * `packs-manifest.json` is fetched from GitHub Releases. Editing or replacing
 * assets on the `corpus-packs-latest` GitHub Release updates packs live without
 * shipping a new APK.
 */
export const FALLBACK_CORPUS_MANIFEST: CorpusPacksManifest = {
  schemaVersion: 2,
  releaseTag: 'corpus-packs-latest',
  updatedAt: '2026-11-24T00:00:00Z',
  modelId: 'voyage-4-nano',
  dim: 512,
  quantization: 'int8',
  packs: [
    {
      id: 'bible-web',
      label: 'World English Bible (512d vectors)',
      description: '6,220 Scripture passages pre-embedded with Voyage-4-Nano INT8.',
      version: '1.0.0',
      kind: 'bible',
      workCount: 66,
      passageCount: 6_220,
      dim: 512,
      quantization: 'int8',
      modelId: 'voyage-4-nano',
      passagesUrl: `${CORPUS_PACKS_RELEASE_BASE}/bible-web.passages.jsonl.gz`,
      passagesBytes: 1_258_291,
      passagesSha256: null,
      vectorsUrl: `${CORPUS_PACKS_RELEASE_BASE}/bible-web.vectors.rvec`,
      vectorsBytes: 3_209_568,
      vectorsSha256: null,
    },
  ],
  collections: [
    {
      id: 'church-fathers',
      label: 'The Church Fathers',
      era: '1st–8th c.',
      description: 'Augustine, Athanasius, Chrysostom, Basil, Ambrose, Gregory the Great, John Cassian, and the Desert Fathers.',
      workIds: [],
      passageCount: 0,
      totalBytes: 0,
    },
    {
      id: 'medieval-mystics',
      label: 'Medieval & Contemplative Voices',
      era: '12th–17th c.',
      description: 'Thomas à Kempis, John of the Cross, Teresa of Avila, Brother Lawrence, Bernard of Clairvaux, Fénelon, and Francis de Sales.',
      workIds: [],
      passageCount: 0,
      totalBytes: 0,
    },
    {
      id: 'reformation-puritans',
      label: 'Reformation & Devotional Classics',
      era: '16th–18th c.',
      description: 'Luther, Calvin, Bunyan, Richard Baxter, Jonathan Edwards, John Donne, Thomas Traherne, and William Law.',
      workIds: [],
      passageCount: 0,
      totalBytes: 0,
    },
    {
      id: 'modern-witnesses',
      label: 'Modern Witnesses',
      era: '19th–20th c.',
      description: 'G.K. Chesterton, George MacDonald, E.M. Bounds, and Samuel Rutherford.',
      workIds: [],
      passageCount: 0,
      totalBytes: 0,
    },
  ],
  works: [],
};

/** Locked shipping offline engine specification (bake-off v2 confirmed 512d). */
export const OFFLINE_ENGINE_MANIFEST: OfflineEngineManifest = {
  version: '2.0.0',
  embeddingModelId: 'voyage-4-nano',
  rerankerModelId: 'qwen3-reranker-0.6b',
  dim: EMBEDDING_DIM,
  fusionAlpha: 0.60,
  silenceThreshold: 0.06,
  perWorkCap: 2,
  modelArtifacts: OFFLINE_MODEL_ARTIFACTS,
  corpusManifestUrl: CORPUS_PACKS_MANIFEST_URL,
  fallbackCorpusManifest: FALLBACK_CORPUS_MANIFEST,
};

// ── Cosine similarity & L2 normalization ────────────────────────────────────

export function l2Normalize(vec: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) {
    norm += vec[i] * vec[i];
  }
  norm = Math.sqrt(norm);
  if (norm === 0) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

/**
 * Cosine similarity between two vectors. Works on Float32Array or number[].
 * If vectors are pre-normalized (unit length), this is just the dot product.
 */
export function cosineSimilarity(
  a: Float32Array | number[],
  b: Float32Array | number[]
): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

// ── Symmetric per-vector int8 quantization (0.9952 top-50 overlap) ──────────

export interface QuantizedInt8Vector {
  quantized: Int8Array;
  scale: number;
}

/**
 * Truncate to `targetDim` (MRL), L2-normalize, and symmetrically quantize
 * into `Int8Array` + single `float32` scale (`scale = max(|v|) / 127`).
 */
export function quantizeVectorInt8(
  vec: Float32Array,
  targetDim: number = EMBEDDING_DIM
): QuantizedInt8Vector {
  const dim = Math.min(vec.length, targetDim);
  const sliced = dim === vec.length ? vec : vec.subarray(0, dim);
  const unit = l2Normalize(sliced);

  let maxAbs = 0;
  for (let i = 0; i < dim; i++) {
    const a = Math.abs(unit[i]);
    if (a > maxAbs) maxAbs = a;
  }

  const scale = maxAbs > 0 ? maxAbs / 127 : 1;
  const quantized = new Int8Array(dim);
  if (maxAbs > 0) {
    const inv = 127 / maxAbs;
    for (let i = 0; i < dim; i++) {
      const q = Math.round(unit[i] * inv);
      quantized[i] = q > 127 ? 127 : q < -127 ? -127 : q;
    }
  }
  return { quantized, scale };
}

/** Reconstruct a Float32Array from an int8 vector + scale. */
export function dequantizeVectorInt8(
  quantized: Int8Array,
  scale: number
): Float32Array {
  const out = new Float32Array(quantized.length);
  for (let i = 0; i < quantized.length; i++) {
    out[i] = quantized[i] * scale;
  }
  return out;
}

/**
 * Fast inner product between an L2-normalized Float32 query vector and a
 * contiguous int8 matrix row at `offset = rowIndex * dim`.
 */
export function dotProductFloat32Int8(
  query: Float32Array,
  matrix: Int8Array,
  offset: number,
  scale: number,
  dim: number = EMBEDDING_DIM
): number {
  let acc = 0;
  const len = Math.min(query.length, dim);
  for (let i = 0; i < len; i++) {
    acc += query[i] * matrix[offset + i];
  }
  return acc * scale;
}

// ── RVEC v1 binary codec (compact on-device int8 vector packs) ──────────────
//
// Layout (little-endian):
//   [0..3]   Magic bytes: "RVEC" (0x52, 0x56, 0x45, 0x43)
//   [4]      Version: 1
//   [5]      Quantization: 1 = symmetric per-vector int8
//   [6..7]   Dim (uint16, e.g. 512)
//   [8..11]  Count N (uint32)
//   [12..15] Reserved (uint32 = 0)
//   [16 .. 16 + 4*N)                  Float32Array scales (N floats)
//   [16 + 4*N .. 16 + 4*N + N*dim)    Int8Array vectors (N * dim signed bytes)

export const RVEC_HEADER_BYTES = 16;

export interface RvecData {
  version: number;
  quantization: number;
  dim: number;
  count: number;
  scales: Float32Array;
  vectors: Int8Array;
}

export function encodeRvec(
  vectors: Int8Array,
  scales: Float32Array,
  dim: number = EMBEDDING_DIM
): Uint8Array {
  const count = scales.length;
  if (vectors.length !== count * dim) {
    throw new Error(`encodeRvec shape mismatch: expected ${count * dim} bytes, got ${vectors.length}`);
  }
  const totalBytes = RVEC_HEADER_BYTES + count * 4 + count * dim;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  out[0] = 0x52; // R
  out[1] = 0x56; // V
  out[2] = 0x45; // E
  out[3] = 0x43; // C
  view.setUint8(4, 1); // version 1
  view.setUint8(5, 1); // symmetric per-vector int8
  view.setUint16(6, dim, true);
  view.setUint32(8, count, true);
  view.setUint32(12, 0, true);

  for (let i = 0; i < count; i++) {
    view.setFloat32(RVEC_HEADER_BYTES + i * 4, scales[i], true);
  }
  const vecStart = RVEC_HEADER_BYTES + count * 4;
  out.set(new Uint8Array(vectors.buffer, vectors.byteOffset, vectors.byteLength), vecStart);
  return out;
}

export function parseRvec(bytes: Uint8Array | ArrayBuffer): RvecData {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < RVEC_HEADER_BYTES) {
    throw new Error('Invalid RVEC file: truncated header');
  }
  if (u8[0] !== 0x52 || u8[1] !== 0x56 || u8[2] !== 0x45 || u8[3] !== 0x43) {
    throw new Error('Invalid RVEC file: bad magic');
  }
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const version = view.getUint8(4);
  const quantization = view.getUint8(5);
  const dim = view.getUint16(6, true);
  const count = view.getUint32(8, true);

  const scalesOffset = RVEC_HEADER_BYTES;
  const vectorsOffset = scalesOffset + count * 4;
  const expectedBytes = vectorsOffset + count * dim;
  if (u8.byteLength < expectedBytes) {
    throw new Error(`Invalid RVEC file: expected ${expectedBytes} bytes, got ${u8.byteLength}`);
  }

  const scales = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    scales[i] = view.getFloat32(scalesOffset + i * 4, true);
  }
  const vectors = new Int8Array(u8.buffer, u8.byteOffset + vectorsOffset, count * dim);
  return { version, quantization, dim, count, scales, vectors };
}

// ── Per-Library Z-Score Fusion + Calibrated Silence (bake-off v2) ───────────

export interface FusionCandidate {
  id: string;
  workId: string;
  library: 'scripture' | 'witness' | 'personal';
  /**
   * Optional Bible book key (e.g. "psalms", "matthew"). For Scripture
   * candidates this IS the diversity work: the per-work cap applies per
   * Bible book (Addendum A — each Bible book is its own work).
   */
  bibleBook?: string | null;
  /** Raw retriever cosine score. */
  denseScore: number;
  /** Reranker P(yes) in [0, 1], or null when reranker is unavailable. */
  rerankProb: number | null;
  /** Optional raw reranker logit (yes - no). */
  rerankLogit?: number | null;
}

export interface FusedCandidate extends FusionCandidate {
  zDense: number;
  zRerank: number;
  fusedScore: number;
}

export interface PerLibraryFusionOptions {
  /** Weight on z_lib(dense) vs z_global(reranker). Locked at 0.60 for local 512d. */
  alpha?: number;
  /** Calibrated silence threshold on max P(yes). Locked at 0.06. */
  silenceThreshold?: number;
  /**
   * Max passages surfaced from any single work. Locked at 2. For Scripture,
   * each Bible book counts as its own work (counted via `bibleBook`), so the
   * cap is 2 per Bible book with no total-Scripture ceiling.
   */
  perWorkCap?: number;
  /** Max total passages returned. */
  topK?: number;
}

/**
 * Extract a normalized Bible book key from a source label or bookId
 * (e.g. `"Psalms 42:1 (WEB)"` or `"WEB_Psalms"` → `"psalms"`).
 */
export function extractBibleBookKey(sourceOrBookId: string | null | undefined): string | null {
  if (!sourceOrBookId) return null;
  const cleaned = sourceOrBookId
    .replace(/^[A-Za-z]+_/, '')
    .replace(/_/g, ' ')
    .replace(/\s*\([A-Z]+\)\s*$/, '')
    .trim();
  const match = cleaned.match(/^((?:[123]\s+)?[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)(?:\s+\d|$)/i);
  const book = (match ? match[1] : cleaned).trim().toLowerCase();
  if (!book) return null;
  if (book === 'psalm') return 'psalms';
  if (book === 'song of songs') return 'song of solomon';
  return book;
}

/**
 * Diversity-cap counting key (Addendum A): a Scripture item's diversity
 * work is its Bible book (`bible:<book>`); every other item counts against
 * its workId. Scripture whose book could not be identified falls back to
 * its workId — capped, never uncapped. `perLibraryZScoreFuse` applies this
 * same rule inline; selection paths that do not pass through the fuse
 * (e.g. the ID-only librarian card builder in resonanceService) use this
 * helper so both paths enforce the identical per-book cap.
 */
export function diversityWorkKey(
  library: 'scripture' | 'witness' | 'personal',
  workId: string,
  bibleBook?: string | null
): string {
  return library === 'scripture' && bibleBook ? `bible:${bibleBook}` : workId;
}

/**
 * Local multi-facet sentence/window decomposition for journal & passage queries.
 *
 * Benchmark `S1_2a` (50 golden entries, 100% offline Voyage-4-Nano 512d):
 * blending `0.65 * fullSim + 0.35 * maxFacetSim` raised AnyEcho@5 by +37.5%
 * (8/50 → 11/50), cut max hubness in half (6× → 3×), and eliminated hard
 * negatives without any cloud call or corpus change.
 *
 * Index 0 is ALWAYS the full normalized text; subsequent entries are distinct
 * sentences and adjacent 2-sentence windows (capped at `maxFacets`).
 */
export function splitJournalQueryFacets(text: string, maxFacets = 5): string[] {
  const raw = text.replace(/\s+/g, ' ').trim();
  if (!raw) return [];

  const sentences = raw
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 18);

  if (sentences.length <= 1) return [raw];

  const out: string[] = [raw];
  const seen = new Set<string>([raw]);

  // Prioritize individual sentences so a single piercing line isn't diluted
  // by surrounding mundane context.
  for (const s of sentences) {
    if (out.length >= maxFacets) break;
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }

  // Fill any remaining budget with adjacent 2-sentence windows for paired ideas.
  for (let i = 0; i < sentences.length - 1 && out.length < maxFacets; i++) {
    const pair = `${sentences[i]} ${sentences[i + 1]}`;
    if (!seen.has(pair)) {
      seen.add(pair);
      out.push(pair);
    }
  }

  return out;
}

function zScores(values: number[]): number[] {
  if (values.length === 0) return [];
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / values.length;
  let varSum = 0;
  for (const v of values) {
    const d = v - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / values.length);
  if (std < 1e-8) return values.map(() => 0);
  return values.map((v) => (v - mean) / std);
}

/**
 * Exact TypeScript implementation of `scripts/bakeoff/fuse_perlib.py`.
 *
 * Normalizes dense cosine similarity WITHIN each library separately (removing
 * Scripture-vs-prose length/register bias), normalizes reranker logits
 * GLOBALLY across the entire pool (so a weak library cannot artificially inflate
 * its own z-scores), fuses via:
 *   `fused = α * z_lib(dense) + (1 - α) * z_global(rerank)`,
 * applies Calibrated Silence when `max(rerankProb) < silenceThreshold`, and
 * enforces `perWorkCap` (default 2) per work — for Scripture, per Bible book
 * (Addendum A, Michael 2026-12-10: each Bible book is its own work, so up to
 * `perWorkCap` passages may surface from EACH book and there is no
 * total-Scripture ceiling).
 */
export function perLibraryZScoreFuse(
  candidates: FusionCandidate[],
  options: PerLibraryFusionOptions = {}
): { silent: boolean; maxRerankProb: number | null; results: FusedCandidate[] } {
  const alpha = options.alpha ?? OFFLINE_ENGINE_MANIFEST.fusionAlpha;
  const silenceThreshold =
    options.silenceThreshold ?? OFFLINE_ENGINE_MANIFEST.silenceThreshold;
  const perWorkCap = options.perWorkCap ?? OFFLINE_ENGINE_MANIFEST.perWorkCap;
  const topK = options.topK ?? 5;

  if (candidates.length === 0) {
    return { silent: true, maxRerankProb: null, results: [] };
  }

  const rerankedProbs = candidates
    .map((c) => c.rerankProb)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
  const hasReranker = rerankedProbs.length > 0;
  const maxRerankProb = hasReranker ? Math.max(...rerankedProbs) : null;

  // Calibrated Silence: when the reranker sees no genuine echo, stay quiet.
  if (hasReranker && maxRerankProb !== null && maxRerankProb < silenceThreshold) {
    return { silent: true, maxRerankProb, results: [] };
  }

  // 1. Global z-score of reranker logits across ALL candidates (prevents a weak
  //    library from getting inflated positive z-scores against a stronger library).
  const globalRerankSignals = candidates.map((c) =>
    typeof c.rerankLogit === 'number' && Number.isFinite(c.rerankLogit)
      ? c.rerankLogit
      : c.rerankProb ?? 0
  );
  const globalZRerank = hasReranker
    ? zScores(globalRerankSignals)
    : candidates.map(() => 0);

  // 2. Per-library z-score of dense cosine similarity (removes length/register bias).
  const bucketIndices = new Map<string, number[]>();
  for (let i = 0; i < candidates.length; i++) {
    const bucket = candidates[i].library === 'scripture' ? 'scripture' : 'non_scripture';
    const list = bucketIndices.get(bucket) ?? [];
    list.push(i);
    bucketIndices.set(bucket, list);
  }

  const zDenseByIdx = new Array<number>(candidates.length).fill(0);
  for (const idxs of bucketIndices.values()) {
    const zArr = zScores(idxs.map((idx) => candidates[idx].denseScore));
    for (let k = 0; k < idxs.length; k++) {
      zDenseByIdx[idxs[k]] = zArr[k];
    }
  }

  const fusedAll: FusedCandidate[] = candidates.map((c, idx) => {
    const zDense = zDenseByIdx[idx];
    const zRerank = globalZRerank[idx];
    const fusedScore = hasReranker
      ? alpha * zDense + (1 - alpha) * zRerank
      : zDense;
    return {
      ...c,
      zDense,
      zRerank,
      fusedScore,
    };
  });

  fusedAll.sort((a, b) => b.fusedScore - a.fusedScore);

  const selected: FusedCandidate[] = [];
  const workCounts = new Map<string, number>();

  for (const item of fusedAll) {
    // Addendum A: a Scripture candidate's diversity work is its Bible book
    // (all Scripture shares the single workId 'web', which used to cap the
    // whole Bible at perWorkCap passages). Scripture whose book could not
    // be identified falls back to counting against its workId.
    const workKey =
      item.library === 'scripture' && item.bibleBook
        ? `bible:${item.bibleBook}`
        : item.workId;
    const count = workCounts.get(workKey) ?? 0;
    if (count >= perWorkCap) continue;

    workCounts.set(workKey, count + 1);
    selected.push(item);
    if (selected.length >= topK) break;
  }

  return { silent: selected.length === 0, maxRerankProb, results: selected };
}

// ── Float32 blob helpers (backward compatible with journal_segment_vectors) ─

/** Serialize a Float32Array into a BLOB for storage. */
export function vectorToBlob(vec: Float32Array): ArrayBuffer {
  return vec.buffer.slice(vec.byteOffset, vec.byteOffset + vec.byteLength) as ArrayBuffer;
}

/** Deserialize a BLOB back into a Float32Array. */
export function blobToVector(blob: Uint8Array | ArrayBuffer): Float32Array {
  const buf =
    blob instanceof ArrayBuffer
      ? blob
      : blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength);
  return new Float32Array(buf);
}

/**
 * Decode a stored SQLite embedding row (`journal_segment_vectors`, `passage_vectors`,
 * `highlight_vectors`) that may hold either compact INT8 (`vector_int8` + `scale` + `dim`)
 * or legacy Float32 (`vector_blob`). Returns `null` if invalid or truncated.
 */
export function decodeStoredVector(row: {
  dim?: number | null;
  scale?: number | null;
  vector_int8?: Uint8Array | ArrayBuffer | null;
  vector_blob?: Uint8Array | ArrayBuffer | null;
}): Float32Array | null {
  if (
    row.vector_int8 != null &&
    row.scale != null &&
    Number.isFinite(row.scale) &&
    row.dim != null &&
    row.dim > 0
  ) {
    const raw =
      row.vector_int8 instanceof Uint8Array
        ? row.vector_int8
        : new Uint8Array(row.vector_int8);
    if (raw.byteLength >= row.dim) {
      const signed = new Int8Array(raw.buffer, raw.byteOffset, row.dim);
      return dequantizeVectorInt8(signed, row.scale);
    }
  }
  if (row.vector_blob != null) {
    const byteLen =
      row.vector_blob instanceof ArrayBuffer
        ? row.vector_blob.byteLength
        : row.vector_blob.byteLength;
    if (byteLen >= 4 && byteLen % 4 === 0) {
      const vec = blobToVector(row.vector_blob);
      if (vec.length > 0) return vec;
    }
  }
  return null;
}

// ── OpenRouter defaults & Vector-Space compatibility helpers ────────────────

export const DEFAULT_OPENROUTER_EMBEDDING_MODEL = 'google/gemini-embedding-2';
export const DEFAULT_OPENROUTER_RERANKER_MODEL = 'qwen/qwen3-reranker-8b';
export const DEFAULT_OPENROUTER_CANONICAL_RECALL_MODEL = '~deepseek/deepseek-flash-latest';
export const DEFAULT_OPENROUTER_ESSENCE_MODEL = 'google/gemini-2.5-flash-lite';
export const DEFAULT_OPENROUTER_LIBRARIAN_MODEL = '~deepseek/deepseek-flash-latest';
export const DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL = 'openai/whisper-large-v3-turbo';
export const DEFAULT_OPENROUTER_VISION_MODEL = 'google/gemini-2.5-flash-lite';

/**
 * Per-model request tuning for fast, structured JSON responses (Canonical Recall &
 * ID-only Librarian). Benchmarked on 50 golden entries × 102,167 passages:
 *   - DeepSeek Flash Latest (`reasoning: { enabled: false }`): 43/50 AnyEcho@5, 1.68s, $0.00022/entry
 *   - Meta Muse Ember (`reasoning: { effort: 'low' }`, 2000 max_tokens): 41/50 AnyEcho@5, 3.15s, $0.00052/entry
 *   - Gemini 2.5 Flash (default JSON): 38/50 AnyEcho@5, 1.78s, $0.00111/entry
 */
export function getCanonicalModelRequestTuning(modelId: string): {
  maxTokens: number;
  reasoning?: Record<string, unknown>;
} {
  const norm = modelId.trim().toLowerCase();
  if (norm.includes('deepseek') && norm.includes('flash')) {
    return { maxTokens: 900, reasoning: { enabled: false } };
  }
  if (norm.includes('muse-ember')) {
    return { maxTokens: 2000, reasoning: { effort: 'low' } };
  }
  return { maxTokens: 900 };
}

/** Maximum video clip size (15 MB) for direct OpenRouter video_url upload before keyframe fallback. */
export const OPENROUTER_DIRECT_VIDEO_MAX_BYTES = 15 * 1024 * 1024;

/**
 * All models in the Voyage-4 family produce compatible embeddings in one shared
 * 512d vector space — zero re-embedding needed against shipped `.rvec` packs or
 * on-device `voyage-4-nano` fallback.
 */
export const VOYAGE4_SHARED_SPACE_MODELS = [
  'voyage-4-nano',
  'mongodb/voyage-4-nano',
  'mongodb/voyage-4-lite',
  'mongodb/voyage-4',
  'mongodb/voyage-4-large',
  'voyageai/voyage-4-lite',
  'voyageai/voyage-4',
  'voyageai/voyage-4-large',
] as const;

export function isVoyage4SharedSpace(modelId: string | null | undefined): boolean {
  if (!modelId) return true;
  const norm = modelId.trim().toLowerCase();
  if (norm === 'voyage-4-nano') return true;
  return (
    norm.endsWith('/voyage-4-nano') ||
    norm.endsWith('/voyage-4-lite') ||
    norm.endsWith('/voyage-4') ||
    norm.endsWith('/voyage-4-large')
  );
}

/**
 * Canonical vector-space identifier. Any two models with the same spaceId
 * can be compared directly via cosine similarity without re-embedding.
 */
export function getVectorSpaceId(modelId: string | null | undefined): string {
  if (!modelId || isVoyage4SharedSpace(modelId)) return 'voyage-4:512';
  return modelId.trim().toLowerCase();
}

/** Whether an OpenRouter embedding model supports `input_type: 'document' | 'query'`. */
export function modelSupportsInputType(modelId: string): boolean {
  const norm = modelId.toLowerCase();
  return (
    norm.includes('voyage') ||
    norm.includes('cohere/') ||
    norm.includes('perplexity/pplx-embed')
  );
}

/** Whether an OpenRouter embedding model supports contextual nested `string[][]` batches. */
export function modelSupportsContextualEmbeddings(modelId: string): boolean {
  const norm = modelId.toLowerCase();
  return norm.includes('pplx-embed-v2-context') || norm.includes('voyage-context');
}

/** Whether an OpenRouter embedding model supports native `image_url` multimodal embeddings. */
export function modelSupportsMultimodalEmbeddings(modelId: string): boolean {
  const norm = modelId.toLowerCase();
  return (
    norm.includes('gemini-embedding-2') ||
    norm.includes('cohere/embed-5') ||
    norm.includes('cohere/embed-v4') ||
    norm.includes('pplx-embed-v2') ||
    norm.includes('voyage-multimodal') ||
    norm.includes('titan-embed-image') ||
    norm.includes('nemotron-3.5-embed')
  );
}

/** Whether an OpenRouter embedding model accepts Matryoshka `dimensions` downscaling. */
export function getPreferredOpenRouterEmbedDim(modelId: string): number | undefined {
  if (isVoyage4SharedSpace(modelId)) return EMBEDDING_DIM; // 512d matches shipped .rvec packs
  const norm = modelId.toLowerCase();
  if (
    norm.includes('openai/text-embedding-3') ||
    norm.includes('gemini-embedding') ||
    norm.includes('qwen3-embedding') ||
    norm.includes('cohere/embed-5') ||
    norm.includes('voyage')
  ) {
    return 1024;
  }
  return undefined;
}

/** Whether an OpenRouter vision model accepts native `video_url` inputs. */
export function modelSupportsDirectVideoInput(modelId: string): boolean {
  const norm = modelId.toLowerCase();
  return (
    norm.includes('google/gemini') ||
    norm.includes('qwen/qwen2.5-vl') ||
    norm.includes('qwen/qwen3-vl') ||
    norm.includes('qwen/qwen-vl')
  );
}

/** Estimate OpenRouter USD cost from token count and per-1M price. */
export function estimateTokenCostUsd(tokens: number, pricePerMillion: number): number {
  if (!Number.isFinite(tokens) || !Number.isFinite(pricePerMillion) || tokens <= 0 || pricePerMillion <= 0) {
    return 0;
  }
  return (tokens / 1_000_000) * pricePerMillion;
}

