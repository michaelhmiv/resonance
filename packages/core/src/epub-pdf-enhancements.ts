/**
 * Pure-TypeScript EPUB & PDF structural enhancement utilities for Resonance.
 *
 * Extracted as a focused module so both sync and async parsers share one
 * source of truth for:
 *   - Single-pass, code-point-safe HTML entity decoding
 *   - EPUB spine apparatus classification (footnotes, crossrefs, studynotes, index/boilerplate)
 *   - EPUB 3 `<aside epub:type="footnote|endnote">` & inline apparatus badge scrubbing
 *   - Inline HTML -> UTF-16 `InlineSpan[]` extraction (italic, bold, boldItalic, smallcaps, sup)
 *   - PDF `/Outlines` bookmark tree extraction (literal, UTF-16BE, PDF 2.0 UTF-8, & `/ObjStm`)
 *   - PDF soft-hyphen & line-wrap de-hyphenation
 */

import type { InlineSpan, TocEntry } from './types';

export type EpubSpineRole =
  | 'primary'
  | 'footnotes'
  | 'crossrefs'
  | 'studynotes'
  | 'index';

const EPUB_PATH_FOOTNOTES_RE =
  /(?:^|[._/-])(footnotes?|endnotes?|rearnotes?)(?:[._/-]|\.x?html?$)/i;
const EPUB_PATH_CROSSREFS_RE =
  /(?:^|[._/-])(crossrefs?|cross[-_]?references?)(?:[._/-]|\.x?html?$)/i;
const EPUB_PATH_STUDYNOTES_RE =
  /(?:^|[._/-])(studynotes?|study[-_]?notes?)(?:[._/-]|\.x?html?$)/i;
// Short/ambiguous names like `lot` (List of Tables vs. biblical "Lot") or `cover`
// require a full basename match so chapters like `ch04-lot.xhtml` are never dropped.
const EPUB_PATH_INDEX_EXACT_RE =
  /(?:^|\/)(?:loi|lot|cover)(?:\.x?html?)$/i;
const EPUB_PATH_INDEX_RE =
  /(?:^|[._/-])(colophon|uncopyright|imprint|halftitlepage|titlepage|front[-_]?cover|back[-_]?cover)(?:[._/-]|\.x?html?$)/i;

const EPUB_TYPE_FOOTNOTES_RE = /\b(?:footnotes?|endnotes?|rearnotes?)\b/i;
const EPUB_TYPE_INDEX_RE =
  /\b(?:loi|lot|index|toc|landmarks|colophon|copyright-page|imprint|cover|titlepage|halftitlepage)\b/i;

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
  mdash: '\u2014',
  ndash: '\u2013',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  hellip: '\u2026',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  sect: '\u00a7',
  para: '\u00b6',
  dagger: '\u2020',
  bull: '\u2022',
  middot: '\u00b7',
  laquo: '\u00ab',
  raquo: '\u00bb',
  deg: '\u00b0',
  times: '\u00d7',
  plusmn: '\u00b1',
};

function safeFromCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return '';
  try {
    return String.fromCodePoint(cp);
  } catch {
    return '';
  }
}

/** Single-pass, code-point-safe HTML/XML entity decoder (never double-unescapes). */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (_m, ent: string) => {
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const cp = parseInt(ent.slice(2), 16);
      return safeFromCodePoint(cp);
    }
    if (ent.startsWith('#')) {
      const cp = parseInt(ent.slice(1), 10);
      return safeFromCodePoint(cp);
    }
    if (ent === 'Dagger') return '\u2021';
    return HTML_ENTITIES[ent.toLowerCase()] ?? '';
  });
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Extract `epub:type` values strictly from root structural containers (`<html>`,
 * `<body>`, or an immediately-nested wrapper `<section>`/`<div>`) so inline
 * `<aside epub:type="footnote">` elements inside normal chapters never trigger
 * file-level apparatus classification.
 */
