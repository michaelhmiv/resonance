/**
 * Embedding service — on-device text → 512d vector via ONNX Runtime.
 *
 * Locked shipping model (bake-off v2): `Voyage-4-Nano` INT8 ONNX
 * (`onnx-community/voyage-4-nano-ONNX`), mean-pooled, MRL-sliced to 512d,
 * L2-normalized, and quantized to symmetric per-vector `int8` for storage.
 *
 * All embedding stays on the device. Nothing is sent to a server.
 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  EMBEDDING_MODELS,
  VOYAGE_DOC_PREFIX,
  VOYAGE_QUERY_PREFIX,
  blobToVector,
  cosineSimilarity,
  decodeStoredVector,
  encodeBpeText,
  getModelInfo,
  getVectorSpaceId,
  isVoyage4SharedSpace,
  l2Normalize,
  modelSupportsContextualEmbeddings,
  modelSupportsMultimodalEmbeddings,
  parseHuggingFaceTokenizer,
  quantizeVectorInt8,
  vectorToBlob,
  type EmbeddingModelId,
  type EmbeddingModelInfo,
  type HuggingFaceTokenizerJson,
  type LoadedBpeTokenizer,
} from '@resonance/core';
import {
  getEmbedderModelPaths,
  useOfflineEngineStore,
} from '../packages/offlineEngineManager';
import {
  getActiveEmbeddingModelId,
  isOpenRouterEnabledForFeature,
} from '../openrouter/openrouterStore';
import {
  embedMultimodalViaOpenRouter,
  embedTextsViaOpenRouter,
} from '../openrouter/openrouterClient';

export {
  EMBEDDING_DIM,
  EMBEDDING_MODELS,
  getModelInfo,
  cosineSimilarity,
  decodeStoredVector,
  vectorToBlob,
  blobToVector,
  quantizeVectorInt8,
  type EmbeddingModelId,
  type EmbeddingModelInfo,
};

// ── Exact Hugging Face ByteLevel BPE tokenizer loader ───────────────────────

let tokenizer: LoadedBpeTokenizer | null = null;
let lastEmbeddingError: string | null = null;

export function getLastEmbeddingError(): string | null {
  return lastEmbeddingError;
}

async function loadTokenizerFromJson(
  path: string,
  maxLen = 512
): Promise<LoadedBpeTokenizer | null> {
  try {
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) {
      lastEmbeddingError = 'Tokenizer file is missing.';
      return null;
    }
    const raw = await FileSystem.readAsStringAsync(path);
    const parsed = JSON.parse(raw) as HuggingFaceTokenizerJson;
    const loaded = parseHuggingFaceTokenizer(parsed, maxLen);
    if (!loaded) {
      lastEmbeddingError = 'Tokenizer vocabulary is empty.';
      return null;
    }
    return loaded;
  } catch (err) {
    lastEmbeddingError = `Failed to load tokenizer: ${err instanceof Error ? err.message : String(err)}`;
    console.warn('[embeddingService] loadTokenizerFromJson failed:', err);
    return null;
  }
}

/**
 * Exact ByteLevel BPE encoder matching Hugging Face `AutoTokenizer`
 * (preserves merges, punctuation, contractions, newlines, and UTF-8 bytes).
 */
export function encodeWithTokenizer(
  tok: LoadedBpeTokenizer,
  text: string,
  maxLen = tok.maxLen
): { inputIds: number[]; attentionMask: number[] } {
  return encodeBpeText(tok, text, maxLen);
}

// ── Session management ──────────────────────────────────────────────────────

let session: unknown | null = null;
let activeModelId: EmbeddingModelId | null = null;
let initInFlight: Promise<boolean> | null = null;

export function getActiveEmbeddingModel(): EmbeddingModelId | null {
  return activeModelId;
}

export function isEmbeddingReady(): boolean {
  return session !== null && activeModelId !== null && tokenizer !== null;
}

