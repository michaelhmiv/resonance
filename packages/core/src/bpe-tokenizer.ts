/**
 * Pure TypeScript ByteLevel BPE Tokenizer for Hugging Face `tokenizer.json`.
 *
 * Replaces hand-rolled greedy whitespace tokenizers on React Native / Hermes
 * with exact ByteLevel UTF-8 encoding + Qwen2/Qwen3 pre-tokenization + BPE
 * merge ranks, achieving parity with Hugging Face `AutoTokenizer` for:
 *   - `onnx-community/voyage-4-nano-ONNX`
 *   - `n24q02m/Qwen3-Reranker-0.6B-ONNX`
 *
 * Zero native bindings and zero platform dependencies (pure JS UTF-8 encoder).
 */

export interface HuggingFaceTokenizerJson {
  model?: {
    type?: string;
    vocab?: Record<string, number>;
    merges?: Array<string | [string, string]>;
  };
  added_tokens?: Array<{
    id: number;
    content: string;
    special?: boolean;
  }>;
  post_processor?: {
    type?: string;
  } | null;
}

export interface LoadedBpeTokenizer {
  vocab: Map<string, number>;
  mergeRanks: Map<string, number>;
  specialTokens: Map<string, number>;
  specialTokenRegex: RegExp | null;
  isByteLevel: boolean;
  unkId: number;
  bosId: number | null;
  eosId: number | null;
  maxLen: number;
  bpeCache: Map<string, string[]>;
}

// ── Exact GPT-2 / Qwen2 / Qwen3 Byte-to-Unicode table ──────────────────────

const BYTE_TO_UNICODE: string[] = (() => {
  const bs: number[] = [];
  for (let b = 33; b <= 126; b++) bs.push(b); // '!'..'~'
  for (let b = 161; b <= 172; b++) bs.push(b); // '¡'..'¬'
  for (let b = 174; b <= 255; b++) bs.push(b); // '®'..'ÿ'
  const cs = [...bs];
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + n);
      n++;
    }
  }
  const table = new Array<string>(256);
  for (let i = 0; i < bs.length; i++) {
    table[bs[i]] = String.fromCharCode(cs[i]);
  }
  return table;
})();

/** Pure-JS UTF-8 encoder (safe on Hermes without relying on global TextEncoder). */
function encodeUtf8Bytes(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    // Handle UTF-16 surrogate pairs
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = ((cp - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(
        0xe0 | (cp >> 12),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    }
  }
  return bytes;
}

function toByteLevelString(piece: string): string {
  const bytes = encodeUtf8Bytes(piece);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += BYTE_TO_UNICODE[bytes[i]];
  }
  return out;
}