function extractRootEpubTypes(html: string): string {
  const types: string[] = [];
  const headSlice = html.slice(0, 4096);

  const htmlTag = /<html\b([^>]*)>/i.exec(headSlice);
  if (htmlTag) {
    const m = /epub:type\s*=\s*["']([^"']+)["']/i.exec(htmlTag[1]);
    if (m) types.push(m[1]);
  }

  const bodyTag = /<body\b([^>]*)>/i.exec(headSlice);
  if (bodyTag) {
    const m = /epub:type\s*=\s*["']([^"']+)["']/i.exec(bodyTag[1]);
    if (m) types.push(m[1]);

    // Check optional immediate wrapper <section> or <div> directly inside <body>
    const afterBody = headSlice.slice(bodyTag.index + bodyTag[0].length);
    const wrapper = /^(?:\s|<!--[\s\S]*?-->)*<(?:section|div)\b([^>]*)>/i.exec(afterBody);
    if (wrapper) {
      const wm = /epub:type\s*=\s*["']([^"']+)["']/i.exec(wrapper[1]);
      if (wm) types.push(wm[1]);
    }
  }

  return types.join(' ');
}

/**
 * Classify an EPUB spine XHTML file as primary reading prose vs. auxiliary
 * reference apparatus (footnotes, cross-references, study notes, or index/boilerplate).
 */