export async function disposeEmbeddingModel(): Promise<void> {
  if (session !== null) {
    try {
      const s = session as { release?: () => void; dispose?: () => void; close?: () => void };
      s.release?.();
      s.dispose?.();
      s.close?.();
    } catch {
      // ignore
    }
  }
  session = null;
  activeModelId = null;
  tokenizer = null;
}

/**
 * Initialize the ONNX session for the active local embedding model
 * (`voyage-4-nano` INT8 downloaded via `offlineEngineManager`).
 *
 * Coalesces concurrent calls and stores any diagnostic failure in
 * `getLastEmbeddingError()` so callers can surface honest UI feedback.
 */
export async function initEmbeddingModel(
  modelId: EmbeddingModelId = DEFAULT_LOCAL_EMBEDDING_MODEL
): Promise<boolean> {
  if (session !== null && activeModelId === modelId && tokenizer !== null) {
    lastEmbeddingError = null;
    return true;
  }

  if (initInFlight) {
    return initInFlight;
  }

  initInFlight = (async () => {
    lastEmbeddingError = null;
    await disposeEmbeddingModel();

    if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
      lastEmbeddingError = 'On-device ONNX embedding is only available on Android and iOS.';
      return false;
    }

    try {
      const paths = getEmbedderModelPaths();
      const [onnxInfo, dataInfo, tokInfo] = await Promise.all([
        FileSystem.getInfoAsync(paths.onnxPath),
        FileSystem.getInfoAsync(paths.dataPath),
        FileSystem.getInfoAsync(paths.tokenizerPath),
      ]);

      const onnxSize = (onnxInfo as { size?: number }).size ?? 0;
      const dataSize = (dataInfo as { size?: number }).size ?? 0;
      const tokSize = (tokInfo as { size?: number }).size ?? 0;

      if (
        !onnxInfo.exists ||
        !dataInfo.exists ||
        !tokInfo.exists ||
        onnxSize <= 0 ||
        dataSize <= 0 ||
        tokSize <= 0
      ) {
        lastEmbeddingError =
          'Offline Engine model files are not downloaded yet. Download the core engine in Settings.';
        return false;
      }

      const loadedTok = await loadTokenizerFromJson(paths.tokenizerPath, 512);
      if (!loadedTok) {
        return false;
      }

      const ort = await import('onnxruntime-react-native');
      if (!ort || typeof ort.InferenceSession?.create !== 'function') {
        lastEmbeddingError =
          'ONNX Runtime native module is unavailable in this build. Please reinstall the latest preview APK.';
        console.warn('[embeddingService] onnxruntime-react-native InferenceSession.create missing');
        return false;
      }

      const cleanPath = paths.onnxPath.replace(/^file:\/\//, '');
      session = await ort.InferenceSession.create(cleanPath, {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all',
      });
      tokenizer = loadedTok;
      activeModelId = modelId;
      lastEmbeddingError = null;
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastEmbeddingError = `Could not initialize on-device embedder: ${msg}`;
      console.warn('[embeddingService] initEmbeddingModel failed:', err);
      await disposeEmbeddingModel();
      return false;
    } finally {
      initInFlight = null;
    }
  })();

  return initInFlight;
}

/**
 * Ensures an embedding backend is ready for the given scope:
 *   - If OpenRouter embeddings are enabled for this scope, returns `true`
 *     immediately (no local 411 MB model download required!).
 *   - Otherwise lazily initializes on-device Voyage-4-Nano ONNX.
 */
export async function ensureEmbeddingReady(
  scope: 'books' | 'journal' | 'general' = 'general'
): Promise<boolean> {
  if (isOpenRouterEnabledForFeature('embeddings', scope)) {
    lastEmbeddingError = null;
    return true;
  }
  if (isEmbeddingReady()) return true;
  return initEmbeddingModel(DEFAULT_LOCAL_EMBEDDING_MODEL);
}

// ── Embed text (Voyage-4-Nano INT8 → 512d MRL → L2 normalize) ──────────────

