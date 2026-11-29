/**
 * Pure-TypeScript EPUB & PDF structural enhancement utilities for Resonance.
 *
 * Extracted as a focused module so both sync and async parsers share one
 * source of truth for:
 *   - EPUB spine apparatus classification (footnotes, crossrefs, studynotes, index/boilerplate)
 *   - EPUB 3 `<aside epub:type="footnote|endnote">` & inline apparatus badge scrubbing
 *   - Inline HTML -> UTF-16 `InlineSpan[]` extraction (italic, bold, smallcaps, sup)
 *   - PDF `/Outlines` bookmark tree extraction (literal, UTF-16BE, PDF 2.0 UTF-8)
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
const EPUB_PATH_INDEX_RE =
  /(?:^|[._/-])(loi|lot|colophon|uncopyright|imprint|halftitlepage|titlepage|front[-_]?cover|back[-_]?cover|cover)(?:[._/-]|\.x?html?$)/i;

const EPUB_TYPE_FOOTNOTES_RE = /\b(?:footnotes?|endnotes?|rearnotes?)\b/i;
const EPUB_TYPE_INDEX_RE =
  /\b(?:loi|lot|index|toc|landmarks|colophon|copyright-page|imprint|cover|titlepage|halftitlepage)\b/i;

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

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&rsquo;/gi, '’')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rdquo;/gi, '”')
    .replace(/&ldquo;/gi, '“')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : '';
    });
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
  if (EPUB_PATH_INDEX_RE.test(normPath)) return 'index';

  const headerSlice = html.slice(0, 2048);
  const epubTypes = Array.from(
    headerSlice.matchAll(/epub:type\s*=\s*["']([^"']+)["']/gi),
    (m) => m[1]
  ).join(' ');
  if (epubTypes) {
    if (EPUB_TYPE_FOOTNOTES_RE.test(epubTypes)) return 'footnotes';
    if (EPUB_TYPE_INDEX_RE.test(epubTypes)) return 'index';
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

/** Strip EPUB 3 pop-up `<aside epub:type="footnote|endnote|rearnote|note">` blocks from HTML body. */
export function stripEpubAsideNotes(bodyHtml: string): string {
  return bodyHtml.replace(
    /<aside\b[^>]*epub:type\s*=\s*["'][^"']*(?:footnote|endnote|rearnote|note)[^"']*["'][^>]*>[\s\S]*?<\/aside>/gi,
    ' '
  );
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
  const cleaned = rawInnerHtml
    .replace(
      /<span\b[^>]*class\s*=\s*["'][^"']*crossref[^"']*["'][^>]*>[\s\S]*?<\/span>/gi,
      ''
    )
    .replace(
      /<a\b[^>]*epub:type\s*=\s*["'][^"']*noteref[^"']*["'][^>]*>[\s\S]*?<\/a>/gi,
      ''
    )
    .replace(
      /<a\b[^>]*href\s*=\s*["'][^"']*(?:footnotes?|crossrefs?|studynotes?|endnotes?)[^"']*["'][^>]*>[\s\S]*?<\/a>/gi,
      ''
    )
    .replace(
      /<a\b[^>]*href\s*=\s*["'][^"']*#hs\d+[^"']*["'][^>]*>\s*\[\^\]\s*<\/a>/gi,
      ''
    )
    .replace(
      /(<span\b[^>]*class\s*=\s*["'][^"']*(?:verse-num|chapter-num|book-name)[^"']*["'][^>]*>[\s\S]*?<\/span>)(?=[^\s<])/gi,
      '$1 '
    )
    .replace(/<br\s*\/?>/gi, '\n');

  const tokenRe = /<(\/?)(em|i|strong|b|sup|span)\b([^>]*)>|<[^>]+>/gi;
  let out = '';
  const spans: InlineSpan[] = [];
  let italicDepth = 0;
  let boldDepth = 0;
  let supDepth = 0;
  let smallcapsDepth = 0;
  const spanStack: boolean[] = [];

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

  let lastIdx = 0;
  let tm: RegExpExecArray | null;
  while ((tm = tokenRe.exec(cleaned)) !== null) {
    if (tm.index > lastIdx) {
      const seg = decodeBasicEntities(cleaned.slice(lastIdx, tm.index));
      if (seg) out += seg;
    }
    lastIdx = tokenRe.lastIndex;

    const tag = tm[2]?.toLowerCase();
    if (!tag) continue;
    const isClose = tm[1] === '/';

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
        const wasSc = spanStack.pop() ?? false;
        if (wasSc) smallcapsDepth = Math.max(0, smallcapsDepth - 1);
      } else {
        const clsMatch = /class\s*=\s*["']([^"']+)["']/i.exec(tm[3] ?? '');
        const cls = (clsMatch?.[1] ?? '').toLowerCase();
        const isSc =
          cls.includes('small-cap') ||
          cls.includes('smallcap') ||
          cls.includes('sc') ||
          cls.includes('divine-name') ||
          cls.includes('lord');
        spanStack.push(isSc);
        if (isSc) smallcapsDepth++;
      }
      syncSpan();
    }
  }

  if (lastIdx < cleaned.length) {
    out += decodeBasicEntities(cleaned.slice(lastIdx));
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
  normText = normText.trim();

  const remapped: InlineSpan[] = [];
  for (const sp of spans) {
    const s = Math.max(0, Math.min(normText.length, charMap[sp.start] ?? 0));
    const e = Math.max(
      s,
      Math.min(normText.length, charMap[sp.end] ?? normText.length)
    );
    if (e > s && normText.slice(s, e).trim().length > 0) {
      remapped.push({ start: s, end: e, kind: sp.kind });
    }
  }

  return { text: normText, spans: remapped };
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

function decodeOutlineHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
  }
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
  return collapseWs(decodeLatin1Window(bytes));
}

function decodeOutlineLiteral(literal: string): string {
  const unescaped = literal
    .replace(/\\n/g, ' ')
    .replace(/\\r/g, ' ')
    .replace(/\\t/g, ' ')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
  if (
    unescaped.length >= 3 &&
    unescaped.charCodeAt(0) === 0xef &&
    unescaped.charCodeAt(1) === 0xbb &&
    unescaped.charCodeAt(2) === 0xbf &&
    typeof TextDecoder !== 'undefined'
  ) {
    const rawBytes = new Uint8Array(unescaped.length - 3);
    for (let i = 3; i < unescaped.length; i++) {
      rawBytes[i - 3] = unescaped.charCodeAt(i) & 0xff;
    }
    return collapseWs(new TextDecoder('utf-8').decode(rawBytes));
  }
  return collapseWs(unescaped);
}

/**
 * Extract hierarchical PDF `/Outlines` bookmark tree (up to 3 levels) directly
 * from PDF indirect objects. Supports literal, UTF-16BE, and PDF 2.0 UTF-8 titles.
 */
export function extractPdfOutlines(bytes: Uint8Array): TocEntry[] {
  const maxScan = 4 * 1024 * 1024;
  const sample =
    bytes.length <= maxScan
      ? decodeLatin1Window(bytes)
      : `${decodeLatin1Window(bytes.subarray(0, 1024 * 1024))}\n${decodeLatin1Window(
          bytes.subarray(bytes.length - 2 * 1024 * 1024)
        )}`;

  const objRe = /(\d+)\s+\d+\s+obj\b([\s\S]{0,1500}?)endobj/g;
  const nodes = new Map<
    string,
    { title?: string; first?: string; next?: string; parent?: string }
  >();
  let rootObjId: string | null = null;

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
    const titleM =
      /\/Title\s*(?:\(((?:\\.|[^)\\]){1,300})\)|<([0-9a-fA-F]{2,600})>)/.exec(body);
    if (!titleM) continue;
    const title = titleM[2]
      ? decodeOutlineHex(titleM[2])
      : decodeOutlineLiteral(titleM[1] ?? '');
    if (!title) continue;
    nodes.set(objId, {
      title,
      first: /\/First\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
      next: /\/Next\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
      parent: /\/Parent\s+(\d+)\s+\d+\s+R/.exec(body)?.[1],
    });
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

/** Rejoin soft-hyphenated line wraps common in typeset book PDFs (e.g. "forgive-\nness", "forgive- ness"). */
export function dehyphenatePdfText(text: string): string {
  return text
    .replace(/\u00ad/g, '')
    .replace(/([a-z]{2,})-\s*\n\s*([a-z]{2,})/g, '$1$2')
    .replace(/([a-z]{3,})-\s+([a-z]{3,})/g, '$1$2');
}