export function classifyEpubSpineRole(
  entryPath: string,
  html: string,
  isInToc: boolean
): EpubSpineRole {
  const normPath = safeDecode(entryPath).toLowerCase();

  if (EPUB_PATH_FOOTNOTES_RE.test(normPath)) return 'footnotes';
  if (EPUB_PATH_CROSSREFS_RE.test(normPath)) return 'crossrefs';
  if (EPUB_PATH_STUDYNOTES_RE.test(normPath)) return 'studynotes';
  if (EPUB_PATH_INDEX_EXACT_RE.test(normPath) || EPUB_PATH_INDEX_RE.test(normPath)) {
    return 'index';
  }

  const rootEpubTypes = extractRootEpubTypes(html);
  if (rootEpubTypes) {
    if (EPUB_TYPE_FOOTNOTES_RE.test(rootEpubTypes)) return 'footnotes';
    if (EPUB_TYPE_INDEX_RE.test(rootEpubTypes)) return 'index';
  }

  if (/\.main\.x?html?$/i.test(normPath)) {
    const linkCount = (html.match(/<a\b/gi) ?? []).length;
    const pCount = (html.match(/<p\b/gi) ?? []).length;
    if (
      /class\s*=\s*["'][^"']*index[^"']*["']/i.test(html) ||
      (linkCount >= 5 && pCount <= 20)
    ) {
      return 'index';
    }
  }

  if (!isInToc) {
    const noteHeadingHits = (
      html.match(
        /<h[3-6]\b[^>]*>[^<]*(?:Footnote|Cross-reference|Endnote|Study\s+Note)[^<]*\(<small><a\b/gi
      ) ?? []
    ).length;
    if (noteHeadingHits >= 2) {
      return /cross-?ref/i.test(html.slice(0, 1500)) ? 'crossrefs' : 'footnotes';
    }
    const backLinkHits = (
      html.match(/<a\b[^>]*>\s*(?:Back|↩|↑|Return)\s*<\/a>/gi) ?? []
    ).length;
    if (backLinkHits >= 5) return 'footnotes';
  }

  return 'primary';
}

export function formatAuxiliarySummary(
  counts: Record<Exclude<EpubSpineRole, 'primary'>, number>
): string | null {
  const total =
    counts.footnotes + counts.crossrefs + counts.studynotes + counts.index;
  if (total === 0) return null;
  const parts: string[] = [];
  if (counts.footnotes > 0) parts.push(`${counts.footnotes} footnote`);
  if (counts.crossrefs > 0) parts.push(`${counts.crossrefs} cross-reference`);
  if (counts.studynotes > 0) parts.push(`${counts.studynotes} study-note`);
  if (counts.index > 0) parts.push(`${counts.index} index/frontmatter`);
  return `Separated ${total} auxiliary apparatus file${total === 1 ? '' : 's'} (${parts.join(', ')}) from main reading chapters.`;
}

function containsAsciiCI(haystack: string, needleLower: string): boolean {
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

/** Strip EPUB 3 pop-up `<aside epub:type="footnote|endnote|rearnote|note">` blocks from HTML body. */
export function stripEpubAsideNotes(bodyHtml: string): string {
  if (!containsAsciiCI(bodyHtml, '<aside')) return bodyHtml;
  return bodyHtml.replace(
    /<aside\b[^>]*epub:type\s*=\s*["'][^"']*\b(?:footnote|endnote|rearnote|note)\b[^"']*["'][^>]*>[\s\S]*?<\/aside>/gi,
    ' '
  );
}

/**
 * Remove `<span class="...">...</span>` elements matching `classRe`, handling
 * nested `<span>` elements cleanly so non-greedy regexes cannot leave dangling tags.
 */
function stripBalancedSpanByClass(html: string, classRe: RegExp): string {
  if (!containsAsciiCI(html, '<span')) return html;
  const openRe = /<span\b([^>]*)>/gi;
  let result = '';
  let cursor = 0;

  while (cursor < html.length) {
    openRe.lastIndex = cursor;
    const m = openRe.exec(html);
    if (!m) {
      result += html.slice(cursor);
      break;
    }

    const attrs = m[1] ?? '';
    const isSelfClosing = /\/\s*$/.test(attrs);
    const clsMatch = /class\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!clsMatch || !classRe.test(clsMatch[1])) {
      result += html.slice(cursor, m.index + m[0].length);
      cursor = m.index + m[0].length;
      continue;
    }

    result += html.slice(cursor, m.index);
    if (isSelfClosing) {
      cursor = m.index + m[0].length;
      continue;
    }

    // Walk balanced <span> / </span> pairs until depth returns to 0
    const spanTokenRe = /<(\/?)span\b([^>]*)>/gi;
    spanTokenRe.lastIndex = m.index + m[0].length;
    let depth = 1;
    let endPos = html.length;
    let sm: RegExpExecArray | null;
    while ((sm = spanTokenRe.exec(html)) !== null) {
      if (sm[1] === '/') {
        depth--;
        if (depth === 0) {
          endPos = sm.index + sm[0].length;
          break;
        }
      } else if (!/\/\s*$/.test(sm[2] ?? '')) {
        depth++;
      }
    }
    cursor = endPos;
  }

  return result;
}

/**
 * Parse inline HTML tags inside a block element into clean text + accurate
 * UTF-16 `InlineSpan[]` offsets (italic, bold, boldItalic, smallcaps, sup),
 * while stripping inline study-apparatus clutter (`[†]`, `[^]`, crossref letters,
 * noteref badges) and ensuring clean spacing around verse/chapter numbers.
 */
export function extractInlineTextAndSpans(rawInnerHtml: string): {
  text: string;
  spans: InlineSpan[];
} {
  if (!rawInnerHtml.includes('<')) {
    const decoded = rawInnerHtml.includes('&')
      ? decodeHtmlEntities(rawInnerHtml)
      : rawInnerHtml;
    return { text: collapseWs(decoded), spans: [] };
  }

  const withoutCrossrefs = containsAsciiCI(rawInnerHtml, 'crossref')
    ? stripBalancedSpanByClass(rawInnerHtml, /crossref/i)
    : rawInnerHtml;

  let cleaned = withoutCrossrefs;
  if (containsAsciiCI(cleaned, '<a')) {
    cleaned = cleaned
      .replace(
        /<a\b[^>]*epub:type\s*=\s*["'][^"']*\bnoteref\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi,
        ''
      )
      .replace(
        /<a\b[^>]*href\s*=\s*["'][^"']*(?:footnotes?|crossrefs?|studynotes?|endnotes?)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi,
        (full, inner: string) => {
          // Strip short apparatus markers (`[†]`, `[^]`, `a`, `1`, `*`, `Note 1`)
          // while preserving genuine multi-word prose links.
          const visible = collapseWs(decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')));
          if (!visible) return '';
          if (visible.length <= 10 && !(/\s/.test(visible) && visible.length > 6)) {
            return '';
          }
          return full;
        }
      )
      .replace(
        /<a\b[^>]*href\s*=\s*["'][^"']*#hs\d+[^"']*["'][^>]*>\s*\[\^\]\s*<\/a>/gi,
        ''
      );
  }
  if (containsAsciiCI(cleaned, '<br')) {
    cleaned = cleaned.replace(/<br\s*\/?>/gi, '\n');
  }

  const tokenRe = /<(\/?)(em|i|strong|b|sup|span)\b([^>]*)>|<[^>]+>/gi;
  let out = '';
  const spans: InlineSpan[] = [];
  let italicDepth = 0;
  let boldDepth = 0;
  let supDepth = 0;
  let smallcapsDepth = 0;
  const spanStack: Array<{ isSc: boolean; isNumBadge: boolean }> = [];
  let pendingSpaceAfterBadge = false;

  let activeStart = -1;
  let activeKind: InlineSpan['kind'] | null = null;

  const currentKind = (): InlineSpan['kind'] | null => {
    if (supDepth > 0) return 'sup';
    if (smallcapsDepth > 0) return 'smallcaps';
    if (boldDepth > 0 && italicDepth > 0) return 'boldItalic';
    if (boldDepth > 0) return 'bold';
    if (italicDepth > 0) return 'italic';
    return null;
  };

  const syncSpan = () => {
    const next = currentKind();
    if (next === activeKind) return;
    if (activeKind !== null && activeStart >= 0 && out.length > activeStart) {
      spans.push({ start: activeStart, end: out.length, kind: activeKind });
    }
    activeKind = next;
    activeStart = next !== null ? out.length : -1;
  };

  const appendText = (rawSeg: string) => {
    const seg = decodeHtmlEntities(rawSeg);
    if (!seg) return;
    if (pendingSpaceAfterBadge) {
      if (out.length > 0 && !/\s$/.test(out) && /^[^\s.,;:!?)}\]]/.test(seg)) {
        out += ' ';
        // Keep a newly opened span starting at the first real char, not the inserted separator
        if (activeStart === out.length - 1) {
          activeStart = out.length;
        }
      }
      pendingSpaceAfterBadge = false;
    }
    out += seg;
  };

  let lastIdx = 0;
  let tm: RegExpExecArray | null;
  while ((tm = tokenRe.exec(cleaned)) !== null) {
    if (tm.index > lastIdx) {
      appendText(cleaned.slice(lastIdx, tm.index));
    }
    lastIdx = tokenRe.lastIndex;

    const tag = tm[2]?.toLowerCase();
    if (!tag) continue;
    const isClose = tm[1] === '/';
    // Ignore self-closing XHTML tags (`<i class="orn"/>`, `<span id="p12"/>`)
    if (!isClose && /\/\s*>$/.test(tm[0])) continue;

    if (tag === 'em' || tag === 'i') {
      italicDepth = isClose ? Math.max(0, italicDepth - 1) : italicDepth + 1;
      syncSpan();
    } else if (tag === 'strong' || tag === 'b') {
      boldDepth = isClose ? Math.max(0, boldDepth - 1) : boldDepth + 1;
      syncSpan();
    } else if (tag === 'sup') {
      supDepth = isClose ? Math.max(0, supDepth - 1) : supDepth + 1;
      syncSpan();
    } else if (tag === 'span') {
      if (isClose) {
        const entry = spanStack.pop();
        if (entry?.isSc) smallcapsDepth = Math.max(0, smallcapsDepth - 1);
        if (entry?.isNumBadge) pendingSpaceAfterBadge = true;
      } else {
        const clsMatch = /class\s*=\s*["']([^"']+)["']/i.exec(tm[3] ?? '');
        const tokens = (clsMatch?.[1] ?? '')
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean);
        const isSc = tokens.some(
          (t) =>
            t === 'sc' ||
            t === 'smcap' ||
            t === 'smallcap' ||
            t === 'smallcaps' ||
            t === 'small-cap' ||
            t === 'small-caps' ||
            t === 'divine-name' ||
            t === 'lord' ||
            t === 'yhwh' ||
            t.includes('small-cap') ||
            t.includes('smallcap') ||
            t.includes('divine-name')
        );
        const isNumBadge = tokens.some(
          (t) =>
            t.includes('verse-num') ||
            t.includes('chapter-num') ||
            t.includes('book-name')
        );
        spanStack.push({ isSc, isNumBadge });
        if (isSc) smallcapsDepth++;
      }
      syncSpan();
    }
  }

  if (lastIdx < cleaned.length) {
    appendText(cleaned.slice(lastIdx));
  }
  if (activeKind !== null && activeStart >= 0 && out.length > activeStart) {
    spans.push({ start: activeStart, end: out.length, kind: activeKind });
  }

  let normText = '';
  const charMap = new Int32Array(out.length + 1);
  let prevWasSpace = true;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    charMap[i] = normText.length;
    if (ch === '\n') {
      if (normText.endsWith(' ')) normText = normText.slice(0, -1);
      normText += '\n';
      prevWasSpace = true;
    } else if (/\s/.test(ch)) {
      if (!prevWasSpace) {
        normText += ' ';
        prevWasSpace = true;
      }
    } else {
      normText += ch;
      prevWasSpace = false;
    }
  }
  charMap[out.length] = normText.length;

  // Account for any leading whitespace/newlines removed by trim() so UTF-16 span offsets stay exact
  const trimmedStart = normText.trimStart();
  const leadTrim = normText.length - trimmedStart.length;
  const finalText = trimmedStart.trimEnd();

  const remapped: InlineSpan[] = [];
  for (const sp of spans) {
    let s = Math.max(0, Math.min(finalText.length, (charMap[sp.start] ?? 0) - leadTrim));
    let e = Math.max(
      s,
      Math.min(finalText.length, (charMap[sp.end] ?? normText.length) - leadTrim)
    );
    while (s < e && /\s/.test(finalText[s])) s++;
    while (e > s && /\s/.test(finalText[e - 1])) e--;
    if (e > s) {
      remapped.push({ start: s, end: e, kind: sp.kind });
    }
  }

  return { text: finalText, spans: remapped };
}

function decodeLatin1Window(bytes: Uint8Array): string {
  const parts: string[] = [];
  const step = 4096;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    parts.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return parts.join('');
}

function findAsciiSequence(
  haystack: Uint8Array,
  needleStr: string,
  fromIndex = 0
): number {
  const nLen = needleStr.length;
  if (nLen === 0 || haystack.length < nLen) return -1;
  const first = needleStr.charCodeAt(0);
  const limit = haystack.length - nLen;
  outer: for (let i = fromIndex; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needleStr.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

function decodePdfDocPunct(s: string): string {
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

function decodePdfStringBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let s = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return collapseWs(s);
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf &&
    typeof TextDecoder !== 'undefined'
  ) {
    return collapseWs(new TextDecoder('utf-8').decode(bytes.subarray(3)));
  }
  return collapseWs(decodePdfDocPunct(decodeLatin1Window(bytes)));
}

function decodeOutlineHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return decodePdfStringBytes(bytes);
}

function decodeOutlineLiteral(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      bytes.push(raw.charCodeAt(i) & 0xff);
      continue;
    }
    i++;
    if (i >= raw.length) break;
    const next = raw[i];
    if (next === 'n') bytes.push(0x20);
    else if (next === 'r') bytes.push(0x20);
    else if (next === 't') bytes.push(0x20);
    else if (next === 'b') bytes.push(0x08);
    else if (next === 'f') bytes.push(0x0c);
    else if (next === '\n') {
      // escaped line continuation
    } else if (next === '\r') {
      if (raw[i + 1] === '\n') i++;
    } else if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      bytes.push(parseInt(oct, 8) & 0xff);
    } else {
      bytes.push(next.charCodeAt(0) & 0xff);
    }
  }
  return decodePdfStringBytes(new Uint8Array(bytes));
}