async function embedRawText(text: string): Promise<Float32Array | null> {
  if (!session || !activeModelId || !tokenizer) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  try {
    const { inputIds, attentionMask } = encodeWithTokenizer(tokenizer, trimmed, 512);
    if (inputIds.length === 0) return null;

    const ort = await import('onnxruntime-react-native');
    const inputTensor = new ort.Tensor(
      'int64',
      BigInt64Array.from(inputIds.map(BigInt)),
      [1, inputIds.length]
    );
    const maskTensor = new ort.Tensor(
      'int64',
      BigInt64Array.from(attentionMask.map(BigInt)),
      [1, attentionMask.length]
    );

    const sess = session as {
      inputNames: readonly string[];
      outputNames: readonly string[];
      run: (
        feeds: Record<string, unknown>,
        fetches?: readonly string[]
      ) => Promise<Record<string, { data: Float32Array; dims: readonly number[] }>>;
    };

    const feeds: Record<string, unknown> = {};
    for (const name of sess.inputNames) {
      if (name.includes('attention_mask')) {
        feeds[name] = maskTensor;
      } else if (name.includes('position_ids')) {
        const posIds = BigInt64Array.from(inputIds.map((_, i) => BigInt(i)));
        feeds[name] = new ort.Tensor('int64', posIds, [1, inputIds.length]);
      } else if (name.includes('token_type_ids')) {
        const typeIds = new BigInt64Array(inputIds.length);
        feeds[name] = new ort.Tensor('int64', typeIds, [1, inputIds.length]);
      } else {
        feeds[name] = inputTensor;
      }
    }

    // Prefer pooled 2D output (`sentence_embedding` or `pooler_output`) to match
    // build_packs.py and avoid copying a large 3D `last_hidden_state` across JSI.
    const outName =
      sess.outputNames.find((n) => n.includes('sentence_embedding')) ??
      sess.outputNames.find((n) => n === 'pooler_output' || n.includes('pooler_output')) ??
      sess.outputNames[0];

    const results = await sess.run(feeds, outName ? [outName] : undefined);
    const outputTensor = outName ? results[outName] : undefined;
    if (!outputTensor) {
      lastEmbeddingError = 'Embedder returned no output tensor.';
      return null;
    }

    const dims = outputTensor.dims;
    let pooled: Float32Array;

    if (dims.length === 2) {
      // Already pooled [1, hidden_dim] -> MRL slice to 512d
      const hiddenDim = dims[1];
      const outDim = Math.min(hiddenDim, EMBEDDING_DIM);
      pooled = new Float32Array(outDim);
      for (let d = 0; d < outDim; d++) {
        pooled[d] = outputTensor.data[d];
      }
    } else {
      // Token-level [1, seq_len, hidden_dim] -> masked mean pool + MRL slice to 512d
      const seqLen = dims[1];
      const hiddenDim = dims[2] ?? EMBEDDING_DIM;
      const outDim = Math.min(hiddenDim, EMBEDDING_DIM);
      pooled = new Float32Array(outDim);
      let count = 0;
      for (let t = 0; t < seqLen; t++) {
        if (attentionMask[t] === 1) {
          const base = t * hiddenDim;
          for (let d = 0; d < outDim; d++) {
            pooled[d] += outputTensor.data[base + d];
          }
          count++;
        }
      }
      if (count === 0) return null;
      for (let d = 0; d < outDim; d++) {
        pooled[d] /= count;
      }
    }

    return l2Normalize(pooled);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    lastEmbeddingError = `Embedding inference failed: ${msg}`;
    console.warn('[embeddingService] embedRawText failed:', err);
    return null;
  }
}

/** Whether the on-device Voyage-4-Nano ONNX embedder is loaded or downloaded locally. */
export function isLocalEmbedderAvailable(): boolean {
  if (isEmbeddingReady()) return true;
  const offline = useOfflineEngineStore.getState();
  return offline.phase === 'ready' || offline.groups.embedder.ready;
}

/**
 * Compute a local 512d Voyage-4-Nano embedding strictly on-device without
 * calling OpenRouter. Returns null cleanly if the local ONNX embedder is not
 * installed on this device. Used for automatic offline fallback & dual-space
 * background mirroring.
 */