// Qwen2 / Qwen3 standard pre-tokenizer pattern (with ASCII fallback if unicode properties unsupported)
let PRE_TOKENIZE_REGEX: RegExp;
try {
  PRE_TOKENIZE_REGEX = new RegExp(
    "'(?:[sS]|[tT]|[rR][eE]|[vV][eE]|[mM]|[lL][lL]|[dD])" +
      '|[^\\r\\n\\p{L}\\p{N}]?\\p{L}+' +
      '|\\p{N}' +
      '| ?[^\\s\\p{L}\\p{N}]+[\\r\\n]*' +
      '|\\s*[\\r\\n]+' +
      '|\\s+(?!\\S)' +
      '|\\s+',
    'gu'
  );
} catch {
  PRE_TOKENIZE_REGEX =
    /'(?:s|t|re|ve|m|ll|d|S|T|RE|VE|M|LL|D)|[^\r\nA-Za-z0-9]?[A-Za-z]+|[0-9]| ?[^\sA-Za-z0-9]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/g;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse a Hugging Face `tokenizer.json` payload into a ready-to-encode BPE
 * tokenizer. Works for both Voyage-4-Nano and Qwen3-Reranker-0.6B.
 */
export function parseHuggingFaceTokenizer(
  parsed: HuggingFaceTokenizerJson,
  maxLen = 512
): LoadedBpeTokenizer | null {
  const vocab = new Map<string, number>();
  if (parsed.model?.vocab) {
    for (const [tok, id] of Object.entries(parsed.model.vocab)) {
      vocab.set(tok, id);
    }
  }

  const specialTokens = new Map<string, number>();
  if (Array.isArray(parsed.added_tokens)) {
    for (const t of parsed.added_tokens) {
      vocab.set(t.content, t.id);
      if (t.content.length > 0) {
        specialTokens.set(t.content, t.id);
      }
    }
  }

  if (vocab.size === 0) return null;

  const mergeRanks = new Map<string, number>();
  const rawMerges = parsed.model?.merges;
  if (Array.isArray(rawMerges)) {
    for (let i = 0; i < rawMerges.length; i++) {
      const m = rawMerges[i];
      if (typeof m === 'string') {
        mergeRanks.set(m, i);
      } else if (Array.isArray(m) && m.length === 2) {
        mergeRanks.set(`${m[0]} ${m[1]}`, i);
      }
    }
  }

  // Build longest-first regex for special/added tokens so chat tags like
  // `<|im_start|>`, `<|im_end|>`, `<think>`, `</think>` map to exact IDs.
  let specialTokenRegex: RegExp | null = null;
  if (specialTokens.size > 0) {
    const sorted = Array.from(specialTokens.keys()).sort((a, b) => b.length - a.length);
    specialTokenRegex = new RegExp(`(${sorted.map(escapeRegExp).join('|')})`, 'g');
  }

  const isByteLevel = mergeRanks.size > 0 && (vocab.has('\u0120the') || vocab.has('\u010a') || parsed.model?.type === 'BPE');

  const unkId =
    vocab.get('<unk>') ?? vocab.get('[UNK]') ?? vocab.get('<|endoftext|>') ?? 0;

  // Qwen2/Qwen3/Voyage-4-Nano use ByteLevel post-processing with no automatic BOS/EOS.
  const usesTemplateTokens = parsed.post_processor?.type === 'TemplateProcessing';
  const bosId = usesTemplateTokens
    ? (vocab.get('<s>') ?? vocab.get('[CLS]') ?? null)
    : null;
  const eosId = usesTemplateTokens
    ? (vocab.get('</s>') ?? vocab.get('[SEP]') ?? null)
    : null;

  return {
    vocab,
    mergeRanks,
    specialTokens,
    specialTokenRegex,
    isByteLevel,
    unkId,
    bosId,
    eosId,
    maxLen,
    bpeCache: new Map<string, string[]>(),
  };
}

function applyBpeMerges(tok: LoadedBpeTokenizer, byteWord: string): string[] {
  const cached = tok.bpeCache.get(byteWord);
  if (cached) return cached;

  let symbols = Array.from(byteWord);
  if (symbols.length <= 1) {
    return symbols;
  }

  while (symbols.length > 1) {
    let bestRank = Infinity;
    let bestPairA = '';
    let bestPairB = '';

    for (let i = 0; i < symbols.length - 1; i++) {
      const rank = tok.mergeRanks.get(`${symbols[i]} ${symbols[i + 1]}`);
      if (rank !== undefined && rank < bestRank) {
        bestRank = rank;
        bestPairA = symbols[i];
        bestPairB = symbols[i + 1];
      }
    }

    if (bestRank === Infinity) break;

    const merged: string[] = [];
    let i = 0;
    while (i < symbols.length) {
      if (
        i < symbols.length - 1 &&
        symbols[i] === bestPairA &&
        symbols[i + 1] === bestPairB
      ) {
        merged.push(bestPairA + bestPairB);
        i += 2;
      } else {
        merged.push(symbols[i]);
        i += 1;
      }
    }
    symbols = merged;
  }

  // Keep cache bounded so memory stays flat across long sessions
  if (tok.bpeCache.size >= 4096) {
    tok.bpeCache.clear();
  }
  tok.bpeCache.set(byteWord, symbols);
  return symbols;
}

function encodeSegmentGreedyFallback(
  tok: LoadedBpeTokenizer,
  text: string,
  ids: number[],
  limitLen: number
): void {
  const words = text.split(/(\s+)/);
  for (let wIdx = 0; wIdx < words.length && ids.length < limitLen; wIdx++) {
    const piece = words[wIdx];
    if (!piece || /^\s+$/.test(piece)) continue;
    const cands =
      wIdx > 0 ? [`\u0120${piece}`, `\u2581${piece}`, piece] : [piece, `\u2581${piece}`];
    let hit: number | undefined;
    for (const c of cands) {
      hit = tok.vocab.get(c);
      if (hit !== undefined) break;
    }
    if (hit !== undefined) {
      ids.push(hit);
      continue;
    }
    let pos = 0;
    while (pos < piece.length && ids.length < limitLen) {
      let bestEnd = pos + 1;
      let bestId = tok.unkId;
      const limit = Math.min(piece.length, pos + 20);
      for (let end = limit; end > pos; end--) {
        const sub = piece.slice(pos, end);
        const tries =
          pos === 0 && wIdx > 0
            ? [`\u0120${sub}`, `\u2581${sub}`, sub]
            : pos > 0
              ? [`##${sub}`, sub]
              : [sub];
        let found: number | undefined;
        for (const t of tries) {
          found = tok.vocab.get(t);
          if (found !== undefined) break;
        }
        if (found !== undefined) {
          bestEnd = end;
          bestId = found;
          break;
        }
      }
      ids.push(bestId);
      pos = bestEnd;
    }
  }
}

/**
 * Encode text into token IDs + attention mask matching Hugging Face `AutoTokenizer`.
 * Preserves special tokens (e.g. `<|im_start|>`, `<think>`), newlines, contractions,
 * punctuation, and multi-byte UTF-8 characters (em-dashes, curly quotes, emoji).
 */
export function encodeBpeText(
  tok: LoadedBpeTokenizer,
  text: string,
  maxLen = tok.maxLen
): { inputIds: number[]; attentionMask: number[] } {
  const ids: number[] = [];
  const limitLen = tok.eosId !== null ? Math.max(1, maxLen - 1) : maxLen;

  if (tok.bosId !== null && ids.length < limitLen) {
    ids.push(tok.bosId);
  }

  const segments = tok.specialTokenRegex
    ? text.split(tok.specialTokenRegex)
    : [text];

  for (let sIdx = 0; sIdx < segments.length && ids.length < limitLen; sIdx++) {
    const seg = segments[sIdx];
    if (!seg) continue;

    const specialId = tok.specialTokens.get(seg);
    if (specialId !== undefined) {
      ids.push(specialId);
      continue;
    }

    if (!tok.isByteLevel) {
      encodeSegmentGreedyFallback(tok, seg, ids, limitLen);
      continue;
    }

    PRE_TOKENIZE_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PRE_TOKENIZE_REGEX.exec(seg)) !== null && ids.length < limitLen) {
      const piece = match[0];
      if (!piece) continue;
      const byteStr = toByteLevelString(piece);
      const bpeTokens = applyBpeMerges(tok, byteStr);
      for (let t = 0; t < bpeTokens.length && ids.length < limitLen; t++) {
        ids.push(tok.vocab.get(bpeTokens[t]) ?? tok.unkId);
      }
    }
  }

  if (tok.eosId !== null && ids.length < maxLen) {
    ids.push(tok.eosId);
  }

  const attentionMask = new Array<number>(ids.length).fill(1);
  return { inputIds: ids, attentionMask };
}