/**
 * Parse a PDF `/Title` value supporting balanced nested parentheses in literal
 * strings (e.g. `(Chapter 1 (Introduction))`) as well as whitespace-tolerant hex strings.
 */
function parsePdfTitleFromDict(body: string): string | null {
  const keyMatch = /\/Title\s*/.exec(body);
  if (!keyMatch) return null;
  let pos = keyMatch.index + keyMatch[0].length;
  if (pos >= body.length) return null;

  if (body[pos] === '<' && body[pos + 1] !== '<') {
    const end = body.indexOf('>', pos + 1);
    if (end < 0 || end - pos > 1200) return null;
    const hex = body.slice(pos + 1, end);
    if (!/^[0-9a-fA-F\s]+$/.test(hex)) return null;
    const decoded = decodeOutlineHex(hex);
    return decoded || null;
  }

  if (body[pos] === '(') {
    pos++;
    let depth = 1;
    let raw = '';
    const limit = Math.min(body.length, pos + 600);
    while (pos < limit && depth > 0) {
      const ch = body[pos++];
      if (ch === '\\' && pos < limit) {
        raw += ch + body[pos++];
      } else if (ch === '(') {
        depth++;
        raw += ch;
      } else if (ch === ')') {
        depth--;
        if (depth > 0) raw += ch;
      } else {
        raw += ch;
      }
    }
    if (depth !== 0) return null;
    const decoded = decodeOutlineLiteral(raw);
    return decoded || null;
  }

  return null;
}

