/**
 * Pure-TypeScript on-device document & archive parsers for Resonance.
 *
 * Zero external runtime dependencies — runs identically on React Native
 * (Hermes), web, and Node. Supports:
 *   - RFC 1951 Deflate / Zlib / Gzip decompression (also used for .jsonl.gz packs)
 *   - ZIP archive reader (Stored + Deflated entries via Central Directory)
 *   - EPUB (container.xml -> OPF metadata + spine order -> XHTML blocks)
 *   - PDF  (Info/XMP metadata, FlateDecode streams, ToUnicode CMap, BT/ET text
 *           operators, paragraph inference, and scanned-PDF OCR detection)
 *   - DOCX (docProps/core.xml + word/document.xml headings & paragraphs)
 *   - HTML, Markdown (with YAML frontmatter), and Plain Text
 *
 * (chunking-spec.md §7.1–§7.4)
 */

import type {
  DetectedDocumentMetadata,
  ExtractedBlock,
  PersonalSourceFormat,
  RawDocumentExtraction,
} from './types';
import {
  classifyEpubSpineRole,
  decodeHtmlEntities,
  dehyphenatePdfText,
  extractInlineTextAndSpans,
  extractPdfOutlines,
  formatAuxiliarySummary,
  stripEpubAsideNotes,
  type EpubSpineRole,
} from './epub-pdf-enhancements';

// ── UTF-8 & Base64 helpers (Hermes-safe, no Node Buffer required) ───────────

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP = (() => {
  const table = new Uint8Array(256);
  table.fill(255);
  for (let i = 0; i < BASE64_CHARS.length; i++) {
    table[BASE64_CHARS.charCodeAt(i)] = i;
  }
  return table;
})();

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const len = clean.length;
  if (len === 0) return new Uint8Array(0);
  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;
  const outLen = (len * 3) / 4 - pad;
  const out = new Uint8Array(outLen);
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = BASE64_LOOKUP[clean.charCodeAt(i)];
    const b = BASE64_LOOKUP[clean.charCodeAt(i + 1)];
    const c = BASE64_LOOKUP[clean.charCodeAt(i + 2)];
    const d = BASE64_LOOKUP[clean.charCodeAt(i + 3)];
    const triple = (a << 18) | (b << 12) | ((c & 63) << 6) | (d & 63);
    if (o < outLen) out[o++] = (triple >> 16) & 0xff;
    if (o < outLen) out[o++] = (triple >> 8) & 0xff;
    if (o < outLen) out[o++] = triple & 0xff;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let cur = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    cur +=
      BASE64_CHARS[(triple >> 18) & 63] +
      BASE64_CHARS[(triple >> 12) & 63] +
      (i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 63] : '=') +
      (i + 2 < bytes.length ? BASE64_CHARS[triple & 63] : '=');
    if (cur.length >= 16384) {
      parts.push(cur);
      cur = '';
    }
  }
  if (cur) parts.push(cur);
  return parts.join('');
}

export function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch {
      // fall through
    }
  }
  // Pure-JS UTF-8 fallback
  const chunks: string[] = [];
  let i = 0;
  let cur = '';
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      cur += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      cur += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      cur += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) - 0x10000;
      cur += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      cur += '\uFFFD';
    }
    if (cur.length >= 16384) {
      chunks.push(cur);
      cur = '';
    }
  }
  if (cur) chunks.push(cur);
  return chunks.join('');
}

export function decodeLatin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  const step = 4096;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    parts.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return parts.join('');
}

/** Fast deterministic content fingerprint (64-bit dual FNV-1a hex) for dedup. */
export function computeContentFingerprint(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= b ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}-${bytes.length}`;
}

// ── RFC 1951 Inflate / Zlib / Gzip (Pure TypeScript) ────────────────────────

const HUFF_FAST_BITS = 9;
const HUFF_FAST_SIZE = 1 << HUFF_FAST_BITS;
const HUFF_FAST_MASK = HUFF_FAST_SIZE - 1;

interface HuffmanTree {
  counts: Int32Array;
  symbols: Int32Array;
  fast: Int32Array;
}

function reverseBits(code: number, len: number): number {
  let r = 0;
  for (let i = 0; i < len; i++) {
    r = (r << 1) | (code & 1);
    code >>>= 1;
  }
  return r;
}

const HUFF_SCRATCH_OFFSETS = new Int32Array(16);
const HUFF_SCRATCH_NEXT_CODE = new Int32Array(16);
const HUFF_SCRATCH_CODE_LENS = new Uint8Array(19);
const HUFF_SCRATCH_DYN_LENS = new Uint8Array(320);

const HUFF_SCRATCH_CODE_TREE: HuffmanTree = {
  counts: new Int32Array(16),
  symbols: new Int32Array(19),
  fast: new Int32Array(HUFF_FAST_SIZE),
};
const HUFF_SCRATCH_LIT_TREE: HuffmanTree = {
  counts: new Int32Array(16),
  symbols: new Int32Array(288),
  fast: new Int32Array(HUFF_FAST_SIZE),
};
const HUFF_SCRATCH_DIST_TREE: HuffmanTree = {
  counts: new Int32Array(16),
  symbols: new Int32Array(32),
  fast: new Int32Array(HUFF_FAST_SIZE),
};

function buildHuffman(
  lengths: Uint8Array,
  offset: number,
  count: number,
  target?: HuffmanTree
): HuffmanTree {
  const counts = target ? target.counts : new Int32Array(16);
  const offsets = target ? HUFF_SCRATCH_OFFSETS : new Int32Array(16);
  const nextCode = target ? HUFF_SCRATCH_NEXT_CODE : new Int32Array(16);
  if (target) counts.fill(0);

  for (let i = 0; i < count; i++) {
    const len = lengths[offset + i];
    if (len > 0 && len < 16) counts[len]++;
  }
  let total = 0;
  let code = 0;
  for (let bits = 1; bits <= 15; bits++) {
    offsets[bits] = total;
    total += counts[bits];
    code = (code + counts[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  const symbols = target && total <= target.symbols.length ? target.symbols : new Int32Array(total);
  const fast = target ? target.fast : new Int32Array(HUFF_FAST_SIZE);
  if (target) fast.fill(0);

  for (let sym = 0; sym < count; sym++) {
    const len = lengths[offset + sym];
    if (len > 0 && len < 16) {
      symbols[offsets[len]++] = sym;
      const c = nextCode[len]++;
      if (len <= HUFF_FAST_BITS) {
        const rev = reverseBits(c, len);
        const step = 1 << len;
        const entry = (len << 16) | sym;
        for (let j = rev; j < HUFF_FAST_SIZE; j += step) {
          fast[j] = entry;
        }
      }
    }
  }
  if (target && symbols === target.symbols) {
    return target;
  }
  return { counts: target ? counts.slice() : counts, symbols, fast: target ? fast.slice() : fast };
}

const FIXED_LIT_TREE = (() => {
  const lengths = new Uint8Array(288);
  for (let i = 0; i <= 143; i++) lengths[i] = 8;
  for (let i = 144; i <= 255; i++) lengths[i] = 9;
  for (let i = 256; i <= 279; i++) lengths[i] = 7;
  for (let i = 280; i <= 287; i++) lengths[i] = 8;
  return buildHuffman(lengths, 0, 288);
})();

const FIXED_DIST_TREE = (() => {
  const lengths = new Uint8Array(32);
  lengths.fill(5);
  return buildHuffman(lengths, 0, 32);
})();

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193,
  12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CODE_LEN_ORDER = [
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

/** Decompress a raw RFC 1951 DEFLATE stream. */
export function inflateRaw(
  src: Uint8Array,
  initialCapacity = 4096,
  maxOutputBytes?: number
): Uint8Array {
  let pos = 0;
  let bitBuf = 0;
  let bitCount = 0;
  const srcLen = src.length;

  let out = new Uint8Array(Math.max(initialCapacity, Math.min(srcLen * 2, maxOutputBytes ?? srcLen * 2)));
  let outPos = 0;

  const ensureOut = (need: number) => {
    if (maxOutputBytes !== undefined && outPos + need > maxOutputBytes) {
      throw new Error('Deflate stream exceeded maxOutputBytes limit');
    }
    if (outPos + need <= out.length) return;
    let nextCap = out.length * 2;
    while (nextCap < outPos + need) nextCap *= 2;
    if (maxOutputBytes !== undefined) nextCap = Math.min(nextCap, maxOutputBytes);
    const grown = new Uint8Array(nextCap);
    grown.set(out.subarray(0, outPos));
    out = grown;
  };

  const readBits = (n: number): number => {
    while (bitCount < n) {
      if (pos >= srcLen) throw new Error('Unexpected end of deflate stream');
      bitBuf |= src[pos++] << bitCount;
      bitCount += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };

  const decodeSymbol = (tree: HuffmanTree): number => {
    while (bitCount <= 22 && pos < srcLen) {
      bitBuf |= src[pos++] << bitCount;
      bitCount += 8;
    }
    const entry = tree.fast[bitBuf & HUFF_FAST_MASK];
    if (entry !== 0) {
      const len = entry >>> 16;
      if (len <= bitCount) {
        bitBuf >>>= len;
        bitCount -= len;
        return entry & 0xffff;
      }
      throw new Error('Unexpected end of deflate stream');
    }
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
      if (bitCount === 0) {
        if (pos >= srcLen) throw new Error('Unexpected end of deflate stream');
        bitBuf |= src[pos++];
        bitCount = 8;
      }
      code |= bitBuf & 1;
      bitBuf >>>= 1;
      bitCount--;
      const count = tree.counts[len];
      if (code - count < first) {
        return tree.symbols[index + (code - first)];
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('Invalid Huffman code in deflate stream');
  };

  let isFinal = 0;
  while (!isFinal) {
    isFinal = readBits(1);
    const blockType = readBits(2);

    if (blockType === 0) {
      // Stored (uncompressed) block
      const skip = bitCount & 7;
      if (skip) {
        bitBuf >>>= skip;
        bitCount -= skip;
      }
      // Rewind any unread whole bytes buffered in bitBuf
      const bufferedBytes = bitCount >>> 3;
      if (bufferedBytes > 0) {
        pos -= bufferedBytes;
        bitBuf = 0;
        bitCount = 0;
      }
      if (pos + 4 > srcLen) throw new Error('Truncated stored block header');
      const len = src[pos] | (src[pos + 1] << 8);
      pos += 4; // skip len & nlen
      if (pos + len > srcLen) throw new Error('Truncated stored block payload');
      ensureOut(len);
      out.set(src.subarray(pos, pos + len), outPos);
      pos += len;
      outPos += len;
    } else if (blockType === 1 || blockType === 2) {
      let litTree = FIXED_LIT_TREE;
      let distTree = FIXED_DIST_TREE;

      if (blockType === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const codeLens = HUFF_SCRATCH_CODE_LENS;
        codeLens.fill(0);
        for (let i = 0; i < hclen; i++) {
          codeLens[CODE_LEN_ORDER[i]] = readBits(3);
        }
        const codeTree = buildHuffman(codeLens, 0, 19, HUFF_SCRATCH_CODE_TREE);
        const totalLens = hlit + hdist;
        const lengths = totalLens <= HUFF_SCRATCH_DYN_LENS.length ? HUFF_SCRATCH_DYN_LENS : new Uint8Array(totalLens);
        let idx = 0;
        while (idx < totalLens) {
          const sym = decodeSymbol(codeTree);
          if (sym < 16) {
            lengths[idx++] = sym;
          } else if (sym === 16) {
            const rep = readBits(2) + 3;
            const prev = idx > 0 ? lengths[idx - 1] : 0;
            for (let r = 0; r < rep && idx < totalLens; r++) lengths[idx++] = prev;
          } else if (sym === 17) {
            const rep = readBits(3) + 3;
            for (let r = 0; r < rep && idx < totalLens; r++) lengths[idx++] = 0;
          } else if (sym === 18) {
            const rep = readBits(7) + 11;
            for (let r = 0; r < rep && idx < totalLens; r++) lengths[idx++] = 0;
          }
        }
        litTree = buildHuffman(lengths, 0, hlit, HUFF_SCRATCH_LIT_TREE);
        distTree = buildHuffman(lengths, hlit, hdist, HUFF_SCRATCH_DIST_TREE);
      }

      const litFast = litTree.fast;
      const distFast = distTree.fast;
      for (;;) {
        while (bitCount <= 22 && pos < srcLen) {
          bitBuf |= src[pos++] << bitCount;
          bitCount += 8;
        }
        let sym: number;
        const lEntry = litFast[bitBuf & HUFF_FAST_MASK];
        if (lEntry !== 0) {
          const len = lEntry >>> 16;
          if (len <= bitCount) {
            bitBuf >>>= len;
            bitCount -= len;
            sym = lEntry & 0xffff;
          } else {
            throw new Error('Unexpected end of deflate stream');
          }
        } else {
          sym = decodeSymbol(litTree);
        }

        if (sym < 256) {
          if (outPos >= out.length) ensureOut(1);
          out[outPos++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx >= LEN_BASE.length) throw new Error('Invalid deflate length symbol');
          const lExtra = LEN_EXTRA[lenIdx];
          const length = LEN_BASE[lenIdx] + (lExtra ? readBits(lExtra) : 0);
          while (bitCount <= 22 && pos < srcLen) {
            bitBuf |= src[pos++] << bitCount;
            bitCount += 8;
          }
          let distSym: number;
          const dEntry = distFast[bitBuf & HUFF_FAST_MASK];
          if (dEntry !== 0) {
            const len = dEntry >>> 16;
            if (len <= bitCount) {
              bitBuf >>>= len;
              bitCount -= len;
              distSym = dEntry & 0xffff;
            } else {
              throw new Error('Unexpected end of deflate stream');
            }
          } else {
            distSym = decodeSymbol(distTree);
          }
          if (distSym >= DIST_BASE.length) throw new Error('Invalid deflate distance symbol');
          const dExtra = DIST_EXTRA[distSym];
          const dist = DIST_BASE[distSym] + (dExtra ? readBits(dExtra) : 0);
          if (outPos + length > out.length) ensureOut(length);
          let copySrc = outPos - dist;
          if (copySrc < 0) throw new Error('Invalid deflate back-reference distance');
          if (dist >= length && length >= 16) {
            out.copyWithin(outPos, copySrc, copySrc + length);
            outPos += length;
          } else {
            for (let k = 0; k < length; k++) {
              out[outPos++] = out[copySrc++];
            }
          }
        }
      }
    } else {
      throw new Error('Reserved deflate block type 3');
    }
  }

  if (out.length > outPos * 2 && out.length > 65536) {
    return out.slice(0, outPos);
  }
  return out.subarray(0, outPos);
}

/** Decompress a zlib (RFC 1950) stream (used by PDF /FlateDecode). */
export function inflateZlib(src: Uint8Array, maxOutputBytes?: number): Uint8Array {
  if (src.length < 6) return inflateRaw(src, 4096, maxOutputBytes);
  const cmf = src[0];
  const flg = src[1];
  // Valid zlib header: CM=8 and (CMF*256 + FLG) % 31 === 0
  if ((cmf & 0x0f) === 8 && ((cmf << 8) + flg) % 31 === 0) {
    const hasDict = (flg & 0x20) !== 0;
    const start = hasDict ? 6 : 2;
    return inflateRaw(src.subarray(start), 4096, maxOutputBytes);
  }
  return inflateRaw(src, 4096, maxOutputBytes);
}

/** Decompress a GZIP (RFC 1952) buffer (used for .passages.jsonl.gz corpus packs). */
export function gunzipBytes(src: Uint8Array): Uint8Array {
  if (src.length < 18 || src[0] !== 0x1f || src[1] !== 0x8b) {
    throw new Error('Invalid GZIP header');
  }
  const flg = src[3];
  let pos = 10;
  if (flg & 0x04) {
    const xlen = src[pos] | (src[pos + 1] << 8);
    pos += 2 + xlen;
  }
  if (flg & 0x08) {
    while (pos < src.length && src[pos] !== 0) pos++;
    pos++;
  }
  if (flg & 0x10) {
    while (pos < src.length && src[pos] !== 0) pos++;
    pos++;
  }
  if (flg & 0x02) {
    pos += 2;
  }
  return inflateRaw(src.subarray(pos, Math.max(pos, src.length - 8)));
}

// ── ZIP Archive Reader (EPUB & DOCX) ────────────────────────────────────────

export interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipArchive {
  entries: Map<string, ZipEntry>;
  readEntry(name: string): Uint8Array | null;
  readText(name: string): string | null;
}

export function openZipArchive(bytes: Uint8Array): ZipArchive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Find End of Central Directory record (0x06054b50) scanning backward from end
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP/EPUB/DOCX archive: missing End of Central Directory');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const entries = new Map<string, ZipEntry>();
  let p = cdOffset;
  for (let i = 0; i < totalEntries && p + 46 <= bytes.length; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const compressionMethod = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const uncompressedSize = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localHeaderOffset = view.getUint32(p + 42, true);
    const name = decodeUtf8(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, {
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }

  const readEntry = (name: string): Uint8Array | null => {
    const normalized = name.replace(/^\/+/, '');
    let entry = entries.get(normalized);
    if (!entry) {
      // Case-insensitive / URL-decoded fallback
      const decoded = safeDecodeUri(normalized).toLowerCase();
      for (const [k, v] of entries.entries()) {
        if (k.toLowerCase() === decoded || safeDecodeUri(k).toLowerCase() === decoded) {
          entry = v;
          break;
        }
      }
    }
    if (!entry) return null;
    const lh = entry.localHeaderOffset;
    if (lh + 30 > bytes.length || view.getUint32(lh, true) !== 0x04034b50) return null;
    const nameLen = view.getUint16(lh + 26, true);
    const extraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + nameLen + extraLen;
    const slice = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    if (entry.compressionMethod === 0) {
      return slice;
    }
    if (entry.compressionMethod === 8) {
      return inflateRaw(slice, entry.uncompressedSize || slice.length * 3);
    }
    throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod}`);
  };

  return {
    entries,
    readEntry,
    readText(name: string): string | null {
      const data = readEntry(name);
      return data ? decodeUtf8(data) : null;
    },
  };
}