export async function embedTextLocalOnly(
  text: string,
  kind: 'query' | 'document' = 'query'
): Promise<Float32Array | null> {
  const cleaned = text.trim();
  if (!cleaned) return null;
  if (!isLocalEmbedderAvailable()) return null;
  if (!isEmbeddingReady()) {
    const ok = await initEmbeddingModel(DEFAULT_LOCAL_EMBEDDING_MODEL);
    if (!ok) return null;
  }
  const prefix = kind === 'query' ? VOYAGE_QUERY_PREFIX : VOYAGE_DOC_PREFIX;
  return embedRawText(`${prefix}${cleaned}`);
}

/** Batch-embed query texts strictly on-device via local Voyage-4-Nano. */
export async function embedQueriesBatchLocalOnly(
  texts: string[]
): Promise<Array<Float32Array | null>> {
  const cleaned = texts.map((t) => t.trim());
  if (cleaned.length === 0) return [];
  if (!isLocalEmbedderAvailable()) return cleaned.map(() => null);
  if (!isEmbeddingReady()) {
    const ok = await initEmbeddingModel(DEFAULT_LOCAL_EMBEDDING_MODEL);
    if (!ok) return cleaned.map(() => null);
  }
  const out: Array<Float32Array | null> = [];
  for (const item of cleaned) {
    out.push(item.length > 0 ? await embedRawText(`${VOYAGE_QUERY_PREFIX}${item}`) : null);
  }
  return out;
}

export interface QueryEmbedResult {
  vector: Float32Array | null;
  modelId: string;
  spaceId: string;
  usedLocalFallback: boolean;
}

export interface BatchQueryEmbedResult {
  vectors: Array<Float32Array | null>;
  modelId: string;
  spaceId: string;
  usedLocalFallback: boolean;
}

export interface PassageEmbedResult {
  vector: Float32Array | null;
  modelId: string;
  spaceId: string;
  usedLocalFallback: boolean;
}

/**
 * Space-aware query embedding with automatic dual-space offline redundancy:
 *   - Uses the active OpenRouter model (e.g. `google/gemini-embedding-2` 1024d)
 *     when online and enabled.
 *   - If OpenRouter fails (offline, network error, credits exhausted, 5xx) AND
 *     on-device Voyage-4-Nano is installed, automatically drops into the local
 *     512d `voyage-4:512` space and returns `usedLocalFallback: true` with the
 *     exact `modelId` / `spaceId` so callers query matching local matrices.
 */