interface PdfOutlineNode {
  title?: string;
  first?: string;
  next?: string;
  parent?: string;
}

function collectOutlineNodesFromText(
  sample: string,
  nodes: Map<string, PdfOutlineNode>
): string | null {
  let rootObjId: string | null = null;
  const objRe = /(\d+)\s+\d+\s+obj\b([\s\S]{0,2000}?)endobj/g;
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(sample)) !== null) {
    const objId = m[1];
    const body = m[2];
    if (/\/Type\s*\/Outlines\b/.test(body)) {
      const firstM = /\/First\s+(\d+)\s+\d+\s+R/.exec(body);
      if (firstM) {
        rootObjId = objId;
        nodes.set(objId, { first: firstM[1] });
      }
      continue;
    }
    if (!/\/Title\s*(?:\(|<)/.test(body) || !/\/Parent\s+\d+\s+\d+\s+R/.test(body)) {
      continue;
    }
    const title = parsePdfTitleFromDict(body);
    if (!title) continue;
    nodes.set(objId, {
      title,
      first: /\/First\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
      next: /\/Next\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
      parent: /\/Parent\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
    });
  }
  return rootObjId;
}

/**
 * Fallback scanner for PDF 1.5+ compressed object streams (`/Type /ObjStm`) so
 * modern PDFs produced by InDesign, LaTeX, Word, or Chrome still yield `/Outlines`.
 */