function safeDecodeUri(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ── HTML & XML utilities ────────────────────────────────────────────────────

function safeFromCodePoint(cp: number): string {
  if (cp <= 0 || cp > 0x10ffff) return '';
  try {
    return String.fromCodePoint(cp);
  } catch {
    return '';
  }
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function extractXmlTagText(xml: string, tagPattern: string): string[] {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagPattern}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tagPattern}>`, 'gi');
  const results: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const text = collapseWs(decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ')));
    if (text) results.push(text);
  }
  return results;
}

function parseXmlAttributes(tagAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tagAttrs)) !== null) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function hasAsciiCI(haystack: string, needleLower: string): boolean {
  const nLen = needleLower.length;
  const limit = haystack.length - nLen;
  if (limit < 0) return false;
  const first = needleLower.charCodeAt(0);
  outer: for (let i = 0; i <= limit; i++) {
    let c = haystack.charCodeAt(i);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== first) continue;
    for (let j = 1; j < nLen; j++) {
      let cj = haystack.charCodeAt(i + j);
      if (cj >= 65 && cj <= 90) cj += 32;
      if (cj !== needleLower.charCodeAt(j)) continue outer;
    }
    return true;
  }
  return false;
}

/** Extract heading, blockquote, list, poetry, divider, and paragraph blocks from HTML/XHTML. */
export function extractHtmlBlocks(html: string): {
  blocks: ExtractedBlock[];
  title?: string;
  author?: string;
} {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? collapseWs(decodeHtmlEntities(titleMatch[1])) : undefined;

  let author: string | undefined;
  const metaRe = /<meta\b([^>]*?)\/?>/gi;
  let metaM: RegExpExecArray | null;
  while ((metaM = metaRe.exec(html)) !== null) {
    const attrs = parseXmlAttributes(metaM[1]);
    if (attrs.name?.toLowerCase() === 'author' && attrs.content) {
      author = collapseWs(attrs.content);
      break;
    }
  }

  // Strip scripts, styles, nav, EPUB 3 pop-up aside footnotes, and comments
  let body = html;
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  if (bodyMatch) body = bodyMatch[1];
  if (hasAsciiCI(body, '<script')) {
    body = body.replace(/<script\b[\s\S]*?<\/script>/gi, ' ');
  }
  if (hasAsciiCI(body, '<style')) {
    body = body.replace(/<style\b[\s\S]*?<\/style>/gi, ' ');
  }
  if (hasAsciiCI(body, '<nav')) {
    body = body.replace(/<nav\b[\s\S]*?<\/nav>/gi, ' ');
  }
  if (body.includes('<!--')) {
    body = body.replace(/<!--[\s\S]*?-->/g, ' ');
  }
  body = stripEpubAsideNotes(body);

  const blocks: ExtractedBlock[] = [];
  // Match headings, blockquotes, paragraphs, lists, pre, and <hr/> scene breaks in order
  const blockRe =
    /<(hr)\b[^>]*\/?>|<(h[1-6]|p|blockquote|li|pre|dt|dd)\b[^>]*>([\s\S]*?)<\/\2>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(body)) !== null) {
    if (m[1]?.toLowerCase() === 'hr') {
      blocks.push({ kind: 'divider', text: '❦' });
      continue;
    }
    const tag = m[2].toLowerCase();
    if (tag === 'pre') {
      const text = decodeHtmlEntities(
        m[3].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
      ).trim();
      if (text) blocks.push({ kind: 'poetry', text });
      continue;
    }

    const extracted = extractInlineTextAndSpans(m[3]);
    if (!extracted.text) continue;

    if (tag.startsWith('h')) {
      const text = collapseWs(extracted.text);
      if (text) {
        blocks.push({ kind: 'heading', text, level: parseInt(tag[1], 10) || 2 });
      }
    } else if (tag === 'blockquote') {
      const hasDoubleNl = extracted.text.includes('\n\n');
      const text = hasDoubleNl ? collapseWs(extracted.text) : extracted.text.replace(/\n/g, ' ');
      if (text) {
        blocks.push({
          kind: 'blockquote',
          text,
          ...(!hasDoubleNl && extracted.spans.length > 0 ? { spans: extracted.spans } : {}),
        });
      }
    } else if (tag === 'li') {
      const hasDoubleNl = extracted.text.includes('\n\n');
      const text = hasDoubleNl ? collapseWs(extracted.text) : extracted.text.replace(/\n/g, ' ');
      if (text) {
        blocks.push({
          kind: 'list_item',
          text,
          ...(!hasDoubleNl && extracted.spans.length > 0 ? { spans: extracted.spans } : {}),
        });
      }
    } else {
      // Preserve intentional line breaks (poetry inside <p> with <br/>)
      const lines = extracted.text
        .split('\n')
        .map((l) => collapseWs(l))
        .filter(Boolean);
      if (lines.length >= 3 && lines.every((l) => l.length <= 75)) {
        blocks.push({ kind: 'poetry', text: lines.join('\n') });
      } else {
        const hasDoubleNl = extracted.text.includes('\n\n');
        const text = hasDoubleNl ? collapseWs(lines.join(' ')) : extracted.text.replace(/\n/g, ' ');
        if (text) {
          blocks.push({
            kind: 'paragraph',
            text,
            ...(!hasDoubleNl && extracted.spans.length > 0 ? { spans: extracted.spans } : {}),
          });
        }
      }
    }
  }

  // Fallback for div-only HTML with no <p> tags
  if (blocks.length === 0) {
    const stripped = decodeHtmlEntities(
      body
        .replace(/<\/(div|section|article|tr|br)>/gi, '\n\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    );
    for (const para of stripped.split(/\n{2,}/)) {
      const clean = collapseWs(para);
      if (clean) blocks.push({ kind: 'paragraph', text: clean });
    }
  }

  return { blocks, title, author };
}

function joinZipPath(baseDir: string, href: string): string {
  const cleanHref = href.split('#')[0].split('?')[0];
  if (!baseDir || baseDir === '.') return cleanHref.replace(/^\/+/, '');
  const parts = `${baseDir}/${cleanHref}`.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

// ── EPUB TOC Parsers (EPUB3 nav.xhtml & EPUB2 toc.ncx) ──────────────────────

function parseEpub3NavToc(
  navHtml: string,
  navBaseDir: string
): Array<{ title: string; href: string; level: number }> {
  const entries: Array<{ title: string; href: string; level: number }> = [];
  const navMatch =
    /<nav\b[^>]*epub:type\s*=\s*["'][^"']*toc[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i.exec(navHtml) ??
    /<nav\b[^>]*>([\s\S]*?)<\/nav>/i.exec(navHtml);
  const scope = navMatch ? navMatch[1] : navHtml;

  // Walk <ol> nesting depth and <a href="...">title</a> tokens in document order
  const tokenRe = /<(\/?)(ol|ul)\b[^>]*>|<a\b([^>]*?)>([\s\S]*?)<\/a>/gi;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(scope)) !== null) {
    if (m[2]) {
      if (m[1] === '/') depth = Math.max(0, depth - 1);
      else depth += 1;
    } else if (m[3] !== undefined) {
      const attrs = parseXmlAttributes(m[3]);
      const title = collapseWs(decodeHtmlEntities((m[4] ?? '').replace(/<[^>]+>/g, ' ')));
      if (title && attrs.href) {
        entries.push({
          title,
          href: joinZipPath(navBaseDir, attrs.href),
          level: Math.max(1, Math.min(3, depth || 1)),
        });
      }
    }
  }
  return entries;
}

function parseEpub2NcxToc(
  ncxXml: string,
  ncxBaseDir: string
): Array<{ title: string; href: string; level: number }> {
  const entries: Array<{ title: string; href: string; level: number }> = [];
  const navMapMatch = /<navMap\b[^>]*>([\s\S]*?)<\/navMap>/i.exec(ncxXml);
  const scope = navMapMatch ? navMapMatch[1] : ncxXml;

  const tokenRe =
    /<(\/?)(?:[a-zA-Z0-9_-]+:)?navPoint\b[^>]*>|<(?:[a-zA-Z0-9_-]+:)?text\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?text>|<(?:[a-zA-Z0-9_-]+:)?content\b([^>]*?)\/?>/gi;
  let depth = 0;
  let pendingTitle: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(scope)) !== null) {
    if (m[0].toLowerCase().includes('navpoint')) {
      if (m[1] === '/') {
        depth = Math.max(0, depth - 1);
      } else {
        depth += 1;
        pendingTitle = null;
      }
    } else if (m[2] !== undefined) {
      pendingTitle = collapseWs(decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' ')));
    } else if (m[3] !== undefined) {
      const attrs = parseXmlAttributes(m[3]);
      if (pendingTitle && attrs.src) {
        entries.push({
          title: pendingTitle,
          href: joinZipPath(ncxBaseDir, attrs.src),
          level: Math.max(1, Math.min(3, depth || 1)),
        });
        pendingTitle = null;
      }
    }
  }
  return entries;
}

// ── EPUB Cover & Footnote Helpers ───────────────────────────────────────────

function extractEpubCoverImage(
  zip: ZipArchive,
  opfXml: string,
  baseDir: string,
  manifest: Map<string, { href: string; mediaType: string; properties: string }>
): { base64: string; ext: 'jpg' | 'png' | 'webp' } | null {
  try {
    let coverItem: { href: string; mediaType: string; properties: string } | undefined;
    for (const item of manifest.values()) {
      const props = item.properties.split(/\s+/);
      if (props.includes('cover-image')) {
        coverItem = item;
        break;
      }
    }
    if (!coverItem) {
      const metaMatch =
        /<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\/?>/i.exec(opfXml) ??
        /<meta\b[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']cover["'][^>]*\/?>/i.exec(opfXml);
      if (metaMatch?.[1]) {
        coverItem = manifest.get(metaMatch[1].trim());
      }
    }
    if (!coverItem) return null;
    const lowerHref = coverItem.href.toLowerCase();
    const isImage =
      coverItem.mediaType.startsWith('image/') ||
      /\.(jpe?g|png|webp)$/i.test(lowerHref);
    if (!isImage) return null;

    const entryPath = joinZipPath(baseDir, coverItem.href);
    const bytes = zip.readEntry(entryPath);
    if (!bytes || bytes.length === 0 || bytes.length > 2 * 1024 * 1024) {
      return null;
    }

    let ext: 'jpg' | 'png' | 'webp' = 'jpg';
    if (coverItem.mediaType.includes('png') || lowerHref.endsWith('.png')) ext = 'png';
    else if (coverItem.mediaType.includes('webp') || lowerHref.endsWith('.webp')) ext = 'webp';

    return { base64: bytesToBase64(bytes), ext };
  } catch {
    return null;
  }
}

function extractEpubAsideFootnotesMap(
  html: string,
  into: Record<string, string>,
  maxEntries = 200
): void {
  if (Object.keys(into).length >= maxEntries) return;
  const re =
    /<aside\b([^>]*epub:type\s*=\s*["'][^"']*\b(?:footnote|endnote|rearnote|note)\b[^"']*["'][^>]*)>([\s\S]*?)<\/aside>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (Object.keys(into).length >= maxEntries) break;
    const attrs = parseXmlAttributes(m[1] ?? '');
    const id = attrs.id?.trim();
    if (!id || id in into) continue;
    const clean = collapseWs(decodeHtmlEntities((m[2] ?? '').replace(/<[^>]+>/g, ' ')));
    if (clean) {
      into[id] = clean.slice(0, 400);
    }
  }
}

// ── EPUB Parser ─────────────────────────────────────────────────────────────

export function parseEpubBytes(
  bytes: Uint8Array,
  filename: string,
  options?: { includeRawText?: boolean }
): RawDocumentExtraction {
  const warnings: string[] = [];
  const zip = openZipArchive(bytes);

  const containerXml = zip.readText('META-INF/container.xml');
  if (!containerXml) {
    throw new Error('Invalid EPUB: missing META-INF/container.xml');
  }

  const rootfileMatch = /<rootfile\b([^>]*?)\/?>/i.exec(containerXml);
  const opfPath = rootfileMatch ? parseXmlAttributes(rootfileMatch[1])['full-path'] : null;
  if (!opfPath) {
    throw new Error('Invalid EPUB: container.xml has no rootfile full-path');
  }

  const opfXml = zip.readText(opfPath);
  if (!opfXml) {
    throw new Error(`Invalid EPUB: missing OPF package at ${opfPath}`);
  }

  const baseDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';

  // Extract Dublin Core metadata from OPF
  const titles = extractXmlTagText(opfXml, 'title');
  const creators = extractXmlTagText(opfXml, 'creator');
  const dates = extractXmlTagText(opfXml, 'date');
  const subjects = extractXmlTagText(opfXml, 'subject');
  const descriptions = extractXmlTagText(opfXml, 'description');
  const languages = extractXmlTagText(opfXml, 'language');

  // Build manifest map: id -> { href, mediaType, properties }
  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  let epub3NavHref: string | null = null;
  let epub2NcxHref: string | null = null;

  const itemRe = /<item\b([^>]*?)\/?>/gi;
  let im: RegExpExecArray | null;
  while ((im = itemRe.exec(opfXml)) !== null) {
    const attrs = parseXmlAttributes(im[1]);
    if (attrs.id && attrs.href) {
      const mediaType = (attrs['media-type'] ?? '').toLowerCase();
      const properties = (attrs.properties ?? '').toLowerCase();
      manifest.set(attrs.id, { href: attrs.href, mediaType, properties });
      if (properties.split(/\s+/).includes('nav')) {
        epub3NavHref = attrs.href;
      }
      if (mediaType === 'application/x-dtbncx+xml' || /\.ncx$/i.test(attrs.href)) {
        epub2NcxHref = attrs.href;
      }
    }
  }

  // Parse native TOC (EPUB3 nav.xhtml first, then EPUB2 toc.ncx)
  let tocEntries: Array<{ title: string; href: string; level: number }> = [];
  if (epub3NavHref) {
    const navPath = joinZipPath(baseDir, epub3NavHref);
    const navHtml = zip.readText(navPath);
    if (navHtml) {
      const navDir = navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/')) : '';
      tocEntries = parseEpub3NavToc(navHtml, navDir);
    }
  }
  if (tocEntries.length === 0 && epub2NcxHref) {
    const ncxPath = joinZipPath(baseDir, epub2NcxHref);
    const ncxXml = zip.readText(ncxPath);
    if (ncxXml) {
      const ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/')) : '';
      tocEntries = parseEpub2NcxToc(ncxXml, ncxDir);
    }
  }

  // Map normalized spine path -> primary TOC entry (preserving hierarchical parent labels!)
  const tocByPath = new Map<string, { title: string; level: number; compositeTitle: string }>();
  let currentLevel1Title: string | null = null;
  for (const entry of tocEntries) {
    const key = safeDecodeUri(entry.href).toLowerCase();
    if (entry.level === 1) {
      currentLevel1Title = entry.title;
    }
    const compositeTitle =
      entry.level >= 2 && currentLevel1Title && currentLevel1Title !== entry.title
        ? `${currentLevel1Title} — ${entry.title}`
        : entry.title;
    if (!tocByPath.has(key)) {
      tocByPath.set(key, {
        title: entry.title,
        level: entry.level,
        compositeTitle,
      });
    }
  }

  // Read spine itemrefs in order
  const spineIds: string[] = [];
  const spineRe = /<itemref\b([^>]*?)\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = spineRe.exec(opfXml)) !== null) {
    const attrs = parseXmlAttributes(sm[1]);
    if (attrs.idref && attrs.linear !== 'no') {
      spineIds.push(attrs.idref);
    }
  }

  const blocks: ExtractedBlock[] = [];
  const footnotes: Record<string, string> = {};
  const detectedToc: Array<{ title: string; level: number; href?: string; blockIndex?: number }> = [];
  const auxCounts: Record<Exclude<EpubSpineRole, 'primary'>, number> = {
    footnotes: 0,
    crossrefs: 0,
    studynotes: 0,
    index: 0,
  };
  let pendingToc: { title: string; level: number; compositeTitle: string } | null = null;
  const hasRichOfficialToc = tocByPath.size >= 5;
  let chapterCount = 0;

  for (const idref of spineIds) {
    const item = manifest.get(idref);
    if (!item) continue;
    const isHtml =
      item.mediaType.includes('html') ||
      /\.(xhtml|html|htm)$/i.test(item.href);
    if (!isHtml) continue;
    // Skip dedicated EPUB3 nav document so raw TOC lists don't pollute reading prose
    if (item.properties.split(/\s+/).includes('nav')) continue;

    const entryPath = joinZipPath(baseDir, item.href);
    const html = zip.readText(entryPath);
    if (!html) {
      warnings.push(`Skipped missing spine file: ${item.href}`);
      continue;
    }

    const tocMatch = tocByPath.get(safeDecodeUri(entryPath).toLowerCase());
    const role = classifyEpubSpineRole(entryPath, html, Boolean(tocMatch));
    if (role !== 'primary') {
      auxCounts[role]++;
      if (role === 'footnotes') {
        extractEpubAsideFootnotesMap(html, footnotes);
      }
      // Carry forward official TOC entry from skipped per-book index pages (e.g. `Genesis.main.xhtml`)
      if (role === 'index' && tocMatch) {
        pendingToc = tocMatch;
      }
      continue;
    }

    extractEpubAsideFootnotesMap(html, footnotes);
    const parsed = extractHtmlBlocks(html);
    if (parsed.blocks.length === 0) continue;
    chapterCount++;

    const effectiveToc = tocMatch ?? pendingToc;
    pendingToc = null;
    const startBlockIdx = blocks.length;

    if (effectiveToc) {
      // Inject authoritative TOC heading (including hierarchical "Part — Chapter" context)
      detectedToc.push({
        title: effectiveToc.title,
        level: effectiveToc.level,
        href: entryPath,
        blockIndex: startBlockIdx,
      });
      blocks.push({
        kind: 'heading',
        text: effectiveToc.compositeTitle,
        level: effectiveToc.level,
        isTocHeading: true,
      });
    } else {
      // If a spine chapter has no explicit heading, synthesize one from its <title>
      const hasHeading = parsed.blocks.some((b) => b.kind === 'heading');
      if (
        !hasHeading &&
        parsed.title &&
        parsed.title.toLowerCase() !== (titles[0] ?? '').toLowerCase() &&
        parsed.title.length <= 120
      ) {
        detectedToc.push({
          title: parsed.title,
          level: 2,
          href: entryPath,
          blockIndex: startBlockIdx,
        });
        blocks.push({ kind: 'heading', text: parsed.title, level: 2, isTocHeading: true });
      }
    }

    if (hasRichOfficialToc) {
      for (const b of parsed.blocks) {
        if (b.kind === 'heading' && (b.level ?? 2) === 2) {
          blocks.push({ ...b, level: 3 });
        } else {
          blocks.push(b);
        }
      }
    } else {
      blocks.push(...parsed.blocks);
    }
  }

  const auxSummary = formatAuxiliarySummary(auxCounts);
  if (auxSummary) warnings.push(auxSummary);

  const coverImage = extractEpubCoverImage(zip, opfXml, baseDir, manifest);
  const rawText = options?.includeRawText === false ? '' : blocks.map((b) => b.text).join('\n\n');
  const detectedMetadata: DetectedDocumentMetadata = {
    title: titles[0],
    author: creators[0],
    era: dates[0] ? inferEraFromDate(dates[0]) : undefined,
    language: languages[0],
    description: descriptions[0],
    tags: subjects.slice(0, 8),
    chapterCount: detectedToc.length || chapterCount,
  };

  if (blocks.length === 0) {
    warnings.push('No readable text blocks found in EPUB spine.');
  }

  return {
    format: 'epub',
    filename,
    blocks,
    rawText,
    detectedMetadata,
    detectedToc: detectedToc.length > 0 ? detectedToc : undefined,
    ...(coverImage ? { coverImage } : {}),
    ...(Object.keys(footnotes).length > 0 ? { footnotes } : {}),
    ocrRequired: false,
    warnings,
  };
}

// ── DOCX Parser ─────────────────────────────────────────────────────────────

export function parseDocxBytes(
  bytes: Uint8Array,
  filename: string,
  options?: { includeRawText?: boolean }
): RawDocumentExtraction {
  const warnings: string[] = [];
  const zip = openZipArchive(bytes);
  const docXml = zip.readText('word/document.xml');
  if (!docXml) {
    throw new Error('Invalid DOCX: missing word/document.xml');
  }

  const coreXml = zip.readText('docProps/core.xml') ?? '';
  const titles = extractXmlTagText(coreXml, 'title');
  const creators = extractXmlTagText(coreXml, 'creator');
  const descriptions = extractXmlTagText(coreXml, 'description');
  const keywords = extractXmlTagText(coreXml, 'keywords');

  const blocks: ExtractedBlock[] = [];
  const paraRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let pm: RegExpExecArray | null;
  while ((pm = paraRe.exec(docXml)) !== null) {
    const inner = pm[1];
    const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(inner);
    const styleVal = (styleMatch?.[1] ?? '').toLowerCase();
    const isHeading = styleVal.includes('heading') || styleVal === 'title' || styleVal === 'subtitle';

    // Collect <w:t> runs and <w:br/> / <w:tab/>
    let text = '';
    const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(br|tab)\b[^>]*\/>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tokenRe.exec(inner)) !== null) {
      if (tm[1] !== undefined) {
        text += decodeHtmlEntities(tm[1]);
      } else if (tm[2] === 'br') {
        text += '\n';
      } else if (tm[2] === 'tab') {
        text += ' ';
      }
    }
    const clean = collapseWs(text);
    if (!clean) continue;

    if (isHeading) {
      const levelNum = parseInt(styleVal.replace(/[^0-9]/g, ''), 10) || 2;
      blocks.push({ kind: 'heading', text: clean, level: levelNum });
    } else {
      blocks.push({ kind: 'paragraph', text: clean });
    }
  }

  const tags = keywords
    .flatMap((k) => k.split(/[,;]/))
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    format: 'docx',
    filename,
    blocks,
    rawText: options?.includeRawText === false ? '' : blocks.map((b) => b.text).join('\n\n'),
    detectedMetadata: {
      title: titles[0],
      author: creators[0],
      description: descriptions[0],
      tags,
    },
    ocrRequired: false,
    warnings,
  };
}

// ── PDF Parser (Pure-TS text-layer + FlateDecode + ToUnicode + OCR check) ──

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    if (i >= raw.length) break;
    const next = raw[i];
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '\n') {
      // escaped line continuation
    } else if (next === '\r') {
      if (raw[i + 1] === '\n') i++;
    } else if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return decodePdfDocEncoding(out);
}

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return 0;
}

function decodePdfHexString(
  hex: string,
  cmap?: Map<number, string>,
  hasWideOverride?: boolean
): string {
  const clean = /\s/.test(hex) ? hex.replace(/\s+/g, '') : hex;
  const byteLen = (clean.length + 1) >>> 1;
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    const hi = hexNibble(clean.charCodeAt(i * 2));
    const lo = i * 2 + 1 < clean.length ? hexNibble(clean.charCodeAt(i * 2 + 1)) : 0;
    bytes[i] = (hi << 4) | lo;
  }
  // UTF-16BE BOM (0xFE 0xFF)
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let s = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return s;
  }
  if (cmap && cmap.size > 0) {
    let hasWide = hasWideOverride;
    if (hasWide === undefined) {
      hasWide = false;
      for (const k of cmap.keys()) {
        if (k > 255) {
          hasWide = true;
          break;
        }
      }
    }
    if (hasWide && bytes.length % 2 === 0) {
      let s = '';
      for (let i = 0; i + 1 < bytes.length; i += 2) {
        const code = (bytes[i] << 8) | bytes[i + 1];
        s += cmap.get(code) ?? (code >= 32 && code < 127 ? String.fromCharCode(code) : '');
      }
      if (s.trim().length > 0) return s;
    }
    let s = '';
    for (let i = 0; i < bytes.length; i++) {
      s += cmap.get(bytes[i]) ?? (bytes[i] >= 32 && bytes[i] < 127 ? String.fromCharCode(bytes[i]) : '');
    }
    return s;
  }
  return decodePdfDocEncoding(decodeLatin1(bytes));
}

function decodePdfDocEncoding(s: string): string {
  // Handle common WinAnsi / PDFDocEncoding smart punctuation bytes
  let needsFix = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x91 || c === 0x92 || c === 0x93 || c === 0x94 || c === 0x96 || c === 0x97 || c === 0x85 || c === 0xa0) {
      needsFix = true;
      break;
    }
  }
  if (!needsFix) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x91 || c === 0x92) out += "'";
    else if (c === 0x93 || c === 0x94) out += '"';
    else if (c === 0x96) out += '\u2013';
    else if (c === 0x97) out += '\u2014';
    else if (c === 0x85) out += '\u2026';
    else if (c === 0xa0) out += ' ';
    else out += s[i];
  }
  return out;
}

function parseToUnicodeCMap(text: string): Map<number, string> {
  const map = new Map<number, string>();
  const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfcharRe.exec(text)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(m[1])) !== null) {
      const code = parseInt(pm[1], 16);
      map.set(code, hexToUnicodeString(pm[2]));
    }
  }
  const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = bfrangeRe.exec(text)) !== null) {
    const lineRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let lm: RegExpExecArray | null;
    while ((lm = lineRe.exec(m[1])) !== null) {
      const start = parseInt(lm[1], 16);
      const end = parseInt(lm[2], 16);
      let dst = parseInt(lm[3], 16);
      const count = Math.min(end - start + 1, 512);
      for (let i = 0; i < count; i++) {
        map.set(start + i, safeFromCodePoint(dst + i));
      }
    }
  }
  return map;
}

function hexToUnicodeString(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  let out = '';
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const cp = parseInt(clean.slice(i, i + 4), 16);
    if (cp > 0) out += String.fromCharCode(cp);
  }
  if (!out && clean.length >= 2) {
    const cp = parseInt(clean, 16);
    if (cp > 0) out = safeFromCodePoint(cp);
  }
  return out;
}

function isPdfWs(c: number): boolean {
  return c === 32 || c === 9 || c === 13 || c === 10 || c === 12 || c === 0;
}

function isPdfDelim(c: number): boolean {
  return (
    c === 32 ||
    c === 9 ||
    c === 13 ||
    c === 10 ||
    c === 12 ||
    c === 0 ||
    c === 40 || // (
    c === 41 || // )
    c === 60 || // <
    c === 62 || // >
    c === 91 || // [
    c === 93 || // ]
    c === 47 || // /
    c === 37 // %
  );
}

function extractTextFromPdfContentStream(
  content: string,
  cmap: Map<number, string>,
  cmapHasWide?: boolean
): string {
  const lines: string[] = [];
  let curLine = '';
  let inText = false;
  let prevNumeric = 0;
  let i = 0;
  const len = content.length;

  let hasWide = cmapHasWide;
  if (hasWide === undefined && cmap.size > 0) {
    hasWide = false;
    for (const k of cmap.keys()) {
      if (k > 255) {
        hasWide = true;
        break;
      }
    }
  }

  const flushLine = () => {
    const trimmed = curLine.replace(/\s+/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
    curLine = '';
  };

  const readLiteral = (): string => {
    i++; // skip '('
    const start = i;
    let depth = 1;
    let hasEscape = false;
    while (i < len && depth > 0) {
      const c = content.charCodeAt(i++);
      if (c === 92 && i < len) {
        hasEscape = true;
        i++;
      } else if (c === 40) {
        depth++;
      } else if (c === 41) {
        depth--;
      }
    }
    const end = depth === 0 ? i - 1 : i;
    const slice = content.slice(start, end);
    return hasEscape ? decodePdfLiteralString(slice) : decodePdfDocEncoding(slice);
  };

  const readHex = (): string => {
    i++; // skip '<'
    const start = i;
    while (i < len && content.charCodeAt(i) !== 62) i++;
    const hex = content.slice(start, i);
    if (i < len) i++; // skip '>'
    return decodePdfHexString(hex, cmap, hasWide);
  };

  while (i < len) {
    const ch = content.charCodeAt(i);
    if (isPdfWs(ch)) {
      i++;
      continue;
    }
    // PDF comments run to end of line
    if (ch === 37) {
      while (i < len && content.charCodeAt(i) !== 10 && content.charCodeAt(i) !== 13) i++;
      continue;
    }
    if (ch === 40) {
      const txt = readLiteral();
      if (!inText) continue;
      let j = i;
      while (j < len && isPdfWs(content.charCodeAt(j))) j++;
      const cj = content.charCodeAt(j);
      if (cj === 84 && content.charCodeAt(j + 1) === 106) {
        curLine += txt;
        i = j + 2;
      } else if (cj === 39 || cj === 34) {
        flushLine();
        curLine += txt;
        i = j + 1;
      } else {
        curLine += txt;
      }
      continue;
    }
    if (ch === 60) {
      if (content.charCodeAt(i + 1) === 60) {
        i += 2; // dictionary start <<
        continue;
      }
      const txt = readHex();
      if (!inText) continue;
      let j = i;
      while (j < len && isPdfWs(content.charCodeAt(j))) j++;
      const cj = content.charCodeAt(j);
      if (cj === 84 && content.charCodeAt(j + 1) === 106) {
        curLine += txt;
        i = j + 2;
      } else if (cj === 39) {
        flushLine();
        curLine += txt;
        i = j + 1;
      } else {
        curLine += txt;
      }
      continue;
    }
    if (ch === 62 && content.charCodeAt(i + 1) === 62) {
      i += 2;
      continue;
    }
    if (ch === 91) {
      i++; // skip '['
      let arrText = '';
      while (i < len && content.charCodeAt(i) !== 93) {
        const c = content.charCodeAt(i);
        if (c === 40) {
          arrText += readLiteral();
        } else if (c === 60 && content.charCodeAt(i + 1) !== 60) {
          arrText += readHex();
        } else if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) {
          const nStart = i;
          while (i < len) {
            const nc = content.charCodeAt(i);
            if ((nc >= 48 && nc <= 57) || nc === 46 || nc === 43 || nc === 45) i++;
            else break;
          }
          const kerning = parseFloat(content.slice(nStart, i));
          if (Number.isFinite(kerning) && kerning <= -150 && !arrText.endsWith(' ')) {
            arrText += ' ';
          }
        } else {
          i++;
        }
      }
      if (i < len && content.charCodeAt(i) === 93) i++;
      if (inText) curLine += arrText;
      continue;
    }
    if (ch === 47) {
      // PDF Name object (e.g. /F1)
      i++;
      while (i < len && !isPdfDelim(content.charCodeAt(i))) i++;
      continue;
    }

    // Read keyword / operator / number token
    const tokStart = i;
    while (i < len && !isPdfDelim(content.charCodeAt(i))) i++;
    if (i === tokStart) {
      i++;
      continue;
    }
    const tokLen = i - tokStart;
    if (tokLen === 2) {
      const c0 = content.charCodeAt(tokStart);
      const c1 = content.charCodeAt(tokStart + 1);
      if (c0 === 66 && c1 === 84) {
        inText = true;
        prevNumeric = 0;
        continue;
      }
      if (c0 === 69 && c1 === 84) {
        if (inText) flushLine();
        inText = false;
        continue;
      }
      if (!inText) continue;
      if (c0 === 84 && (c1 === 42 || c1 === 68 || c1 === 100)) {
        if (c1 === 42 || Math.abs(prevNumeric) > 4) {
          flushLine();
          if (Math.abs(prevNumeric) > 22) lines.push('');
        } else if (curLine && !curLine.endsWith(' ')) {
          curLine += ' ';
        }
        continue;
      }
      if (c0 === 84 && c1 === 109) {
        flushLine();
        continue;
      }
    }
    if (!inText) continue;

    const firstCode = content.charCodeAt(tokStart);
    if ((firstCode >= 48 && firstCode <= 57) || (firstCode === 45 && tokLen > 1)) {
      const tok = content.slice(tokStart, i);
      const num = parseFloat(tok);
      if (Number.isFinite(num)) prevNumeric = num;
    }
  }

  flushLine();
  return lines.join('\n');
}

const PDF_NON_TEXT_STREAM_RE =
  /\/Subtype\s*\/(?:Image|Type1C|CIDFontType0C|OpenType|XML|EmbeddedFile|Form)\b|\/Type\s*\/(?:XRef|ObjStm|Metadata)\b|\/(?:DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode|ASCII85Decode|RunLengthDecode)\b|\/Length[123]\b|\/FontFile[23]?\b|\/ICCBased\b|\/BitsPerComponent\b/;

const PDF_LENGTH_RE = /\/Length\s+(\d+)\b/;

const MAX_PDF_TEXT_STREAM_COMPRESSED_BYTES = 512 * 1024; // 512 KB compressed
const MAX_PDF_TEXT_STREAM_INFLATED_BYTES = 2 * 1024 * 1024; // 2 MB inflated cap

function findAsciiBytes(
  haystack: Uint8Array,
  needle: readonly number[],
  fromIndex: number
): number {
  const nLen = needle.length;
  const limit = haystack.length - nLen;
  const first = needle[0];
  outer: for (let i = fromIndex; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function matchEndstreamAt(bytes: Uint8Array, pos: number): boolean {
  if (pos + 9 > bytes.length) return false;
  for (let j = 0; j < 9; j++) {
    if (bytes[pos + j] !== ENDSTREAM_MARKER[j]) return false;
  }
  return true;
}

/** O(1) `/Length N` skip before falling back to linear `endstream` scan. */
function findPdfStreamEnd(
  bytes: Uint8Array,
  dataStart: number,
  dictHeader: string
): number {
  const lenMatch = PDF_LENGTH_RE.exec(dictHeader);
  if (lenMatch) {
    const declared = parseInt(lenMatch[1], 10);
    if (declared >= 0 && declared <= bytes.length - dataStart) {
      const base = dataStart + declared;
      if (matchEndstreamAt(bytes, base)) return base;
      if (bytes[base] === 0x0a && matchEndstreamAt(bytes, base + 1)) return base + 1;
      if (bytes[base] === 0x0d && bytes[base + 1] === 0x0a && matchEndstreamAt(bytes, base + 2)) {
        return base + 2;
      }
      if (bytes[base] === 0x0d && matchEndstreamAt(bytes, base + 1)) return base + 1;
    }
  }
  return findAsciiBytes(bytes, ENDSTREAM_MARKER, dataStart);
}

function countWordsFast(s: string): number {
  let words = 0;
  let inWord = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 160) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      words++;
    }
  }
  return words;
}

function cmapContainsWideKey(cmap: Map<number, string>): boolean {
  for (const k of cmap.keys()) {
    if (k > 255) return true;
  }
  return false;
}

const STREAM_MARKER = [0x73, 0x74, 0x72, 0x65, 0x61, 0x6d] as const; // "stream"
const ENDSTREAM_MARKER = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d] as const; // "endstream"

function extractPdfHeaderMetadata(bytes: Uint8Array): {
  detectedMetadata: DetectedDocumentMetadata;
  pageCount: number;
} {
  const detectedMetadata: DetectedDocumentMetadata = {};
  const metaWindow = 131072; // 128 KB head + 128 KB tail
  const headText = decodeLatin1(bytes.subarray(0, Math.min(bytes.length, metaWindow)));
  const tailText =
    bytes.length > metaWindow
      ? decodeLatin1(bytes.subarray(Math.max(0, bytes.length - metaWindow)))
      : '';
  const metaSample = tailText ? `${headText}\n${tailText}` : headText;

  const infoTitle = /\/Title\s*(?:\(([^)]{1,300})\)|<([0-9a-fA-F]{2,600})>)/.exec(metaSample);
  if (infoTitle) {
    detectedMetadata.title = collapseWs(
      infoTitle[1] ? decodePdfLiteralString(infoTitle[1]) : decodePdfHexString(infoTitle[2])
    );
  }
  const infoAuthor = /\/Author\s*(?:\(([^)]{1,300})\)|<([0-9a-fA-F]{2,600})>)/.exec(metaSample);
  if (infoAuthor) {
    detectedMetadata.author = collapseWs(
      infoAuthor[1] ? decodePdfLiteralString(infoAuthor[1]) : decodePdfHexString(infoAuthor[2])
    );
  }
  const infoSubject = /\/Subject\s*(?:\(([^)]{1,400})\)|<([0-9a-fA-F]{2,800})>)/.exec(metaSample);
  if (infoSubject) {
    detectedMetadata.description = collapseWs(
      infoSubject[1] ? decodePdfLiteralString(infoSubject[1]) : decodePdfHexString(infoSubject[2])
    );
  }

  // XMP fallback (scoped strictly to head+tail metadata window)
  if (!detectedMetadata.title || !detectedMetadata.author) {
    const xmpMatch = /<x:xmpmeta\b[\s\S]{0,32768}?<\/x:xmpmeta>/i.exec(metaSample);
    if (xmpMatch) {
      if (!detectedMetadata.title) {
        const xmpTitles = extractXmlTagText(xmpMatch[0], 'title');
        if (xmpTitles[0]) detectedMetadata.title = xmpTitles[0];
      }
      if (!detectedMetadata.author) {
        const xmpCreators = extractXmlTagText(xmpMatch[0], 'creator');
        if (xmpCreators[0]) detectedMetadata.author = xmpCreators[0];
      }
    }
  }

  // Approximate page count from /Count N in /Pages dictionary (O(1) vs full-file regex)
  let pageCount = 0;
  const countMatches = metaSample.matchAll(/\/Type\s*\/Pages\b[\s\S]{0,200}?\/Count\s+(\d+)/g);
  for (const m of countMatches) {
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n > pageCount && n < 20000) pageCount = n;
  }
  if (pageCount === 0 && bytes.length <= 2 * 1024 * 1024) {
    const pageMatches = metaSample.match(/\/Type\s*\/Page\b(?!s)/g);
    if (pageMatches) pageCount = pageMatches.length;
  }
  if (pageCount > 0) detectedMetadata.pageCount = pageCount;

  return { detectedMetadata, pageCount };
}

function finalizePdfExtraction(
  bytes: Uint8Array,
  filename: string,
  detectedMetadata: DetectedDocumentMetadata,
  pageCount: number,
  pageTexts: string[],
  warnings: string[],
  includeRawText = true
): RawDocumentExtraction {
  const cleanedPages = pageTexts.map((p) => dehyphenatePdfText(p));
  const rawText = cleanedPages.join('\n\n');
  const wordCount = countWordsFast(rawText);

  // Detect scanned / image-only PDFs honestly (chunking-spec §7.1, §7.4)
  const ocrRequired =
    wordCount < 25 || (pageCount >= 5 && wordCount / Math.max(1, pageCount) < 12);

  if (ocrRequired) {
    warnings.push(
      'Very little selectable text was found in this PDF. It appears to be a scanned/image PDF — run OCR on it first (or paste the text) before embedding.'
    );
  } else if (pageCount > 0 && cleanedPages.length === 0) {
    warnings.push('No readable PDF text streams were decoded.');
  }

  const detectedToc = extractPdfOutlines(bytes, inflateZlib);
  if (detectedToc.length > 0 && !detectedMetadata.chapterCount) {
    detectedMetadata.chapterCount = detectedToc.length;
  }

  const blocks = inferBlocksFromPlainText(rawText);

  return {
    format: 'pdf',
    filename,
    blocks,
    rawText: includeRawText ? rawText : '',
    detectedMetadata,
    detectedToc: detectedToc.length > 0 ? detectedToc : undefined,
    ocrRequired,
    warnings,
  };
}

export function parsePdfBytes(
  bytes: Uint8Array,
  filename: string,
  options?: { includeRawText?: boolean }
): RawDocumentExtraction {
  const warnings: string[] = [];
  const headCheck = decodeLatin1(bytes.subarray(0, Math.min(bytes.length, 64)));
  if (!headCheck.includes('%PDF-')) {
    throw new Error('File does not appear to be a valid PDF (%PDF- header missing).');
  }

  const { detectedMetadata, pageCount } = extractPdfHeaderMetadata(bytes);
  const mergedCmap = new Map<number, string>();
  const pageTexts: string[] = [];
  // Defer only streams that contain '<' (potential hex strings that depend on a later ToUnicode CMap),
  // storing byte offsets + reserved page slot so page order is preserved and peak heap stays bounded.
  const deferredStreams: Array<{ slot: number; dataStart: number; endData: number; isFlate: boolean }> = [];

  let cursor = 0;
  const maxStreams = 12000;
  let streamCount = 0;

  while (cursor < bytes.length && streamCount < maxStreams) {
    const sIdx = findAsciiBytes(bytes, STREAM_MARKER, cursor);
    if (sIdx < 0) break;

    let dataStart = sIdx + 6;
    if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) {
      dataStart += 2;
    } else if (bytes[dataStart] === 0x0a) {
      dataStart += 1;
    } else {
      cursor = sIdx + 6;
      continue;
    }

    // Decode only the 512-byte object dictionary immediately before `stream`
    const dictStart = Math.max(0, sIdx - 512);
    const dictHeader = decodeLatin1(bytes.subarray(dictStart, sIdx));
    const endIdx = findPdfStreamEnd(bytes, dataStart, dictHeader);
    if (endIdx < 0) break;
    cursor = endIdx + 9;
    streamCount++;

    if (PDF_NON_TEXT_STREAM_RE.test(dictHeader)) {
      continue;
    }

    let endData = endIdx;
    if (endData > dataStart && bytes[endData - 1] === 0x0a) endData--;
    if (endData > dataStart && bytes[endData - 1] === 0x0d) endData--;
    const sliceLen = endData - dataStart;
    if (sliceLen <= 0 || sliceLen > MAX_PDF_TEXT_STREAM_COMPRESSED_BYTES) {
      continue;
    }
    const rawSlice = bytes.subarray(dataStart, endData);
    const isFlate = /\/FlateDecode\b/.test(dictHeader);

    let streamText = '';
    if (isFlate) {
      try {
        const inflated = inflateZlib(rawSlice, MAX_PDF_TEXT_STREAM_INFLATED_BYTES);
        streamText = decodeLatin1(inflated);
      } catch {
        continue;
      }
    } else if (!/\/Filter\b/.test(dictHeader)) {
      streamText = decodeLatin1(rawSlice);
    } else {
      continue;
    }

    if (streamText.includes('begincmap') || streamText.includes('beginbfchar')) {
      const cmap = parseToUnicodeCMap(streamText);
      for (const [k, v] of cmap.entries()) mergedCmap.set(k, v);
    } else if (streamText.includes('BT') && (streamText.includes('Tj') || streamText.includes('TJ'))) {
      if (!streamText.includes('<')) {
        const extracted = extractTextFromPdfContentStream(streamText, mergedCmap, false).trim();
        if (extracted) pageTexts.push(extracted);
      } else {
        const slot = pageTexts.length;
        pageTexts.push('');
        deferredStreams.push({ slot, dataStart, endData, isFlate });
      }
    }
  }

  if (deferredStreams.length > 0) {
    const cmapHasWide = cmapContainsWideKey(mergedCmap);
    for (const item of deferredStreams) {
      let streamText = '';
      const rawSlice = bytes.subarray(item.dataStart, item.endData);
      if (item.isFlate) {
        try {
          const inflated = inflateZlib(rawSlice, MAX_PDF_TEXT_STREAM_INFLATED_BYTES);
          streamText = decodeLatin1(inflated);
        } catch {
          continue;
        }
      } else {
        streamText = decodeLatin1(rawSlice);
      }
      const extracted = extractTextFromPdfContentStream(streamText, mergedCmap, cmapHasWide).trim();
      if (extracted) pageTexts[item.slot] = extracted;
    }
  }

  return finalizePdfExtraction(
    bytes,
    filename,
    detectedMetadata,
    pageCount,
    deferredStreams.length > 0 ? pageTexts.filter(Boolean) : pageTexts,
    warnings,
    options?.includeRawText !== false
  );
}

export interface AsyncParseOptions {
  onProgress?: (fraction: number) => void;
  isCancelled?: () => boolean;
  /** Safety wall-clock budget in ms (defaults to 30s) so huge PDFs never hang forever. */
  timeBudgetMs?: number;
  /** Populate `rawText` string (default true; pass false during import to save heap). */
  includeRawText?: boolean;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Cooperative async PDF parser that yields to the UI event loop every ~16ms so
 * React Native stays 60fps responsive while extracting large books, reports
 * progress (0..1), supports cancellation, and skips font/image binary streams.
 */
export async function parsePdfBytesAsync(
  bytes: Uint8Array,
  filename: string,
  options?: AsyncParseOptions
): Promise<RawDocumentExtraction> {
  const warnings: string[] = [];
  const headCheck = decodeLatin1(bytes.subarray(0, Math.min(bytes.length, 64)));
  if (!headCheck.includes('%PDF-')) {
    throw new Error('File does not appear to be a valid PDF (%PDF- header missing).');
  }

  const startedAt = Date.now();
  const timeBudgetMs = options?.timeBudgetMs ?? 30_000;
  let lastYieldAt = startedAt;

  const maybeYield = async (progressFraction?: number) => {
    const now = Date.now();
    if (now - lastYieldAt >= 16) {
      if (progressFraction !== undefined) {
        options?.onProgress?.(Math.max(0, Math.min(0.99, progressFraction)));
      }
      await yieldEventLoop();
      lastYieldAt = Date.now();
    }
    if (options?.isCancelled?.()) {
      throw new Error('Import cancelled.');
    }
  };

  const { detectedMetadata, pageCount } = extractPdfHeaderMetadata(bytes);
  await maybeYield(0.05);

  const mergedCmap = new Map<number, string>();
  const pageTexts: string[] = [];
  const deferredStreams: Array<{ slot: number; dataStart: number; endData: number; isFlate: boolean }> = [];

  let cursor = 0;
  const maxStreams = 12000;
  let streamCount = 0;
  let hitTimeBudget = false;

  while (cursor < bytes.length && streamCount < maxStreams) {
    if (Date.now() - startedAt > timeBudgetMs) {
      hitTimeBudget = true;
      break;
    }

    const sIdx = findAsciiBytes(bytes, STREAM_MARKER, cursor);
    if (sIdx < 0) break;

    let dataStart = sIdx + 6;
    if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) {
      dataStart += 2;
    } else if (bytes[dataStart] === 0x0a) {
      dataStart += 1;
    } else {
      cursor = sIdx + 6;
      continue;
    }

    const dictStart = Math.max(0, sIdx - 512);
    const dictHeader = decodeLatin1(bytes.subarray(dictStart, sIdx));
    const endIdx = findPdfStreamEnd(bytes, dataStart, dictHeader);
    if (endIdx < 0) break;
    cursor = endIdx + 9;
    streamCount++;

    if (PDF_NON_TEXT_STREAM_RE.test(dictHeader)) {
      if (streamCount % 25 === 0) {
        await maybeYield(0.05 + 0.65 * (cursor / Math.max(1, bytes.length)));
      }
      continue;
    }

    let endData = endIdx;
    if (endData > dataStart && bytes[endData - 1] === 0x0a) endData--;
    if (endData > dataStart && bytes[endData - 1] === 0x0d) endData--;
    const sliceLen = endData - dataStart;
    if (sliceLen <= 0 || sliceLen > MAX_PDF_TEXT_STREAM_COMPRESSED_BYTES) {
      continue;
    }
    const rawSlice = bytes.subarray(dataStart, endData);
    const isFlate = /\/FlateDecode\b/.test(dictHeader);

    let streamText = '';
    if (isFlate) {
      try {
        const inflated = inflateZlib(rawSlice, MAX_PDF_TEXT_STREAM_INFLATED_BYTES);
        streamText = decodeLatin1(inflated);
      } catch {
        continue;
      }
    } else if (!/\/Filter\b/.test(dictHeader)) {
      streamText = decodeLatin1(rawSlice);
    } else {
      continue;
    }

    if (streamText.includes('begincmap') || streamText.includes('beginbfchar')) {
      const cmap = parseToUnicodeCMap(streamText);
      for (const [k, v] of cmap.entries()) mergedCmap.set(k, v);
    } else if (streamText.includes('BT') && (streamText.includes('Tj') || streamText.includes('TJ'))) {
      if (!streamText.includes('<')) {
        const extracted = extractTextFromPdfContentStream(streamText, mergedCmap, false).trim();
        if (extracted) pageTexts.push(extracted);
      } else {
        const slot = pageTexts.length;
        pageTexts.push('');
        deferredStreams.push({ slot, dataStart, endData, isFlate });
      }
    }

    await maybeYield(0.05 + 0.65 * (cursor / Math.max(1, bytes.length)));
  }

  if (hitTimeBudget) {
    warnings.push(
      'This PDF is unusually large; Resonance imported the extracted pages so far to keep your phone responsive.'
    );
  }

  if (deferredStreams.length > 0) {
    const cmapHasWide = cmapContainsWideKey(mergedCmap);
    for (let i = 0; i < deferredStreams.length; i++) {
      const item = deferredStreams[i];
      let streamText = '';
      const rawSlice = bytes.subarray(item.dataStart, item.endData);
      if (item.isFlate) {
        try {
          const inflated = inflateZlib(rawSlice, MAX_PDF_TEXT_STREAM_INFLATED_BYTES);
          streamText = decodeLatin1(inflated);
        } catch {
          continue;
        }
      } else {
        streamText = decodeLatin1(rawSlice);
      }
      const extracted = extractTextFromPdfContentStream(
        streamText,
        mergedCmap,
        cmapHasWide
      ).trim();
      if (extracted) pageTexts[item.slot] = extracted;
      if (i % 5 === 0) {
        await maybeYield(0.7 + 0.28 * ((i + 1) / Math.max(1, deferredStreams.length)));
      }
    }
  }

  options?.onProgress?.(1);
  return finalizePdfExtraction(
    bytes,
    filename,
    detectedMetadata,
    pageCount,
    deferredStreams.length > 0 ? pageTexts.filter(Boolean) : pageTexts,
    warnings,
    options?.includeRawText !== false
  );
}

// ── Markdown, HTML, & Plain Text Parsers ────────────────────────────────────

export function parseHtmlBytes(bytes: Uint8Array, filename: string): RawDocumentExtraction {
  const html = decodeUtf8(bytes);
  const parsed = extractHtmlBlocks(html);
  return {
    format: 'html',
    filename,
    blocks: parsed.blocks,
    rawText: parsed.blocks.map((b) => b.text).join('\n\n'),
    detectedMetadata: {
      title: parsed.title,
      author: parsed.author,
    },
    ocrRequired: false,
    warnings: [],
  };
}

export function parseMarkdownText(text: string, filename: string): RawDocumentExtraction {
  const detectedMetadata: DetectedDocumentMetadata = {};
  let body = text.replace(/\r\n?/g, '\n');

  // Parse optional YAML frontmatter (`--- ... ---`)
  if (body.startsWith('---\n')) {
    const endIdx = body.indexOf('\n---', 4);
    if (endIdx > 0) {
      const fm = body.slice(4, endIdx);
      body = body.slice(endIdx + 4).trimStart();
      for (const line of fm.split('\n')) {
        const m = /^([a-zA-Z_-]+)\s*:\s*(.+)$/.exec(line.trim());
        if (!m) continue;
        const key = m[1].toLowerCase();
        const val = m[2].replace(/^['"]|['"]$/g, '').trim();
        if (key === 'title') detectedMetadata.title = val;
        else if (key === 'author') detectedMetadata.author = val;
        else if (key === 'era' || key === 'date') detectedMetadata.era = val;
        else if (key === 'description' || key === 'notes') detectedMetadata.description = val;
        else if (key === 'tags') {
          detectedMetadata.tags = val
            .replace(/^\[|\]$/g, '')
            .split(',')
            .map((t) => t.replace(/^['"]|['"]$/g, '').trim())
            .filter(Boolean);
        }
      }
    }
  }

  const blocks: ExtractedBlock[] = [];
  const paragraphs = body.split(/\n{2,}/);
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const hMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      const headingText = collapseWs(hMatch[2].replace(/#+\s*$/, ''));
      if (!detectedMetadata.title && hMatch[1].length === 1) {
        detectedMetadata.title = headingText;
      }
      blocks.push({ kind: 'heading', text: headingText, level: hMatch[1].length });
      continue;
    }
    // Strip light markdown inline formatting
    const cleaned = trimmed
      .replace(/^>\s?/gm, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]{1,3}([^*_`~]+)[*_`~]{1,3}/g, '$1');

    const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 3 && lines.every((l) => l.length <= 72)) {
      blocks.push({ kind: 'poetry', text: lines.join('\n') });
    } else {
      blocks.push({ kind: 'paragraph', text: collapseWs(lines.join(' ')) });
    }
  }

  return {
    format: 'md',
    filename,
    blocks,
    rawText: body,
    detectedMetadata,
    ocrRequired: false,
    warnings: [],
  };
}

export function parsePlainText(text: string, filename: string): RawDocumentExtraction {
  const normalized = text.replace(/\r\n?/g, '\n');
  const blocks = inferBlocksFromPlainText(normalized);
  return {
    format: 'txt',
    filename,
    blocks,
    rawText: normalized,
    detectedMetadata: {},
    ocrRequired: false,
    warnings: [],
  };
}

const HEADING_PREFIX_RE =
  /^(?:CHAPTER|BOOK|PART|SECTION|SERMON|HOMILY|LETTER|EPISTLE|TRACTATE|DISCOURSE|MEDITATION|PSALM|CANTICLE|PROLOGUE|EPILOGUE|PREFACE|INTRODUCTION)\b/i;

function isLikelyPlainHeading(line: string): boolean {
  const t = line.trim();
  if (!t || t.length > 95) return false;
  if (/[.?!,;]$/.test(t) && !/^CHAPTER\b/i.test(t)) return false;
  if (HEADING_PREFIX_RE.test(t)) return true;
  if (/^[IVXLCDM]+\.\s+[A-Z]/.test(t)) return true;
  // Short ALL-CAPS heading (>= 4 letters, mostly uppercase)
  const letters = t.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 4 && letters.length <= 60 && letters === letters.toUpperCase()) {
    return true;
  }
  return false;
}

function inferBlocksFromPlainText(text: string): ExtractedBlock[] {
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  // Re-join hyphenated line wraps (`love-\nly` -> `lovely`)
  const dehyphenated = normalized.replace(/([a-zA-Z])-\n([a-z])/g, '$1$2');

  let chunks = dehyphenated.split(/\n{2,}/);
  // Flat single-newline PDF/TXT fallback: split on heading lines or sentence-ended short lines
  if (chunks.length <= 2 && dehyphenated.length > 1500) {
    const lines = dehyphenated.split('\n');
    const rebuilt: string[] = [];
    let buf: string[] = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t) {
        if (buf.length) {
          rebuilt.push(buf.join(' '));
          buf = [];
        }
        continue;
      }
      if (isLikelyPlainHeading(t)) {
        if (buf.length) {
          rebuilt.push(buf.join(' '));
          buf = [];
        }
        rebuilt.push(t);
        continue;
      }
      buf.push(t);
      if (/[.?!]["”’']?$/.test(t) && t.length < 58 && buf.join(' ').length > 260) {
        rebuilt.push(buf.join(' '));
        buf = [];
      }
    }
    if (buf.length) rebuilt.push(buf.join(' '));
    chunks = rebuilt;
  }

  const blocks: ExtractedBlock[] = [];
  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 1 && isLikelyPlainHeading(lines[0])) {
      blocks.push({ kind: 'heading', text: lines[0], level: 2 });
    } else if (lines.length >= 3 && lines.every((l) => l.length <= 72)) {
      blocks.push({ kind: 'poetry', text: lines.join('\n') });
    } else {
      blocks.push({ kind: 'paragraph', text: collapseWs(lines.join(' ')) });
    }
  }
  return blocks;
}

function inferEraFromDate(dateStr: string): string | undefined {
  const m = /\b(\d{3,4})\b/.exec(dateStr);
  if (!m) return undefined;
  const year = parseInt(m[1], 10);
  if (year < 800) return 'Patristic';
  if (year < 1500) return 'Medieval';
  if (year < 1700) return 'Reformation';
  if (year < 1960) return 'Modern';
  return 'Contemporary';
}

// ── Format Detection & Unified Dispatcher ───────────────────────────────────

export const SUPPORTED_PERSONAL_EXTENSIONS = [
  '.epub',
  '.pdf',
  '.docx',
  '.html',
  '.htm',
  '.md',
  '.markdown',
  '.txt',
] as const;

export function detectPersonalFormat(filename: string): PersonalSourceFormat | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.epub')) return 'epub';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.txt')) return 'txt';
  return null;
}

export function detectPersonalFormatFromMime(
  mimeType: string | null | undefined
): PersonalSourceFormat | null {
  if (!mimeType) return null;
  const clean = mimeType.toLowerCase().split(';')[0].trim();
  if (
    clean === 'application/epub+zip' ||
    clean === 'application/epub' ||
    clean === 'application/x-epub' ||
    clean === 'application/vnd.epub+zip' ||
    clean === 'application/oebps-package+xml'
  ) {
    return 'epub';
  }
  if (clean === 'application/pdf') return 'pdf';
  if (
    clean === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx';
  }
  if (clean === 'text/html' || clean === 'application/xhtml+xml') return 'html';
  if (
    clean === 'text/markdown' ||
    clean === 'text/x-markdown' ||
    clean === 'text/md'
  ) {
    return 'md';
  }
  if (clean === 'text/plain') return 'txt';
  return null;
}

/**
 * Fast header-only format sniffer for partial reads (e.g. first 256 bytes of
 * a cloud/Google Drive file with `application/octet-stream` or `application/zip`).
 * Does NOT require the full file or ZIP End of Central Directory.
 */
export function detectPersonalFormatFromHeaderBytes(
  headerBytes: Uint8Array
): PersonalSourceFormat | null {
  if (headerBytes.length < 4) return null;

  const headAscii = decodeLatin1(
    headerBytes.subarray(0, Math.min(headerBytes.length, 256))
  );
  if (headAscii.includes('%PDF-')) return 'pdf';

  // ZIP local file header: PK\x03\x04
  if (
    headerBytes[0] === 0x50 &&
    headerBytes[1] === 0x4b &&
    (headerBytes[2] === 0x03 || headerBytes[2] === 0x05) &&
    (headerBytes[3] === 0x04 || headerBytes[3] === 0x06)
  ) {
    const lower = headAscii.toLowerCase();
    // Per EPUB spec, `mimetype` containing `application/epub+zip` is the first stored entry
    if (
      lower.includes('application/epub') ||
      lower.includes('meta-inf/container.xml') ||
      lower.includes('mimetype')
    ) {
      return 'epub';
    }
    if (lower.includes('[content_types].xml') || lower.includes('word/')) {
      return 'docx';
    }
    return null;
  }

  // Reject binary payloads
  const sampleLen = Math.min(headerBytes.length, 256);
  let ctrlCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = headerBytes[i];
    if (b === 0) return null;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) ctrlCount++;
  }
  if (ctrlCount / sampleLen > 0.05) return null;

  const text = decodeUtf8(headerBytes).replace(/^\uFEFF/, '').trimStart();
  if (!text) return null;
  if (/^(<!doctype\s+html\b|<html\b|<head\b|<body\b)/i.test(text)) return 'html';
  if (/^---\r?\n/.test(text) || /^#{1,3}\s+\S/m.test(text)) return 'md';
  return 'txt';
}

export function detectPersonalFormatFromBytes(
  bytes: Uint8Array
): PersonalSourceFormat | null {
  if (bytes.length < 4) return null;

  // PDF magic: %PDF- (allow optional leading whitespace/BOM within first 64 bytes)
  const headAscii = decodeLatin1(bytes.subarray(0, Math.min(bytes.length, 64)));
  if (headAscii.includes('%PDF-')) return 'pdf';

  // ZIP container: PK\x03\x04 -> inspect archive entries for EPUB vs DOCX
  if (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06)
  ) {
    try {
      const zip = openZipArchive(bytes);
      const keys = Array.from(zip.entries.keys()).map((k) => k.toLowerCase());
      if (keys.includes('meta-inf/container.xml') || keys.includes('mimetype')) {
        const mt = zip.readText('mimetype')?.trim().toLowerCase() ?? '';
        if (mt.includes('epub') || keys.includes('meta-inf/container.xml')) {
          return 'epub';
        }
      }
      if (keys.includes('word/document.xml')) {
        return 'docx';
      }
    } catch {
      // Not a supported EPUB/DOCX archive
    }
    return null;
  }

  // Reject binary payloads (NUL bytes or high ratio of control characters)
  const sampleLen = Math.min(bytes.length, 2048);
  let ctrlCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0) return null;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
      ctrlCount++;
    }
  }
  if (ctrlCount / sampleLen > 0.05) return null;

  const textSample = decodeUtf8(bytes.subarray(0, Math.min(bytes.length, 4096)))
    .replace(/^\uFEFF/, '')
    .trimStart();
  if (!textSample) return null;

  if (
    /^(<!doctype\s+html\b|<html\b|<head\b|<body\b|<\?xml\b[^>]*>\s*<(?:!doctype\s+html|html)\b)/i.test(
      textSample
    )
  ) {
    return 'html';
  }
  if (
    /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(textSample) ||
    /^#{1,3}\s+\S/m.test(textSample)
  ) {
    return 'md';
  }
  return 'txt';
}

export function extractDocumentFromBytes(
  bytes: Uint8Array,
  filename: string,
  explicitFormat?: PersonalSourceFormat
): RawDocumentExtraction {
  const format =
    explicitFormat ??
    detectPersonalFormat(filename) ??
    detectPersonalFormatFromBytes(bytes);
  if (!format) {
    throw new Error(
      `Unsupported file type for "${filename}". Supported: EPUB, PDF, DOCX, HTML, Markdown, TXT.`
    );
  }
  switch (format) {
    case 'epub':
      return parseEpubBytes(bytes, filename);
    case 'pdf':
      return parsePdfBytes(bytes, filename);
    case 'docx':
      return parseDocxBytes(bytes, filename);
    case 'html':
      return parseHtmlBytes(bytes, filename);
    case 'md':
      return parseMarkdownText(decodeUtf8(bytes), filename);
    case 'txt':
      return parsePlainText(decodeUtf8(bytes), filename);
  }
}

/**
 * Cooperative async EPUB parser that yields to the UI event loop between
 * chapters so large EPUBs never freeze animations, taps, or sheet dismissal.
 */
export async function parseEpubBytesAsync(
  bytes: Uint8Array,
  filename: string,
  options?: AsyncParseOptions
): Promise<RawDocumentExtraction> {
  const warnings: string[] = [];
  const startedAt = Date.now();
  const timeBudgetMs = options?.timeBudgetMs ?? 30_000;
  const zip = openZipArchive(bytes);
  let lastYieldAt = startedAt;

  const maybeYield = async (progressFraction?: number) => {
    const now = Date.now();
    if (now - lastYieldAt >= 16) {
      if (progressFraction !== undefined) {
        options?.onProgress?.(Math.max(0, Math.min(0.99, progressFraction)));
      }
      await yieldEventLoop();
      lastYieldAt = Date.now();
    }
    if (options?.isCancelled?.()) {
      throw new Error('Import cancelled.');
    }
  };

  const containerXml = zip.readText('META-INF/container.xml');
  if (!containerXml) {
    throw new Error('Invalid EPUB: missing META-INF/container.xml');
  }
  const rootfileMatch = /<rootfile\b([^>]*?)\/?>/i.exec(containerXml);
  const opfPath = rootfileMatch ? parseXmlAttributes(rootfileMatch[1])['full-path'] : null;
  if (!opfPath) {
    throw new Error('Invalid EPUB: container.xml has no rootfile full-path');
  }
  const opfXml = zip.readText(opfPath);
  if (!opfXml) {
    throw new Error(`Invalid EPUB: missing OPF package at ${opfPath}`);
  }
  await maybeYield(0.06);

  const baseDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const titles = extractXmlTagText(opfXml, 'title');
  const creators = extractXmlTagText(opfXml, 'creator');
  const dates = extractXmlTagText(opfXml, 'date');
  const subjects = extractXmlTagText(opfXml, 'subject');
  const descriptions = extractXmlTagText(opfXml, 'description');
  const languages = extractXmlTagText(opfXml, 'language');

  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  let epub3NavHref: string | null = null;
  let epub2NcxHref: string | null = null;

  const itemRe = /<item\b([^>]*?)\/?>/gi;
  let im: RegExpExecArray | null;
  while ((im = itemRe.exec(opfXml)) !== null) {
    const attrs = parseXmlAttributes(im[1]);
    if (attrs.id && attrs.href) {
      const mediaType = (attrs['media-type'] ?? '').toLowerCase();
      const properties = (attrs.properties ?? '').toLowerCase();
      manifest.set(attrs.id, { href: attrs.href, mediaType, properties });
      if (properties.split(/\s+/).includes('nav')) epub3NavHref = attrs.href;
      if (mediaType === 'application/x-dtbncx+xml' || /\.ncx$/i.test(attrs.href)) {
        epub2NcxHref = attrs.href;
      }
    }
  }

  let tocEntries: Array<{ title: string; href: string; level: number }> = [];
  if (epub3NavHref) {
    const navPath = joinZipPath(baseDir, epub3NavHref);
    const navHtml = zip.readText(navPath);
    if (navHtml) {
      const navDir = navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/')) : '';
      tocEntries = parseEpub3NavToc(navHtml, navDir);
    }
  }
  if (tocEntries.length === 0 && epub2NcxHref) {
    const ncxPath = joinZipPath(baseDir, epub2NcxHref);
    const ncxXml = zip.readText(ncxPath);
    if (ncxXml) {
      const ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/')) : '';
      tocEntries = parseEpub2NcxToc(ncxXml, ncxDir);
    }
  }

  const tocByPath = new Map<string, { title: string; level: number; compositeTitle: string }>();
  let currentLevel1Title: string | null = null;
  for (const entry of tocEntries) {
    const key = safeDecodeUri(entry.href).toLowerCase();
    if (entry.level === 1) currentLevel1Title = entry.title;
    const compositeTitle =
      entry.level >= 2 && currentLevel1Title && currentLevel1Title !== entry.title
        ? `${currentLevel1Title} — ${entry.title}`
        : entry.title;
    if (!tocByPath.has(key)) {
      tocByPath.set(key, { title: entry.title, level: entry.level, compositeTitle });
    }
  }

  const spineIds: string[] = [];
  const spineRe = /<itemref\b([^>]*?)\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = spineRe.exec(opfXml)) !== null) {
    const attrs = parseXmlAttributes(sm[1]);
    if (attrs.idref && attrs.linear !== 'no') spineIds.push(attrs.idref);
  }

  const blocks: ExtractedBlock[] = [];
  const footnotes: Record<string, string> = {};
  const detectedToc: Array<{ title: string; level: number; href?: string; blockIndex?: number }> = [];
  const auxCounts: Record<Exclude<EpubSpineRole, 'primary'>, number> = {
    footnotes: 0,
    crossrefs: 0,
    studynotes: 0,
    index: 0,
  };
  let pendingToc: { title: string; level: number; compositeTitle: string } | null = null;
  const hasRichOfficialToc = tocByPath.size >= 5;
  let chapterCount = 0;
  let hitTimeBudget = false;

  for (let idx = 0; idx < spineIds.length; idx++) {
    if (Date.now() - startedAt > timeBudgetMs) {
      hitTimeBudget = true;
      break;
    }
    const item = manifest.get(spineIds[idx]);
    if (!item) continue;
    const isHtml = item.mediaType.includes('html') || /\.(xhtml|html|htm)$/i.test(item.href);
    if (!isHtml) continue;
    if (item.properties.split(/\s+/).includes('nav')) continue;

    const entryPath = joinZipPath(baseDir, item.href);
    const html = zip.readText(entryPath);
    if (!html) {
      warnings.push(`Skipped missing spine file: ${item.href}`);
      continue;
    }

    const tocMatch = tocByPath.get(safeDecodeUri(entryPath).toLowerCase());
    const role = classifyEpubSpineRole(entryPath, html, Boolean(tocMatch));
    if (role !== 'primary') {
      auxCounts[role]++;
      if (role === 'footnotes') {
        extractEpubAsideFootnotesMap(html, footnotes);
      }
      if (role === 'index' && tocMatch) {
        pendingToc = tocMatch;
      }
      await maybeYield(0.08 + 0.9 * ((idx + 1) / Math.max(1, spineIds.length)));
      continue;
    }

    extractEpubAsideFootnotesMap(html, footnotes);
    const parsed = extractHtmlBlocks(html);
    if (parsed.blocks.length === 0) continue;
    chapterCount++;

    const effectiveToc = tocMatch ?? pendingToc;
    pendingToc = null;
    const startBlockIdx = blocks.length;

    if (effectiveToc) {
      detectedToc.push({
        title: effectiveToc.title,
        level: effectiveToc.level,
        href: entryPath,
        blockIndex: startBlockIdx,
      });
      blocks.push({
        kind: 'heading',
        text: effectiveToc.compositeTitle,
        level: effectiveToc.level,
        isTocHeading: true,
      });
    } else {
      const hasHeading = parsed.blocks.some((b) => b.kind === 'heading');
      if (
        !hasHeading &&
        parsed.title &&
        parsed.title.toLowerCase() !== (titles[0] ?? '').toLowerCase() &&
        parsed.title.length <= 120
      ) {
        detectedToc.push({
          title: parsed.title,
          level: 2,
          href: entryPath,
          blockIndex: startBlockIdx,
        });
        blocks.push({ kind: 'heading', text: parsed.title, level: 2, isTocHeading: true });
      }
    }

    if (hasRichOfficialToc) {
      for (const b of parsed.blocks) {
        if (b.kind === 'heading' && (b.level ?? 2) === 2) {
          blocks.push({ ...b, level: 3 });
        } else {
          blocks.push(b);
        }
      }
    } else {
      blocks.push(...parsed.blocks);
    }
    await maybeYield(0.08 + 0.9 * ((idx + 1) / Math.max(1, spineIds.length)));
  }

  if (hitTimeBudget) {
    warnings.push(
      'This EPUB is unusually large; Resonance imported the extracted chapters so far to keep your phone responsive.'
    );
  }
  const auxSummary = formatAuxiliarySummary(auxCounts);
  if (auxSummary) warnings.push(auxSummary);

  const coverImage = extractEpubCoverImage(zip, opfXml, baseDir, manifest);
  const rawText = options?.includeRawText === false ? '' : blocks.map((b) => b.text).join('\n\n');
  const detectedMetadata: DetectedDocumentMetadata = {
    title: titles[0],
    author: creators[0],
    era: dates[0] ? inferEraFromDate(dates[0]) : undefined,
    language: languages[0],
    description: descriptions[0],
    tags: subjects.slice(0, 8),
    chapterCount: detectedToc.length || chapterCount,
  };
  if (blocks.length === 0) {
    warnings.push('No readable text blocks found in EPUB spine.');
  }

  options?.onProgress?.(1);
  return {
    format: 'epub',
    filename,
    blocks,
    rawText,
    detectedMetadata,
    detectedToc: detectedToc.length > 0 ? detectedToc : undefined,
    ...(coverImage ? { coverImage } : {}),
    ...(Object.keys(footnotes).length > 0 ? { footnotes } : {}),
    ocrRequired: false,
    warnings,
  };
}

/**
 * Cooperative async document extractor — yields between PDF streams and EPUB
 * chapters so React Native never freezes while loading large books into Library.
 */
export async function extractDocumentFromBytesAsync(
  bytes: Uint8Array,
  filename: string,
  explicitFormat?: PersonalSourceFormat,
  options?: AsyncParseOptions
): Promise<RawDocumentExtraction> {
  const format =
    explicitFormat ??
    detectPersonalFormat(filename) ??
    detectPersonalFormatFromBytes(bytes);
  if (!format) {
    throw new Error(
      `Unsupported file type for "${filename}". Supported: EPUB, PDF, DOCX, HTML, Markdown, TXT.`
    );
  }
  switch (format) {
    case 'epub':
      return parseEpubBytesAsync(bytes, filename, options);
    case 'pdf':
      return parsePdfBytesAsync(bytes, filename, options);
    case 'docx': {
      options?.onProgress?.(0.3);
      await yieldEventLoop();
      const res = parseDocxBytes(bytes, filename, { includeRawText: options?.includeRawText });
      options?.onProgress?.(1);
      return res;
    }
    case 'html': {
      options?.onProgress?.(0.3);
      await yieldEventLoop();
      const res = parseHtmlBytes(bytes, filename);
      options?.onProgress?.(1);
      return res;
    }
    case 'md': {
      options?.onProgress?.(0.3);
      await yieldEventLoop();
      const res = parseMarkdownText(decodeUtf8(bytes), filename);
      options?.onProgress?.(1);
      return res;
    }
    case 'txt': {
      options?.onProgress?.(0.3);
      await yieldEventLoop();
      const res = parsePlainText(decodeUtf8(bytes), filename);
      options?.onProgress?.(1);
      return res;
    }
  }
}