export async function embedQueryWithSpace(
  text: string,
  scope: 'journal' | 'general' = 'journal'
): Promise<QueryEmbedResult> {
  const cleaned = text.trim();
  const activeModel = getActiveEmbeddingModelId(scope === 'journal' ? 'journal' : 'search');
  if (!cleaned) {
    return {
      vector: null,
      modelId: activeModel,
      spaceId: getVectorSpaceId(activeModel),
      usedLocalFallback: false,
    };
  }

  if (isOpenRouterEnabledForFeature('embeddings', scope)) {
    try {
      const [vec] = await embedTextsViaOpenRouter([cleaned], {
        modelId: activeModel,
        inputType: 'query',
      });
      if (vec && vec.length > 0) {
        lastEmbeddingError = null;
        return {
          vector: vec,
          modelId: activeModel,
          spaceId: getVectorSpaceId(activeModel),
          usedLocalFallback: false,
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastEmbeddingError = `OpenRouter embedding failed: ${msg}`;
      if (isLocalEmbedderAvailable()) {
        const localVec = await embedTextLocalOnly(cleaned, 'query');
        if (localVec && localVec.length > 0) {
          return {
            vector: localVec,
            modelId: DEFAULT_LOCAL_EMBEDDING_MODEL,
            spaceId: getVectorSpaceId(DEFAULT_LOCAL_EMBEDDING_MODEL),
            usedLocalFallback: true,
          };
        }
      }
      return {
        vector: null,
        modelId: activeModel,
        spaceId: getVectorSpaceId(activeModel),
        usedLocalFallback: false,
      };
    }
  }

  const localVec = await embedRawText(`${VOYAGE_QUERY_PREFIX}${cleaned}`);
  return {
    vector: localVec,
    modelId: DEFAULT_LOCAL_EMBEDDING_MODEL,
    spaceId: getVectorSpaceId(DEFAULT_LOCAL_EMBEDDING_MODEL),
    usedLocalFallback: false,
  };
}

/**
 * Space-aware batch query embedding with automatic dual-space offline
 * redundancy across all OpenRouter embedding models (including Gemini Embedding 2).
 */
export async function embedQueriesBatchWithSpace(
  texts: string[],
  scope: 'journal' | 'general' = 'journal'
): Promise<BatchQueryEmbedResult> {
  const cleaned = texts.map((t) => t.trim());
  const activeModel = getActiveEmbeddingModelId(scope === 'journal' ? 'journal' : 'search');
  if (cleaned.length === 0) {
    return {
      vectors: [],
      modelId: activeModel,
      spaceId: getVectorSpaceId(activeModel),
      usedLocalFallback: false,
    };
  }
  if (cleaned.length === 1) {
    const single = await embedQueryWithSpace(cleaned[0], scope);
    return {
      vectors: [single.vector],
      modelId: single.modelId,
      spaceId: single.spaceId,
      usedLocalFallback: single.usedLocalFallback,
    };
  }

  const nonEmptyIdx: number[] = [];
  const nonEmptyTexts: string[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i].length > 0) {
      nonEmptyIdx.push(i);
      nonEmptyTexts.push(cleaned[i]);
    }
  }
  if (nonEmptyTexts.length === 0) {
    return {
      vectors: cleaned.map(() => null),
      modelId: activeModel,
      spaceId: getVectorSpaceId(activeModel),
      usedLocalFallback: false,
    };
  }

  const out: Array<Float32Array | null> = cleaned.map(() => null);

  if (isOpenRouterEnabledForFeature('embeddings', scope)) {
    try {
      const vecs = await embedTextsViaOpenRouter(nonEmptyTexts, {
        modelId: activeModel,
        inputType: 'query',
      });
      if (vecs.length > 0) {
        lastEmbeddingError = null;
        for (let k = 0; k < Math.min(nonEmptyIdx.length, vecs.length); k++) {
          out[nonEmptyIdx[k]] = vecs[k] ?? null;
        }
        return {
          vectors: out,
          modelId: activeModel,
          spaceId: getVectorSpaceId(activeModel),
          usedLocalFallback: false,
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastEmbeddingError = `OpenRouter batch query embedding failed: ${msg}`;
      if (isLocalEmbedderAvailable()) {
        const localVecs = await embedQueriesBatchLocalOnly(cleaned);
        if (localVecs.some((v) => v !== null)) {
          return {
            vectors: localVecs,
            modelId: DEFAULT_LOCAL_EMBEDDING_MODEL,
            spaceId: getVectorSpaceId(DEFAULT_LOCAL_EMBEDDING_MODEL),
            usedLocalFallback: true,
          };
        }
      }
      return {
        vectors: out,
        modelId: activeModel,
        spaceId: getVectorSpaceId(activeModel),
        usedLocalFallback: false,
      };
    }
  }

  for (let k = 0; k < nonEmptyIdx.length; k++) {
    out[nonEmptyIdx[k]] = await embedRawText(`${VOYAGE_QUERY_PREFIX}${nonEmptyTexts[k]}`);
  }
  return {
    vectors: out,
    modelId: DEFAULT_LOCAL_EMBEDDING_MODEL,
    spaceId: getVectorSpaceId(DEFAULT_LOCAL_EMBEDDING_MODEL),
    usedLocalFallback: false,
  };
}

/**
 * Space-aware passage / highlight embedding that reports the exact `modelId`
 * used so callers never tag a 512d local fallback vector with a cloud model ID.
 */
export async function embedPassageWithModel(
  text: string,
  titleContext?: string | null,
  scope: 'books' | 'journal' | 'general' = 'books'
): Promise<PassageEmbedResult> {
  const cleaned = text.trim();
  const activeModel = getActiveEmbeddingModelId(scope === 'books' ? 'books' : 'journal');
  if (!cleaned) {
    return {
      vector: null,
      modelId: activeModel,
      spaceId: getVectorSpaceId(activeModel),
      usedLocalFallback: false,
    };
  }
  const docBody =
    titleContext && titleContext.trim().length > 0
      ? `[${titleContext.trim()}]\n${cleaned}`
      : cleaned;

  if (isOpenRouterEnabledForFeature('embeddings', scope)) {
    try {
      const [vec] = await embedTextsViaOpenRouter([docBody], {
        modelId: activeModel,
        inputType: 'document',
      });
      if (vec && vec.length > 0) {
        lastEmbeddingError = null;
        return {
          vector: vec,
          modelId: activeModel,
          spaceId: getVectorSpaceId(activeModel),
          usedLocalFallback: false,
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastEmbeddingError = `OpenRouter embedding failed: ${msg}`;
      if (isLocalEmbedderAvailable()) {
        const localVec = await embedTextLocalOnly(docBody, 'document');
        if (localVec && localVec.length > 0) {
          return {
            vector: localVec,
            modelId: DEFAULT_LOCAL_EMBEDDING_MODEL,
            spaceId: getVectorSpaceId(DEFAULT_LOCAL_EMBEDDING_MODEL),
            usedLocalFallback: true,
          };
        }
      }
      return {
        vector: null,
        modelId: activeModel,
        spaceId: getVectorSpaceId(activeModel),
        usedLocalFallback: false,
      };
    }
  }

  const localVec = await embedRawText(`${VOYAGE_DOC_PREFIX}${docBody}`);
  return {
    vector: localVec,
    modelId: DEFAULT_LOCAL_EMBEDDING_MODEL,
    spaceId: getVectorSpaceId(DEFAULT_LOCAL_EMBEDDING_MODEL),
    usedLocalFallback: false,
  };
}

/**
 * Embed a user journal or search query via OpenRouter (if enabled) or
 * on-device Voyage-4-Nano. When using a Voyage-4 OpenRouter model and offline,
 * falls back cleanly to local Voyage-4-Nano if installed.
 */
export async function embedQuery(
  text: string,
  scope: 'journal' | 'general' = 'journal'
): Promise<Float32Array | null> {
  const res = await embedQueryWithSpace(text, scope);
  if (
    res.usedLocalFallback &&
    !isVoyage4SharedSpace(getActiveEmbeddingModelId(scope === 'journal' ? 'journal' : 'search'))
  ) {
    // Legacy callers that do not inspect `modelId` must not silently mix 512d vectors into a custom space
    return null;
  }
  return res.vector;
}

/**
 * Batch-embed multiple query lenses or sentence facets in a single OpenRouter
 * request (when enabled) or sequentially on-device via Voyage-4-Nano.
 */
export async function embedQueriesBatch(
  texts: string[],
  scope: 'journal' | 'general' = 'journal'
): Promise<Array<Float32Array | null>> {
  const res = await embedQueriesBatchWithSpace(texts, scope);
  if (
    res.usedLocalFallback &&
    !isVoyage4SharedSpace(getActiveEmbeddingModelId(scope === 'journal' ? 'journal' : 'search'))
  ) {
    return texts.map(() => null);
  }
  return res.vectors;
}

/**
 * Embed a Library, Personal Library, or Highlight passage via OpenRouter (if
 * enabled for the given scope) or on-device Voyage-4-Nano.
 */
export async function embedPassage(
  text: string,
  titleContext?: string | null,
  scope: 'books' | 'journal' | 'general' = 'books'
): Promise<Float32Array | null> {
  const res = await embedPassageWithModel(text, titleContext, scope);
  if (
    res.usedLocalFallback &&
    !isVoyage4SharedSpace(getActiveEmbeddingModelId(scope === 'books' ? 'books' : 'journal'))
  ) {
    return null;
  }
  return res.vector;
}

/**
 * High-throughput batch passage embedding:
 *   - Uses a single OpenRouter batch request when OpenRouter is active
 *     (making Personal Library book embedding ~20x faster).
 *   - Falls back to sequential local ONNX otherwise (returning the actual
 *     `modelId` used so multi-model SQLite rows always stay accurately tagged).
 */
export async function embedPassagesBatch(
  items: Array<{ text: string; titleContext?: string | null }>,
  scope: 'books' | 'journal' = 'books',
  options?: { signal?: AbortSignal }
): Promise<{ modelId: string; vectors: Array<Float32Array | null> }> {
  if (items.length === 0) {
    return { modelId: getActiveEmbeddingModelId(scope), vectors: [] };
  }

  if (isOpenRouterEnabledForFeature('embeddings', scope)) {
    const modelId = getActiveEmbeddingModelId(scope);
    const docs = items.map((item) => {
      const cleaned = item.text.trim();
      return item.titleContext && item.titleContext.trim().length > 0
        ? `[${item.titleContext.trim()}]\n${cleaned}`
        : cleaned;
    });
    try {
      const vecs = await embedTextsViaOpenRouter(docs, {
        modelId,
        inputType: 'document',
        contextualDocumentChunks: modelSupportsContextualEmbeddings(modelId),
        signal: options?.signal,
      });
      lastEmbeddingError = null;
      return {
        modelId,
        vectors: items.map((_, i) => vecs[i] ?? null),
      };
    } catch (err) {
      if (options?.signal?.aborted) {
        return { modelId, vectors: items.map(() => null) };
      }
      const msg = err instanceof Error ? err.message : String(err);
      lastEmbeddingError = `OpenRouter batch embedding failed: ${msg}`;
      if (!isLocalEmbedderAvailable()) {
        return { modelId, vectors: items.map(() => null) };
      }
      if (!isEmbeddingReady()) {
        const ok = await initEmbeddingModel(DEFAULT_LOCAL_EMBEDDING_MODEL);
        if (!ok) return { modelId, vectors: items.map(() => null) };
      }
    }
  }

  const out: Array<Float32Array | null> = [];
  for (const item of items) {
    const cleaned = item.text.trim();
    const docBody =
      item.titleContext && item.titleContext.trim().length > 0
        ? `[${item.titleContext.trim()}]\n${cleaned}`
        : cleaned;
    out.push(await embedRawText(`${VOYAGE_DOC_PREFIX}${docBody}`));
  }
  return { modelId: DEFAULT_LOCAL_EMBEDDING_MODEL, vectors: out };
}

/**
 * Embed a photo memory — uses direct multimodal `image_url` + text embedding
 * automatically when the user's active OpenRouter embedding model supports
 * image inputs (`google/gemini-embedding-2`, `cohere/embed-5-pro`, etc.),
 * otherwise embeds the rich factual text (`caption + people + summary + OCR`)
 * with automatic local Voyage-4-Nano offline fallback.
 */
export async function embedMultimodalMemory(params: {
  text: string;
  imageDataUri?: string | null;
}): Promise<{ modelId: string; vector: Float32Array | null; usedLocalFallback?: boolean }> {
  const modelId = getActiveEmbeddingModelId('journal');
  if (
    params.imageDataUri &&
    isOpenRouterEnabledForFeature('embeddings', 'journal') &&
    modelSupportsMultimodalEmbeddings(modelId)
  ) {
    try {
      const vec = await embedMultimodalViaOpenRouter({
        imageDataUri: params.imageDataUri,
        text: params.text,
        modelId,
      });
      if (vec && vec.length > 0) {
        return { modelId, vector: vec, usedLocalFallback: false };
      }
    } catch (err) {
      console.warn('[embeddingService] multimodal embed fallback to text:', err);
    }
  }

  const textRes = await embedQueryWithSpace(params.text, 'journal');
  return {
    modelId: textRes.modelId,
    vector: textRes.vector,
    usedLocalFallback: textRes.usedLocalFallback,
  };
}

/** Backward-compatible alias used by existing journal callers. */
export async function embedText(text: string): Promise<Float32Array | null> {
  return embedQuery(text, 'journal');
}