function collectOutlineNodesFromObjStms(
  bytes: Uint8Array,
  inflateFn: (src: Uint8Array, maxBytes?: number) => Uint8Array,
  nodes: Map<string, PdfOutlineNode>
): string | null {
  let rootObjId: string | null = null;
  let cursor = 0;
  let scanned = 0;
  const maxObjStms = 96;

  while (cursor < bytes.length && scanned < maxObjStms) {
    const idx = findAsciiSequence(bytes, '/ObjStm', cursor);
    if (idx < 0) break;
    cursor = idx + 7;
    scanned++;

    const dictStart = Math.max(0, idx - 256);
    const streamIdx = findAsciiSequence(bytes, 'stream', idx);
    if (streamIdx < 0 || streamIdx - idx > 512) continue;
    const dictHeader = decodeLatin1Window(bytes.subarray(dictStart, streamIdx));
    if (!/\/Type\s*\/ObjStm\b/.test(dictHeader)) continue;
    const nMatch = /\/N\s+(\d+)/.exec(dictHeader);
    const firstMatch = /\/First\s+(\d+)/.exec(dictHeader);
    if (!nMatch || !firstMatch) continue;
    const objCount = parseInt(nMatch[1], 10);
    const firstOffset = parseInt(firstMatch[1], 10);
    if (!Number.isFinite(objCount) || objCount <= 0 || objCount > 5000) continue;

    let dataStart = streamIdx + 6;
    if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) dataStart += 2;
    else if (bytes[dataStart] === 0x0a) dataStart += 1;
    else continue;

    const endStreamIdx = findAsciiSequence(bytes, 'endstream', dataStart);
    if (endStreamIdx < 0) break;
    cursor = endStreamIdx + 9;

    let endData = endStreamIdx;
    if (endData > dataStart && bytes[endData - 1] === 0x0a) endData--;
    if (endData > dataStart && bytes[endData - 1] === 0x0d) endData--;
    const sliceLen = endData - dataStart;
    if (sliceLen <= 0 || sliceLen > 512 * 1024) continue;

    let text = '';
    try {
      const rawSlice = bytes.subarray(dataStart, endData);
      const decoded = /\/FlateDecode\b/.test(dictHeader)
        ? inflateFn(rawSlice, 1024 * 1024)
        : rawSlice;
      text = decodeLatin1Window(decoded);
    } catch {
      continue;
    }

    if (!text.includes('/Outlines') && !text.includes('/Title')) continue;
    const headerNums = text
      .slice(0, firstOffset)
      .trim()
      .split(/\s+/)
      .map((s) => parseInt(s, 10));
    if (headerNums.length < objCount * 2) continue;

    for (let i = 0; i < objCount; i++) {
      const objId = String(headerNums[i * 2]);
      const relOffset = headerNums[i * 2 + 1];
      const start = firstOffset + relOffset;
      const end =
        i + 1 < objCount ? firstOffset + headerNums[(i + 1) * 2 + 1] : text.length;
      if (start < 0 || end <= start || start >= text.length) continue;
      const body = text.slice(start, Math.min(text.length, end));
      if (/\/Type\s*\/Outlines\b/.test(body)) {
        const firstM = /\/First\s+(\d+)\s+\d+\s+R/.exec(body);
        if (firstM) {
          rootObjId = objId;
          nodes.set(objId, { first: firstM[1] });
        }
        continue;
      }
      if (!/\/Title\s*(?:\(|<)/.test(body) || !/\/Parent\s+\d+\s+\d+\s+R/.test(body)) {
        continue;
      }
      const title = parsePdfTitleFromDict(body);
      if (!title) continue;
      nodes.set(objId, {
        title,
        first: /\/First\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
        next: /\/Next\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
        parent: /\/Parent\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
      });
    }
  }

  return rootObjId;
}

/**
 * Extract hierarchical PDF `/Outlines` bookmark tree (up to 3 levels) directly
 * from PDF indirect objects (and optionally PDF 1.5+ `/ObjStm` streams).
 * Supports literal (including balanced parentheses & octal escapes), UTF-16BE,
 * and PDF 2.0 UTF-8 titles.
 */
export function extractPdfOutlines(
  bytes: Uint8Array,
  inflateFn?: (src: Uint8Array, maxBytes?: number) => Uint8Array
): TocEntry[] {
  const hasOutlines = findAsciiSequence(bytes, '/Outlines') >= 0;
  const hasObjStm = inflateFn ? findAsciiSequence(bytes, '/ObjStm') >= 0 : false;
  if (!hasOutlines && !hasObjStm) return [];

  const nodes = new Map<string, PdfOutlineNode>();
  let rootObjId: string | null = null;

  const maxScan = 4 * 1024 * 1024;
  if (hasOutlines) {
    if (bytes.length <= maxScan) {
      rootObjId = collectOutlineNodesFromText(decodeLatin1Window(bytes), nodes);
    } else {
      const headRoot = collectOutlineNodesFromText(
        decodeLatin1Window(bytes.subarray(0, 1024 * 1024)),
        nodes
      );
      const tailRoot = collectOutlineNodesFromText(
        decodeLatin1Window(bytes.subarray(bytes.length - 2 * 1024 * 1024)),
        nodes
      );
      rootObjId = tailRoot ?? headRoot;

      // If `/Outlines` lives in the middle of a large (>4 MB) PDF, decode a targeted window around it
      if (!rootObjId) {
        const midIdx = findAsciiSequence(bytes, '/Outlines', 1024 * 1024);
        if (midIdx > 0 && midIdx < bytes.length - 2 * 1024 * 1024) {
          const winStart = Math.max(0, midIdx - 512 * 1024);
          const winEnd = Math.min(bytes.length, midIdx + 1024 * 1024);
          rootObjId = collectOutlineNodesFromText(
            decodeLatin1Window(bytes.subarray(winStart, winEnd)),
            nodes
          );
        }
      }
    }
  }

  if ((!rootObjId || nodes.size <= 1) && inflateFn && hasObjStm) {
    const stmRoot = collectOutlineNodesFromObjStms(bytes, inflateFn, nodes);
    if (stmRoot) rootObjId = stmRoot;
  }

  if (!rootObjId || nodes.size <= 1) return [];

  const entries: TocEntry[] = [];
  const visited = new Set<string>();
  const walk = (nodeId: string | undefined, level: number) => {
    let cur = nodeId;
    while (cur && !visited.has(cur) && entries.length < 400) {
      visited.add(cur);
      const node = nodes.get(cur);
      if (!node) break;
      if (node.title) {
        entries.push({ title: node.title, level: Math.max(1, Math.min(3, level)) });
      }
      if (node.first && level < 3) walk(node.first, level + 1);
      cur = node.next;
    }
  };

  walk(nodes.get(rootObjId)?.first, 1);
  return entries;
}

/**
 * Rejoin soft-hyphenated line wraps common in typeset book PDFs (e.g. "forgive-\nness"),
 * without corrupting valid inline suspended hyphens ("pre- and post-exilic") or dashes.
 */
export function dehyphenatePdfText(text: string): string {
  return text
    .replace(/\u00ad/g, '')
    .replace(/([A-Za-z\u00C0-\u024F]{2,})-\s*\n\s*([a-z\u00DF-\u024F]{2,})/g, '$1$2');
}
